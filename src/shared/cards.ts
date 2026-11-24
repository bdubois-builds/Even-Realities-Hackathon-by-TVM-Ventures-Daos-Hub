import { deltaPts, DOT, prettyPeriod, prettyScore } from './format'
import { FACT_MAX_PX, TITLE_MAX_PX } from './layout'
import type { RankedMarket } from './ranking'
import { fitFirst, fitMarketTitle } from './title'
import type { Card, CardKind, GameState, Market } from './types'

export function favoriteIndex(m: Market): number {
  if (m.kind === 'binary') return 0
  let best = 0
  m.outcomes.forEach((o, i) => {
    if (o.price > m.outcomes[best]!.price) best = i
  })
  return best
}

export function heroLabelFor(m: Market, focus: number): string {
  const o = m.outcomes[focus]
  if (!o) return ''
  return o.label.toUpperCase().slice(0, 12)
}

/** One single fact: live clock + score for games, otherwise the 1h move. */
export function factFor(m: Market, game: GameState | null = m.game, change1h: number | null = m.change1h): string {
  if (game && (game.live || game.ended)) {
    const score = prettyScore(game.score)
    if (game.ended) return [`Final`, score].filter(Boolean).join(` ${DOT} `)
    const period = prettyPeriod(game.period)
    const clock = [period, game.elapsed && game.elapsed !== '0:00' && !/^(Half|Final|Paused)$/.test(period) ? game.elapsed : '']
      .filter(Boolean)
      .join(' ')
    return fitFirst([[clock, score].filter(Boolean).join(` ${DOT} `), score || 'Live'], FACT_MAX_PX)
  }
  const d = deltaPts(change1h)
  if (d) return `${d} pts in 1h`
  return 'Steady this hour'
}

export function buildCard(r: RankedMarket, kind: CardKind): Card {
  const m = r.market
  const focus = r.preferredOutcome ?? favoriteIndex(m)
  return {
    kind,
    market: m,
    focus,
    title: fitMarketTitle(m, TITLE_MAX_PX),
    heroLabel: heroLabelFor(m, focus),
    fact: factFor(m),
    reason: r.reason,
  }
}
