// Records the glasses display of the official simulator while the video's story is played for real:
// kickoff bet by voice → Arsenal goal → friend backs Arsenal from Telegram → skip to 62' → bet more
// → equalizer → cash out → share. Every distinct frame is saved with its timestamp, plus an event log,
// so the edit can cut to exact moments. Replay speed 1: what is recorded is what a wearer would see.
//   DISPLAY=:99 npx tsx demo-video/record-story.mts demo-video/take
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startFakeTelegram } from '../e2e/fake-telegram.ts'
import { startStack } from '../e2e/sim.ts'

const OUT = process.argv[2]!
mkdirSync(join(OUT, 'frames'), { recursive: true })
mkdirSync(join(OUT, 'telegram'), { recursive: true })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const FAN = 777001, FRIEND = 777002, GROUP = -100555
const BACK = 8821, SIMPORT = 9921

const tg = await startFakeTelegram({ saveDir: join(OUT, 'telegram') })
const st = await startStack({
  scenario: 'final', replaySpeed: 1, backendPort: BACK, webPort: 5193, simPort: SIMPORT,
  env: { DEMO_START_MIN: '4', DEMO_DB_PATH: 'data/oddsup-rec.sqlite', TELEGRAM_BOT_TOKEN: tg.token, TELEGRAM_API_BASE: tg.base, TELEGRAM_MODE: 'polling' },
})
const sim = st.sim
const backend = `http://127.0.0.1:${BACK}`
const api = async <T,>(method: string, path: string, body?: unknown, token?: string): Promise<T> => {
  const r = await fetch(backend + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}`)
  return (await r.json()) as T
}

const t0 = Date.now()
const frames: Array<{ t: number; f: string }> = []
const events: Array<{ t: number; name: string; detail?: string }> = []
const mark = (name: string, detail?: string) => {
  const t = Date.now() - t0
  events.push({ t, name, detail })
  console.log(`${(t / 1000).toFixed(1).padStart(6)}s  ${name}${detail ? `  ${detail}` : ''}`)
}
let grabbing = true
const grabber = (async () => {
  let last = ''
  let i = 0
  while (grabbing) {
    const t = Date.now() - t0
    try {
      const r = await fetch(`http://127.0.0.1:${SIMPORT}/api/screenshot/glasses`, { signal: AbortSignal.timeout(2000) })
      const buf = Buffer.from(await r.arrayBuffer())
      const h = createHash('md5').update(buf).digest('hex')
      if (h !== last && buf.length > 100) {
        last = h
        const f = `f${String(i++).padStart(5, '0')}.png`
        writeFileSync(join(OUT, 'frames', f), buf)
        frames.push({ t, f })
      }
    } catch {
      /* the simulator is busy: next tick */
    }
    await sleep(60)
  }
})()
const save = () => writeFileSync(join(OUT, 'timeline.json'), JSON.stringify({ frames, events }, null, 1))
const clock = async () => {
  const s = await api<{ elapsedMs: number }>('GET', '/v1/demo/state')
  return `${Math.floor(s.elapsedMs / 60000)}:${String(Math.floor((s.elapsedMs % 60000) / 1000)).padStart(2, '0')} after kickoff`
}
const confirmTap = async () => {
  for (let i = 0; i < 3; i++) {
    await sim.input('click', 300)
    const l = await sim.waitFor(/paper bet placed|confirm blocked code=(PRICE_MOVED|QUOTE_EXPIRED)/, 8000)
    if (/paper bet placed/.test(l)) return l
  }
  throw new Error('bet did not go through')
}

try {
  await sim.waitFor(/APP_READY/, 40000)
  await sim.waitFor(/screen=cards title="PSG vs Arsenal"/, 10000).catch(() => undefined)
  // Telegram: the wearer and a watch-party group, plus a friend with no glasses.
  const pair = await api<{ code: string }>('POST', '/v1/demo/telegram-pair')
  tg.privateMessage(FAN, `/start ${pair.code}`, 'ben')
  await tg.waitFor((m) => m.chatId === String(FAN) && /Glasses linked/.test(m.text))
  tg.groupMessage(GROUP, 'Final watch party', FAN, '/watchparty', 'ben')
  await tg.waitFor((m) => m.chatId === String(GROUP) && /Watch party set/.test(m.text))
  // Start the take exactly like the phone's Restart button, so the replay minute is known.
  await api('POST', '/v1/demo/retake')
  await sleep(4000)
  mark('card-kickoff', await clock())

  // 1. Voice bet at kickoff.
  await sleep(3000)
  await fetch(`${backend}/v1/demo/voice-test`, { method: 'POST', body: JSON.stringify({ utterance: 'bet ten on PSG' }) })
  mark('hold')
  await sim.input('long_press', 1800)
  mark('release')
  await sim.input('long_press_release', 300)
  await sim.waitFor(/screen=confirm title="PSG to win in 90'"/, 10000)
  mark('confirm-1')
  await sleep(3000)
  mark('tap-confirm-1')
  mark('placed-1', (await confirmTap()).replace(/^.*paper bet placed/, ''))
  await sim.waitFor(/screen=receipt/)
  await sleep(2500)
  mark('swipe-share-1')
  await sim.input('down', 400)
  await sim.waitFor(/telegram share ok/, 10000)
  mark('shared-1')
  await sleep(2500)
  await sim.input('click', 400)
  await sim.waitFor(/screen=cards title="PSG vs Arsenal"/)
  mark('card-holding', await clock())

  // 2. Arsenal score; the odds follow at the next minute marks.
  const g1 = await sim.waitFor(/highlight market=507693-ml "Goal Arsenal/, 150000)
  mark('goal-arsenal', `${await clock()}  ${g1.replace(/^.*"(.*)"$/, '$1')}`)
  // A friend without glasses backs Arsenal from the group, under the shared card.
  await sleep(9000)
  const shared = [...tg.sent].reverse().find((m) => m.method === 'sendPhoto' && m.chatId === String(GROUP) && /PAPER bet/.test(m.text))!
  const buttons = (shared.replyMarkup as { inline_keyboard: Array<Array<{ text: string; callback_data?: string }>> }).inline_keyboard[0]!
  tg.callback(FRIEND, buttons.find((b) => /^Arsenal/.test(b.text))!.callback_data!, { username: 'gooner', group: { id: GROUP, title: 'Final watch party' } })
  await sim.waitFor(/watch party market=507693-ml/, 10000)
  mark('friend-line', await clock())
  // Wait for the market to reprice twice (7:04 and 8:03 after kickoff).
  for (;;) {
    const s = await api<{ elapsedMs: number }>('GET', '/v1/demo/state')
    if (s.elapsedMs > 8 * 60000 + 20000) break
    await sleep(1000)
  }
  mark('after-arsenal-odds', await clock())
  await sleep(4000)

  // 3. Later in the match: 62'. The paper bet is still open.
  await api('POST', '/v1/demo/skip', { minute: 84 })
  mark('skip-to-62', await clock())
  await sleep(26000)
  mark('card-62', await clock())
  // Bet more: the tap now opens the position, ▼ goes to a new bet on the same side.
  await sim.input('click', 400)
  await sim.waitFor(/screen=position title="Cash out PSG\?"/, 10000)
  mark('position-62')
  await sleep(2500)
  await sim.input('down', 400)
  await sim.waitFor(/screen=confirm title="PSG to win in 90'"/, 10000)
  mark('confirm-2')
  await sleep(2500)
  mark('tap-confirm-2')
  mark('placed-2', (await confirmTap()).replace(/^.*paper bet placed/, ''))
  await sim.waitFor(/screen=receipt/)
  await sleep(2200)
  await sim.input('click', 400)
  await sim.waitFor(/screen=cards title="PSG vs Arsenal"/)
  mark('card-two-bets', await clock())

  // 4. Dembélé's penalty (87:00 after kickoff), repriced a minute later.
  const g2 = await sim.waitFor(/highlight market=507693-ml "Goal PSG/, 240000)
  mark('goal-psg', `${await clock()}  ${g2.replace(/^.*"(.*)"$/, '$1')}`)
  for (;;) {
    const s = await api<{ elapsedMs: number }>('GET', '/v1/demo/state')
    if (s.elapsedMs > 88 * 60000 + 12000) break
    await sleep(500)
  }
  await sleep(2500)
  mark('card-after-equalizer', await clock())

  // 5. Cash out both bets in one tap, then share.
  await sim.input('click', 400)
  await sim.waitFor(/screen=position title="Cash out PSG\?"/, 10000)
  mark('cashout-screen')
  await sleep(3000)
  mark('tap-cashout')
  let sold = ''
  for (let i = 0; i < 3 && !sold; i++) {
    await sim.input('click', 300)
    const l = await sim.waitFor(/cashed out stake=|cashout blocked code=(PRICE_MOVED|QUOTE_EXPIRED)/, 8000)
    if (/cashed out/.test(l)) sold = l
  }
  mark('cashed-out', sold.replace(/^.*cashed out/, ''))
  await sim.waitFor(/screen=result title="Cashed out"/)
  await sleep(3000)
  mark('swipe-share-2')
  await sim.input('down', 400)
  await sim.waitFor(/telegram share ok/, 10000)
  mark('shared-2')
  await sleep(3000)
  await sim.input('click', 400)
  await sim.waitFor(/screen=cards title="PSG vs Arsenal"/)
  await sleep(3000)
  mark('card-after-cashout', await clock())
  tg.groupMessage(GROUP, 'Final watch party', FRIEND, '/leaderboard', 'gooner')
  await tg.waitFor((m) => m.method === 'sendMessage' && m.chatId === String(GROUP) && /Watch party · paper P\/L/.test(m.text))
  mark('done')
} catch (e) {
  mark('FAILED', (e as Error).message.slice(0, 600))
  process.exitCode = 1
} finally {
  grabbing = false
  await grabber
  save()
  writeFileSync(join(OUT, 'telegram.json'), JSON.stringify(tg.sent.map((m) => ({ method: m.method, chatId: m.chatId, text: m.text })), null, 1))
  await st.stop()
  await tg.stop()
  console.log(`${frames.length} frames, ${events.length} events → ${OUT}`)
  process.exit(process.exitCode ?? 0)
}
