import { deltaPts, prettyScore } from '../../shared/format'
import type { GameState, LiveUpdate, Market } from '../../shared/types'
import type { MarketStore } from '../store'

// The LiveHub turns raw WebSocket ticks (real or replayed) into glanceable
// updates for the glasses:
//   • at most ONE update per market per second (MIN_INTERVAL_MS), and
//   • only on MEANINGFUL change: ≥1 pt move, a new score/period, or a highlight.
// Time always comes from the caller (`now`), so replays are deterministic.

export const MIN_INTERVAL_MS = 1000
export const MIN_MOVE = 0.01
export const SWING_PTS = 0.08
export const SWING_WINDOW_MS = 90_000

export interface RawPriceTick {
  kind: 'price'
  tokenId: string
  p: number
}
export interface RawGameTick {
  kind: 'game'
  gameId: number
  score: string
  period: string
  elapsed: string
  live: boolean
  ended: boolean
}
export type RawTick = RawPriceTick | RawGameTick

interface MarketLiveState {
  lastEmitAt: number
  emittedPrices: number[] | null
  emittedGameKey: string
  pending: LiveUpdate | null
  window: Array<[number, number[]]>
  lastHighlightAt: number
}

type Listener = (u: LiveUpdate) => void

export class LiveHub {
  private state = new Map<string, MarketLiveState>()
  private listeners = new Set<Listener>()
  /** Every update ever emitted (bounded) — handy for tests and the phone feed. */
  readonly recent: LiveUpdate[] = []

  constructor(private store: MarketStore) {}

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private st(id: string): MarketLiveState {
    let s = this.state.get(id)
    if (!s) {
      s = { lastEmitAt: -Infinity, emittedPrices: null, emittedGameKey: '', pending: null, window: [], lastHighlightAt: -Infinity }
      this.state.set(id, s)
    }
    return s
  }

  reset(): void {
    this.state.clear()
    this.recent.length = 0
  }

  ingest(tick: RawTick, now: number): void {
    if (tick.kind === 'price') {
      const ref = this.store.tokenRef(tick.tokenId)
      if (!ref) return
      const m = this.store.applyPrice(ref.marketId, ref.index, tick.p, now)
      if (m) this.consider(m, now, null)
      return
    }
    for (const marketId of this.store.marketsForGame(tick.gameId)) {
      const before = this.store.get(marketId)
      if (!before) continue
      const prev = before.game ? { ...before.game } : null
      const game: GameState = {
        slug: before.game?.slug ?? before.eventSlug,
        league: before.game?.league ?? '',
        score: tick.score || before.game?.score || null,
        period: tick.period || null,
        elapsed: tick.elapsed || null,
        live: tick.live && !tick.ended,
        ended: tick.ended,
        startTime: before.game?.startTime ?? null,
      }
      const m = this.store.applyGame(marketId, game)
      if (m) this.consider(m, now, gameHighlight(m, prev, game))
    }
  }

  private consider(m: Market, now: number, highlight: string | null): void {
    const s = this.st(m.id)
    const prices = m.outcomes.map((o) => o.price)
    s.window.push([now, prices])
    while (s.window.length && now - s.window[0]![0] > SWING_WINDOW_MS) s.window.shift()
    let hl = highlight
    if (!hl && now - s.lastHighlightAt > SWING_WINDOW_MS) {
      const first = s.window[0]![1]
      // The outcome that gained the most within the window names the swing.
      let best = -1
      let gain = 0
      prices.forEach((p, i) => {
        const g = p - (first[i] ?? p)
        if (g > gain) {
          gain = g
          best = i
        }
      })
      if (best >= 0 && gain >= SWING_PTS) {
        hl = `Odds swing ${deltaPts(gain)} ${m.outcomes[best]!.label}`
        s.window = [[now, prices]]
      }
    }
    const gameKey = m.game ? [m.game.score, m.game.period, m.game.live, m.game.ended].join('|') : ''
    // The epsilon makes an exact 1-point move count (0.29 − 0.28 is 0.0099999… in floats).
    const moved = !s.emittedPrices || prices.some((p, i) => Math.abs(p - (s.emittedPrices![i] ?? p)) >= MIN_MOVE - 1e-9)
    const gameChanged = gameKey !== s.emittedGameKey
    if (!moved && !gameChanged && !hl) {
      // Keep the freshest clock in a pending update without forcing an emit. What goes out when the
      // throttle opens must be the current state, never a price that has since reverted.
      if (s.pending && m.game) s.pending.game = { ...m.game }
      if (s.pending?.prices) {
        // The price came back to what clients already have: there is no move left to report.
        delete s.pending.prices
        if (!s.pending.highlight && gameKey === s.emittedGameKey) s.pending = null
      }
      return
    }
    const update: LiveUpdate = { marketId: m.id, ts: now }
    if (moved || s.pending?.prices) update.prices = prices
    // Ride along with the freshest clock whenever an update goes out.
    if (m.game) update.game = { ...m.game }
    if (hl) {
      update.highlight = hl
      s.lastHighlightAt = now
    } else if (s.pending?.highlight) update.highlight = s.pending.highlight
    s.pending = update
    this.flushOne(m.id, s, now)
  }

  private flushOne(id: string, s: MarketLiveState, now: number): void {
    if (!s.pending || now - s.lastEmitAt < MIN_INTERVAL_MS) return
    const u = { ...s.pending, ts: now }
    s.pending = null
    s.lastEmitAt = now
    if (u.prices) s.emittedPrices = [...u.prices]
    if (u.game) s.emittedGameKey = [u.game.score, u.game.period, u.game.live, u.game.ended].join('|')
    this.emit(u)
    void id
  }

  /** Emit any throttled updates whose 1 s window has elapsed. Call periodically. */
  flush(now: number): void {
    for (const [id, s] of this.state) this.flushOne(id, s, now)
  }

  /** While true nothing is emitted (used to rebuild state silently when a replay rewinds). */
  muted = false

  private emit(u: LiveUpdate): void {
    if (this.muted) return
    this.recent.push(u)
    if (this.recent.length > 500) this.recent.shift()
    for (const fn of this.listeners) fn(u)
  }
}

function parseScore(score: string | null | undefined): [number, number] | null {
  if (!score) return null
  const m = score.match(/^(\d+)\s*-\s*(\d+)$/)
  return m ? [Number(m[1]), Number(m[2])] : null
}

/** Derive a brief, factual highlight from a game-state change. */
export function gameHighlight(m: Market, prev: GameState | null, next: GameState): string | null {
  const names = m.teams.length === 2 ? m.teams.map((t) => t.alias) : m.outcomes.map((o) => o.label)
  const a = parseScore(prev?.score)
  const b = parseScore(next.score)
  const pretty = prettyScore(next.score)
  if (next.ended && !prev?.ended) return `Final ${pretty}${prev?.period === 'PEN' && !/pen/i.test(pretty) ? ' · pens' : ''}`.trim()
  if (prev && prev.period !== next.period && next.period) {
    const p = next.period
    if (/^(HT|Half)/i.test(p)) return `Halftime ${pretty}`
    if (/^End /i.test(p)) return `${p} ${pretty}`
    if (p === 'PEN') return `Penalties ${pretty}`
    if (/^ET1?$/.test(p) && !/^ET/.test(prev.period ?? '')) return `Extra time ${pretty}`
    if (p === 'OT') return `Overtime ${pretty}`
  }
  if (!a || !b) return null
  const d0 = b[0] - a[0]
  const d1 = b[1] - a[1]
  if (d0 <= 0 && d1 <= 0) return null
  const scorer = d0 > d1 ? 0 : 1
  const pts = Math.max(d0, d1)
  const who = names[scorer] ?? ''
  const league = (m.game?.league || m.topics[0] || '').toLowerCase()
  if (league === 'nfl' || m.topics.includes('nfl')) {
    if (pts >= 6) return `Touchdown ${who} ${pretty}`
    if (pts === 3) return `Field goal ${who} ${pretty}`
    if (pts === 2) return `Safety ${who} ${pretty}`
  }
  if (m.topics.includes('soccer') || m.topics.includes('nhl')) return `Goal ${who} ${pretty}`
  const leadBefore = Math.sign(a[0] - a[1])
  const leadAfter = Math.sign(b[0] - b[1])
  if (leadAfter === 0 && leadBefore !== 0) return `Tied ${pretty}`
  if (leadAfter !== 0 && leadAfter !== leadBefore) return `${names[leadAfter > 0 ? 0 : 1]} lead ${pretty}`
  return null
}
