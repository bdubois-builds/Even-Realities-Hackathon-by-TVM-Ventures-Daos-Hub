import { deltaPts, DOT, prettyPeriod, prettyScore } from './format'
import { FACT_MAX_PX, TITLE_MAX_PX } from './layout'
import type { RankedMarket } from './ranking'
import { fitFirst, fitMarketTitle } from './title'
import type { Card, CardKind, GameState, Market } from './types'

/** Team behind outcome i (1X2 markets: home · draw · away → teams[0] · none · teams[1]). */
export function teamAt(m: Market, i: number): Market['teams'][number] | undefined {
  if (m.outcomes.length === 3 && m.teams.length === 2) return i === 0 ? m.teams[0] : i === 2 ? m.teams[1] : undefined
  return m.teams[i]
}

export function favoriteIndex(m: Market): number {
  if (m.kind === 'binary') return 0
  let best = 0
  m.outcomes.forEach((o, i) => {
    if (o.price > m.outcomes[best]!.price) best = i
  })
  return best
}

/** Short outcome label under the big number. Whole words only — never cut mid-word. */
export function heroLabelFor(m: Market, focus: number): string {
  const o = m.outcomes[focus]
  if (!o) return ''
  const team = m.kind === 'moneyline' ? teamAt(m, focus) : undefined
  const candidates = [team?.alias, o.label, team?.abbr?.toUpperCase(), o.label.split(/\s+/)[0]].filter((x): x is string => Boolean(x))
  const pick = candidates.find((c) => c.length <= 14) ?? candidates[candidates.length - 1]!
  return pick.toUpperCase()
}

/** 1h move of a specific outcome (Gamma reports it for outcome 0; 2-way markets mirror it). */
export function changeFor(m: Market, focus: number): number | null {
  if (m.change1hByOutcome) return m.change1hByOutcome[focus] ?? null
  if (m.change1h == null) return null
  if (focus === 0) return m.change1h
  return m.outcomes.length === 2 ? -m.change1h : null
}

/** One single fact: live clock + score for games, otherwise the focused outcome's 1h move. */
export function factFor(m: Market, game: GameState | null = m.game, change1h: number | null = m.change1h, focus = 0): string {
  if (focus !== 0 && change1h === m.change1h) change1h = changeFor(m, focus)
  if (game && (game.live || game.ended)) {
    const score = prettyScore(game.score)
    if (game.ended) return [`Final`, score].filter(Boolean).join(` ${DOT} `)
    if (m.topics.includes('soccer')) return fitFirst([[soccerClock(game), score].filter(Boolean).join(` ${DOT} `), score || 'Live'], FACT_MAX_PX)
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

/** Soccer clock as fans read it: 7' · 45+2' · Half · 69' · 90+4' · ET 104' · Pens. */
export function soccerClock(game: GameState): string {
  const period = (game.period ?? '').toUpperCase()
  if (period === 'HT') return 'Half'
  if (period === 'FT') return 'Full time'
  if (period === 'PEN') return 'Penalties'
  if (period === 'ETHT') return 'ET break'
  const mm = game.elapsed?.match(/^(\d+):(\d{2})$/)
  if (!mm) return prettyPeriod(game.period)
  const minute = Number(mm[1]) + 1
  const cap = period === '1H' ? 45 : period === '2H' ? 90 : period === 'ET1' ? 105 : period === 'ET2' ? 120 : 0
  const label = cap && minute > cap ? `${cap}+${minute - cap}'` : `${minute}'`
  return period.startsWith('ET') ? `ET ${label}` : label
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
    fact: factFor(m, m.game, m.change1h, focus),
    reason: r.reason,
  }
}
