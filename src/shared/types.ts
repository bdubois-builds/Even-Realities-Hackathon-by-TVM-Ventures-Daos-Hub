// Domain model shared by the OddsUp backend and the glasses/phone WebView.
// Everything here is plain JSON so it can cross HTTP/SSE unchanged.

export const TOPICS = [
  'nfl',
  'nba',
  'nhl',
  'mlb',
  'soccer',
  'tennis',
  'cricket',
  'mma',
  'esports',
  'crypto',
  'politics',
  'economy',
  'tech',
  'culture',
] as const
export type Topic = (typeof TOPICS)[number]

export type IconKey =
  | 'football'
  | 'basketball'
  | 'hockey'
  | 'baseball'
  | 'soccer'
  | 'tennis'
  | 'cricket'
  | 'mma'
  | 'esports'
  | 'crypto'
  | 'politics'
  | 'economy'
  | 'tech'
  | 'culture'
  | 'generic'

export interface Outcome {
  label: string
  tokenId: string
  /** Implied probability, 0..1 (Polymarket outcome price). */
  price: number
}

export interface Team {
  name: string
  alias: string
  abbr: string
  ordering: 'home' | 'away'
}

export interface GameState {
  /** Polymarket sports slug, e.g. `nfl-cin-was-2026-11-24`. */
  slug: string
  league: string
  /** Raw score as published, e.g. `10-7` (left = first team in the title). */
  score: string | null
  period: string | null
  elapsed: string | null
  live: boolean
  ended: boolean
  startTime: string | null
}

export interface Market {
  id: string
  conditionId: string
  eventId: string
  eventSlug: string
  slug: string
  question: string
  eventTitle: string
  /** Gamma `groupItemTitle` for markets inside multi-market events (e.g. `25 bps decrease`). */
  group: string | null
  outcomes: Outcome[]
  kind: 'moneyline' | 'binary' | 'multi'
  volume24h: number
  /** Price change of outcome 0 over the last hour, in probability units (0.04 = 4 pts). */
  change1h: number | null
  /** Per-outcome 1h change when outcomes come from separate Yes/No legs (soccer 1X2). */
  change1hByOutcome?: Array<number | null>
  /** Soccer 1X2 / finalists: one Yes/No Polymarket market per outcome, aligned with `outcomes`. */
  legs?: Array<{ marketId: string; conditionId: string }>
  change1d: number | null
  topics: Topic[]
  icon: IconKey
  live: boolean
  ended: boolean
  closed: boolean
  teams: Team[]
  game: GameState | null
  endDate: string | null
}

export type CardKind = 'live' | 'signal' | 'answer'

export interface RankReason {
  tier: 'wallet' | 'paper' | 'history' | 'topic' | 'popular'
  /** Short human label for the phone companion ("You hold Bengals"). */
  label: string
}

export interface Card {
  kind: CardKind
  market: Market
  /** Index into market.outcomes that the hero percentage shows. */
  focus: number
  /** Title that fits one firmware-font line without truncation. */
  title: string
  /** One or two words under the big percentage, e.g. `BENGALS`. */
  heroLabel: string
  /** Exactly one fact: live score/clock or 1h move. */
  fact: string
  reason: RankReason
  /** The user's open PAPER position on this market, if any (tap → cash out). */
  position?: CardPosition | null
}

/** Open paper bets on one outcome of a market, added up. Value = shares × current price. */
export interface CardPosition {
  outcomeIndex: number
  outcomeLabel: string
  stake: number
  shares: number
  /** Shares of each open bet, oldest first: a sale closes them one by one (see `saleValue`). */
  lots?: number[]
  /** Stake-weighted average entry price (0..1). */
  avgPrice: number
  bets: number
}

export interface CurvePoint {
  t: number
  p: number
}

export interface LiveUpdate {
  marketId: string
  /** Outcome prices (0..1) in market.outcomes order. */
  prices?: number[]
  game?: GameState
  /** Brief highlight such as `TOUCHDOWN · 17–7`. */
  highlight?: string
  ts: number
}

export type Intent =
  | { type: 'bet'; stake: number | null; outcome: string | null; market: string | null }
  | { type: 'ask'; query: string }
  | { type: 'live' }
  | { type: 'portfolio' }
  | { type: 'next' }
  | { type: 'back' }
  | { type: 'share' }
  | { type: 'cashout' }
  | { type: 'unknown' }

export interface PaperQuote {
  quoteId: string
  marketId: string
  outcomeIndex: number
  outcomeLabel: string
  title: string
  stake: number
  price: number
  shares: number
  payout: number
  expiresAt: number
}

/** Closing an open paper position at the current price (sell the paper shares). */
export interface CashoutQuote {
  quoteId: string
  marketId: string
  outcomeIndex: number
  outcomeLabel: string
  title: string
  stake: number
  shares: number
  avgPrice: number
  /** Current price the paper shares are sold at. */
  price: number
  /** Paper dollars returned now. */
  value: number
  pnl: number
  expiresAt: number
}

export interface CashoutResult {
  marketId: string
  outcomeIndex: number
  outcomeLabel: string
  title: string
  stake: number
  avgPrice: number
  price: number
  value: number
  pnl: number
  betIds: string[]
  closedAt: number
}

export interface PaperBet {
  id: string
  marketId: string
  conditionId: string
  eventId: string
  title: string
  outcomeIndex: number
  outcomeLabel: string
  stake: number
  price: number
  shares: number
  placedAt: number
  source: 'tap' | 'voice'
  /** open → won / lost (market resolved) or sold (cashed out early). */
  status: 'open' | 'won' | 'lost' | 'void' | 'sold'
  /** Mark-to-market value in paper dollars (open bets), settlement or cash-out value. */
  value: number
  closedAt?: number | null
  /** Price the position was closed at (cash-out or settlement). */
  closePrice?: number | null
}

export interface WalletPosition {
  conditionId: string
  tokenId: string
  outcome: string
  title: string
  size: number
  currentValue: number
  eventId: string | null
}

export interface GuardrailSettings {
  dailyCapUsd: number
  maxStakeUsd: number
  minStakeUsd: number
  cooldownSec: number
  quoteTtlSec: number
  maxPriceMovePts: number
}

export interface UserSettings {
  topics: Topic[]
  polymarketHandle: string | null
  walletAddress: string | null
  defaultStake: number
  guardrails: GuardrailSettings
}

export interface PortfolioSummary {
  paper: {
    openCount: number
    openStake: number
    openValue: number
    realizedPnl: number
    todaySpent: number
    dailyCap: number
  }
  wallet: {
    address: string | null
    handle: string | null
    positions: WalletPosition[]
    totalValue: number
    resolved: boolean
  }
  bets: PaperBet[]
}

/** Pushed to one user's live stream (never to anyone else). */
export type UserEvent =
  | { type: 'settled'; bet: PaperBet }
  /** A watch-party friend backed a side from Telegram: one short line for the card's fact. */
  | { type: 'social'; marketId: string; text: string }

export interface LaunchPayload {
  mode: 'live' | 'signal'
  cards: Card[]
  generatedAt: number
}

export type GuardrailCode =
  | 'DAILY_CAP'
  | 'COOLDOWN'
  | 'STAKE_TOO_HIGH'
  | 'STAKE_TOO_LOW'
  | 'MARKET_CLOSED'
  | 'QUOTE_EXPIRED'
  | 'PRICE_MOVED'
  | 'NO_CONFIRM'
  | 'UNKNOWN_QUOTE'
  | 'NO_POSITION'

export interface GuardrailBlock {
  ok: false
  code: GuardrailCode
  /** Short glasses-friendly message (≤ 4 words). */
  message: string
  retryInSec?: number
}
