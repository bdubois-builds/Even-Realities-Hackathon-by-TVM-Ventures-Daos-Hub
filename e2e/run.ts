// End-to-end flows in the official evenhub-simulator (automation API), against
// the deterministic replay of real Polymarket data. Captures a screenshot of
// every glasses screen into docs/screenshots/.
//
//   npm run e2e            (Linux: starts Xvfb automatically if $DISPLAY is unset)
//
// Flows: launch · navigation (cards, menu, firmware menu, topics, portfolio,
// live, signals) · live replay updates + highlights · voice-to-bet (hold to
// talk → prefilled PAPER confirm → one tap) · guardrail block · voice ask ·
// no-live launch · exit dialog.
import { mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { startStack, type Sim, type Stack } from './sim'

const OUT = join(process.cwd(), 'docs', 'screenshots')
mkdirSync(OUT, { recursive: true })
// Screenshots are numbered in run order: clear the previous run's so a renumbered step leaves no stale file.
for (const f of readdirSync(OUT)) if (/^\d\d-[\w-]+\.png$/.test(f)) unlinkSync(join(OUT, f))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Step = { name: string; ok: boolean; detail?: string }
const steps: Step[] = []
let shotN = 0

async function shot(sim: Sim, label: string): Promise<void> {
  shotN++
  const file = join(OUT, `${String(shotN).padStart(2, '0')}-${label}.png`)
  await sim.screenshot(file)
}

async function step(name: string, fn: () => Promise<string | void>): Promise<void> {
  const t0 = Date.now()
  try {
    const detail = await fn()
    steps.push({ name, ok: true, detail: `${detail ?? ''} (${((Date.now() - t0) / 1000).toFixed(1)}s)`.trim() })
    console.log(`✔ ${name}${detail ? ` — ${detail}` : ''}`)
  } catch (err) {
    steps.push({ name, ok: false, detail: (err as Error).message })
    console.log(`✘ ${name}\n  ${(err as Error).message}`)
  }
}

async function armUtterance(stack: Stack, utterance: string): Promise<void> {
  const r = await fetch(`http://127.0.0.1:${stack.backendPort}/v1/demo/voice-test`, { method: 'POST', body: JSON.stringify({ utterance }) })
  if (!r.ok) throw new Error('could not arm demo utterance')
}

/** Tap confirm; if odds moved past the guardrail the app re-quotes and asks for one more tap. */
async function tapUntilPlaced(sim: Sim, placed: RegExp): Promise<string> {
  for (let i = 0; i < 3; i++) {
    await sim.input('click', 300)
    const l = await sim.waitFor(new RegExp(`${placed.source}|confirm blocked code=(PRICE_MOVED|QUOTE_EXPIRED)`), 8000)
    if (placed.test(l)) return l
    await sleep(1200)
  }
  throw new Error('bet not placed after re-quotes')
}

/** Double-tap back to the launch card (bounded). */
async function ensureRoot(sim: Sim): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const lines = (await sim.console(true)).map((e) => e.message).filter((m) => /\[oddsup\] screen=/.test(m))
    const last = lines[lines.length - 1] ?? ''
    if (/screen=cards title="Bucks vs Raptors"/.test(last)) return
    await sim.input('double_click', 900)
  }
}

async function liveScenario(): Promise<void> {
  const stack = await startStack({ scenario: 'live', replaySpeed: 4 })
  const { sim } = stack
  try {
    await step('Launch → single best live market (wallet position)', async () => {
      await sim.waitFor(/APP_READY/, 40000)
      const line = await sim.waitFor(/launch mode=live first="Bucks vs Raptors" reason="In your Polymarket wallet"/, 5000).catch(async () => (await sim.console(true)).map((e) => e.message).find((m) => /launch mode=/.test(m)) ?? '')
      if (!/Bucks vs Raptors/.test(line)) throw new Error(`unexpected launch: ${line}`)
      await sleep(2500)
      await shot(sim, 'launch-live-card')
      return 'Bucks vs Raptors'
    })

    await step('Navigation: swipe ▼ next live game, ▲ back', async () => {
      await sim.input('down', 400)
      await sim.waitFor(/screen=cards title="Thunder vs Pacers"/)
      await sleep(2200)
      await shot(sim, 'swipe-next-game')
      await sim.input('up', 400)
      await sim.waitFor(/screen=cards title="Bucks vs Raptors"/)
      await sleep(1200)
    })

    await step('Navigation: ▲ on first card opens the Menu', async () => {
      await sim.input('up', 400)
      await sim.waitFor(/screen=menu/)
      await sleep(1200)
      await shot(sim, 'menu')
    })

    await step('Menu → Live list', async () => {
      await sim.input('down', 500)
      await sim.input('down', 500)
      await sim.input('click', 400)
      await sim.waitFor(/screen=cards title=/)
      await sleep(2200)
      await shot(sim, 'menu-live')
      await sim.input('double_click', 400)
      await sim.waitFor(/screen=cards title="Bucks vs Raptors"/)
    })

    await step('Firmware contextual menu (same items) → pick an item', async () => {
      await sim.input('context_menu', 1200)
      await shot(sim, 'firmware-menu')
      for (let i = 0; i < 3; i++) await sim.input('down', 500)
      await sim.input('click', 400)
      const l = await sim.waitFor(/menu item=\w+ via=firmware/, 8000)
      await sleep(2500)
      await shot(sim, 'firmware-menu-result')
      // Return to the launch card regardless of which item the firmware menu landed on.
      await sim.input('double_click', 600)
      await sim.console()
      return l.replace(/^.*menu item=/, '')
    })

    await step('Menu → Signals', async () => {
      await ensureRoot(sim)
      await sim.input('up', 400)
      await sim.waitFor(/screen=menu/)
      for (let i = 0; i < 3; i++) await sim.input('down', 450)
      await sim.input('click', 400)
      const l = await sim.waitFor(/screen=cards title=|screen=message/, 8000)
      await sleep(2200)
      await shot(sim, 'signals')
      await sim.input('double_click', 400)
      await sim.waitFor(/screen=cards title="Bucks vs Raptors"/)
      return l.replace(/^.*title=/, '')
    })

    await step('Menu → Topics (toggle) and Portfolio', async () => {
      await sim.input('up', 400)
      await sim.waitFor(/screen=menu/)
      for (let i = 0; i < 4; i++) await sim.input('down', 450)
      await sim.input('click', 400)
      await sim.waitFor(/screen=topics/)
      await sleep(900)
      await sim.input('click', 400)
      await sim.waitFor(/screen=topics/)
      await sleep(1000)
      await shot(sim, 'topics')
      await sim.input('double_click', 400)
      await sim.waitFor(/screen=cards/)
      await sim.input('up', 400)
      await sim.waitFor(/screen=menu/)
      for (let i = 0; i < 5; i++) await sim.input('down', 450)
      await sim.input('click', 400)
      await sim.waitFor(/screen=portfolio/)
      await sleep(1800)
      await shot(sim, 'portfolio-empty')
      await sim.input('double_click', 400)
      await sim.waitFor(/screen=cards title="Bucks vs Raptors"/)
    })

    await step('Live replay: real odds + score updates and a highlight on the glanced game', async () => {
      const hl = await sim.waitFor(/highlight market=6895738/, 70000)
      await sleep(600)
      await shot(sim, 'live-highlight')
      await sleep(5000)
      await shot(sim, 'live-update')
      return hl.replace(/^.*"(.*)"$/, '$1')
    })

    await step('Tap to bet → PAPER confirm → ▲ amount, ▼ side → tap confirm → receipt', async () => {
      await sim.input('click', 400)
      await sim.waitFor(/screen=confirm title="Bucks to win"/)
      await sleep(1800)
      await shot(sim, 'tap-bet-confirm')
      await sim.input('up', 400) // $10 → $25
      await sleep(1600)
      await shot(sim, 'confirm-amount-25')
      await sim.input('down', 400) // other side, same amount
      await sim.waitFor(/screen=confirm title="Raptors to win"/)
      await sleep(1600)
      await shot(sim, 'confirm-side-raptors')
      await sim.input('down', 400) // and back
      await sim.waitFor(/screen=confirm title="Bucks to win"/)
      await sleep(1600)
      const placed = await tapUntilPlaced(sim, /paper bet placed stake=25 outcome="Bucks"/)
      await sleep(1000)
      await shot(sim, 'receipt')
      await sim.input('click', 400)
      await sim.waitFor(/screen=cards/)
      return placed.replace('[oddsup] ', '')
    })

    await step('Cool-down guardrail on "Bet more", then the same bet is one tap away; the card shows the position', async () => {
      // Seconds after the bet: the card's tap opens the cash-out screen, and "Bet more" there hits the cool-down.
      await sim.input('click', 300)
      await sim.waitFor(/screen=position title="Cash out Bucks\?"/)
      await sim.input('down', 300)
      await sim.waitFor(/screen=blocked/)
      await sleep(700)
      await shot(sim, 'guardrail-cooldown')
      await sleep(20500) // the 20 s cool-down passes on the glasses' own clock (the replay's runs 4× faster)
      await shot(sim, 'cooldown-ready')
      await sim.input('click', 400) // one tap: straight back to the confirm screen for the same bet
      await sim.waitFor(/screen=confirm title="Bucks to win"/)
      await sim.input('double_click', 400)
      await sim.waitFor(/screen=cards title="Bucks vs Raptors"/)
      await sleep(1500)
      await shot(sim, 'card-with-position') // the fact ends with "You …", the tap reads "Cash out"
      await sim.input('click', 400)
      await sim.waitFor(/screen=position/)
      await sleep(1800)
      await shot(sim, 'cash-out-screen')
      await sim.input('double_click', 400)
      await sim.waitFor(/screen=cards title="Bucks vs Raptors"/)
    })

    await step('Voice-to-bet: hold to talk → "put twenty five dollars on the Raptors" → prefilled confirm → one tap', async () => {
      await armUtterance(stack, 'put twenty five dollars on the Raptors')
      await sim.input('long_press', 400)
      await sim.waitFor(/screen=listening/)
      await sleep(1400)
      await shot(sim, 'voice-listening')
      await sim.input('long_press_release', 300)
      await sim.waitFor(/voice intent=bet action=confirm/, 10000)
      await sim.waitFor(/screen=confirm title="Raptors to win"/)
      await sleep(1800)
      await shot(sim, 'voice-confirm-prefilled')
      const placed = await tapUntilPlaced(sim, /paper bet placed stake=25 outcome="Raptors"/)
      await sleep(1200)
      await shot(sim, 'voice-receipt')
      await sim.input('click', 400)
      await sim.waitFor(/screen=cards/)
      return placed.replace('[oddsup] ', '')
    })

    await step('Voice ask: "what are the odds on bitcoin" → answer card', async () => {
      await armUtterance(stack, 'what are the odds on bitcoin')
      await sim.input('long_press', 600)
      await sim.input('long_press_release', 300)
      await sim.waitFor(/voice intent=ask action=card/, 10000)
      const l = await sim.waitFor(/screen=cards title=/)
      await sleep(2500)
      await shot(sim, 'voice-ask-answer')
      await sim.input('double_click', 400)
      await sim.waitFor(/screen=cards title="Bucks vs Raptors"/)
      return l.replace(/^.*title=/, '')
    })

    await step('Voice: "cash out" only opens the cash-out screen; "go back" leaves it; nothing is closed', async () => {
      await armUtterance(stack, 'cash out')
      await sim.input('long_press', 600)
      await sim.input('long_press_release', 300)
      await sim.waitFor(/voice intent=cashout action=cashout/, 10000)
      await sim.waitFor(/screen=position/)
      await sleep(1800)
      await shot(sim, 'voice-cash-out')
      await armUtterance(stack, 'go back')
      await sim.input('long_press', 600)
      await sim.input('long_press_release', 300)
      await sim.waitFor(/voice intent=back/, 10000)
      await sim.waitFor(/screen=cards title="Bucks vs Raptors"/)
    })

    await step('Voice: an unknown market answers "No market found"', async () => {
      await armUtterance(stack, 'what are the odds on zzyzx quidditch')
      await sim.input('long_press', 600)
      await sleep(700)
      await shot(sim, 'voice-thinking-or-listening')
      await sim.input('long_press_release', 300)
      await sim.waitFor(/screen=message title="No market found"/, 10000)
      await sleep(1500)
      await shot(sim, 'message-no-market')
      await sim.input('click', 400)
      await sim.waitFor(/screen=cards title="Bucks vs Raptors"/)
    })

    await step('Voice: "show my portfolio" → paper P/L', async () => {
      await armUtterance(stack, 'show my portfolio')
      await sim.input('long_press', 600)
      await sim.input('long_press_release', 300)
      await sim.waitFor(/screen=portfolio/, 10000)
      await sleep(2000)
      await shot(sim, 'portfolio')
      await sim.input('double_click', 400)
      await sim.waitFor(/screen=cards title="Bucks vs Raptors"/)
    })

    await step('Double tap on the launch screen opens the system exit dialog', async () => {
      await sim.input('double_click', 400)
      await sim.waitFor(/system exit dialog/)
      await sleep(900)
      await shot(sim, 'exit-dialog')
    })

    await sim.webviewShot(join(OUT, 'phone-companion.png')).catch(() => undefined)
  } finally {
    await stack.stop()
  }
}

async function noLiveScenario(): Promise<void> {
  const stack = await startStack({ scenario: 'nolive', backendPort: 8802, webPort: 5182, simPort: 9902 })
  const { sim } = stack
  try {
    await step('No-live launch → single top-ranked signal card', async () => {
      await sim.waitFor(/APP_READY/, 40000)
      const l = (await sim.console(true)).map((e) => e.message).find((m) => /launch mode=/.test(m)) ?? (await sim.waitFor(/launch mode=/))
      if (!/launch mode=signal/.test(l)) throw new Error(l)
      await sleep(2500)
      await shot(sim, 'nolive-signal-card')
      return l.replace(/^.*first=/, '')
    })
  } finally {
    await stack.stop()
  }
}

await liveScenario()
await noLiveScenario()
const failed = steps.filter((s) => !s.ok)
console.log(`\n${steps.length - failed.length}/${steps.length} E2E steps passed · screenshots in docs/screenshots/`)
process.exit(failed.length ? 1 : 0)
