import { money, cents } from '../format'
import type { Card, PaperBet, PortfolioSummary } from '../types'
import { Gray4 } from './canvas'
import { drawText, measureText } from './font'
import { curveScene, heroScene, pnlScene, quoteScene, stakeScene } from './scenes'

// 576×288 "glasses card" images for Telegram: the same hero + curve frames the
// G2 shows, framed with a title and one fact in OddsUp Mono. Shared outside the
// glasses (alerts, bet shares, /odds replies), so people without G2 see exactly
// what the wearer saw.

export const CARD_W = 576
export const CARD_H = 288

function frame(title: string, tag: string, fact: string, footer: string): Gray4 {
  const c = new Gray4(CARD_W, CARD_H)
  let size = 17
  const maxTitle = CARD_W - 150
  while (size > 10 && measureText(title.toUpperCase(), { size, tracking: 2.4 }) > maxTitle) size--
  drawText(c, title.toUpperCase(), 16, 16, { size, weight: 1.5, tracking: 2.4, level: 15 })
  const tw = measureText(tag, { size: 12, tracking: 2.6 }) + 20
  c.roundRect(CARD_W - 16 - tw, 10, tw, 28, 10, 9, 1.4)
  drawText(c, tag, CARD_W - 16 - tw + 10, 18, { size: 12, weight: 1.2, tracking: 2.6, level: 14 })
  let fs = 16
  while (fs > 9 && measureText(fact.toUpperCase(), { size: fs, tracking: 2.2 }) > CARD_W - 32) fs--
  drawText(c, fact.toUpperCase(), 16, 214, { size: fs, weight: 1.4, tracking: 2.2, level: 13 })
  drawText(c, footer, 16, 262, { size: 9, weight: 1, tracking: 2.4, level: 6 })
  return c
}

export function marketCardImage(card: Card, curve: readonly number[], fact = card.fact, tag?: string): Gray4 {
  const m = card.market
  const p = m.outcomes[card.focus]?.price ?? 0
  const split = m.kind === 'moneyline' ? m.outcomes.map((o) => o.price) : undefined
  const c = frame(card.title, tag ?? (m.live ? 'LIVE' : m.ended ? 'FINAL' : 'POLYMARKET'), fact, 'ODDSUP ON EVEN G2 · POLYMARKET ODDS · PAPER ONLY')
  c.blit(heroScene({ p, label: card.heroLabel, icon: m.icon, delta: null, split, focus: card.focus }), 0, 48)
  c.blit(curveScene({ points: curve.length > 1 ? curve : [p, p], pulse: 1 }), 288, 48)
  return c
}

export function betCardImage(bet: PaperBet, title: string, fact: string): Gray4 {
  const payout = Math.floor(bet.shares * 100) / 100
  const c = frame(`Paper bet · ${title}`, 'PAPER', fact || `${money(bet.stake)} on ${bet.outcomeLabel} at ${cents(bet.price)}`, 'ODDSUP ON EVEN G2 · PAPER TRADING · NOT FINANCIAL ADVICE')
  c.blit(stakeScene(bet.stake, bet.outcomeLabel), 0, 48)
  c.blit(quoteScene(bet.price, payout), 288, 48)
  return c
}

/** A closed paper bet (cashed out, won or lost): the P/L big, and what it returned at which price. */
export function resultCardImage(title: string, r: { label: string; stake: number; entry: number; exit: number; value: number; pnl: number }, fact: string): Gray4 {
  const c = frame(title, 'PAPER', fact || `${money(r.stake)} on ${r.label} at ${cents(r.entry)}`, 'ODDSUP ON EVEN G2 · PAPER TRADING · NOT FINANCIAL ADVICE')
  c.blit(pnlScene(r.pnl, `${money(r.stake)} on ${r.label}`), 0, 48)
  c.blit(quoteScene(r.exit, r.value, 'RETURNED'), 288, 48)
  return c
}

export function portfolioCardImage(p: PortfolioSummary): Gray4 {
  const pnl = p.paper.openValue - p.paper.openStake + p.paper.realizedPnl
  const c = frame('Paper portfolio', 'PAPER', `${p.paper.openCount} open · ${money(p.paper.openStake)} staked`, 'ODDSUP ON EVEN G2 · PAPER TRADING · NOT FINANCIAL ADVICE')
  c.blit(pnlScene(pnl, 'Paper P/L'), 0, 48)
  return c
}
