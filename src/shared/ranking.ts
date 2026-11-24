import type { Market, RankReason, Topic, WalletPosition } from './types'

// Deterministic launch ranking. Tiers are compared lexicographically, in the
// order the product spec defines:
//   1. wallet positions  2. open paper bets  3. 30-day tap/bet history
//   4. declared topics   then 24h volume, then market id (stable tie-break).
// The same inputs and `now` always yield the same order.

export interface HistoryItem {
  marketId: string
  eventId: string
  topics: Topic[]
  kind: 'tap' | 'bet' | 'view'
  ts: number
}

export interface OpenPaperRef {
  marketId: string
  eventId: string
  outcomeIndex: number
}

export interface UserSignals {
  walletPositions: WalletPosition[]
  openPaper: OpenPaperRef[]
  history: HistoryItem[]
  topics: Topic[]
}

export interface RankedMarket {
  market: Market
  key: RankKey
  reason: RankReason
  /** Outcome the user is most connected to, if any. */
  preferredOutcome: number | null
}

export interface RankKey {
  wallet: number
  paper: number
  history: number
  topic: number
  volume: number
}

export const HISTORY_WINDOW_MS = 30 * 24 * 3600 * 1000
// The spec ranks on what the wearer did (taps and bets). Swiping past a card is recorded but is not a signal of interest.
const KIND_WEIGHT: Record<HistoryItem['kind'], number> = { bet: 5, tap: 2, view: 0 }

function round3(v: number): number {
  return Math.round(v * 1000) / 1000
}

export function historyScore(m: Market, history: readonly HistoryItem[], now: number): number {
  let s = 0
  for (const h of history) {
    const age = now - h.ts
    if (age < 0 || age > HISTORY_WINDOW_MS) continue
    const decay = 1 - age / HISTORY_WINDOW_MS
    const w = KIND_WEIGHT[h.kind] * decay
    if (h.marketId === m.id) s += w
    else if (h.eventId === m.eventId) s += w * 0.6
    else if (h.topics.some((t) => m.topics.includes(t))) s += w * 0.15
  }
  return round3(s)
}

function walletFor(m: Market, positions: readonly WalletPosition[]): { value: number; outcome: number | null } {
  let value = 0
  let outcome: number | null = null
  let best = -1
  for (const p of positions) {
    const sameMarket = p.conditionId === m.conditionId || Boolean(m.legs?.some((l) => l.conditionId === p.conditionId))
    const sameEvent = p.eventId != null && p.eventId === m.eventId
    if (!sameMarket && !sameEvent) continue
    // Same market counts fully; a sibling market in the same event counts a little.
    value += sameMarket ? 1 + Math.max(0, p.currentValue) : 0.5
    if (sameMarket && p.currentValue > best) {
      best = p.currentValue
      const idx = m.outcomes.findIndex((o) => o.tokenId === p.tokenId || o.label.toLowerCase() === p.outcome.toLowerCase())
      outcome = idx >= 0 ? idx : null
    }
  }
  return { value: round3(value), outcome }
}

export function rankKey(m: Market, u: UserSignals, now: number): { key: RankKey; reason: RankReason; preferredOutcome: number | null } {
  const w = walletFor(m, u.walletPositions)
  const paperHits = u.openPaper.filter((p) => p.marketId === m.id || p.eventId === m.eventId)
  const paperExact = paperHits.find((p) => p.marketId === m.id)
  const history = historyScore(m, u.history, now)
  const topic = m.topics.filter((t) => u.topics.includes(t)).length
  const key: RankKey = {
    wallet: w.value,
    paper: paperHits.length ? paperHits.length + (paperExact ? 1 : 0) : 0,
    history,
    topic,
    volume: Math.round(m.volume24h),
  }
  let reason: RankReason
  if (key.wallet > 0) reason = { tier: 'wallet', label: 'In your Polymarket wallet' }
  else if (key.paper > 0) reason = { tier: 'paper', label: 'You have an open paper bet' }
  else if (key.history > 0) reason = { tier: 'history', label: 'From your recent taps & bets' }
  else if (key.topic > 0) reason = { tier: 'topic', label: 'Matches your topics' }
  else reason = { tier: 'popular', label: 'Most traded right now' }
  const preferredOutcome = w.outcome ?? (paperExact ? paperExact.outcomeIndex : null)
  return { key, reason, preferredOutcome }
}

export function compareKeys(a: RankKey, b: RankKey): number {
  return b.wallet - a.wallet || b.paper - a.paper || b.history - a.history || b.topic - a.topic || b.volume - a.volume
}

export function rankMarkets(markets: readonly Market[], u: UserSignals, now: number): RankedMarket[] {
  return markets
    .map((market) => ({ market, ...rankKey(market, u, now) }))
    .sort((a, b) => compareKeys(a.key, b.key) || (a.market.id < b.market.id ? -1 : a.market.id > b.market.id ? 1 : 0))
}

/** Signal strength for non-live cards: 1h move weighted by liquidity. */
export function signalStrength(m: Market): number {
  const move = Math.abs(m.change1h ?? 0)
  return round3(move * 100 * Math.log10(10 + m.volume24h))
}

export function isSignal(m: Market, minMove = 0.02, minVolume = 25_000): boolean {
  return !m.live && !m.closed && !m.ended && Math.abs(m.change1h ?? 0) >= minMove && m.volume24h >= minVolume
}

export function rankSignals(markets: readonly Market[], u: UserSignals, now: number): RankedMarket[] {
  return markets
    .filter((m) => isSignal(m))
    .map((market) => ({ market, ...rankKey(market, u, now) }))
    .sort((a, b) => {
      const k = b.key.wallet - a.key.wallet || b.key.paper - a.key.paper || b.key.history - a.key.history || b.key.topic - a.key.topic
      if (k) return k
      const s = signalStrength(b.market) - signalStrength(a.market)
      if (s) return s
      return a.market.id < b.market.id ? -1 : a.market.id > b.market.id ? 1 : 0
    })
}
