import { cents, money } from '../../shared/format'
import { saleValue } from '../../shared/guardrails'
import { CHIP_BOX, CURVE_BOX, FACT_BOX, FACT_MAX_PX, FOOT_BOX, FULL_MAX_PX, HERO_BOX, PAD, SCREEN_H, SCREEN_W, TITLE_BOX, TITLE_MAX_PX } from '../../shared/layout'
import type { Gray4 } from '../../shared/render/canvas'
import { barsScene, blockedScene, burstScene, curveScene, heroScene, loadingScene, micScene, pnlScene, quoteScene, receiptScene, resultScene, stakeScene } from '../../shared/render/scenes'
import { fitFirst, fits, textWidth, wordFit } from '../../shared/title'
import { TOPIC_LABEL } from '../../shared/topics'
import type { Card, CashoutQuote, GuardrailBlock, PaperBet, PaperQuote, PortfolioSummary, Topic } from '../../shared/types'
import { TOPICS } from '../../shared/types'
import type { ImageFrame, Page } from './display'
import type { MenuItem, TextSpec } from './host'

// Every glasses screen = one thing + ~6–8 short words, built on a fixed grid:
//   title (bright) · chip · hero image | curve image · one fact · gesture footer (dim)

export const MENU_ITEMS: MenuItem[] = [
  { id: 1, name: 'Ask' },
  { id: 2, name: 'Now' },
  { id: 3, name: 'Live' },
  { id: 4, name: 'Signals' },
  { id: 5, name: 'Topics' },
  { id: 6, name: 'Portfolio' },
]
export const MENU_LIST = ['♪  Ask', '●  Now', '▶  Live', '▲  Signals', '★  Topics', '$  Portfolio']

// Gesture glyphs (all in the firmware font): ● tap · ●● double tap · ▲ ▼ swipe.
export const G = { tap: '●', double: '●●', up: '▲', down: '▼' }

const ID = { evt: 1, title: 2, chip: 3, fact: 4, foot: 5, hero: 6, curve: 7, center: 8, list: 9 } as const

const SPACE_W = textWidth(' ') || 5

/** Pad with spaces so `text` sits centred in `innerW` px (firmware text is left-aligned). */
export function centered(text: string, innerW: number): string {
  const w = textWidth(text)
  const n = Math.max(0, Math.floor((innerW - w) / 2 / SPACE_W))
  return ' '.repeat(n) + text
}

/** Left text + right text on one line, right-aligned by space padding. */
export function spread(left: string, right: string, innerW: number): string {
  const gap = innerW - textWidth(left) - textWidth(right)
  if (gap < SPACE_W * 2) return left
  return left + ' '.repeat(Math.floor(gap / SPACE_W)) + right
}

function evt(): TextSpec {
  return { id: ID.evt, name: 'evt', x: 0, y: 0, w: SCREEN_W, h: SCREEN_H, z: 1, content: ' ', capture: true }
}
function title(content: string): TextSpec {
  return { id: ID.title, name: 'title', ...box(TITLE_BOX), z: 10, content: fits(content, TITLE_MAX_PX) ? content : wordFit(content, TITLE_MAX_PX), color: 4, padding: PAD }
}
function chip(content: string, bright = false): TextSpec {
  const inner = CHIP_BOX.w - 2 * 3
  return {
    id: ID.chip,
    name: 'chip',
    ...box(CHIP_BOX),
    z: 11,
    content: centered(content, inner),
    color: bright ? 4 : 3,
    border: 1,
    borderColor: bright ? 10 : 6,
    radius: 8,
    padding: 2,
  }
}
function fact(content: string, color = 3): TextSpec {
  // Never truncate with an ellipsis; keep leading spaces (used for centring) when the line fits.
  return { id: ID.fact, name: 'fact', ...box(FACT_BOX), z: 12, content: fits(content, FACT_MAX_PX) ? content : wordFit(content.trim(), FACT_MAX_PX), color, padding: PAD }
}
function foot(content: string): TextSpec {
  return { id: ID.foot, name: 'foot', ...box(FOOT_BOX), z: 13, content, color: 1, padding: PAD }
}
function img(id: number, name: string, b: { x: number; y: number; w: number; h: number }, frame: Gray4, key: string, z: number): ImageFrame {
  return { id, name, x: b.x, y: b.y, w: b.w, h: b.h, z, frame, key }
}
function box(b: { x: number; y: number; w: number; h: number }) {
  return { x: b.x, y: b.y, w: b.w, h: b.h }
}
const CENTER_BOX = { x: (SCREEN_W - 288) / 2, y: HERO_BOX.y, w: 288, h: 144 }

export function pageDots(index: number, total: number): string {
  if (total <= 1) return ''
  if (total > 7) return `${index + 1}/${total}`
  return Array.from({ length: total }, (_, i) => (i === index ? '●' : '○')).join(' ')
}

export interface CardView {
  card: Card
  index: number
  total: number
  curve: number[]
  pulse: number
  /** Temporary highlight replacing the fact (e.g. "Bucks lead 101–98"). */
  highlight: string | null
  delta: number | null
  root: boolean
  /** Big moment (goal, final): replaces the curve for a few seconds. */
  burst?: { word: string; sub: string; phase: number } | null
  /** The live stream is down: the numbers on screen may be old, so the card does not claim LIVE. */
  offline?: boolean
}

/** Paper dollars the open position is up or down right now. */
export function positionPnl(c: Card): number | null {
  const pos = c.position
  if (!pos) return null
  const price = c.market.outcomes[pos.outcomeIndex]?.price
  return price == null ? null : Math.round((saleValue(pos.lots ?? [pos.shares], price) - pos.stake) * 100) / 100
}

/** "▲$10.77" / "▼$3.20": the firmware font has the triangles, and they read faster than a sign. */
export function signedMoney(v: number): string {
  if (Math.abs(v) < 0.005) return money(0, { cents: true })
  return `${v > 0 ? G.up : G.down}${money(Math.abs(v), { cents: true })}`
}

/** With an open paper bet, the one fact becomes "score · how you're doing". */
export function cardFact(c: Card): string {
  const pnl = positionPnl(c)
  if (pnl == null) return c.fact
  const mine = `You ${signedMoney(pnl)}`
  const both = c.fact ? `${c.fact} · ${mine}` : mine
  return fits(both, FACT_MAX_PX) ? both : mine
}

export function cardPage(v: CardView): Page {
  const c = v.card
  const m = c.market
  const p = m.outcomes[c.focus]?.price ?? 0
  const chipText = m.ended ? 'FINAL' : v.offline && m.live ? 'OFFLINE' : c.kind === 'live' && m.live ? '● LIVE' : c.kind === 'answer' ? 'ASK' : 'TREND'
  // The footer only names gestures that do something here. Holding a paper bet? Then the tap
  // closes it (after one confirm) instead of opening another. A finished market takes no bet.
  const open = !m.ended && !m.closed
  const hints = [
    open ? `${G.tap} ${c.position ? 'Cash out' : 'Paper bet'}` : '',
    v.total > 1 ? `${G.down} Next` : '',
    `${G.up} ${v.index === 0 ? 'Menu' : 'Prev'}`,
  ]
    .filter(Boolean)
    .join('   ')
  const split = m.kind === 'moneyline' ? m.outcomes.map((o) => o.price) : undefined
  const heroKey = `${m.icon}|${Math.round(p * 100)}|${c.heroLabel}|${v.delta != null ? Math.round(v.delta * 100) : ''}|${split?.map((x) => Math.round(x * 50)).join(',') ?? ''}`
  const curveKey = `${m.id}|${c.focus}|${v.curve.length}|${v.curve.slice(-3).join(',')}|${v.pulse}`
  const curve = v.burst
    ? img(ID.curve, 'curve', CURVE_BOX, burstScene(v.burst.word, v.burst.sub, v.burst.phase), `burst|${v.burst.word}|${v.burst.sub}|${v.burst.phase}`, 3)
    : img(ID.curve, 'curve', CURVE_BOX, curveScene({ points: v.curve, pulse: v.pulse }), curveKey, 3)
  return {
    layout: 'card',
    texts: [
      evt(),
      title(c.title),
      chip(chipText, Boolean(v.highlight)),
      fact(v.highlight ?? cardFact(c), v.highlight ? 4 : 3),
      foot(spread(hints, pageDots(v.index, v.total), FULL_MAX_PX)),
    ],
    images: [img(ID.hero, 'hero', HERO_BOX, heroScene({ p, label: c.heroLabel, icon: m.icon, delta: v.delta, split, focus: c.focus }), heroKey, 2), curve],
    menu: MENU_ITEMS,
  }
}

/** Split a highlight such as "Goal PSG 1–1" into the burst word and its line. */
export function burstFor(highlight: string): { word: string; sub: string } | null {
  const m = highlight.match(/^(Goal|Touchdown|Final)\b\s*(.*)$/)
  if (!m) return null
  return { word: m[1] === 'Touchdown' ? 'TD' : m[1]!, sub: m[2] || '' }
}

export const STAKES = [5, 10, 25, 50]

/** The amount row. A spoken amount that is not a preset ($20) takes its place in the row, selected. */
export function stakeSelector(stake: number): string {
  const row = STAKES.includes(stake) ? STAKES : [...STAKES, stake].sort((a, b) => a - b)
  return row.map((s) => (s === stake ? `[${money(s)}]` : money(s))).join('   ')
}

export function confirmTitle(q: PaperQuote, card: Card): string {
  const m = card.market
  if (m.kind === 'moneyline') {
    if (q.outcomeLabel === 'Draw') return fitFirst([`Draw after 90'`, 'Draw'], TITLE_MAX_PX)
    // Soccer 1X2 settles on regular time: say so, a win on penalties does not count.
    const soccer = (m.topics ?? []).includes('soccer') && m.outcomes.length === 3
    return fitFirst([soccer ? `${q.outcomeLabel} to win in 90'` : `${q.outcomeLabel} to win`, `${q.outcomeLabel} to win`, q.outcomeLabel], TITLE_MAX_PX)
  }
  return fitFirst([`${q.outcomeLabel} · ${card.title}`, card.title], TITLE_MAX_PX)
}

export function confirmPage(q: PaperQuote, card: Card, note: string | null): Page {
  return {
    layout: 'confirm',
    texts: [
      evt(),
      title(confirmTitle(q, card)),
      chip('PAPER', true),
      fact(note ?? stakeSelector(q.stake), note ? 4 : 3),
      // ▲ changes how much, ▼ changes who: every choice is one swipe away, no voice needed.
      foot(`${G.tap} Confirm   ${G.up} Amount   ${G.down} Side   ${G.double} Cancel`),
    ],
    images: [
      img(ID.hero, 'hero', HERO_BOX, stakeScene(q.stake, q.outcomeLabel), `stake|${q.stake}|${q.outcomeLabel}`, 2),
      img(ID.curve, 'curve', CURVE_BOX, quoteScene(q.price, q.payout), `quote|${q.price}|${q.payout}`, 3),
    ],
    menu: MENU_ITEMS,
  }
}

export type ShareState = 'off' | 'ready' | 'sending' | 'done' | 'failed'

export function receiptPage(b: PaperBet, pulse: number, share: ShareState = 'off', shareNote: string | null = null): Page {
  const detail =
    share === 'sending' ? 'Sharing to Telegram…' : share === 'done' || share === 'failed' ? (shareNote ?? '') : `${money(b.stake)} on ${b.outcomeLabel} at ${cents(b.price)}`
  return {
    layout: 'center',
    texts: [
      evt(),
      title('Paper bet placed'),
      chip('PAPER', true),
      fact(centered(detail, FACT_MAX_PX), share === 'done' ? 4 : 3),
      foot(share === 'ready' ? `${G.tap} Done   ${G.down} Share to Telegram` : `${G.tap} Done`),
    ],
    images: [img(ID.center, 'center', CENTER_BOX, receiptScene(pulse), `receipt|${pulse}`, 2)],
    menu: MENU_ITEMS,
  }
}

/** Cash-out confirm: what you get if you close the paper position now. One tap closes it. */
export function positionPage(q: CashoutQuote, note: string | null): Page {
  return {
    layout: 'confirm',
    texts: [
      evt(),
      title(fitFirst([`Cash out ${q.outcomeLabel}?`, 'Cash out?'], TITLE_MAX_PX)),
      chip('PAPER', true),
      fact(note ?? `${money(q.stake)} at ${cents(q.avgPrice)} → ${cents(q.price)} now`, note ? 4 : 3),
      foot(`${G.tap} Cash out   ${G.down} Bet more   ${G.double} Back`),
    ],
    images: [
      img(ID.hero, 'hero', HERO_BOX, pnlScene(q.pnl, 'Paper P/L'), `pos|${q.pnl.toFixed(2)}`, 2),
      img(ID.curve, 'curve', CURVE_BOX, quoteScene(q.price, q.value, 'YOU GET NOW'), `cash|${q.price}|${q.value}`, 3),
    ],
    menu: MENU_ITEMS,
  }
}

export interface ResultView {
  /** "Cashed out" · "Paper bet won" · "Paper bet lost" */
  head: string
  pnl: number
  detail: string
  pulse: number
  share: ShareState
  shareNote: string | null
}

/** The closing beat of a paper bet: the amount, big and centred. */
export function resultPage(v: ResultView): Page {
  const detail = v.share === 'sending' ? 'Sharing to Telegram…' : v.share === 'done' || v.share === 'failed' ? (v.shareNote ?? '') : v.detail
  return {
    layout: 'center',
    texts: [
      evt(),
      title(v.head),
      chip('PAPER', true),
      fact(centered(detail, FACT_MAX_PX), v.share === 'done' ? 4 : 3),
      foot(v.share === 'ready' ? `${G.tap} Done   ${G.down} Share to Telegram` : `${G.tap} Done`),
    ],
    images: [img(ID.center, 'center', CENTER_BOX, resultScene(v.pnl, v.pulse), `result|${v.pnl.toFixed(2)}|${v.pulse}`, 2)],
    menu: MENU_ITEMS,
  }
}

/** `ready`: the cool-down has passed and a tap goes straight back to the confirm screen for the same bet. */
export function blockedPage(b: GuardrailBlock, fraction: number, ready = false): Page {
  const kind = b.code === 'COOLDOWN' ? 'cooldown' : b.code === 'DAILY_CAP' ? 'cap' : 'other'
  const detail = ready
    ? 'Cool-down over'
    : b.code === 'COOLDOWN'
      ? 'Paper cool-down between bets'
      : b.code === 'DAILY_CAP'
        ? 'Daily paper cap · resets 00:00 UTC'
        : b.code === 'PRICE_MOVED'
          ? 'Odds moved · nothing was placed'
          : 'Nothing was placed'
  return {
    layout: 'center',
    texts: [evt(), title(b.message), chip('PAPER', true), fact(centered(detail, FACT_MAX_PX)), foot(ready ? `${G.tap} Paper bet   ${G.double} Back` : `${G.tap} OK`)],
    images: [img(ID.center, 'center', CENTER_BOX, blockedScene(kind, fraction), `blocked|${kind}|${Math.round(fraction * 20)}`, 2)],
    menu: MENU_ITEMS,
  }
}

const METER = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']

export function meter(levels: number[]): string {
  return levels.map((l) => METER[Math.max(0, Math.min(7, Math.round(l * 7)))]).join('')
}

export function listeningPage(opts: { secondsLeft: number; levels: number[]; hold: boolean; phase: 'listening' | 'thinking'; echo?: string | null }): Page {
  const thinking = opts.phase === 'thinking'
  return {
    layout: 'center',
    texts: [
      evt(),
      title(thinking ? 'Thinking…' : 'Listening…'),
      chip(thinking ? '…' : `${opts.secondsLeft}s`, !thinking),
      fact(centered(thinking ? (opts.echo ?? '') : meter(opts.levels), FACT_MAX_PX), 4),
      foot(thinking ? ' ' : opts.hold ? 'Release to send' : `${G.tap} Send   ${G.double} Cancel`),
    ],
    images: [img(ID.center, 'center', CENTER_BOX, micScene(thinking ? 0.2 : Math.max(...opts.levels, 0.2)), thinking ? 'mic|t' : 'mic|l', 2)],
    menu: MENU_ITEMS,
  }
}

export function messagePage(head: string, detail: string): Page {
  return {
    layout: 'center',
    texts: [evt(), title(head), chip('ODDSUP'), fact(centered(detail, FACT_MAX_PX)), foot(`${G.tap} OK   ${G.double} Back`)],
    images: [img(ID.center, 'center', CENTER_BOX, blockedScene('other', 1), 'msg', 2)],
    menu: MENU_ITEMS,
  }
}

export function portfolioPage(p: PortfolioSummary): Page {
  const pnl = p.paper.openValue - p.paper.openStake + p.paper.realizedPnl
  const open = p.bets.filter((b) => b.status === 'open').slice(0, 8)
  const bars = open.map((b) => b.value - b.stake)
  const detail = p.paper.openCount ? `${p.paper.openCount} open · ${money(p.paper.openStake)} staked` : 'No paper bets yet'
  return {
    layout: 'card',
    texts: [evt(), title('Portfolio'), chip('PAPER', true), fact(detail), foot(`${G.up} Menu   ${G.double} Back   Phone: full ledger`)],
    images: [
      img(ID.hero, 'hero', HERO_BOX, pnlScene(pnl, 'Paper P/L'), `pnl|${pnl.toFixed(2)}`, 2),
      img(ID.curve, 'curve', CURVE_BOX, barsScene(bars.length ? bars : [0]), `bars|${bars.map((b) => b.toFixed(2)).join(',')}`, 3),
    ],
    menu: MENU_ITEMS,
  }
}

export function menuPage(): Page {
  return {
    layout: 'menu',
    texts: [{ id: ID.title, name: 'title', ...box(TITLE_BOX), w: SCREEN_W, z: 10, content: `OddsUp   ${G.double} Back`, color: 4, padding: PAD }],
    images: [],
    list: { id: ID.list, name: 'menu', x: 0, y: 40, w: SCREEN_W, h: 248, z: 11, items: MENU_LIST },
    menu: MENU_ITEMS,
  }
}

export function topicsPage(selected: readonly Topic[]): Page {
  return {
    layout: 'topics',
    texts: [{ id: ID.title, name: 'title', ...box(TITLE_BOX), w: SCREEN_W, z: 10, content: `Topics   ${G.tap} Toggle   ${G.double} Back`, color: 4, padding: PAD }],
    images: [],
    list: {
      id: ID.list,
      name: 'topics',
      x: 0,
      y: 40,
      w: SCREEN_W,
      h: 248,
      z: 11,
      items: TOPICS.map((t) => `${selected.includes(t) ? '●' : '○'}  ${TOPIC_LABEL[t]}`),
    },
    menu: MENU_ITEMS,
  }
}

export function loadingPage(text = 'Finding your market…'): Page {
  return {
    layout: 'center',
    texts: [evt(), title('OddsUp'), chip('PAPER'), fact(centered(text, FACT_MAX_PX)), foot(' ')],
    images: [img(ID.center, 'center', CENTER_BOX, loadingScene(), 'loading', 2)],
    menu: MENU_ITEMS,
  }
}
