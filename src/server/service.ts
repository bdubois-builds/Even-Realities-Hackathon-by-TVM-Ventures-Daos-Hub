import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { buildCard, favoriteIndex, teamAt } from '../shared/cards'
import { checkBet, checkConfirm, checkStake, dayKey, DEFAULT_GUARDRAILS, paperFill } from '../shared/guardrails'
import { describeIntent } from '../shared/intents'
import { HISTORY_WINDOW_MS, rankMarkets, rankSignals, type HistoryItem, type UserSignals } from '../shared/ranking'
import { isTopic } from '../shared/topics'
import type {
  Card,
  CardPosition,
  CashoutQuote,
  CashoutResult,
  GuardrailBlock,
  Intent,
  LaunchPayload,
  Market,
  PaperBet,
  PaperQuote,
  PortfolioSummary,
  Topic,
  UserEvent,
  UserSettings,
} from '../shared/types'
import type { Brain } from './brain'
import type { Clock } from './clock'
import type { Db } from './db'
import { fetchResolution, resolveHandle, type Resolution } from './polymarket/gamma'
import { marketWords, tokenize, type MarketStore } from './store'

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
  | { action: 'cashout'; quote: CashoutQuote; card: Card }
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
  private userListeners = new Set<(userId: string, e: UserEvent) => void>()

  /** Per-user events (a paper bet settled): the live stream and the Telegram bot listen. */
  onUserEvent(fn: (userId: string, e: UserEvent) => void): () => void {
    this.userListeners.add(fn)
    return () => this.userListeners.delete(fn)
  }

  /** Push an event to one user's listeners (e.g. a friend backed a side in their watch party). */
  notifyUser(userId: string, e: UserEvent): void {
    for (const fn of this.userListeners) fn(userId, e)
  }

  /** Wired by main.ts when the Telegram bot is configured. */
  setSharer(fn: Sharer | null): void {
    this.sharer = fn
  }

  async share(userId: string, betId?: string | null): Promise<{ ok: boolean; target: string | null; message: string }> {
    if (!this.sharer) return { ok: false, target: null, message: 'Telegram not set up' }
    // Telegram refusing the post (bot removed from the group, rate limit) is an answer for the glasses, not a crash.
    return this.sharer(userId, betId).catch(() => ({ ok: false, target: null, message: 'Telegram did not accept it' }))
  }

  constructor(
    private db: Db,
    readonly store: MarketStore,
    readonly clock: Clock,
    private brain: Brain,
    private opts: {
      demo: boolean
      demoPersona?: { wallet: string; topics: Topic[]; defaultStake: number; handle: string }
      /** How an event resolved on Polymarket (injected in tests). */
      resolve?: (eventId: string) => Promise<Map<string, Resolution>>
    },
  ) {}

  /** A market takes bets only while it is open AND its price is current (not a copy Gamma stopped listing). */
  private isOpen(m: Market): boolean {
    return !m.closed && !m.ended && this.store.isFresh(m.id)
  }

  // ---------------------------------------------------------------- sessions
  /**
   * A new opaque device session. The Even account uid the WebView can read is a guessable number
   * that the client could simply claim, so it is never used to find an existing account: a session
   * token is the only credential.
   */
  createSession(): { token: string; userId: string } {
    const now = this.clock.now()
    const userId = randomUUID()
    this.db.prepare('INSERT INTO users (id, even_uid, created_at) VALUES (?, NULL, ?)').run(userId, now)
    if (this.opts.demo && this.opts.demoPersona) {
      const p = this.opts.demoPersona
      this.saveSettings(userId, { ...DEFAULT_SETTINGS, topics: p.topics, walletAddress: p.wallet, polymarketHandle: p.handle, defaultStake: p.defaultStake })
    }
    const token = randomBytes(24).toString('base64url')
    this.db.prepare('INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)').run(sha(token), userId, now)
    return { token, userId }
  }

  /** Demo helper: the most recently created session's user (the simulator's glasses). */
  latestUserId(): string | null {
    const row = this.db.prepare('SELECT user_id FROM sessions ORDER BY rowid DESC LIMIT 1').get() as { user_id: string } | undefined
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
    return rankMarkets(this.store.liveMarkets(), u, this.clock.now()).map((r) => this.withPosition(userId, r, 'live'))
  }

  async signalCards(userId: string, limit = 8): Promise<Card[]> {
    const u = await this.userSignals(userId)
    return rankSignals(this.store.signalCandidates(), u, this.clock.now())
      .slice(0, limit)
      .map((r) => this.withPosition(userId, r, 'signal'))
  }

  /** The user's open paper position on a market: bets on one outcome, added up (largest stake wins). */
  positionFor(userId: string, m: Market): CardPosition | null {
    const rows = this.db
      .prepare("SELECT outcome_index, outcome_label, stake, price, shares FROM paper_bets WHERE user_id = ? AND market_id = ? AND status = 'open' ORDER BY placed_at")
      .all(userId, m.id) as Array<{ outcome_index: number; outcome_label: string; stake: number; price: number; shares: number }>
    if (!rows.length || !this.isOpen(m)) return null
    const by = new Map<number, CardPosition>()
    for (const r of rows) {
      const p = by.get(r.outcome_index) ?? { outcomeIndex: r.outcome_index, outcomeLabel: r.outcome_label, stake: 0, shares: 0, avgPrice: 0, bets: 0 }
      p.stake = round2(p.stake + r.stake)
      p.shares = round2(p.shares + r.shares)
      p.bets++
      by.set(r.outcome_index, p)
    }
    const best = [...by.values()].sort((a, b) => b.stake - a.stake || a.outcomeIndex - b.outcomeIndex)[0]!
    best.avgPrice = best.shares > 0 ? Math.round((best.stake / best.shares) * 1000) / 1000 : 0
    return best
  }

  /** Build a card; when the user holds a paper position, show that side and attach the position. */
  private withPosition(userId: string, r: Parameters<typeof buildCard>[0], kind: Card['kind'], focus?: number): Card {
    const position = this.positionFor(userId, r.market)
    const preferred = focus != null && r.market.outcomes[focus] ? focus : (position?.outcomeIndex ?? r.preferredOutcome)
    return { ...buildCard({ ...r, preferredOutcome: preferred }, kind), position }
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
    return this.withPosition(userId, ranked!, kind, focus)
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
      const idx = intent.outcome ? matchOutcome(m, intent.outcome) : null
      if (idx != null) return { market: m, outcomeIndex: idx }
      // No side named. "Yes" is the plain reading of a yes/no market; a game has no default side.
      return m.kind === 'binary' ? { market: m, outcomeIndex: matchOutcome(m, 'yes') ?? 0 } : null
    }
    if (!intent.outcome) return ctx ? { market: ctx, outcomeIndex: contextFocus ?? favoriteIndex(ctx) } : null
    if (ctx) {
      const idx = matchOutcome(ctx, intent.outcome)
      if (idx != null) return { market: ctx, outcomeIndex: idx }
    }
    // "yes", "no", "the draw" name a side, not a market: off-screen they could mean anything, so ask instead of guessing.
    if (GENERIC_SIDE.test(intent.outcome)) return null
    // Team/outcome named that isn't on screen: prefer live games, then anything.
    // A bet is only prefilled when every word said belongs to that market. "Juventus Manchester" must not
    // become a bet on Manchester United's season because one word matched: the caller opens a card instead.
    const said = tokenize(intent.outcome)
    const fits = (m: Market) => {
      const words = marketWords(m)
      return said.every((w) => words.includes(w))
    }
    for (const m of [...this.store.liveMarkets(), ...(await this.store.search(intent.outcome))]) {
      const idx = matchOutcome(m, intent.outcome)
      if (idx != null && fits(m)) return { market: m, outcomeIndex: idx }
    }
    const hits = await this.store.search(intent.outcome)
    if (hits[0] && hits[0].kind === 'binary' && fits(hits[0])) return { market: hits[0], outcomeIndex: 0 }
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
        if (!target) {
          // A game named without a side ("help me place a bet on Juventus Manchester"): open that game.
          // Picking the side stays with the wearer; voice never chooses one for them.
          const named = [intent.market, intent.outcome].filter(Boolean).join(' ').trim()
          const game = named && !GENERIC_SIDE.test(named) ? await this.ask(userId, named, null) : null
          return game ? { action: 'card', card: game } : { action: 'none', message: 'Which market?' }
        }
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
      case 'cashout': {
        // The card on screen first, else the most recent open paper bet. Still needs one tap.
        const ctxMarket = ctx.marketId ? this.store.get(ctx.marketId) : undefined
        const last = this.db.prepare("SELECT market_id FROM paper_bets WHERE user_id = ? AND status = 'open' ORDER BY placed_at DESC LIMIT 1").get(userId) as { market_id: string } | undefined
        const m = ctxMarket && this.positionFor(userId, ctxMarket) ? ctxMarket : last ? this.store.get(last.market_id) : undefined
        if (!m) return { action: 'none', message: 'No open paper bet' }
        const q = this.cashoutQuote(userId, m.id)
        if ('block' in q) return { action: 'none', message: q.block.message }
        return { action: 'cashout', quote: q.quote, card: await this.cardFor(m, 'answer', userId, q.quote.outcomeIndex) }
      }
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
    const pre = checkBet({ stake, now, spentToday: this.spentToday(userId, now), lastBetAt: this.lastBetAt(userId), marketOpen: this.isOpen(m), settings: s.guardrails })
    if (!pre.ok) return { block: pre }
    const price = m.outcomes[outcomeIndex]!.price
    // Priced at ≤1¢ or ≥99¢ the outcome is decided in all but name: no new bet (a $10 stake would "buy" 2,000 shares).
    if (price <= 0.01 || price >= 0.99) return { block: { ok: false, code: 'MARKET_CLOSED', message: 'Already decided' } }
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
        title: m.kind === 'moneyline' ? m.eventTitle : m.group ? `${m.eventTitle}: ${m.group}` : m.question,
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
    const b = checkBet({ stake: q.stake, now, spentToday: this.spentToday(userId, now), lastBetAt: this.lastBetAt(userId), marketOpen: this.isOpen(m), settings: s.guardrails })
    if (!b.ok) return { block: b }
    const { shares } = paperFill(q.stake, q.price)
    const id = randomUUID()
    const label = m.outcomes[q.outcome_index]!.label
    const title = m.kind === 'moneyline' ? m.eventTitle : (m.group ? `${m.eventTitle}: ${m.group}` : m.question)
    this.db.prepare('UPDATE quotes SET used = 1 WHERE id = ?').run(q.id)
    this.db
      .prepare(
        'INSERT INTO paper_bets (id, user_id, market_id, condition_id, event_id, title, outcome_index, outcome_label, stake, price, shares, placed_at, day_key, source, yes_leg) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, userId, m.id, m.legs?.[q.outcome_index]?.conditionId ?? m.conditionId, m.eventId, title, q.outcome_index, label, q.stake, q.price, shares, now, dayKey(now), q.source, m.legs?.[q.outcome_index] ? 1 : 0)
    this.recordEvent(userId, m.id, 'bet')
    return { bet: this.betRow(this.db.prepare("SELECT * FROM paper_bets WHERE id = ?").get(id) as unknown as BetRow) }
  }

  // ---------------------------------------------------------------- cash out (close a paper position early)
  cashoutQuote(userId: string, marketId: string, outcomeIndex?: number | null): { quote: CashoutQuote } | { block: GuardrailBlock } {
    const m = this.store.get(marketId)
    if (!m) return { block: { ok: false, code: 'MARKET_CLOSED', message: 'Market unavailable' } }
    if (!this.isOpen(m)) return { block: { ok: false, code: 'MARKET_CLOSED', message: 'Market closed' } }
    const idx = outcomeIndex ?? this.positionFor(userId, m)?.outcomeIndex
    const rows =
      idx == null
        ? []
        : (this.db
            .prepare("SELECT id, stake, shares, outcome_label FROM paper_bets WHERE user_id = ? AND market_id = ? AND outcome_index = ? AND status = 'open' ORDER BY placed_at")
            .all(userId, m.id, idx) as Array<{ id: string; stake: number; shares: number; outcome_label: string }>)
    if (idx == null || !rows.length) return { block: { ok: false, code: 'NO_POSITION', message: 'No open paper bet' } }
    const now = this.clock.now()
    const s = this.getSettings(userId)
    const price = m.outcomes[idx]!.price
    const stake = round2(rows.reduce((a, r) => a + r.stake, 0))
    const shares = round2(rows.reduce((a, r) => a + r.shares, 0))
    const value = round2(rows.reduce((a, r) => a + sellValue(r.shares, price), 0))
    const id = randomUUID()
    const expiresAt = now + s.guardrails.quoteTtlSec * 1000
    this.db
      .prepare("INSERT INTO quotes (id, user_id, market_id, outcome_index, stake, price, created_at, expires_at, source, kind, bet_ids) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'tap', 'sell', ?)")
      .run(id, userId, m.id, idx, stake, price, now, expiresAt, JSON.stringify(rows.map((r) => r.id)))
    return {
      quote: {
        quoteId: id,
        marketId: m.id,
        outcomeIndex: idx,
        outcomeLabel: rows[0]!.outcome_label,
        title: m.kind === 'moneyline' ? m.eventTitle : (m.group ?? m.question),
        stake,
        shares,
        avgPrice: shares > 0 ? Math.round((stake / shares) * 1000) / 1000 : 0,
        price,
        value,
        pnl: round2(value - stake),
        expiresAt,
      },
    }
  }

  /** Like placing a bet, closing one takes an explicit tap on a fresh quote. */
  cashoutConfirm(userId: string, quoteId: string, confirmation: unknown): { sale: CashoutResult } | { block: GuardrailBlock } {
    const now = this.clock.now()
    const q = this.db.prepare("SELECT * FROM quotes WHERE id = ? AND user_id = ? AND kind = 'sell'").get(quoteId, userId) as
      | { id: string; market_id: string; outcome_index: number; price: number; expires_at: number; used: number; bet_ids: string | null }
      | undefined
    if (!q || q.used) return { block: { ok: false, code: 'UNKNOWN_QUOTE', message: 'Quote not found' } }
    const m = this.store.get(q.market_id)
    if (!m || !this.isOpen(m)) return { block: { ok: false, code: 'MARKET_CLOSED', message: 'Market closed' } }
    const s = this.getSettings(userId)
    const price = m.outcomes[q.outcome_index]!.price
    const c = checkConfirm({ now, expiresAt: q.expires_at, quotedPrice: q.price, currentPrice: price, confirmation, settings: s.guardrails })
    if (!c.ok) return { block: c }
    const ids = JSON.parse(q.bet_ids ?? '[]') as string[]
    const open = ids
      .map((id) => this.db.prepare("SELECT * FROM paper_bets WHERE id = ? AND user_id = ? AND status = 'open'").get(id, userId) as unknown as BetRow | undefined)
      .filter((r): r is BetRow => Boolean(r))
    if (!open.length) return { block: { ok: false, code: 'NO_POSITION', message: 'No open paper bet' } }
    this.db.prepare('UPDATE quotes SET used = 1 WHERE id = ?').run(q.id)
    let value = 0
    for (const r of open) {
      const v = sellValue(r.shares, price)
      value += v
      this.db.prepare("UPDATE paper_bets SET status = 'sold', closed_at = ?, close_price = ?, close_value = ? WHERE id = ? AND status = 'open'").run(now, price, v, r.id)
    }
    const stake = round2(open.reduce((a, r) => a + r.stake, 0))
    const shares = open.reduce((a, r) => a + r.shares, 0)
    return {
      sale: {
        marketId: m.id,
        outcomeIndex: q.outcome_index,
        outcomeLabel: open[0]!.outcome_label,
        title: open[0]!.title,
        stake,
        avgPrice: shares > 0 ? Math.round((stake / shares) * 1000) / 1000 : 0,
        price,
        value: round2(value),
        pnl: round2(value - stake),
        betIds: open.map((r) => r.id),
        closedAt: now,
      },
    }
  }

  // ---------------------------------------------------------------- settlement
  /** A market ended: record won/lost on its open paper bets and tell each owner once. */
  settleMarket(marketId: string): number {
    const m = this.store.get(marketId)
    if (!m || !(m.ended || m.closed)) return 0
    const rows = this.db.prepare("SELECT * FROM paper_bets WHERE market_id = ? AND status = 'open'").all(marketId) as unknown as Array<BetRow & { user_id: string }>
    let n = 0
    for (const r of rows) {
      const price = m.outcomes[r.outcome_index]?.price
      if (price == null || (price < 0.99 && price > 0.01)) continue // not decided yet
      const won = price >= 0.99
      const done = this.db
        .prepare("UPDATE paper_bets SET status = ?, closed_at = ?, close_price = ?, close_value = ? WHERE id = ? AND status = 'open'")
        .run(won ? 'won' : 'lost', this.clock.now(), won ? 1 : 0, won ? r.shares : 0, r.id)
      if (!done.changes) continue
      n++
      const bet = this.betRow(this.db.prepare('SELECT * FROM paper_bets WHERE id = ?').get(r.id) as unknown as BetRow)
      for (const fn of this.userListeners) fn(r.user_id, { type: 'settled', bet })
    }
    return n
  }

  /**
   * Live mode: settle from Polymarket's own resolution, by conditionId. This is what closes a bet
   * whose market left the open feeds (finished, resolved, or voided), and it works after a restart
   * because it needs nothing but the bet row. Voided markets (0.5 / 0.5) refund the stake.
   */
  async settleResolved(): Promise<number> {
    if (this.opts.demo && !this.opts.resolve) return 0
    const open = this.db.prepare("SELECT * FROM paper_bets WHERE status = 'open'").all() as unknown as Array<BetRow & { user_id: string; yes_leg: number }>
    const byEvent = new Map<string, typeof open>()
    for (const r of open) {
      const m = this.store.get(r.market_id)
      if (m && this.isOpen(m)) continue // still trading: nothing to look up
      byEvent.set(r.event_id, [...(byEvent.get(r.event_id) ?? []), r])
    }
    let n = 0
    for (const [eventId, bets] of byEvent) {
      const res = await (this.opts.resolve ?? fetchResolution)(eventId).catch(() => null)
      if (!res) continue
      for (const r of bets) {
        const how = res.get(r.condition_id)
        const price = how?.closed ? how.prices[r.yes_leg ? 0 : r.outcome_index] : undefined
        if (price == null) continue
        const status = price >= 0.99 ? 'won' : price <= 0.01 ? 'lost' : 'void'
        const value = status === 'won' ? r.shares : status === 'lost' ? 0 : r.stake
        const done = this.db
          .prepare("UPDATE paper_bets SET status = ?, closed_at = ?, close_price = ?, close_value = ? WHERE id = ? AND status = 'open'")
          .run(status, this.clock.now(), price, value, r.id)
        if (!done.changes) continue
        n++
        const bet = this.betRow(this.db.prepare('SELECT * FROM paper_bets WHERE id = ?').get(r.id) as unknown as BetRow)
        for (const fn of this.userListeners) fn(r.user_id, { type: 'settled', bet })
      }
    }
    return n
  }

  private betRow(r: BetRow): PaperBet {
    const m = this.store.get(r.market_id)
    const price = m?.outcomes[r.outcome_index]?.price ?? r.price
    let status: PaperBet['status'] = r.status as PaperBet['status']
    if (status === 'open' && m && (m.ended || m.closed) && (price >= 0.99 || price <= 0.01)) status = price >= 0.99 ? 'won' : 'lost'
    const value =
      status === 'sold' ? (r.close_value ?? 0) : status === 'won' ? r.shares : status === 'lost' ? 0 : status === 'void' ? (r.close_value ?? r.stake) : Math.round(r.shares * price * 100) / 100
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
      closedAt: r.closed_at ?? null,
      closePrice: r.close_price ?? null,
    }
  }

  /** Settle every ended market that still has open paper bets (cheap; safe to call often). */
  settleOpen(): number {
    const ids = this.db.prepare("SELECT DISTINCT market_id FROM paper_bets WHERE status = 'open'").all() as Array<{ market_id: string }>
    return ids.reduce((n, r) => n + this.settleMarket(r.market_id), 0)
  }

  async portfolio(userId: string): Promise<PortfolioSummary> {
    this.settleOpen()
    const s = this.getSettings(userId)
    const now = this.clock.now()
    // Totals cover every bet; the list the phone shows is the latest 100.
    const all = (this.db.prepare('SELECT * FROM paper_bets WHERE user_id = ? ORDER BY placed_at DESC, rowid DESC').all(userId) as unknown as BetRow[]).map((r) => this.betRow(r))
    const bets = all.slice(0, 100)
    const open = all.filter((b) => b.status === 'open')
    const settled = all.filter((b) => b.status !== 'open')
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
  closed_at?: number | null
  close_price?: number | null
  close_value?: number | null
}

/** Paper dollars for selling `shares` at `price`, rounded down to the cent. */
function sellValue(shares: number, price: number): number {
  return Math.floor(shares * Math.min(0.999, Math.max(0.001, price)) * 100 + 1e-6) / 100
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

function clampNum(v: unknown, lo: number, hi: number, dflt: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt
}

/** Words that name a side of some market, never a market: on their own they cannot be looked up. */
const GENERIC_SIDE = /^(yes|no|draw|the draw|tie|a tie|over|under)$/

/** Match spoken words to an outcome index (team alias/name/abbr, yes/no, label). */
export function matchOutcome(m: Market, said: string): number | null {
  const s = said.toLowerCase().trim()
  if (!s) return null
  const words = s.split(/\s+/)
  const namesOf = (i: number) => {
    const o = m.outcomes[i]!
    const team = teamAt(m, i)
    return [o.label, team?.alias, team?.name, team?.abbr, ...(o.label === 'Draw' ? ['tie', 'draw'] : [])].filter(Boolean).map((x) => x!.toLowerCase())
  }
  // A word both sides carry ("New" York / "New" England, "Manchester" United / City) tells nothing.
  const wordsOf = m.outcomes.map((_, i) => new Set(namesOf(i).flatMap((n) => n.split(/\s+/)).filter((w) => w.length > 2)))
  const shared = new Set([...(wordsOf[0] ?? [])].filter((w) => wordsOf.slice(1).some((set) => set.has(w))))
  let best: { i: number; score: number } | null = null
  let tie = false
  m.outcomes.forEach((_, i) => {
    let score = 0
    for (const n of namesOf(i)) {
      if (s === n || s === `the ${n}`) score = Math.max(score, 100)
      else if (words.includes(n)) score = Math.max(score, 5)
    }
    // Otherwise: how many of this side's own words were said.
    const own = [...wordsOf[i]!].filter((w) => !shared.has(w) && words.includes(w)).length
    score = Math.max(score, own * 6)
    if (score > 0 && score === best?.score) tie = true
    if (score > (best?.score ?? 0)) {
      best = { i, score }
      tie = false
    }
  })
  // Two sides equally likely: no guess. The wearer picks on the confirm screen instead.
  return tie ? null : ((best as { i: number; score: number } | null)?.i ?? null)
}
