// E2E for the UCL final demo (PSG vs Arsenal, 30 May 2026) replayed from real
// Polymarket 1-minute odds. Captures every key moment into docs/screenshots/final/.
//   npm run e2e:final
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startFakeTelegram, type FakeTelegram } from './fake-telegram'
import { startStack, type Sim } from './sim'

const OUT = join(process.cwd(), 'docs', 'screenshots', 'final')
mkdirSync(OUT, { recursive: true })
// Screenshots are numbered in run order: clear the previous run's so a renumbered step leaves no stale file.
for (const f of readdirSync(OUT)) if (/^\d\d-[\w-]+\.png$/.test(f)) unlinkSync(join(OUT, f))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let n = 0
const shot = (sim: Sim, label: string) => sim.screenshot(join(OUT, `${String(++n).padStart(2, '0')}-${label}.png`))
const results: Array<[string, boolean, string]> = []

const TG_DIR = join(process.cwd(), 'docs', 'screenshots', 'telegram')
mkdirSync(TG_DIR, { recursive: true })
for (const f of readdirSync(TG_DIR)) if (/^\d\d-photo\.png$/.test(f)) unlinkSync(join(TG_DIR, f))
const FAN = 777001 // the glasses wearer's Telegram account
const FRIEND = 777002 // a friend without glasses
const GROUP = -100555 // the watch-party group
let backend = ''

async function api<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
  const r = await fetch(`${backend}${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}`)
  return (await r.json()) as T
}

async function segment(
  name: string,
  startMin: number,
  speed: number,
  fn: (sim: Sim, arm: (u: string) => Promise<void>) => Promise<string | void>,
  tg?: FakeTelegram,
) {
  const env: Record<string, string> = { DEMO_START_MIN: String(startMin) }
  if (tg) Object.assign(env, { TELEGRAM_BOT_TOKEN: tg.token, TELEGRAM_API_BASE: tg.base, TELEGRAM_MODE: 'polling' })
  const st = await startStack({ scenario: 'final', replaySpeed: speed, env, backendPort: 8811, webPort: 5191, simPort: 9911 })
  backend = `http://127.0.0.1:${st.backendPort}`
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

const tg = await startFakeTelegram({ saveDir: TG_DIR })

await segment('Kickoff → Arsenal goal → voice bet on PSG → share to Telegram', 4, 3, async (sim, arm) => {
  await sim.waitFor(/launch mode=live first="PSG vs Arsenal" reason="In your Polymarket wallet"/, 5000).catch(() => undefined)
  // The wearer links Telegram (stands in for the phone's "Connect Telegram" deep link) and picks a watch party.
  const pair = await api<{ code: string }>('POST', '/v1/demo/telegram-pair')
  tg.privateMessage(FAN, `/start ${pair.code}`, 'psgfan')
  await tg.waitFor((m) => m.chatId === String(FAN) && /Glasses linked/.test(m.text))
  tg.groupMessage(GROUP, 'PSG watch party', FAN, '/watchparty', 'psgfan')
  await tg.waitFor((m) => m.chatId === String(GROUP) && /Watch party set/.test(m.text))
  // A friend without glasses: linked to the bot, holding a paper bet on Arsenal.
  const friend = await api<{ token: string }>('POST', '/v1/session', {})
  const fp = await api<{ code: string }>('POST', '/v1/telegram/pair', undefined, friend.token)
  tg.privateMessage(FRIEND, `/start ${fp.code}`, 'gooner')
  await tg.waitFor((m) => m.chatId === String(FRIEND) && /Glasses linked/.test(m.text))
  const q = await api<{ quote: { quoteId: string } }>('POST', '/v1/paper/quote', { marketId: '507693-ml', outcomeIndex: 2, stake: 10 }, friend.token)
  await api('POST', '/v1/paper/confirm', { quoteId: q.quote.quoteId, confirmation: 'tap' }, friend.token)
  await sleep(2500)
  await shot(sim, 'kickoff-psg-arsenal')
  const hl = await sim.waitFor(/highlight market=507693-ml "Goal Arsenal/, 90000)
  // Friend (glasses away) is alerted on Telegram; the wearer is watching on the glasses, so no Telegram alert.
  await tg.waitFor((m) => m.method === 'sendPhoto' && m.chatId === String(FRIEND) && /Goal Arsenal 0–1/.test(m.text), 15000)
  if (tg.sent.some((m) => m.chatId === String(FAN) && /Goal Arsenal/.test(m.text))) throw new Error('wearer was alerted while watching')
  await sleep(700)
  await shot(sim, 'goal-arsenal')
  await sleep(22000) // the market reprices at the next minute mark
  await shot(sim, 'after-arsenal-goal-odds')
  await arm('bet ten on PSG')
  await sim.input('long_press', 700)
  await shot(sim, 'voice-listening')
  await sim.input('long_press_release', 300)
  await sim.waitFor(/screen=confirm title="PSG to win in 90'"/, 10000)
  await sleep(1800)
  await shot(sim, 'voice-confirm-psg')
  for (let i = 0; i < 3; i++) {
    await sim.input('click', 300)
    const l = await sim.waitFor(/paper bet placed|confirm blocked code=(PRICE_MOVED|QUOTE_EXPIRED)/, 8000)
    if (/paper bet placed/.test(l)) break
  }
  await sim.waitFor(/screen=receipt/)
  await sleep(1400)
  await shot(sim, 'receipt-share-to-telegram')
  await sim.input('down', 400)
  await sim.waitFor(/telegram share ok target="PSG watch party"/, 10000)
  await sleep(1200)
  await shot(sim, 'receipt-shared')
  await tg.waitFor((m) => m.method === 'sendPhoto' && m.chatId === String(GROUP) && /PAPER bet/.test(m.text))
  tg.groupMessage(GROUP, 'PSG watch party', FRIEND, '/odds psg', 'gooner')
  await tg.waitFor((m) => m.method === 'sendPhoto' && m.chatId === String(GROUP) && /PSG vs Arsenal — PSG/.test(m.text))
  await sim.input('click', 400)
  await sim.waitFor(/screen=cards title="PSG vs Arsenal"/)
  // The watch party answers: the friend taps "Arsenal · $10" under the shared card in Telegram…
  const shared = [...tg.sent].reverse().find((m) => m.method === 'sendPhoto' && m.chatId === String(GROUP) && /PAPER bet/.test(m.text))!
  const buttons = (shared.replyMarkup as { inline_keyboard: Array<Array<{ text: string; callback_data?: string }>> }).inline_keyboard[0]!
  const arsenal = buttons.find((b) => /^Arsenal/.test(b.text))?.callback_data
  if (!arsenal) throw new Error('shared bet has no paper buttons')
  tg.callback(FRIEND, arsenal, { username: 'gooner', group: { id: GROUP, title: 'PSG watch party' } })
  // …and the wearer reads it on the glasses, on that game's card.
  await sim.waitFor(/watch party market=507693-ml/, 10000)
  await sleep(900)
  await shot(sim, 'watch-party-on-glasses')
  await tg.waitFor((m) => m.method === 'sendMessage' && m.chatId === String(GROUP) && /@gooner: PAPER \$10 on Arsenal/.test(m.text))
  tg.groupMessage(GROUP, 'PSG watch party', FRIEND, '/leaderboard', 'gooner')
  await tg.waitFor((m) => m.method === 'sendMessage' && m.chatId === String(GROUP) && /Watch party · paper P\/L/.test(m.text))
  await sleep(6000) // let the watch-party line clear before moving on
  await sim.input('down', 400)
  await sim.waitFor(/screen=cards title="UEFA Champions League Winner"/)
  await sleep(2500)
  await shot(sim, 'trophy-card')
  return `${hl.replace(/^.*"(.*)"$/, '$1')} · friend alerted · bet shared · friend backed Arsenal from Telegram`
}, tg)

/** Tap → PAPER confirm → tap (re-quoting if the price moved under us) → receipt → Done. */
async function tapBet(sim: Sim, title: RegExp): Promise<void> {
  await sim.input('click', 400)
  await sim.waitFor(title, 10000)
  await sleep(1500)
  for (let i = 0; i < 3; i++) {
    await sim.input('click', 300)
    const l = await sim.waitFor(/paper bet placed|confirm blocked code=(PRICE_MOVED|QUOTE_EXPIRED)/, 8000)
    if (/paper bet placed/.test(l)) break
  }
  await sim.waitFor(/screen=receipt/)
  await sleep(900)
  await sim.input('click', 400)
  await sim.waitFor(/screen=cards/)
}

await segment('62\': paper bet on PSG → equalizer → cash out in one tap → share', 84, 3, async (sim) => {
  const pair = await api<{ code: string }>('POST', '/v1/demo/telegram-pair')
  const before = tg.sent.length
  tg.privateMessage(FAN, `/start ${pair.code}`, 'psgfan')
  await tg.waitFor((m) => m.chatId === String(FAN) && /Glasses linked/.test(m.text) && tg.sent.indexOf(m) >= before)
  tg.groupMessage(GROUP, 'PSG watch party', FAN, '/watchparty', 'psgfan')
  await tg.waitFor((m) => m.chatId === String(GROUP) && /Watch party set/.test(m.text) && tg.sent.indexOf(m) >= before)
  await sleep(2500)
  await shot(sim, 'before-equalizer')
  await tapBet(sim, /screen=confirm title="PSG to win in 90'"/)
  await sleep(1800)
  await shot(sim, 'holding-psg') // the fact now ends with "You ▲$…", the tap reads "Cash out"
  const hl = await sim.waitFor(/highlight market=507693-ml "Goal PSG/, 90000)
  await sleep(500)
  await shot(sim, 'goal-psg')
  await sleep(32000) // the market reprices at the next minute mark
  await shot(sim, 'after-equalizer-odds')
  await sim.input('click', 400)
  await sim.waitFor(/screen=position title="Cash out PSG\?"/, 10000)
  await sleep(1800)
  await shot(sim, 'cash-out-confirm')
  let sold = ''
  for (let i = 0; i < 3 && !sold; i++) {
    await sim.input('click', 300)
    const l = await sim.waitFor(/cashed out stake=|cashout blocked code=(PRICE_MOVED|QUOTE_EXPIRED)/, 8000)
    if (/cashed out/.test(l)) sold = l
  }
  if (!sold) throw new Error('cash-out did not go through')
  const pnl = Number(sold.match(/pnl=(-?[\d.]+)/)?.[1])
  if (!(pnl > 0)) throw new Error(`expected a profit after the equalizer, got ${pnl}`)
  await sim.waitFor(/screen=result title="Cashed out"/)
  await sleep(1500)
  await shot(sim, 'cashed-out')
  await sim.input('down', 400)
  await sim.waitFor(/telegram share ok target="PSG watch party"/, 10000)
  await tg.waitFor((m) => m.method === 'sendPhoto' && m.chatId === String(GROUP) && /cashed out a PAPER bet/.test(m.text))
  await sleep(1200)
  await shot(sim, 'cash-out-shared')
  await sim.input('click', 400)
  await sim.waitFor(/screen=cards title="PSG vs Arsenal"/)
  await sleep(1500)
  await shot(sim, 'back-to-bet') // position closed: the tap reads "Bet" again
  return `${hl.replace(/^.*"(.*)"$/, '$1')} · cashed out +$${pnl.toFixed(2)} · shared to group`
}, tg)

await segment('Penalty shootout: paper bet on the trophy → Final → bet settles as won', 170, 4, async (sim) => {
  await sim.input('down', 400)
  await sim.waitFor(/screen=cards title="UEFA Champions League Winner"/)
  await sleep(2500)
  await shot(sim, 'shootout-start')
  await tapBet(sim, /screen=confirm/)
  for (let i = 0; i < 4; i++) {
    await sleep(22000)
    await shot(sim, `shootout-${i + 1}`)
  }
  // The settlement reaches the glasses with the final whistle (its log line comes first).
  const settled = await sim.waitFor(/paper bet settled status=(won|lost)/, 150000)
  if (!/status=won/.test(settled)) throw new Error(`expected the PSG trophy bet to win: ${settled}`)
  // Both lines arrive in the same console batch, so read the final whistle back from the full log.
  const fin = (await sim.console(true)).map((e) => e.message).find((m) => /highlight market=33506-ml "Final/.test(m))
  if (!fin) throw new Error('no Final highlight on the trophy market')
  await sleep(500)
  await shot(sim, 'final-whistle') // the card says FINAL first…
  await sim.waitFor(/screen=result title="Paper bet won"/, 10000)
  await sleep(1500)
  await shot(sim, 'paper-bet-won') // …then what it meant for the bet
  await sim.input('click', 400)
  await sim.waitFor(/screen=cards/)
  await sleep(1500)
  await shot(sim, 'psg-wins')
  return `${fin.replace(/^.*"(.*)"$/, '$1')} · ${settled.replace(/^.*(status=\S+ pnl=\S+).*$/, '$1')}`
}, tg)

// Every message the bot sent across the three segments, with its photo.
{
  const chats: Record<string, string> = { [String(FAN)]: '@psgfan (private)', [String(FRIEND)]: '@gooner (private, no glasses)', [String(GROUP)]: 'PSG watch party (group)' }
  let photo = 0
  const md = tg.sent
    .map((m) =>
      m.method === 'answerCallbackQuery'
        ? `### → toast on the tapped button\n\n> ${m.text}\n`
        : `### → ${chats[m.chatId] ?? m.chatId}${m.photoBytes ? ` · photo ${String(++photo).padStart(2, '0')}-photo.png` : ''}\n\n${m.text.split('\n').map((l) => `> ${l}`).join('\n')}\n`,
    )
    .join('\n')
  writeFileSync(join(TG_DIR, 'messages.md'), `# Telegram messages sent during the E2E run\n\nBot API calls captured by the fake Telegram server (\`e2e/fake-telegram.ts\`), in order, across the three segments.\n\n${md}`)
}
await tg.stop()

const failed = results.filter((r) => !r[1])
console.log(`\n${results.length - failed.length}/${results.length} final-demo segments passed · screenshots in docs/screenshots/final/`)
process.exit(failed.length ? 1 : 0)
