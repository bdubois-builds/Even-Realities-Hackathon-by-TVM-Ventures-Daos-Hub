import { describe, expect, it } from 'vitest'
import { cents } from '../src/shared/format'
import { checkBet, checkConfirm, dayKey, DEFAULT_GUARDRAILS as S, paperFill, saleValue } from '../src/shared/guardrails'
import { IMG_W, quoteScene } from '../src/shared/render/scenes'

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
  it('shows the price it fills at, so stake ÷ price on screen is the payout on screen', () => {
    expect(cents(0.4)).toBe('40¢')
    expect(cents(0.125)).toBe('12.5¢')
    expect(cents(0.265)).toBe('26.5¢')
    expect(cents(0.285)).toBe('28.5¢')
    expect(cents(0.1296)).toBe('13¢')
    expect(cents(0.004)).toBe('<1¢')
    // Half-cent mids are what the live feed sends: the label must not round them away.
    for (const price of [0.125, 0.265, 0.325, 0.385, 0.395, 0.4, 0.56, 0.615]) {
      const shown = Number(cents(price).replace('¢', '')) / 100
      expect(Math.abs(10 / shown - paperFill(10, price).payout)).toBeLessThan(0.01)
    }
  })
  it('closes a position bet by bet, to the nearest cent', () => {
    expect(saleValue([80], 0.265)).toBe(21.2)
    expect(saleValue([25.31], 0.395)).toBe(10) // just bought: worth what was paid, not $9.99
    // $10 at 39.5¢ and $10 at 12.5¢, sold at 26.5¢: $6.71 + $21.20.
    expect(saleValue([25.31, 80], 0.265)).toBe(27.91)
    expect(saleValue([], 0.5)).toBe(0)
  })
  it('the price pill grows with its label instead of clipping it', () => {
    const lit = (price: number) => {
      const img = quoteScene(price, 25.31)
      let right = 0
      for (let y = 14; y < 72; y++) for (let x = 0; x < IMG_W; x++) if (img.get(x, y) > 0) right = Math.max(right, x)
      return right
    }
    expect(lit(0.385)).toBeGreaterThan(lit(0.4))
    expect(lit(0.995)).toBeLessThan(IMG_W - 8)
  })
})
