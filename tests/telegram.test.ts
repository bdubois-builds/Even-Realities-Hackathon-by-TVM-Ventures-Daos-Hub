import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startFakeTelegram, type FakeTelegram } from '../e2e/fake-telegram'
import { createApp } from '../src/server/app'
import { makeBrain } from '../src/server/brain'
import { ManualClock } from '../src/server/clock'
import { loadConfig } from '../src/server/config'
import { openDb, type Db } from '../src/server/db'
import { LiveHub } from '../src/server/live/hub'
import { runReplay, type ReplayFile } from '../src/server/live/replay'
import { Presence } from '../src/server/presence'
import { Service } from '../src/server/service'
import { FixtureStore } from '../src/server/store'
import { MockStt } from '../src/server/stt'
import { TelegramApi } from '../src/server/telegram/api'
import { TelegramBot } from '../src/server/telegram/bot'
import { parseIntent } from '../src/shared/intents'
import type { UserEvent } from '../src/shared/types'
import { FIX, readFix } from './helpers'

const PNG = [0x89, 0x50, 0x4e, 0x47]
const FAN = 777001
const GROUP = -100555

let fake: FakeTelegram
let base: string
let close: () => void
let bot: TelegramBot
let hub: LiveHub
let presence: Presence
let clock: ManualClock
let file: ReplayFile
let db: Db
const logs: string[] = []
let token = ''
let userId = ''
const userEvents: Array<{ uid: string; e: UserEvent }> = []

const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const res = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as T }
}

beforeAll(async () => {
  fake = await startFakeTelegram()
  const cfg = { ...loadConfig({}), demo: 'replay' as const, demoScenario: 'final' as const, telegramToken: fake.token, telegramMode: 'polling' as const, telegramApiBase: fake.base }
  const meta = readFix<{ t0: number }>('final/meta.json')
  clock = new ManualClock(meta.t0)
  const store = new FixtureStore(clock, FIX, 'final')
  await store.init()
  file = store.replay as ReplayFile
  hub = new LiveHub(store)
  db = openDb(':memory:')
  const persona = readFix<{ wallet: string; topics: never[]; defaultStake: number; handle: string }>('final/demo-persona.json')
  const service = new Service(db, store, clock, makeBrain(cfg), { demo: true, demoPersona: persona })
  service.onUserEvent((uid, e) => userEvents.push({ uid, e }))
  presence = new Presence()
  const log = (l: string) => logs.push(l)
  bot = new TelegramBot(new TelegramApi(fake.token, fake.base), db, service, hub, presence, clock, { alertCooldownSec: 300, log })
  await bot.init()
  service.setSharer((u, b) => bot.shareBet(u, b))
  bot.startPolling()
  const mock = new MockStt()
  const server = createApp({ cfg, service, hub, stt: mock, mockStt: mock, presence, telegram: bot, log })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  close = () => server.close()
  const s = (await (await fetch(`${base}/v1/session`, { method: 'POST', body: '{}' })).json()) as { token: string; userId: string }
  token = s.token
  userId = s.userId
})

afterAll(async () => {
  bot.stop()
  close()
  await fake.stop()
})

describe('Telegram bot (against a fake Bot API server)', () => {
  it('pairs the glasses via a t.me deep link code', async () => {
    const before = await call<{ enabled: boolean; linked: boolean }>('GET', '/v1/telegram/status')
    expect(before.json).toMatchObject({ enabled: true, linked: false })
    const pair = await call<{ code: string; deepLink: string }>('POST', '/v1/telegram/pair')
    expect(pair.json.code).toMatch(/^[A-Z2-9]{6}$/)
    expect(pair.json.deepLink).toBe(`https://t.me/OddsUpBot?start=${pair.json.code}`)
    fake.privateMessage(FAN, `/start ${pair.json.code}`, 'psgfan')
    await fake.waitFor((m) => m.chatId === String(FAN) && /Glasses linked/.test(m.text))
    const after = await call<{ linked: boolean; username: string; alerts: boolean }>('GET', '/v1/telegram/status')
    expect(after.json).toMatchObject({ linked: true, username: 'psgfan', alerts: true })
  })

  it('rejects expired or unknown codes', async () => {
    fake.privateMessage(9, '/start ZZZZZZ')
    await fake.waitFor((m) => m.chatId === '9' && /expired/.test(m.text))
  })

  it('re-pairing the same chat from a new session moves the link (no duplicate alerts)', async () => {
    const CHAT = 4242
    const sessions: Array<{ token: string }> = []
    for (let i = 0; i < 2; i++) {
      const s = (await (await fetch(`${base}/v1/session`, { method: 'POST', body: '{}' })).json()) as { token: string }
      const p = (await (await fetch(`${base}/v1/telegram/pair`, { method: 'POST', headers: { authorization: `Bearer ${s.token}` } })).json()) as { code: string }
      const n = fake.sent.length
      fake.privateMessage(CHAT, `/start ${p.code}`, 'reloader')
      await fake.waitFor((m) => m.chatId === String(CHAT) && /Glasses linked/.test(m.text) && fake.sent.indexOf(m) >= n)
      sessions.push(s)
    }
    const status = async (t: string) => ((await (await fetch(`${base}/v1/telegram/status`, { headers: { authorization: `Bearer ${t}` } })).json()) as { linked: boolean }).linked
    expect(await status(sessions[0]!.token)).toBe(false)
    expect(await status(sessions[1]!.token)).toBe(true)
    expect((db.prepare('SELECT COUNT(*) AS n FROM telegram_links WHERE chat_id = ?').get(String(CHAT)) as { n: number }).n).toBe(1)
    // A legacy duplicate (from before this fix) is cleaned up at start-up.
    db.prepare("INSERT INTO users (id, created_at) VALUES ('legacy', 0)").run()
    db.prepare("INSERT INTO telegram_links (user_id, chat_id, alerts, linked_at) VALUES ('legacy', ?, 1, 0)").run(String(CHAT))
    expect(bot.dedupeLinks()).toBe(1)
    fake.privateMessage(CHAT, '/unlink')
    await fake.waitFor((m) => m.chatId === String(CHAT) && /Unlinked/.test(m.text))
  })

  it('answers /odds in a group with the exact glasses card image', async () => {
    fake.groupMessage(GROUP, 'Final watch party', 12, '/odds@OddsUpBot psg')
    const m = await fake.waitFor((x) => x.method === 'sendPhoto' && x.chatId === String(GROUP))
    expect(m.text).toMatch(/PSG vs Arsenal — PSG \d+% · /)
    expect([...m.photoBytes!.slice(0, 4)]).toEqual(PNG)
    expect(JSON.stringify(m.replyMarkup)).toContain('polymarket.com/event/ucl-psg-ars-2026-05-30')
  })

  it('/watchparty + one-swipe share posts the paper bet to the group', async () => {
    fake.groupMessage(GROUP, 'Final watch party', FAN, '/watchparty')
    await fake.waitFor((m) => m.chatId === String(GROUP) && /Watch party set/.test(m.text))
    const q = await call<{ quote: { quoteId: string } }>('POST', '/v1/paper/quote', { marketId: '507693-ml', outcomeIndex: 0, stake: 10 })
    const bet = await call<{ bet: { id: string } }>('POST', '/v1/paper/confirm', { quoteId: q.json.quote.quoteId, confirmation: 'tap' })
    const r = await call<{ ok: boolean; target: string }>('POST', '/v1/telegram/share', { betId: bet.json.bet.id })
    expect(r.json).toMatchObject({ ok: true, target: 'Final watch party' })
    const m = await fake.waitFor((x) => x.method === 'sendPhoto' && x.chatId === String(GROUP) && /PAPER bet/.test(x.text))
    expect(m.text).toMatch(/@psgfan placed a PAPER bet .*\n\$10 on PSG at [\d.]+¢ — pays \$\d+\.\d\d if right/)
  })

  it('"share it" by voice uses the same path', async () => {
    expect(parseIntent('share it')).toEqual({ type: 'share' })
    expect(parseIntent('post my bet to the group')).toEqual({ type: 'share' })
    const n = fake.sent.length
    const r = await call<{ result: { action: string; ok: boolean } }>('POST', '/v1/intent', { text: 'share it with the group' })
    expect(r.json.result).toMatchObject({ action: 'share', ok: true })
    await fake.waitFor((x) => fake.sent.indexOf(x) >= n && x.method === 'sendPhoto' && x.chatId === String(GROUP))
  })

  it('watch party: a friend backs a side from Telegram, the wearer reads it on the glasses, /leaderboard ranks them', async () => {
    const GOONER = 777002
    const shared = [...fake.sent].reverse().find((x) => x.method === 'sendPhoto' && x.chatId === String(GROUP) && /PAPER bet/.test(x.text))!
    // The shared bet carries one paper button per outcome, tagged with the sharer.
    const buttons = (shared.replyMarkup as { inline_keyboard: Array<Array<{ text: string; callback_data?: string }>> }).inline_keyboard[0]!
    expect(buttons.map((b) => b.text)).toEqual(['PSG · $10', 'Draw · $10', 'Arsenal · $10'])
    const arsenal = buttons[2]!.callback_data!
    expect(Buffer.byteLength(arsenal)).toBeLessThanOrEqual(64)
    expect(arsenal).toContain(userId)

    // A friend with no glasses and no account taps "Arsenal · $10" under the card.
    fake.callback(GOONER, arsenal, { username: 'gooner', group: { id: GROUP, title: 'Final watch party' } })
    const ack = await fake.waitFor((x) => x.method === 'answerCallbackQuery' && /PAPER bet placed: \$10 on Arsenal at [\d.]+¢/.test(x.text))
    expect(ack.text).toMatch(/^PAPER bet placed/)
    const line = await fake.waitFor((x) => x.method === 'sendMessage' && x.chatId === String(GROUP) && /@gooner: PAPER \$10 on Arsenal/.test(x.text))
    expect(line.text).toMatch(/against @psgfan$/)
    // The wearer gets it as a line for the glasses, on that market.
    const social = userEvents.find((x) => x.uid === userId && x.e.type === 'social')
    expect(social?.e).toMatchObject({ type: 'social', marketId: '507693-ml', text: '@gooner: $10 on Arsenal' })

    // Guardrails hold for Telegram bets too: an immediate second tap hits the cool-down, nothing is placed.
    fake.callback(GOONER, arsenal, { username: 'gooner', group: { id: GROUP, title: 'Final watch party' } })
    await fake.waitFor((x) => x.method === 'answerCallbackQuery' && /Not placed: Cool-down/.test(x.text))
    expect((db.prepare("SELECT COUNT(*) AS n FROM paper_bets b JOIN telegram_links l ON l.user_id = b.user_id WHERE l.tg_user_id = ?").get(String(GOONER)) as { n: number }).n).toBe(1)

    fake.groupMessage(GROUP, 'Final watch party', GOONER, '/leaderboard', 'gooner')
    const board = await fake.waitFor((x) => x.method === 'sendMessage' && x.chatId === String(GROUP) && /Watch party · paper P\/L/.test(x.text))
    expect(board.text).toMatch(/@psgfan/)
    expect(board.text).toMatch(/@gooner/)
    expect(board.text).toMatch(/not real money/)
    // Friends who only played from Telegram are never DM'd alerts.
    expect((db.prepare('SELECT alerts FROM telegram_links WHERE tg_user_id = ?').get(String(GOONER)) as { alerts: number }).alerts).toBe(0)
  })

  it('alerts only while the glasses app is away, with cooldown and mute', async () => {
    // The wearer holds a paper bet on PSG (previous test). Glasses are away (no stream open).
    const goal = file.t0 + 6 * 60_000 + 30_000
    clock.t = goal // the bot reads the same clock the replay drives
    runReplay(file, hub, 0, goal)
    const alert = await fake.waitFor((x) => x.method === 'sendPhoto' && x.chatId === String(FAN) && /Goal Arsenal 0–1/.test(x.text))
    expect(alert.text).toMatch(/PSG vs Arsenal — PSG/)
    expect(alert.text).toMatch(/Your paper: \$10 on PSG/)
    const mute = JSON.stringify(alert.replyMarkup).match(/"callback_data":"(mute:[^"]+)"/)![1]!
    // One goal → ONE message, even though the match odds and the winner market both moved.
    await new Promise((r) => setTimeout(r, 300))
    expect(fake.sent.filter((x) => x.chatId === String(FAN) && /Goal Arsenal/.test(x.text))).toHaveLength(1)

    // Watching on the glasses → no Telegram alert.
    presence.streamOpened(userId)
    expect(await bot.alert({ marketId: '507693-ml', ts: goal, highlight: 'Odds swing ▲9 Arsenal' })).toBe(0)
    presence.streamClosed(userId)

    // Away again, but within the 5-minute cooldown → a swing stays silent.
    expect(await bot.alert({ marketId: '507693-ml', ts: goal, highlight: 'Odds swing ▲9 Arsenal' })).toBe(0)

    // A goal is a big moment: it goes out even inside the cooldown, once (the same goal on the
    // winner market is not sent again), and its follow-up odds swing stays silent.
    clock.t = goal + 2 * 60_000
    expect(await bot.alert({ marketId: '507693-ml', ts: clock.t, highlight: 'Goal PSG 1–1' })).toBe(1)
    expect(await bot.alert({ marketId: '507693-ml', ts: clock.t, highlight: 'Goal PSG 1-1' })).toBe(0)
    expect(await bot.alert({ marketId: '507693-ml', ts: clock.t + 60_000, highlight: 'Odds swing ▲14 PSG' })).toBe(0)

    // A demo retake rewinds the clock: the same goal is news again…
    bot.resetAlerts()
    expect(await bot.alert({ marketId: '507693-ml', ts: clock.t, highlight: 'Goal PSG 1–1' })).toBe(1)
    // …but the earlier goals re-emitted while the replay fast-forwards are old news.
    expect(await bot.alert({ marketId: '507693-ml', ts: clock.t - 10 * 60_000, highlight: 'Goal Arsenal 0–1' })).toBe(0)

    // Mute from the inline button silences the game.
    clock.t = goal + 6 * 60_000
    fake.callback(FAN, mute)
    await fake.waitFor((x) => x.method === 'answerCallbackQuery' && /Muted/.test(x.text))
    clock.t += 10 * 60_000
    // Muting the game also silences its other markets (the winner market).
    expect(await bot.alert({ marketId: '507693-ml', ts: clock.t, highlight: 'Final 1–1 (4–3 pens)' })).toBe(0)
    expect(await bot.alert({ marketId: '33506-ml', ts: clock.t, highlight: 'Final 1–1 (4–3 pens)' })).toBe(0)
  })

  it('/alerts off is respected', async () => {
    fake.privateMessage(FAN, '/alerts off')
    await fake.waitFor((m) => m.chatId === String(FAN) && /Alerts off/.test(m.text))
    expect(await bot.alert({ marketId: '33506-ml', ts: clock.t, highlight: 'Final 1–1 (4–3 pens)' })).toBe(0)
  })

  it('privacy: no token, message text or command arguments in logs; no message storage', () => {
    const all = logs.join('\n')
    expect(all).toContain('telegram cmd=/odds chat=group')
    expect(all).not.toContain(fake.token)
    expect(all).not.toMatch(/psg$|odds@OddsUpBot psg|share it/m)
    const cols = db.prepare("SELECT sql FROM sqlite_master WHERE name LIKE 'telegram_%'").all() as Array<{ sql: string }>
    expect(cols.map((c) => c.sql).join(' ')).not.toMatch(/\b(text|message|content)\b\s+TEXT/i)
  })
})
