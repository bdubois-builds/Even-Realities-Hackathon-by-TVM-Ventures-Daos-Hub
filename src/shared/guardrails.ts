import type { GuardrailBlock, GuardrailSettings } from './types'

// Paper-trading guardrails. These run on the backend for every confirm, and the
// glasses client uses the same function to pre-check before showing a quote.
// OddsUp never places real orders: this is a simulated ledger only.

export const DEFAULT_GUARDRAILS: GuardrailSettings = {
  dailyCapUsd: 100,
  maxStakeUsd: 50,
  minStakeUsd: 1,
  cooldownSec: 20,
  quoteTtlSec: 30,
  maxPriceMovePts: 5,
}

export const STAKE_STEPS = [5, 10, 25, 50] as const

export interface BetCheckInput {
  stake: number
  now: number
  /** Paper dollars already staked since local midnight (UTC day for determinism). */
  spentToday: number
  lastBetAt: number | null
  marketOpen: boolean
  settings: GuardrailSettings
}

export type BetCheck = { ok: true } | GuardrailBlock

export function checkStake(stake: number, s: GuardrailSettings): BetCheck {
  if (!Number.isFinite(stake) || stake < s.minStakeUsd) return { ok: false, code: 'STAKE_TOO_LOW', message: `Min $${s.minStakeUsd}` }
  if (stake > s.maxStakeUsd) return { ok: false, code: 'STAKE_TOO_HIGH', message: `Max $${s.maxStakeUsd} per bet` }
  return { ok: true }
}

export function checkBet(i: BetCheckInput): BetCheck {
  if (!i.marketOpen) return { ok: false, code: 'MARKET_CLOSED', message: 'Market closed' }
  const stake = checkStake(i.stake, i.settings)
  if (!stake.ok) return stake
  if (i.lastBetAt != null) {
    const wait = Math.ceil(i.settings.cooldownSec - (i.now - i.lastBetAt) / 1000)
    if (wait > 0) return { ok: false, code: 'COOLDOWN', message: `Cool-down ${wait}s`, retryInSec: wait }
  }
  if (i.spentToday + i.stake > i.settings.dailyCapUsd + 1e-9) {
    const left = Math.max(0, i.settings.dailyCapUsd - i.spentToday)
    return {
      ok: false,
      code: 'DAILY_CAP',
      message: left > 0 ? `Only $${Math.floor(left)} left today` : 'Daily cap reached',
    }
  }
  return { ok: true }
}

export function checkConfirm(opts: {
  now: number
  expiresAt: number
  quotedPrice: number
  currentPrice: number
  confirmation: unknown
  settings: GuardrailSettings
}): BetCheck {
  // An explicit tap (or ring press) is the only accepted confirmation.
  if (opts.confirmation !== 'tap') return { ok: false, code: 'NO_CONFIRM', message: 'Tap to confirm' }
  if (opts.now > opts.expiresAt) return { ok: false, code: 'QUOTE_EXPIRED', message: 'Quote expired' }
  const movePts = Math.abs(opts.currentPrice - opts.quotedPrice) * 100
  // "More than 5 points": exactly 5.0 passes, whatever the float says.
  if (movePts > opts.settings.maxPriceMovePts + 1e-6) return { ok: false, code: 'PRICE_MOVED', message: 'Price moved' }
  return { ok: true }
}

/** UTC day key used for the daily cap (deterministic across time zones). */
export function dayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10)
}

export function nearestStakeIndex(stake: number): number {
  let best = 0
  for (let i = 0; i < STAKE_STEPS.length; i++) {
    if (Math.abs(STAKE_STEPS[i]! - stake) < Math.abs(STAKE_STEPS[best]! - stake)) best = i
  }
  return best
}

/**
 * Paper dollars for selling a position at one price. `lots` is the shares of each open bet: every bet
 * is closed on its own, to the nearest cent. The glasses card and the cash-out quote both call this,
 * so "You ▲$7.91" on the card is exactly the amount the cash-out screen offers.
 */
export function saleValue(lots: number[], price: number): number {
  const p = Math.min(0.999, Math.max(0.001, price))
  const cents = lots.reduce((a, shares) => a + Math.round(shares * p * 100 + 1e-6), 0)
  return cents / 100
}

/** Shares bought and payout if the outcome resolves YES, at a paper fill price. */
export function paperFill(stake: number, price: number): { shares: number; payout: number } {
  const p = Math.min(0.999, Math.max(0.001, price))
  // The epsilon keeps exact results exact ($7 at 28¢ is 25 shares, not 24.99).
  const shares = Math.floor((stake / p) * 100 + 1e-7) / 100
  return { shares, payout: shares }
}
