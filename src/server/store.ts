import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { GameState, Market, WalletPosition } from '../shared/types'
import type { Clock } from './clock'
import { allMarkets, fetchLiveEvents, fetchTopEvents, isSubEvent, primaryMarket, searchEvents, type GammaEvent } from './polymarket/gamma'
import { fetchPriceHistory } from './polymarket/clob'
import { fetchPositions, normalizePositions, type DataPositionRow } from './polymarket/data'

// In-memory market state shared by the API, the ranking and the live hub.
// `FixtureStore` serves the captured real Polymarket data for deterministic
// demos; `PolymarketStore` keeps the same state fresh from the live APIs.

export interface TokenRef {
  marketId: string
  index: number
}

const CURVE_MIN_GAP_MS = 5_000
const CURVE_MAX = 600

type Series = Array<[number, number[]]>

export abstract class MarketStore {
  protected markets = new Map<string, Market>()
  protected liveIds: string[] = []
  protected signalIds: string[] = []
  protected byToken = new Map<string, TokenRef>()
  protected byGame = new Map<number, string[]>()
  /** Price series per market: [ms, price of every outcome]. */
  protected curves = new Map<string, Series>()

  constructor(protected clock: Clock) {}

  abstract init(): Promise<void>
  abstract search(query: string): Promise<Market[]>
  abstract positions(wallet: string): Promise<WalletPosition[]>
  protected abstract loadCurve(m: Market): Promise<Series>

  liveMarkets(): Market[] {
    return this.liveIds.map((id) => this.markets.get(id)!).filter((m) => m && m.live && !m.ended)
  }

  /** Includes games that just ended, so a card being watched can show "Final". */
  watchedGames(): Market[] {
    return this.liveIds.map((id) => this.markets.get(id)!).filter(Boolean)
  }

  signalCandidates(): Market[] {
    return this.signalIds.map((id) => this.markets.get(id)!).filter(Boolean)
  }

  get(id: string): Market | undefined {
    return this.markets.get(id)
  }

  all(): Market[] {
    return [...this.markets.values()]
  }

  tokenRef(tokenId: string): TokenRef | undefined {
    return this.byToken.get(tokenId)
  }

  marketsForGame(gameId: number): string[] {
    return this.byGame.get(gameId) ?? []
  }

  /** Markets of the same real-world game share a key (match 1X2, winner market…). */
  gameKey(marketId: string): string {
    for (const [gid, ids] of this.byGame) if (ids.includes(marketId)) return `g${gid}`
    return marketId
  }

  liveTokens(): string[] {
    return this.liveIds.flatMap((id) => this.markets.get(id)?.outcomes.map((o) => o.tokenId) ?? [])
  }

  protected index(m: Market, gameId?: number | null): void {
    this.markets.set(m.id, m)
    m.outcomes.forEach((o, index) => this.byToken.set(o.tokenId, { marketId: m.id, index }))
    if (gameId) {
      const list = this.byGame.get(gameId) ?? []
      if (!list.includes(m.id)) list.push(m.id)
      this.byGame.set(gameId, list)
    }
  }

  protected ingestEvents(live: GammaEvent[], top: GammaEvent[]): void {
    const liveIds: string[] = []
    for (const e of live) {
      if (isSubEvent(e)) continue
      const m = primaryMarket(e)
      if (!m) continue
      this.index(m, e.gameId)
      liveIds.push(m.id)
    }
    const signalIds: string[] = []
    for (const e of top) {
      if (isSubEvent(e) || e.live) continue
      for (const m of allMarkets(e)) {
        if (this.markets.has(m.id) && liveIds.includes(m.id)) continue
        this.index(m, null)
        signalIds.push(m.id)
      }
    }
    this.liveIds = liveIds
    this.signalIds = signalIds
  }

  /** Apply a live price for one outcome; keeps complementary outcome in sync for 2-way markets. */
  applyPrice(marketId: string, index: number, p: number, ts: number): Market | undefined {
    const m = this.markets.get(marketId)
    if (!m) return undefined
    const prices = m.outcomes.map((o) => o.price)
    prices[index] = p
    if (m.outcomes.length === 2) prices[1 - index] = Math.round((1 - p) * 1000) / 1000
    m.outcomes = m.outcomes.map((o, i) => ({ ...o, price: prices[i]! }))
    const vec = m.outcomes.map((o) => o.price)
    const series = this.curves.get(m.id)
    if (series) {
      const last = series[series.length - 1]
      if (!last || ts - last[0] >= CURVE_MIN_GAP_MS) series.push([ts, vec])
      else last[1] = vec
      if (series.length > CURVE_MAX) series.splice(0, series.length - CURVE_MAX)
    }
    return m
  }

  applyGame(marketId: string, game: GameState): Market | undefined {
    const m = this.markets.get(marketId)
    if (!m) return undefined
    m.game = game
    m.live = game.live && !game.ended
    m.ended = game.ended
    return m
  }

  async curve(marketId: string, focus: number): Promise<number[]> {
    const m = this.markets.get(marketId)
    if (!m) return []
    let series = this.curves.get(marketId)
    if (!series) {
      try {
        series = await this.loadCurve(m)
      } catch {
        series = []
      }
      this.curves.set(marketId, series)
    }
    const now = this.clock.now()
    const f = Math.max(0, Math.min(m.outcomes.length - 1, focus))
    const pts = series.filter(([t]) => t <= now).map(([, v]) => v[f]!).filter((v) => Number.isFinite(v))
    const current = m.outcomes[f]!.price
    if (!pts.length || Math.abs(pts[pts.length - 1]! - current) > 1e-9) pts.push(current)
    return pts
  }

  /**
   * Merge per-token histories into one series of price vectors. Two-way markets
   * often only have outcome 0's history; the other side is its complement.
   */
  protected mergeHistories(m: Market, byToken: Array<Array<[number, number]> | undefined>): Series {
    const n = m.outcomes.length
    if (n === 2 && byToken[0]?.length && !byToken[1]?.length) return byToken[0].map(([t, p]) => [t, [p, Math.round((1 - p) * 1000) / 1000]])
    if (n === 2 && byToken[1]?.length && !byToken[0]?.length) return byToken[1].map(([t, p]) => [t, [Math.round((1 - p) * 1000) / 1000, p]])
    const times = [...new Set(byToken.flatMap((h) => (h ?? []).map(([t]) => t)))].sort((a, b) => a - b)
    if (!times.length) return []
    const idx = byToken.map(() => 0)
    const cur = m.outcomes.map((o, i) => byToken[i]?.[0]?.[1] ?? o.price)
    const out: Series = []
    for (const t of times) {
      byToken.forEach((h, i) => {
        while (h && idx[i]! < h.length && h[idx[i]!]![0] <= t) cur[i] = h[idx[i]!++]![1]
      })
      out.push([t, [...cur]])
    }
    return out
  }

  /** Local fuzzy search over everything the store knows (live first). */
  searchLocal(query: string): Market[] {
    const terms = tokenize(query)
    if (!terms.length) return []
    const scored: Array<{ m: Market; s: number }> = []
    for (const m of this.markets.values()) {
      const hay = tokenize([m.eventTitle, m.question, m.group ?? '', ...m.outcomes.map((o) => o.label), ...m.teams.flatMap((t) => [t.name, t.alias, t.abbr])].join(' '))
      let s = 0
      for (const t of terms) if (hay.includes(t)) s += t.length >= 3 ? 2 : 1
      if (s === 0) continue
      if (m.live) s += 1.5
      // A query naming a team prefers that team's match over other markets about the team.
      const t = m.eventTitle.toLowerCase()
      if (m.teams.length === 2 && m.teams.every((x) => t.includes(x.name.toLowerCase()) || t.includes(x.alias.toLowerCase()))) s += 1
      s += Math.min(1, Math.log10(1 + m.volume24h) / 8)
      scored.push({ m, s })
    }
    return scored.sort((a, b) => b.s - a.s || (a.m.id < b.m.id ? -1 : 1)).map((x) => x.m)
  }
}

const STOP = new Set(['the', 'a', 'an', 'of', 'on', 'in', 'to', 'will', 'win', 'wins', 'vs', 'be', 'is', 'are', 'game', 'match', 'odds', 'what', 'chance', 'for', 'by', 'at'])
const SYN: Record<string, string> = { btc: 'bitcoin', eth: 'ethereum', sol: 'solana', fed: 'fed', okc: 'thunder', niners: '49ers' }

export function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9$ ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w))
    .map((w) => SYN[w] ?? w)
}

interface ReplayFile {
  t0: number
  durationMs: number
  tokens: string[]
  events: Array<Array<number | string | boolean>>
}

export class FixtureStore extends MarketStore {
  replay: ReplayFile | null = null
  private demoPositions: WalletPosition[] = []
  private live: GammaEvent[] = []
  private top: GammaEvent[] = []
  private history: Record<string, Array<[number, number]>> = {}

  constructor(
    clock: Clock,
    private dir: string,
    private scenario: 'live' | 'nolive' | 'final',
  ) {
    super(clock)
  }

  private read<T>(rel: string): T {
    return JSON.parse(readFileSync(join(this.dir, rel), 'utf8')) as T
  }

  async init(): Promise<void> {
    const final = this.scenario === 'final'
    this.live = this.scenario === 'nolive' ? [] : this.read<GammaEvent[]>(final ? 'final/live-events.json' : 'gamma/live-events.json')
    this.top = this.read<GammaEvent[]>('gamma/top-events.json')
    this.history = { ...this.read<Record<string, Array<[number, number]>>>('clob/price-history.json'), ...(final ? this.read<Record<string, Array<[number, number]>>>('final/price-history.json') : {}) }
    this.replay = this.scenario === 'nolive' ? null : this.read<ReplayFile>(final ? 'final/live-replay.json' : 'replay/live-replay.json')
    const pos = this.read<{ data: DataPositionRow[] }>(final ? 'final/positions-demo.json' : 'data-api/positions-demo.json')
    this.demoPositions = normalizePositions(pos.data)
    this.reset()
  }

  /** Re-ingest pristine fixture state (used by /v1/demo/reset for deterministic runs). */
  reset(): void {
    this.markets.clear()
    this.byToken.clear()
    this.byGame.clear()
    this.curves.clear()
    this.ingestEvents(structuredClone(this.live), structuredClone(this.top))
  }

  demoWallet(): string {
    return this.read<{ wallet: string }>(this.scenario === 'final' ? 'final/demo-persona.json' : 'demo-persona.json').wallet
  }

  async search(query: string): Promise<Market[]> {
    return this.searchLocal(query)
  }

  async positions(wallet: string): Promise<WalletPosition[]> {
    return wallet.toLowerCase() === this.demoWallet().toLowerCase() ? structuredClone(this.demoPositions) : []
  }

  protected async loadCurve(m: Market): Promise<Series> {
    return this.mergeHistories(
      m,
      m.outcomes.map((o) => this.history[o.tokenId]?.map(([t, p]) => [t * 1000, p] as [number, number])),
    )
  }
}

export class PolymarketStore extends MarketStore {
  private lastLive = 0
  private lastTop = 0
  private posCache = new Map<string, { at: number; v: WalletPosition[] }>()

  async init(): Promise<void> {
    await this.refresh(true)
  }

  async refresh(force = false): Promise<void> {
    const now = Date.now()
    const needLive = force || now - this.lastLive > 30_000
    const needTop = force || now - this.lastTop > 300_000
    if (!needLive && !needTop) return
    const [live, top] = await Promise.all([
      needLive ? fetchLiveEvents().catch(() => null) : Promise.resolve(null),
      needTop ? fetchTopEvents(50).catch(() => null) : Promise.resolve(null),
    ])
    const liveEvents =
      live?.filter((e) => e.period !== 'SUS' && (!e.startTime || now - Date.parse(e.startTime) < 12 * 3600_000)) ?? null
    if (liveEvents) this.lastLive = now
    if (top) this.lastTop = now
    // Preserve live-updated state for markets we already track.
    const keep = new Map(this.markets)
    this.ingestEvents(liveEvents ?? this.liveIds.map((id) => eventShell(keep.get(id)!)).filter(Boolean), top ?? [])
    if (!top) for (const id of this.signalIds) if (!this.markets.has(id) && keep.has(id)) this.markets.set(id, keep.get(id)!)
  }

  async search(query: string): Promise<Market[]> {
    const local = this.searchLocal(query)
    if (local.length) return local
    const events = await searchEvents(query, 5).catch(() => [] as GammaEvent[])
    const out: Market[] = []
    for (const e of events) {
      const m = primaryMarket(e)
      if (m) {
        this.index(m, e.gameId)
        out.push(m)
      }
    }
    return out
  }

  async positions(wallet: string): Promise<WalletPosition[]> {
    const hit = this.posCache.get(wallet)
    if (hit && Date.now() - hit.at < 60_000) return hit.v
    const v = await fetchPositions(wallet).catch(() => hit?.v ?? [])
    this.posCache.set(wallet, { at: Date.now(), v })
    return v
  }

  protected async loadCurve(m: Market): Promise<Series> {
    const now = Date.now()
    const start = m.game?.startTime ? Math.min(Date.parse(m.game.startTime) - 20 * 60_000, now - 3600_000) : now - 24 * 3600_000
    const tokens = m.outcomes.length === 2 ? [m.outcomes[0]!.tokenId] : m.outcomes.map((o) => o.tokenId)
    const hist = await Promise.all(
      tokens.map((t) =>
        fetchPriceHistory(t, { startTs: start / 1000, endTs: now / 1000, fidelity: m.live ? 1 : 15 })
          .then((pts) => pts.map((p) => [p.t, p.p] as [number, number]))
          .catch(() => undefined),
      ),
    )
    return this.mergeHistories(m, m.outcomes.length === 2 ? [hist[0], undefined] : hist)
  }
}

/** Rebuild a minimal Gamma event from a stored market (used when a refresh fails). */
function eventShell(m: Market | undefined): GammaEvent {
  if (!m) return { id: '', slug: '', title: '' }
  return {
    id: m.eventId,
    slug: m.eventSlug,
    title: m.eventTitle,
    sport: { sport: m.game?.league ?? null },
    live: m.live,
    ended: m.ended,
    score: m.game?.score ?? null,
    period: m.game?.period ?? null,
    elapsed: m.game?.elapsed ?? null,
    startTime: m.game?.startTime ?? null,
    teams: m.teams.map((t) => ({ name: t.name, abbreviation: t.abbr, alias: t.alias, ordering: t.ordering })),
    tags: m.topics.map((slug) => ({ slug })),
    markets: [
      {
        id: m.id,
        conditionId: m.conditionId,
        question: m.question,
        slug: m.slug,
        groupItemTitle: m.group,
        sportsMarketType: m.kind === 'moneyline' ? 'moneyline' : null,
        outcomes: JSON.stringify(m.outcomes.map((o) => o.label)),
        outcomePrices: JSON.stringify(m.outcomes.map((o) => String(o.price))),
        clobTokenIds: JSON.stringify(m.outcomes.map((o) => o.tokenId)),
        oneHourPriceChange: m.change1h,
        oneDayPriceChange: m.change1d,
        volume24hr: m.volume24h,
      },
    ],
  }
}
