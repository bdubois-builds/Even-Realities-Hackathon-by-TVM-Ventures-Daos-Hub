// E2E for the UCL final demo (PSG vs Arsenal, 30 May 2026) replayed from real
// Polymarket 1-minute odds. Captures every key moment into docs/screenshots/final/.
//   npm run e2e:final
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startStack, type Sim } from './sim'

const OUT = join(process.cwd(), 'docs', 'screenshots', 'final')
mkdirSync(OUT, { recursive: true })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let n = 0
const shot = (sim: Sim, label: string) => sim.screenshot(join(OUT, `${String(++n).padStart(2, '0')}-${label}.png`))
const results: Array<[string, boolean, string]> = []

async function segment(name: string, startMin: number, speed: number, fn: (sim: Sim, arm: (u: string) => Promise<void>) => Promise<string | void>) {
  const st = await startStack({ scenario: 'final', replaySpeed: speed, env: { DEMO_START_MIN: String(startMin) }, backendPort: 8811, webPort: 5191, simPort: 9911 })
  const arm = async (utterance: string) => {
    await fetch(`http://127.0.0.1:${st.backendPort}/v1/demo/voice-test`, { method: 'POST', body: JSON.stringify({ utterance }) })
  }
  try {
    await st.sim.waitFor(/APP_READY/, 40000)
    const d = await fn(st.sim, arm)
    results.push([name, true, d ?? ''])
    console.log(`✔ ${name}${d ? ` — ${d}` : ''}`)
  } catch (err) {
    results.push([name, false, (err as Error).message])
    console.log(`✘ ${name}\n  ${(err as Error).message}`)
  } finally {
    await st.stop()
  }
}

await segment('Kickoff → Arsenal goal → voice bet on PSG', 4, 3, async (sim, arm) => {
  await sim.waitFor(/launch mode=live first="PSG vs Arsenal" reason="In your Polymarket wallet"/, 5000).catch(() => undefined)
  await sleep(2500)
  await shot(sim, 'kickoff-psg-arsenal')
  const hl = await sim.waitFor(/highlight market=507693-ml "Goal Arsenal/, 90000)
  await sleep(700)
  await shot(sim, 'goal-arsenal')
  await sleep(22000) // the market reprices at the next minute mark
  await shot(sim, 'after-arsenal-goal-odds')
  await arm('bet ten on PSG')
  await sim.input('long_press', 700)
  await shot(sim, 'voice-listening')
  await sim.input('long_press_release', 300)
  await sim.waitFor(/screen=confirm title="PSG to win"/, 10000)
  await sleep(1800)
  await shot(sim, 'voice-confirm-psg')
  for (let i = 0; i < 3; i++) {
    await sim.input('click', 300)
    const l = await sim.waitFor(/paper bet placed|confirm blocked code=(PRICE_MOVED|QUOTE_EXPIRED)/, 8000)
    if (/paper bet placed/.test(l)) break
  }
  await sleep(1400)
  await shot(sim, 'receipt-psg')
  await sim.input('click', 400)
  await sim.input('down', 400)
  await sim.waitFor(/screen=cards title="UEFA Champions League Winner"/)
  await sleep(2500)
  await shot(sim, 'trophy-card')
  return hl.replace(/^.*"(.*)"$/, '$1')
})

await segment('PSG equalizer', 84, 3, async (sim) => {
  await sleep(2500)
  await shot(sim, 'before-equalizer')
  const hl = await sim.waitFor(/highlight market=507693-ml "Goal PSG/, 90000)
  await sleep(700)
  await shot(sim, 'goal-psg')
  await sleep(32000)
  await shot(sim, 'after-equalizer-odds')
  return hl.replace(/^.*"(.*)"$/, '$1')
})

await segment('Penalty shootout on the trophy market', 170, 4, async (sim) => {
  await sim.input('down', 400)
  await sim.waitFor(/screen=cards title="UEFA Champions League Winner"/)
  await sleep(2500)
  await shot(sim, 'shootout-start')
  for (let i = 0; i < 4; i++) {
    await sleep(25000)
    await shot(sim, `shootout-${i + 1}`)
  }
  const fin = await sim.waitFor(/highlight market=33506-ml "Final/, 120000)
  await sleep(1500)
  await shot(sim, 'psg-wins')
  return fin.replace(/^.*"(.*)"$/, '$1')
})

const failed = results.filter((r) => !r[1])
console.log(`\n${results.length - failed.length}/${results.length} final-demo segments passed · screenshots in docs/screenshots/final/`)
process.exit(failed.length ? 1 : 0)
