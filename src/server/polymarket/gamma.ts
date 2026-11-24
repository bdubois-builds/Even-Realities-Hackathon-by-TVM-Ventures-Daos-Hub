import { iconFor, topicsFromTags } from '../../shared/topics'
import type { GameState, Market, Outcome, Team } from '../../shared/types'
import { getJson } from './http'

// Gamma API (https://gamma-api.polymarket.com) — events, markets, search,
// profiles. Read-only. Raw payloads are trimmed to these fields (fixtures use
// the same shape), then normalized into OddsUp `Market`s.

export const GAMMA = process.env.POLYMARKET_GAMMA_URL ?? 'https://gamma-api.polymarket.com'

export interface GammaMarket {
  id: string
  conditionId: string
  question: string
  slug: string
  groupItemTitle?: string | null
  sportsMarketType?: string | null
  outcomes: string
  outcomePrices: string
  clobTokenIds: string
  oneHourPriceChange?: number | null
  oneDayPriceChange?: number | null
  volume24hr?: number | null
  bestBid?: number | null
  bestAsk?: number | null
  lastTradePrice?: number | null
  closed?: boolean
  active?: boolean
  endDate?: string | null
}

export interface GammaTeam {
  name: string
  abbreviation: string
  alias?: string | null
  ordering?: 'home' | 'away' | string | null
}

export interface GammaEvent {
  id: string
  slug: string
  title: string
  gameId?: number | null
  sport?: { sport?: string | null } | null
  teams?: GammaTeam[] | null
  startTime?: string | null
  score?: string | null
  period?: string | null
  elapsed?: string | null
  live?: boolean | null
  ended?: boolean | null
  closed?: boolean | null
  volume24hr?: number | null
  tags?: Array<{ slug: string }> | null
  markets?: GammaMarket[] | null
}

const EVENT_KEYS: Array<keyof GammaEvent> = [
  'id',
  'slug',
  'title',
  'gameId',
  'sport',
  'teams',
  'startTime',
  'score',
  'period',
  'elapsed',
  'live',
  'ended',
  'closed',
  'volume24hr',
  'tags',
  'markets',
]
const MARKET_KEYS: Array<keyof GammaMarket> = [
  'id',
  'conditionId',
  'question',
  'slug',
  'groupItemTitle',
  'sportsMarketType',
  'outcomes',
  'outcomePrices',
  'clobTokenIds',
  'oneHourPriceChange',
  'oneDayPriceChange',
  'volume24hr',
  'bestBid',
  'bestAsk',
  'lastTradePrice',
  'closed',
  'active',
  'endDate',
]

/** Keep only the fields OddsUp reads (used by fixture capture and caching). */
export function trimEvent(raw: Record<string, unknown>, maxMarkets = 12): GammaEvent {
  const e: Record<string, unknown> = {}
  for (const k of EVENT_KEYS) if (raw[k] !== undefined) e[k] = raw[k]
  if (raw.sport && typeof raw.sport === 'object') e.sport = { sport: (raw.sport as { sport?: string }).sport ?? null }
  if (Array.isArray(raw.teams))
    e.teams = (raw.teams as GammaTeam[]).map((t) => ({ name: t.name, abbreviation: t.abbreviation, alias: t.alias ?? null, ordering: t.ordering ?? null }))
  if (Array.isArray(raw.tags)) e.tags = (raw.tags as Array<{ slug: string }>).map((t) => ({ slug: t.slug }))
  if (Array.isArray(raw.markets)) {
    const ms = (raw.markets as Array<Record<string, unknown>>)
      .filter((m) => !m.closed)
      .sort((a, b) => {
        const ml = Number(b.sportsMarketType === 'moneyline') - Number(a.sportsMarketType === 'moneyline')
        return ml || Number(b.volume24hr ?? 0) - Number(a.volume24hr ?? 0)
      })
      .slice(0, maxMarkets)
    e.markets = ms.map((m) => {
      const o: Record<string, unknown> = {}
      for (const k of MARKET_KEYS) if (m[k] !== undefined) o[k] = m[k]
      return o
    })
  }
  return e as unknown as GammaEvent
}

function parseList(s: string | null | undefined): string[] {
  if (!s) return []
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? v.map(String) : []
  } catch {
    return []
  }
}

export function gameFromEvent(e: GammaEvent): GameState | null {
  if (!e.sport?.sport && !e.gameId) return null
  return {
    slug: e.slug,
    league: e.sport?.sport ?? '',
    score: e.score ?? null,
    period: e.period ?? null,
    elapsed: e.elapsed ?? null,
    live: Boolean(e.live) && !e.ended,
    ended: Boolean(e.ended),
    startTime: e.startTime ?? null,
  }
}

/** "Paris Saint-Germain FC" → "PSG", "Arsenal FC" → "Arsenal", "AS Roma" → "Roma". */
export function shortTeamName(name: string, abbr?: string | null): string {
  const n = name
    .replace(/\s+(F\.?C\.?|A\.?F\.?C\.?|C\.?F\.?|S\.?C\.?|FK|SK|CFC|WFC)$/i, '')
    .replace(/^(FC|AFC|AC|AS|SS|SSC|BV|RB|VfL|VfB|SL|SC)\s+/, '')
    .trim()
  if (n.length > 12 && abbr) return abbr.toUpperCase()
  return n || name
}

function teamsFor(e: GammaEvent, outcomes: string[]): Team[] {
  const raw = e.teams ?? []
  const teams: Team[] = raw.map((t) => ({
    name: t.name,
    alias: t.alias || shortTeamName(t.name, t.abbreviation),
    abbr: t.abbreviation,
    ordering: t.ordering === 'home' ? 'home' : 'away',
  }))
  // Order teams like the outcomes (which follow the title order).
  const idx = (t: Team) => {
    const i = outcomes.findIndex((o) => {
      const ol = o.toLowerCase()
      return ol === t.alias.toLowerCase() || ol === t.name.toLowerCase() || t.name.toLowerCase().includes(ol)
    })
    return i < 0 ? 99 : i
  }
  return teams.sort((a, b) => idx(a) - idx(b))
}

export function normalizeMarket(e: GammaEvent, m: GammaMarket): Market | null {
  const labels = parseList(m.outcomes)
  const prices = parseList(m.outcomePrices).map(Number)
  const tokens = parseList(m.clobTokenIds)
  if (labels.length < 2 || prices.length !== labels.length || tokens.length !== labels.length) return null
  const outcomes: Outcome[] = labels.map((label, i) => ({ label, tokenId: tokens[i]!, price: prices[i]! }))
  const tags = (e.tags ?? []).map((t) => t.slug)
  const topics = topicsFromTags(tags, e.sport?.sport)
  const isYesNo = labels.length === 2 && labels[0]!.toLowerCase() === 'yes' && labels[1]!.toLowerCase() === 'no'
  const kind: Market['kind'] = m.sportsMarketType === 'moneyline' && !isYesNo ? 'moneyline' : isYesNo ? 'binary' : 'multi'
  const game = gameFromEvent(e)
  return {
    id: String(m.id),
    conditionId: m.conditionId,
    eventId: String(e.id),
    eventSlug: e.slug,
    slug: m.slug,
    question: m.question,
    eventTitle: e.title,
    group: m.groupItemTitle || null,
    outcomes,
    kind,
    volume24h: Number(m.volume24hr ?? 0),
    change1h: m.oneHourPriceChange ?? null,
    change1d: m.oneDayPriceChange ?? null,
    topics,
    icon: iconFor(topics),
    live: Boolean(game?.live),
    ended: Boolean(game?.ended),
    closed: Boolean(m.closed) || Boolean(e.closed),
    teams: kind === 'moneyline' ? teamsFor(e, labels) : [],
    game,
    endDate: m.endDate ?? null,
  }
}

function isYesNo(m: GammaMarket): boolean {
  const l = parseList(m.outcomes).map((x) => x.toLowerCase())
  return l.length === 2 && l[0] === 'yes' && l[1] === 'no'
}

/**
 * Soccer moneylines on Polymarket are separate Yes/No markets per result
 * ("Will PSG win?", "Draw?", "Will Arsenal win?"). Combine them into ONE
 * glanceable market whose outcomes are PSG · Draw · Arsenal (each backed by
 * its leg's Yes token). Also used for two-finalist "winner" pairs.
 */
export function combinedMoneyline(e: GammaEvent): Market | null {
  const legs = (e.markets ?? []).filter((m) => !m.closed && m.sportsMarketType === 'moneyline' && isYesNo(m) && m.groupItemTitle)
  if (legs.length < 2 || legs.length > 3) return null
  const title = e.title.toLowerCase()
  const isDraw = (m: GammaMarket) => /^draw\b/i.test(m.groupItemTitle ?? '')
  const pos = (m: GammaMarket) => {
    const i = title.indexOf((m.groupItemTitle ?? '').toLowerCase())
    return i < 0 ? 999 : i
  }
  const teamLegs = legs.filter((m) => !isDraw(m)).sort((a, b) => pos(a) - pos(b))
  const draw = legs.find(isDraw)
  if (teamLegs.length !== 2 || (legs.length === 3 && !draw)) return null
  const ordered = draw ? [teamLegs[0]!, draw, teamLegs[1]!] : teamLegs
  const rawTeams = e.teams ?? []
  const teamFor = (m: GammaMarket) => rawTeams.find((t) => (m.groupItemTitle ?? '').toLowerCase().includes(t.name.toLowerCase()) || t.name.toLowerCase().includes((m.groupItemTitle ?? '').toLowerCase()))
  const outcomes: Outcome[] = ordered.map((m) => {
    const prices = parseList(m.outcomePrices).map(Number)
    const tokens = parseList(m.clobTokenIds)
    const t = teamFor(m)
    const label = isDraw(m) ? 'Draw' : shortTeamName(t?.alias || m.groupItemTitle || '', t?.abbreviation)
    return { label, tokenId: tokens[0]!, price: prices[0]! }
  })
  const teams: Team[] = teamLegs.map((m, i) => {
    const t = teamFor(m)
    const name = t?.name ?? m.groupItemTitle ?? ''
    return { name, alias: outcomes[i === 0 ? 0 : outcomes.length - 1]!.label, abbr: t?.abbreviation ?? name.slice(0, 3).toLowerCase(), ordering: i === 0 ? 'home' : 'away' }
  })
  const tags = (e.tags ?? []).map((t) => t.slug)
  const topics = topicsFromTags(tags, e.sport?.sport)
  const game = gameFromEvent(e)
  return {
    id: `${e.id}-ml`,
    conditionId: ordered[0]!.conditionId,
    eventId: String(e.id),
    eventSlug: e.slug,
    slug: e.slug,
    question: e.title,
    eventTitle: e.title,
    group: null,
    outcomes,
    kind: 'moneyline',
    volume24h: legs.reduce((a, m) => a + Number(m.volume24hr ?? 0), 0),
    change1h: ordered[0]!.oneHourPriceChange ?? null,
    change1hByOutcome: ordered.map((m) => m.oneHourPriceChange ?? null),
    change1d: ordered[0]!.oneDayPriceChange ?? null,
    topics,
    icon: iconFor(topics),
    live: Boolean(game?.live),
    ended: Boolean(game?.ended),
    closed: Boolean(e.closed),
    teams,
    game,
    endDate: ordered[0]!.endDate ?? null,
    legs: ordered.map((m) => ({ marketId: String(m.id), conditionId: m.conditionId })),
  }
}

/** The one market that represents an event on a glance card. */
export function primaryMarket(e: GammaEvent): Market | null {
  const combined = combinedMoneyline(e)
  if (combined) return combined
  const ms = (e.markets ?? []).filter((m) => !m.closed)
  const moneyline = ms.find((m) => m.sportsMarketType === 'moneyline')
  if (moneyline) return normalizeMarket(e, moneyline)
  const best = [...ms].sort((a, b) => Number(b.volume24hr ?? 0) - Number(a.volume24hr ?? 0))[0]
  return best ? normalizeMarket(e, best) : null
}

export function allMarkets(e: GammaEvent): Market[] {
  return (e.markets ?? []).map((m) => normalizeMarket(e, m)).filter((m): m is Market => m != null)
}

/** Sub-events like "X vs Y - More Markets" duplicate the main game card. */
export function isSubEvent(e: GammaEvent): boolean {
  return /-(more-markets|halftime-result|exact-score|player-props|first-half.*|1st-half.*)$/.test(e.slug)
}

export async function fetchLiveEvents(): Promise<GammaEvent[]> {
  const out: GammaEvent[] = []
  let cursor: string | null = null
  for (let page = 0; page < 3; page++) {
    const q = new URLSearchParams({ live: 'true', closed: 'false', limit: '50' })
    if (cursor) q.set('after_cursor', cursor)
    const res = await getJson<{ events: Array<Record<string, unknown>>; next_cursor?: string | null }>(`${GAMMA}/events/keyset?${q}`)
    out.push(...res.events.map((e) => trimEvent(e)))
    cursor = res.next_cursor ?? null
    if (!cursor) break
  }
  return out.filter((e) => !isSubEvent(e))
}

export async function fetchTopEvents(limit = 50): Promise<GammaEvent[]> {
  const q = new URLSearchParams({ closed: 'false', order: 'volume24hr', ascending: 'false', limit: String(limit) })
  const res = await getJson<{ events: Array<Record<string, unknown>> }>(`${GAMMA}/events/keyset?${q}`)
  return res.events.map((e) => trimEvent(e)).filter((e) => !isSubEvent(e))
}

export async function searchEvents(query: string, limit = 5): Promise<GammaEvent[]> {
  const q = new URLSearchParams({ q: query, limit_per_type: String(limit), events_status: 'active' })
  const res = await getJson<{ events?: Array<Record<string, unknown>> }>(`${GAMMA}/public-search?${q}`)
  return (res.events ?? []).map((e) => trimEvent(e)).filter((e) => !isSubEvent(e))
}

export interface Resolution {
  /** Polymarket closed the market (UMA resolved). */
  closed: boolean
  /** Final outcome prices in Gamma's outcome order (Yes first for Yes/No markets): 1 / 0, or 0.5 / 0.5 when voided. */
  prices: number[]
}

/** conditionId → how that market resolved, for every market of the event (open or closed). */
export async function fetchResolution(eventId: string): Promise<Map<string, Resolution>> {
  const e = await getJson<{ markets?: Array<Record<string, unknown>> }>(`${GAMMA}/events/${encodeURIComponent(eventId)}`)
  const out = new Map<string, Resolution>()
  for (const m of e.markets ?? []) {
    const id = typeof m.conditionId === 'string' ? m.conditionId : null
    if (!id) continue
    let prices: number[] = []
    try {
      const raw = typeof m.outcomePrices === 'string' ? (JSON.parse(m.outcomePrices) as unknown) : m.outcomePrices
      if (Array.isArray(raw)) prices = raw.map((x) => Number(x)).filter((x) => Number.isFinite(x))
    } catch {
      /* unparsable prices: treated as not resolved */
    }
    out.set(id, { closed: m.closed === true && prices.length >= 2, prices })
  }
  return out
}

export interface ProfileHit {
  name: string | null
  pseudonym: string | null
  proxyWallet: string
}

/** Resolve a Polymarket username to its proxy wallet (exact, case-insensitive match only). */
export async function resolveHandle(handle: string): Promise<ProfileHit | null> {
  const name = handle.replace(/^@/, '').trim()
  if (!name) return null
  const q = new URLSearchParams({ q: name, search_profiles: 'true', limit_per_type: '10' })
  const res = await getJson<{ profiles?: ProfileHit[] | null }>(`${GAMMA}/public-search?${q}`)
  const hit = (res.profiles ?? []).find((p) => (p.name ?? '').toLowerCase() === name.toLowerCase())
  return hit ?? null
}
