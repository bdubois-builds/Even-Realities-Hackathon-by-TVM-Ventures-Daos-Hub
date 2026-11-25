// Records what the Telegram bot sends when the glasses app is away: the two-bet story played through the
// backend API with no glasses client connected, so every goal alert goes to Telegram (a local test server).
// The messages and their card images are saved for the video.
//   npx tsx demo-video/record-alert.mts demo-video/alert
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startFakeTelegram } from '../e2e/fake-telegram.ts'

const OUT = process.argv[2]!
const REPO = new URL('..', import.meta.url).pathname
const SPEED = 10
const PORT = 8837
const MARKET = '507693-ml'

interface Quote { quoteId: string; payout?: number; price?: number; value?: number; pnl?: number }
interface Reply { token?: string; code?: string; quote?: Quote; bet?: { price: number; shares: number }; sale?: unknown; elapsedMs?: number }

const tg = await startFakeTelegram({ username: 'OddsUpDemoBot', saveDir: OUT })
const server = spawn('npx', ['tsx', 'src/server/main.ts'], {
  cwd: REPO,
  detached: true,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    PORT: String(PORT),
    DEMO_MODE: 'replay',
    DEMO_SCENARIO: 'final',
    DEMO_START_MIN: '4',
    REPLAY_SPEED: String(SPEED),
    DEMO_DB_PATH: 'data/oddsup-record-alert.sqlite',
    TELEGRAM_BOT_TOKEN: tg.token,
    TELEGRAM_API_BASE: tg.base,
    TELEGRAM_MODE: '',
    NODE_OPTIONS: '--disable-warning=ExperimentalWarning',
  },
})
const base = `http://127.0.0.1:${PORT}`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const replaySleep = (seconds: number) => sleep((seconds * 1000) / SPEED)
const api = async (method: string, path: string, body?: unknown, token?: string): Promise<Reply> => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return (await r.json()) as Reply
}
const clock = async () => `[+${(((await api('GET', '/v1/demo/state')).elapsedMs ?? 0) / 60000).toFixed(1)} min after kickoff]`

try {
  for (let i = 0; i < 60; i++) {
    try {
      await fetch(base + '/v1/health')
      break
    } catch {
      await sleep(500)
    }
  }
  const me = await api('POST', '/v1/session', {})
  const pair = await api('POST', '/v1/telegram/pair', undefined, me.token)
  tg.privateMessage(555001, `/start ${pair.code}`, 'me')
  await tg.waitFor((m) => /Glasses linked/.test(m.text))
  await api('POST', '/v1/demo/retake')

  const bet = async () => {
    const q = await api('POST', '/v1/paper/quote', { marketId: MARKET, outcomeIndex: 0, stake: 10 }, me.token)
    const c = await api('POST', '/v1/paper/confirm', { quoteId: q.quote!.quoteId, confirmation: 'tap' }, me.token)
    console.log(`${await clock()} paper bet: $10 at ${c.bet?.price}, ${c.bet?.shares} shares, pays ${q.quote?.payout}`)
  }

  await replaySleep(20)
  await bet() // 5': $10 on PSG at 39.5¢
  await replaySleep(150) // Arsenal score at 5:40
  await api('POST', '/v1/demo/skip', { minute: 84 }) // 62'
  await replaySleep(25)
  await bet() // $10 more at 12.5¢
  const before = tg.sent.length
  const goal = await tg.waitFor((m) => tg.sent.indexOf(m) >= before && m.method === 'sendPhoto' && /Goal PSG/.test(m.text), 60_000)
  console.log(`${await clock()} Telegram alert:\n   ${goal.text.split('\n').join('\n   ')}`)
  await replaySleep(80)
  const s = await api('POST', '/v1/paper/cashout/quote', { marketId: MARKET }, me.token)
  console.log(`${await clock()} cash-out quote: price=${s.quote?.price} value=${s.quote?.value} pnl=${s.quote?.pnl}`)
  writeFileSync(join(OUT, 'telegram.json'), JSON.stringify(tg.sent.map((m) => ({ method: m.method, chatId: m.chatId, text: m.text })), null, 1))
} finally {
  try {
    process.kill(-server.pid!, 'SIGTERM')
  } catch {
    /* already gone */
  }
  await tg.stop()
  process.exit(0)
}
