// Automated hackathon + no-trading rule checks. Exits non-zero on any violation.
//   npm run check:rules
// Static scans of the source (and the built bundle if present) plus runtime
// checks of the real page builders and guardrails.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { getTextWidth } from '@evenrealities/pretext'
import { blockedPage, cardPage, confirmPage, positionPage, receiptPage, resultPage } from '../src/client/glasses/pages'
import { MIN_INTERVAL_MS, MIN_MOVE } from '../src/server/live/hub'
import { checkConfirm, DEFAULT_GUARDRAILS } from '../src/shared/guardrails'
import type { Card, Market } from '../src/shared/types'

const ROOT = process.cwd()
const results: Array<{ rule: string; ok: boolean; detail?: string }> = []
const check = (rule: string, ok: boolean, detail?: string) => results.push({ rule, ok, detail })

function walk(dir: string, exts = ['.ts', '.js', '.mjs', '.html', '.css', '.json']): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p, exts))
    else if (exts.some((e) => p.endsWith(e))) out.push(p)
  }
  return out
}
const read = (p: string) => readFileSync(p, 'utf8')
const rel = (p: string) => relative(ROOT, p)
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

const SRC = walk(join(ROOT, 'src'))
const CLIENT = SRC.filter((p) => p.includes(`${join('src', 'client')}`) || p.includes(`${join('src', 'shared')}`))
const SERVER = SRC.filter((p) => p.includes(`${join('src', 'server')}`))
const DIST = walk(join(ROOT, 'dist'), ['.js', '.html'])

// 1. Paper trading only: no order placement anywhere.
{
  const bad: string[] = []
  const re = /(postOrder|createOrder|placeOrder|cancelOrder|createAndPostOrder|@polymarket\/clob-client|\/auth\/api-key|\/auth\/derive-api-key|POLY_API_KEY|POLY_PASSPHRASE|signOrder|ethers|viem|privateKey)/
  for (const p of SRC) {
    const s = strip(read(p))
    if (re.test(s)) bad.push(`${rel(p)}: ${s.match(re)![0]}`)
    if (/fetch\([^)]*['"`][^'"`]*\/order[s]?\b/.test(s)) bad.push(`${rel(p)}: fetch to /order`)
  }
  check('No order endpoints, signing or trading SDKs (paper only)', bad.length === 0, bad.join('; '))
  const http = read(join(ROOT, 'src/server/polymarket/http.ts'))
  check('Polymarket HTTP helper refuses /order paths and unknown hosts', /\/order/.test(http) && /ALLOWED_HOSTS/.test(http))
}

// 2. The WebView only talks to our backend: no third-party hosts, no keys.
{
  const bad: string[] = []
  for (const p of CLIENT) {
    const s = strip(read(p))
    for (const m of s.matchAll(/https?:\/\/[a-z0-9.-]+/gi)) {
      const url = m[0]
      if (/^https?:\/\/(polymarket\.com)$/.test(url) && s.includes('polymarket.com/event/')) continue // outbound link for the user, not an API call
      bad.push(`${rel(p)}: ${url}`)
    }
    if (/(api\.openai\.com|deepgram|openrouter|gamma-api|clob\.polymarket|data-api\.polymarket|ws-subscriptions|sports-api)/i.test(s)) bad.push(`${rel(p)}: provider host`)
    if (/import\.meta\.env\.VITE_[A-Z_]*(KEY|SECRET|TOKEN)/.test(s)) bad.push(`${rel(p)}: secret env in client`)
  }
  check('Client calls only the OddsUp backend (no provider hosts in the WebView)', bad.length === 0, bad.join('; '))
  const leaks = DIST.filter((p) => /(sk-[A-Za-z0-9]{20,}|OPENAI_API_KEY|DEEPGRAM_API_KEY|OPENROUTER_API_KEY|api\.openai\.com|api\.deepgram\.com|openrouter\.ai)/.test(read(p)))
  check('Built bundle contains no API keys or provider endpoints', leaks.length === 0, leaks.map(rel).join(', ') || (DIST.length ? undefined : 'dist/ not built (skipped)'))
  const envFiles = ['.env', '.env.local'].filter((f) => existsSync(join(ROOT, f)) && !read(join(ROOT, '.gitignore')).includes(f))
  check('.env files are git-ignored', envFiles.length === 0, envFiles.join(', '))
}

// 2b. Telegram: the bot token and Bot API host never reach the WebView; no message contents stored.
{
  const bad: string[] = []
  for (const p of CLIENT) {
    const s = strip(read(p))
    if (/(api\.telegram\.org|TELEGRAM_BOT_TOKEN|\bbot\d{6,}:)/.test(s)) bad.push(rel(p))
  }
  const leak = DIST.filter((p) => /(api\.telegram\.org|\b\d{8,10}:[A-Za-z0-9_-]{35}\b)/.test(read(p)))
  check('Telegram bot token and Bot API stay server-side (not in client or dist)', bad.length === 0 && leak.length === 0, [...bad, ...leak.map(rel)].join(', '))
  const db = read(join(ROOT, 'src/server/db.ts'))
  const tgTables = db.slice(db.indexOf('telegram_links'))
  check('Telegram stores only ids and preferences (no message contents)', !/\b(text|message|content|caption)\s+TEXT/i.test(tgTables))
  const api = read(join(ROOT, 'src/server/telegram/api.ts'))
  check('Telegram errors never include the bot token', !/throw new TelegramError\([^)]*this\.url/.test(api) && /never included in errors/i.test(api))
}

// 3. No Google sign-in in the WebView.
{
  const bad = SRC.filter((p) => /(accounts\.google\.com|gsi\/client|google-signin|signInWithPopup|GoogleAuthProvider|oauth2\/v2\/auth)/.test(read(p)))
  check('No Google sign-in (device session instead)', bad.length === 0, bad.map(rel).join(', '))
}

// 4. Voice privacy: audio never written to disk, transcripts never logged.
{
  const bad: string[] = []
  for (const p of SERVER) {
    const s = strip(read(p))
    if (/(stt|app)\.ts$/.test(p) && /(writeFile|appendFile|createWriteStream|fs\.write)/.test(s)) bad.push(`${rel(p)}: file write in voice path`)
    for (const line of s.split('\n')) {
      if (/(console\.(log|info|warn|error)|\blog\()/.test(line) && /(\$\{text\}|\$\{transcript|\btranscript\b|\$\{wav|\$\{r\.intent\.query|\.query\})/.test(line)) bad.push(`${rel(p)}: ${line.trim().slice(0, 80)}`)
    }
  }
  const db = read(join(ROOT, 'src/server/db.ts'))
  if (/(transcript|audio|utterance)\s+(TEXT|BLOB)/i.test(db)) bad.push('db.ts stores transcripts/audio')
  for (const p of CLIENT) {
    const s = strip(read(p))
    if (/(localStorage|setItem)\([^)]*(pcm|wav|audio|transcript)/i.test(s)) bad.push(`${rel(p)}: stores audio/transcript`)
  }
  check('Voice: no audio on disk, no transcript logging or storage', bad.length === 0, bad.join('; '))
}

// 5. Lifecycle: FOREGROUND_EXIT pauses draws, FOREGROUND_ENTER refreshes once.
{
  const ctl = read(join(ROOT, 'src/client/glasses/controller.ts'))
  const inp = read(join(ROOT, 'src/client/glasses/input.ts'))
  const ok = /FOREGROUND_EXIT_EVENT/.test(inp) && /FOREGROUND_ENTER_EVENT/.test(inp) && /display\.pause\(\)/.test(ctl) && /display\.resume\(/.test(ctl) && !/Notification|showNotification/.test(ctl)
  check('Foreground exit pauses all draws; enter refreshes once; no background alerts', ok)
}

// 6. Guardrails: explicit tap confirm, caps, cool-down, PAPER on every bet screen.
{
  const g = DEFAULT_GUARDRAILS
  check('Guardrail defaults: daily cap, max stake, cool-down, quote TTL', g.dailyCapUsd > 0 && g.dailyCapUsd <= 100 && g.maxStakeUsd <= 50 && g.cooldownSec >= 10 && g.quoteTtlSec <= 60)
  const base = { now: 0, expiresAt: 1000, quotedPrice: 0.5, currentPrice: 0.5, settings: g }
  check('Only an explicit tap confirms a bet', checkConfirm({ ...base, confirmation: 'tap' }).ok && [undefined, 'voice', 'auto', true].every((c) => !checkConfirm({ ...base, confirmation: c }).ok))
  const market = { id: 'm', eventTitle: 'A vs B', question: 'A vs B', kind: 'moneyline', topics: ['nba'], outcomes: [{ label: 'A', tokenId: '1', price: 0.5 }, { label: 'B', tokenId: '2', price: 0.5 }], icon: 'basketball' } as unknown as Market
  const card = { kind: 'live', market, focus: 0, title: 'A vs B', heroLabel: 'A', fact: 'Q1', reason: { tier: 'popular', label: '' } } as Card
  const quote = { quoteId: 'q', marketId: 'm', outcomeIndex: 0, outcomeLabel: 'A', title: 'A vs B', stake: 10, price: 0.5, shares: 20, payout: 20, expiresAt: 0 }
  const bet = { id: 'b', marketId: 'm', conditionId: 'c', eventId: 'e', title: 't', outcomeIndex: 0, outcomeLabel: 'A', stake: 10, price: 0.5, shares: 20, placedAt: 0, source: 'tap' as const, status: 'open' as const, value: 10 }
  const cash = { quoteId: 'q', marketId: 'm', outcomeIndex: 0, outcomeLabel: 'A', title: 'A vs B', stake: 10, shares: 20, avgPrice: 0.5, price: 0.6, value: 12, pnl: 2, expiresAt: 0 }
  const pages = [
    confirmPage(quote, card, null),
    receiptPage(bet, 0),
    blockedPage({ ok: false, code: 'COOLDOWN', message: 'Cool-down 5s' }, 0.5),
    positionPage(cash, null),
    resultPage({ head: 'Cashed out', pnl: 2, detail: '$10 on A → $12.00', pulse: 0, share: 'off', shareNote: null }),
    // The card that offers the bet says it is a paper bet, before any tap.
    cardPage({ card, index: 0, total: 1, curve: [0.5, 0.5], pulse: 0, highlight: null, delta: null, root: true }),
  ]
  check('Every bet screen shows PAPER', pages.every((p) => p.texts.some((t) => /paper/i.test(t.content))))
  const ctl = read(join(ROOT, 'src/client/glasses/controller.ts'))
  check('Voice bets land on the confirm screen (never auto-placed)', /case 'confirm':[\s\S]{0,400}name: 'confirm'/.test(ctl) && (ctl.match(/api\.confirm\(/g) ?? []).length === 1)
  check(
    'Cash-out also takes an explicit tap on a screen that has been drawn',
    (ctl.match(/api\.cashoutConfirm\(/g) ?? []).length === 1 && /case 'cashout':[\s\S]{0,400}name: 'position'/.test(ctl) && (ctl.match(/this\.now\(\) < s\.armedAt/g) ?? []).length === 2,
  )
  const svc = read(join(ROOT, 'src/server/service.ts'))
  check('Server checks the tap for bets and cash-outs', (svc.match(/checkConfirm\(/g) ?? []).length >= 2)
}

// 7. No financial-advice wording in user-facing strings.
{
  const banned = /\b(you should (buy|bet|sell)|guaranteed|can'?t lose|sure thing|easy money|risk[- ]free|we recommend|recommended bet|best bet|lock of the day|buy now|act now|financial advice)\b/i
  const allowed = /(not (give |provide )?financial advice|no financial advice|does not give financial advice)/i
  const bad: string[] = []
  for (const p of [...CLIENT, ...SERVER]) {
    for (const m of read(p).matchAll(/(['"`])((?:(?!\1).){6,})\1/g)) {
      const s = m[2]!
      if (banned.test(s) && !allowed.test(s)) bad.push(`${rel(p)}: "${s.slice(0, 60)}"`)
    }
  }
  check('No financial-advice wording in UI copy', bad.length === 0, bad.join('; '))
}

// 8. Live mode: ≤1 update/s, only meaningful changes.
check('Live updates throttled to ≤ 1/s per market, ≥1 pt moves', MIN_INTERVAL_MS >= 1000 && MIN_MOVE >= 0.01)

// 9. Even Hub manifest.
{
  const app = JSON.parse(read(join(ROOT, 'app.json')))
  const problems: string[] = []
  if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(app.package_id)) problems.push('package_id')
  if (app.edition !== '202601') problems.push('edition')
  if (!(typeof app.name === 'string' && app.name.length <= 20)) problems.push('name')
  if (!/^\d+\.\d+\.\d+$/.test(app.version)) problems.push('version')
  if (!app.min_sdk_version) problems.push('min_sdk_version')
  if (!Array.isArray(app.permissions)) problems.push('permissions')
  const net = app.permissions.find((p: { name: string }) => p.name === 'network')
  if (!net?.whitelist?.length) problems.push('network whitelist')
  if (net?.whitelist?.some((u: string) => /polymarket|openai|deepgram|openrouter/.test(u))) problems.push('whitelist must contain only the OddsUp backend')
  if (!app.permissions.some((p: { name: string }) => p.name === 'g2-microphone')) problems.push('g2-microphone permission')
  if (!app.supported_languages?.every((l: string) => ['en', 'de', 'fr', 'es', 'it', 'zh', 'ja', 'ko'].includes(l))) problems.push('languages')
  check('app.json valid for evenhub pack (backend-only whitelist, mic permission)', problems.length === 0, problems.join(', '))
}

// 10. Glanceability: menu labels fit firmware limits.
{
  const pages = read(join(ROOT, 'src/client/glasses/pages.ts'))
  const names = [...pages.matchAll(/\{ id: \d+, name: '([^']+)' \}/g)].map((m) => m[1]!)
  check('Firmware contextual menu registered (Ask, Now, Live, Signals, Topics, Portfolio)', ['Ask', 'Now', 'Live', 'Signals', 'Topics', 'Portfolio'].every((n) => names.includes(n)))
  check('Menu labels ≤ 32 UTF-8 bytes', names.every((n) => new TextEncoder().encode(n).length <= 32 && getTextWidth(n) > 0))
}

const failed = results.filter((r) => !r.ok)
for (const r of results) console.log(`${r.ok ? '✔' : '✘'} ${r.rule}${r.detail ? `  — ${r.detail}` : ''}`)
console.log(`\n${results.length - failed.length}/${results.length} rule checks passed`)
process.exit(failed.length ? 1 : 0)
