import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { buildCard, favoriteIndex, teamAt } from '../shared/cards'
import { checkBet, checkConfirm, checkStake, dayKey, DEFAULT_GUARDRAILS, paperFill } from '../shared/guardrails'
import { describeIntent } from '../shared/intents'
import { HISTORY_WINDOW_MS, rankMarkets, rankSignals, type HistoryItem, type UserSignals } from '../shared/ranking'
import { isTopic } from '../shared/topics'
import type { Card, GuardrailBlock, Intent, LaunchPayload, Market, PaperBet, PaperQuote, PortfolioSummary, Topic, UserSettings } from '../shared/types'
import type { Brain } from './brain'
import type { Clock } from './clock'
import type { Db } from './db'
import { resolveHandle } from './polymarket/gamma'
import type { MarketStore } from './store'

export const DEFAULT_SETTINGS: UserSettings = {
  topics: [],
  polymarketHandle: null,
  walletAddress: null,
  defaultStake: 10,
  guardrails: { ...DEFAULT_GUARDRAILS },
}

export type VoiceAction =
  | { action: 'confirm'; quote: PaperQuote; card: Card }
  | { action: 'blocked'; block: GuardrailBlock; card: Card | null }
  | { action: 'card'; card: Card }
  | { action: 'live' }
  | { action: 'portfolio' }
  | { action: 'next' }
  | { action: 'back' }
  | { action: 'share'; ok: boolean; target: string | null; message: string }
  | { action: 'none'; message: string }

export type Sharer = (userId: string, betId?: string | null) => Promise<{ ok: boolean; target: string | null; message: string }>

export interface VoiceResult {
  intent: Intent
  echo: string
  via: 'rules' | 'llm'
  result: VoiceAction
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

export class Service {
  private sharer: Sharer | null = null

  /** Wired by main.ts when the Telegram bot is configured. */
  setSharer(fn: Sharer | null): void {
    this.sharer = fn
  }

  async share(userId: string, betId?: string | null): Promise<{ ok: boolean; target: string | null; message: string }> {
    if (!this.sharer) return { ok: false, target: null, message: 'Telegram not set up' }
    return this.sharer(userId, betId)
  }

  constructor(
    private db: Db,
    readonly store: MarketStore,
    readonly clock: Clock,
    private brain: Brain,
    private opts: { demo: boolean; demoPersona?: { wallet: string; topics: Topic[]; defaultStake: number; handle: string } },
  ) {}

  // ---------------------------------------------------------------- sessions
  createSession(evenUid?: string | null): { token: string; userId: string } {
    const now = this.clock.now()
    let userId: string | undefined
    if (evenUid) {
      const row = this.db.prepare('SELECT id FROM users WHERE even_uid = ?').get(sha(`even:${evenUid}`)) as { id: string } | undefined
      userId = row?.id
    }
    if (!userId) {
      userId = randomUUID()
      this.db.prepare('INSERT INTO users (id, even_uid, created_at) VALUES (?, ?, ?)').run(userId, evenUid ? sha(`even:${evenUid}`) : null, now)
      if (this.opts.demo && this.opts.demoPersona) {
        const p = this.opts.demoPersona
        this.saveSettings(userId, { ...DEFAULT_SETTINGS, topics: p.topics, walletAddress: p.wallet, polymarketHandle: p.handle, defaultStake: p.defaultStake })
      }
    }
    const token = randomBytes(24).toString('base64url')
    this.db.prepare('INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)').run(sha(token), userId, now)
    return { token, userId }
  }

  /** Demo helper: the most recently created session's user (the simulator's glasses). */
  latestUserId(): string | null {
    const row = this.db.prepare('SELECT user_id FROM sessions ORDER BY created_at DESC, rowid DESC LIMIT 1').get() as { user_id: string } | undefined
    return row?.user_id ?? null
  }

  userFromToken(token: string | null | undefined): string | null {
    if (!token) return null
    const row = this.db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(sha(token)) as { user_id: string } | undefined
    return row?.user_id ?? null
  }

  // ---------------------------------------------------------------- settings
  getSettings(userId: string): UserSettings {
    const row = this.db.prepare('SELECT json FROM settings WHERE user_id = ?').get(userId) as { json: string } | undefined
    if (!row) return structuredClone(DEFAULT_SETTINGS)
    const s = JSON.parse(row.json) as UserSettings
    return { ...DEFAULT_SETTINGS, ...s, guardrails: { ...DEFAULT_GUARDRAILS, ...s.guardrails } }
  }

  private saveSettings(userId: string, s: UserSettings): void {
    this.db.prepare('INSERT INTO settings (user_id, json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json').run(userId, JSON.stringify(s))
  }

  async updateSettings(userId: string, patch: Partial<UserSettings>): Promise<{ settings: UserSettings; handleResolved: boolean | null }> {
    const cur = this.getSettings(userId)
    const next: UserSettings = { ...cur }
    if (Array.isArray(patch.topics)) next.topics = patch.topics.filter(isTopic)
    if (typeof patch.defaultStake === 'number') next.defaultStake = Math.max(1, Math.min(cur.guardrails.maxStakeUsd, Math.round(patch.defaultStake)))
    if (patch.guardrails) {
      const g = patch.guardrails
      // Users may tighten guardrails; they can never exceed the product maximums.
      next.guardrails = {
        ...cur.guardrails,
        dailyCapUsd: clampNum(g.dailyCapUsd, 1, DEFAULT_GUARDRAILS.dailyCapUsd, cur.guardrails.dailyCapUsd),
        maxStakeUsd: clampNum(g.maxStakeUsd, 1, DEFAULT_GUARDRAILS.maxStakeUsd, cur.guardrails.maxStakeUsd),
        cooldownSec: clampNum(g.cooldownSec, DEFAULT_GUARDRAILS.cooldownSec, 3600, cur.guardrails.cooldownSec),
      }
    }
    if (patch.walletAddress !== undefined) {
      const w = patch.walletAddress?.trim() ?? ''
      next.walletAddress = /^0x[0-9a-fA-F]{40}$/.test(w) ? w : null
    }
    let handleResolved: boolean | null = null
    if (patch.polymarketHandle !== undefined) {
      const h = patch.polymarketHandle?.replace(/^@/, '').trim() || null
      next.polymarketHandle = h
      if (h && !this.opts.demo && patch.walletAddress === undefined) {
        const hit = await resolveHandle(h).catch(() => null)
        handleResolved = Boolean(hit)
        if (hit) next.walletAddress = hit.proxyWallet
      }
    }
    this.saveSettings(userId, next)
    return { settings: next, handleResolved }
  }

  // ---------------------------------------------------------------- history
  recordEvent(userId: string, marketId: string, kind: 'tap' | 'bet' | 'view'): void {
    const m = this.store.get(marketId)
    if (!m) return
    this.db
      .prepare('INSERT INTO history (user_id, market_id, event_id, topics, kind, ts) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, m.id, m.eventId, m.topics.join(','), kind, this.clock.now())
  }

  async userSignals(userId: string): Promise<UserSignals> {
    const s = this.getSettings(userId)
    const now = this.clock.now()
    const rows = this.db
      .prepare('SELECT market_id, event_id, topics, kind, ts FROM history WHERE user_id = ? AND ts >= ? ORDER BY ts')
      .all(userId, now - HISTORY_WINDOW_MS) as Array<{ market_id: string; event_id: string; topics: string; kind: HistoryItem['kind']; ts: number }>
    const open = this.db.prepare("SELECT market_id, event_id, outcome_index FROM paper_bets WHERE user_id = ? AND status = 'open'").all(userId) as Array<{
      market_id: string
      event_id: string
      outcome_index: number
    }>
    return {
      walletPositions: s.walletAddress ? await this.store.positions(s.walletAddress) : [],
      openPaper: open.map((o) => ({ marketId: o.market_id, eventId: o.event_id, outcomeIndex: o.outcome_index })),
      history: rows.map((r) => ({ marketId: r.market_id, eventId: r.event_id, topics: r.topics.split(',').filter(isTopic), kind: r.kind, ts: r.ts })),
      topics: s.topics,
    }
  }

  // ---------------------------------------------------------------- cards
  async liveCards(userId: string): Promise<Card[]> {
    const u = await this.userSignals(userId)
    return rankMarkets(this.store.liveMarkets(), u, this.clock.now()).map((r) => buildCard(r, 'live'))
  }

  async signalCards(userId: string, limit = 8): Promise<Card[]> {
    const u = await this.userSignals(userId)
    return rankSignals(this.store.signalCandidates(), u, this.clock.now())
      .slice(0, limit)
      .map((r) => buildCard(r, 'signal'))
  }

  /** Launch: the single best live market, else the single top signal card. Followed by the rest for swiping. */
  async launch(userId: string): Promise<LaunchPayload> {
    const live = await this.liveCards(userId)
    if (live.length) return { mode: 'live', cards: live.slice(0, 8), generatedAt: this.clock.now() }
    const signals = await this.signalCards(userId)
    return { mode: 'signal', cards: signals, generatedAt: this.clock.now() }
  }

  async cardFor(m: Market, kind: Card['kind'], userId: string, focus?: number): Promise<Card> {
    const u = await this.userSignals(userId)
    const [ranked] = rankMarkets([m], u, this.clock.now())
    const card = buildCard(ranked!, kind)
    if (focus != null && m.outcomes[focus]) return { ...buildCard({ ...ranked!, preferredOutcome: focus }, kind) }
    return card
  }

  // ---------------------------------------------------------------- ask / resolve
  async ask(userId: string, query: string, contextMarketId?: string | null): Promise<Card | null> {
    const q = query.trim()
    const ctx = contextMarketId ? this.store.get(contextMarketId) : undefined
    if (ctx && /^(winning|score|leading.*|it|this|that|this game|the score)$/.test(q)) return this.cardFor(ctx, 'answer', userId)
    const hits = await this.store.search(q)
    const m = hits[0]
    if (!m) return null
    const focus = matchOutcome(m, q)
    return this.cardFor(m, 'answer', userId, focus ?? undefined)
  }

  /** Resolve a bet intent to a concrete market + outcome. */
  async resolveBet(intent: Extract<Intent, { type: 'bet' }>, contextMarketId?: string | null, contextFocus?: number | null): Promise<{ market: Market; outcomeIndex: number } | null> {
    const ctx = contextMarketId ? this.store.get(contextMarketId) : undefined
    if (intent.market) {
      const hits = await this.store.search(intent.market)
      const m = hits[0]
      if (!m) return null
      return { market: m, outcomeIndex: matchOutcome(m, intent.outcome ?? 'yes') ?? 0 }
    }
    if (!intent.outcome) return ctx ? { market: ctx, outcomeIndex: contextFocus ?? favoriteIndex(ctx) } : null
    if (ctx) {
      const idx = matchOutcome(ctx, intent.outcome)
      if (idx != null) return { market: ctx, outcomeIndex: idx }
    }
    // Team/outcome named that isn't on screen: prefer live games, then anything.
    for (const m of [...this.store.liveMarkets(), ...(await this.store.search(intent.outcome))]) {
      const idx = matchOutcome(m, intent.outcome)
      if (idx != null) return { market: m, outcomeIndex: idx }
    }
    const hits = await this.store.search(intent.outcome)
    if (hits[0] && hits[0].kind === 'binary') return { market: hits[0], outcomeIndex: 0 }
    return null
  }

  // ---------------------------------------------------------------- voice
  async voice(userId: string, text: string, ctx: { marketId?: string | null; focus?: number | null }): Promise<VoiceResult> {
    const card = ctx.marketId ? this.store.get(ctx.marketId) : undefined
    const { intent, via } = await this.brain.parse(text, card ? { card: { title: card.eventTitle, outcomes: card.outcomes.map((o) => o.label) } } : {})
    const echo = describeIntent(intent)
    const result = await this.actOn(userId, intent, ctx)
    return { intent, echo, via, result }
  }

  async actOn(userId: string, intent: Intent, ctx: { marketId?: string | null; focus?: number | null }): Promise<VoiceAction> {
    switch (intent.type) {
      case 'bet': {
        const target = await this.resolveBet(intent, ctx.marketId, ctx.focus)
        if (!target) return { action: 'none', message: 'Which market?' }
        const stake = intent.stake ?? this.getSettings(userId).defaultStake
        const card = await this.cardFor(target.market, 'answer', userId, target.outcomeIndex)
        const q = this.quote(userId, target.market.id, target.outcomeIndex, stake, 'voice')
        if ('block' in q) return { action: 'blocked', block: q.block, card }
        return { action: 'confirm', quote: q.quote, card }
      }
      case 'ask': {
        const card = await this.ask(userId, intent.query, ctx.marketId)
        return card ? { action: 'card', card } : { action: 'none', message: 'No market found' }
      }
      case 'live':
        return { action: 'live' }
      case 'portfolio':
        return { action: 'portfolio' }
      case 'next':
        return { action: 'next' }
      case 'back':
        return { action: 'back' }
      case 'share':
        return { action: 'share', ...(await this.share(userId)) }
      default:
        return { action: 'none', message: "Didn't catch that" }
    }
  }

  // ---------------------------------------------------------------- paper ledger
  private spentToday(userId: string, now: number): number {
    const r = this.db.prepare('SELECT COALESCE(SUM(stake), 0) AS s FROM paper_bets WHERE user_id = ? AND day_key = ?').get(userId, dayKey(now)) as { s: number }
    return r.s
  }

  private lastBetAt(userId: string): number | null {
    const r = this.db.prepare('SELECT MAX(placed_at) AS t FROM paper_bets WHERE user_id = ?').get(userId) as { t: number | null }
    return r.t ?? null
  }

  quote(userId: string, marketId: string, outcomeIndex: number, stake: number, source: 'tap' | 'voice'): { quote: PaperQuote } | { block: GuardrailBlock } {
    const m = this.store.get(marketId)
    const s = this.getSettings(userId)
    const now = this.clock.now()
    if (!m || !m.outcomes[outcomeIndex]) return { block: { ok: false, code: 'MARKET_CLOSED', message: 'Market unavailable' } }
    const stakeCheck = checkStake(stake, s.guardrails)
    if (!stakeCheck.ok) return { block: stakeCheck }
    const pre = checkBet({ stake, now, spentToday: this.spentToday(userId, now), lastBetAt: this.lastBetAt(userId), marketOpen: !m.closed && !m.ended, settings: s.guardrails })
    if (!pre.ok) return { block: pre }
    const price = m.outcomes[outcomeIndex]!.price
    const { shares, payout } = paperFill(stake, price)
    const id = randomUUID()
    const expiresAt = now + s.guardrails.quoteTtlSec * 1000
    this.db
      .prepare('INSERT INTO quotes (id, user_id, market_id, outcome_index, stake, price, created_at, expires_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, m.id, outcomeIndex, stake, price, now, expiresAt, source)
    return {
      quote: {
        quoteId: id,
        marketId: m.id,
        outcomeIndex,
        outcomeLabel: m.outcomes[outcomeIndex]!.label,
        title: m.kind === 'moneyline' ? m.eventTitle : (m.group ?? m.question),
        stake,
        price,
        shares,
        payout,
        expiresAt,
      },
    }
  }

  confirm(userId: string, quoteId: string, confirmation: unknown): { bet: PaperBet } | { block: GuardrailBlock } {
    const now = this.clock.now()
    const q = this.db.prepare('SELECT * FROM quotes WHERE id = ? AND user_id = ?').get(quoteId, userId) as
      | { id: string; market_id: string; outcome_index: number; stake: number; price: number; expires_at: number; source: 'tap' | 'voice'; used: number }
      | undefined
    if (!q || q.used) return { block: { ok: false, code: 'UNKNOWN_QUOTE', message: 'Quote not found' } }
    const m = this.store.get(q.market_id)
    const s = this.getSettings(userId)
    if (!m) return { block: { ok: false, code: 'MARKET_CLOSED', message: 'Market unavailable' } }
    const current = m.outcomes[q.outcome_index]!.price
    const c = checkConfirm({ now, expiresAt: q.expires_at, quotedPrice: q.price, currentPrice: current, confirmation, settings: s.guardrails })
    if (!c.ok) return { block: c }
    const b = checkBet({ stake: q.stake, now, spentToday: this.spentToday(userId, now), lastBetAt: this.lastBetAt(userId), marketOpen: !m.closed && !m.ended, settings: s.guardrails })
    if (!b.ok) return { block: b }
    const { shares } = paperFill(q.stake, q.price)
    const id = randomUUID()
    const label = m.outcomes[q.outcome_index]!.label
    const title = m.kind === 'moneyline' ? m.eventTitle : (m.group ? `${m.eventTitle}: ${m.group}` : m.question)
    this.db.prepare('UPDATE quotes SET used = 1 WHERE id = ?').run(q.id)
    this.db
      .prepare(
        'INSERT INTO paper_bets (id, user_id, market_id, condition_id, event_id, title, outcome_index, outcome_label, stake, price, shares, placed_at, day_key, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, userId, m.id, m.legs?.[q.outcome_index]?.conditionId ?? m.conditionId, m.eventId, title, q.outcome_index, label, q.stake, q.price, shares, now, dayKey(now), q.source)
    this.recordEvent(userId, m.id, 'bet')
    return { bet: this.betRow(this.db.prepare("SELECT * FROM paper_bets WHERE id = ?").get(id) as unknown as BetRow) }
  }

  private betRow(r: BetRow): PaperBet {
    const m = this.store.get(r.market_id)
    const price = m?.outcomes[r.outcome_index]?.price ?? r.price
    let status: PaperBet['status'] = r.status as PaperBet['status']
    if (status === 'open' && m && (m.ended || m.closed) && (price >= 0.99 || price <= 0.01)) status = price >= 0.99 ? 'won' : 'lost'
    const value = status === 'won' ? r.shares : status === 'lost' ? 0 : Math.round(r.shares * price * 100) / 100
    return {
      id: r.id,
      marketId: r.market_id,
      conditionId: r.condition_id,
      eventId: r.event_id,
      title: r.title,
      outcomeIndex: r.outcome_index,
      outcomeLabel: r.outcome_label,
      stake: r.stake,
      price: r.price,
      shares: r.shares,
      placedAt: r.placed_at,
      source: r.source as PaperBet['source'],
      status,
      value,
    }
  }

  async portfolio(userId: string): Promise<PortfolioSummary> {
    const s = this.getSettings(userId)
    const now = this.clock.now()
    const bets = (this.db.prepare('SELECT * FROM paper_bets WHERE user_id = ? ORDER BY placed_at DESC LIMIT 100').all(userId) as unknown as BetRow[]).map((r) => this.betRow(r))
    const open = bets.filter((b) => b.status === 'open')
    const settled = bets.filter((b) => b.status !== 'open')
    const positions = s.walletAddress ? await this.store.positions(s.walletAddress) : []
    return {
      paper: {
        openCount: open.length,
        openStake: round2(open.reduce((a, b) => a + b.stake, 0)),
        openValue: round2(open.reduce((a, b) => a + b.value, 0)),
        realizedPnl: round2(settled.reduce((a, b) => a + b.value - b.stake, 0)),
        todaySpent: this.spentToday(userId, now),
        dailyCap: s.guardrails.dailyCapUsd,
      },
      wallet: {
        address: s.walletAddress,
        handle: s.polymarketHandle,
        positions,
        totalValue: round2(positions.reduce((a, p) => a + p.currentValue, 0)),
        resolved: Boolean(s.walletAddress),
      },
      bets,
    }
  }
}

interface BetRow {
  id: string
  market_id: string
  condition_id: string
  event_id: string
  title: string
  outcome_index: number
  outcome_label: string
  stake: number
  price: number
  shares: number
  placed_at: number
  source: string
  status: string
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

function clampNum(v: unknown, lo: number, hi: number, dflt: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt
}

/** Match spoken words to an outcome index (team alias/name/abbr, yes/no, label). */
export function matchOutcome(m: Market, said: string): number | null {
  const s = said.toLowerCase().trim()
  if (!s) return null
  const words = s.split(/\s+/)
  let best: { i: number; score: number } | null = null
  m.outcomes.forEach((o, i) => {
    const team = teamAt(m, i)
    const names = [o.label, team?.alias, team?.name, team?.abbr, ...(o.label === 'Draw' ? ['tie', 'draw'] : [])].filter(Boolean).map((x) => x!.toLowerCase())
    let score = 0
    for (const n of names) {
      if (s === n) score = Math.max(score, 10)
      else if (n.split(/\s+/).some((p) => words.includes(p) && p.length > 2)) score = Math.max(score, 6)
      else if (words.includes(n)) score = Math.max(score, 5)
    }
    if (score > (best?.score ?? 0)) best = { i, score }
  })
  return (best as { i: number; score: number } | null)?.i ?? null
}
