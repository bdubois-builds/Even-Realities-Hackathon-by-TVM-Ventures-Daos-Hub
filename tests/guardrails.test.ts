import { describe, expect, it } from 'vitest'
import { checkBet, checkConfirm, dayKey, DEFAULT_GUARDRAILS as S, paperFill } from '../src/shared/guardrails'

const base = { stake: 10, now: 1_000_000, spentToday: 0, lastBetAt: null, marketOpen: true, settings: S }

describe('paper guardrails', () => {
  it('allows a normal bet', () => expect(checkBet(base)).toEqual({ ok: true }))
  it('enforces the daily cap', () => {
    const r = checkBet({ ...base, spentToday: 95 })
    expect(r).toMatchObject({ ok: false, code: 'DAILY_CAP' })
    expect(checkBet({ ...base, spentToday: 90 })).toEqual({ ok: true })
  })
  it('enforces the cool-down', () => {
    const r = checkBet({ ...base, lastBetAt: base.now - 5_000 })
    expect(r).toMatchObject({ ok: false, code: 'COOLDOWN', retryInSec: 15 })
    expect(checkBet({ ...base, lastBetAt: base.now - 20_000 })).toEqual({ ok: true })
  })
  it('bounds the stake', () => {
    expect(checkBet({ ...base, stake: 51 })).toMatchObject({ code: 'STAKE_TOO_HIGH' })
    expect(checkBet({ ...base, stake: 0.5 })).toMatchObject({ code: 'STAKE_TOO_LOW' })
  })
  it('refuses closed markets', () => expect(checkBet({ ...base, marketOpen: false })).toMatchObject({ code: 'MARKET_CLOSED' }))
  it('requires an explicit tap to confirm', () => {
    const c = { now: 10, expiresAt: 100, quotedPrice: 0.5, currentPrice: 0.5, settings: S }
    expect(checkConfirm({ ...c, confirmation: 'tap' })).toEqual({ ok: true })
    for (const bad of [undefined, true, 'auto', 'voice', 'TAP', 1]) expect(checkConfirm({ ...c, confirmation: bad })).toMatchObject({ code: 'NO_CONFIRM' })
  })
  it('expires quotes and re-checks price moves', () => {
    const c = { now: 10, expiresAt: 100, quotedPrice: 0.5, currentPrice: 0.5, settings: S, confirmation: 'tap' }
    expect(checkConfirm({ ...c, now: 101 })).toMatchObject({ code: 'QUOTE_EXPIRED' })
    expect(checkConfirm({ ...c, currentPrice: 0.56 })).toMatchObject({ code: 'PRICE_MOVED' })
    expect(checkConfirm({ ...c, currentPrice: 0.54 })).toEqual({ ok: true })
  })
  it('fills deterministically', () => {
    expect(paperFill(10, 0.5)).toEqual({ shares: 20, payout: 20 })
    expect(dayKey(Date.UTC(2026, 10, 24, 23, 59))).toBe('2026-11-24')
  })
})
