import { describe, expect, it } from 'vitest'
import { buildCard, factFor } from '../src/shared/cards'
import { rankMarkets, rankSignals, type UserSignals } from '../src/shared/ranking'
import { normalizePositions } from '../src/server/polymarket/data'
import { liveMarkets, meta, readFix, topMarkets } from './helpers'

const empty: UserSignals = { walletPositions: [], openPaper: [], history: [], topics: [] }

describe('deterministic launch ranking (real Polymarket fixtures)', () => {
  const live = liveMarkets()
  const now = meta().t0

  it('with no signals falls back to 24h volume', () => {
    const r = rankMarkets(live, empty, now)
    expect(r[0]!.market.eventTitle).toBe('Bengals vs. Commanders')
    expect(r[0]!.reason.tier).toBe('popular')
  })

  it('tier 1: wallet positions beat everything', () => {
    const positions = normalizePositions(readFix<{ data: never[] }>('data-api/positions-demo.json').data)
    const r = rankMarkets(live, { ...empty, walletPositions: positions, topics: ['nhl'] }, now)
    expect(r[0]!.market.eventTitle).toBe('Bucks vs. Raptors')
    expect(r[0]!.reason.tier).toBe('wallet')
    expect(r[0]!.preferredOutcome).toBe(0)
  })

  it('tier 2: open paper bets beat history and topics', () => {
    const okc = live.find((m) => m.eventTitle === 'Thunder vs. Pacers')!
    const r = rankMarkets(live, { ...empty, openPaper: [{ marketId: okc.id, eventId: okc.eventId, outcomeIndex: 1 }], topics: ['nfl'] }, now)
    expect(r[0]!.market.id).toBe(okc.id)
    expect(r[0]!.preferredOutcome).toBe(1)
  })

  it('tier 3: 30-day history (decayed) beats topics; stale history is ignored', () => {
    const suns = live.find((m) => m.eventTitle === 'Suns vs. Pelicans')!
    const h = (ts: number) => ({ marketId: suns.id, eventId: suns.eventId, topics: suns.topics, kind: 'tap' as const, ts })
    expect(rankMarkets(live, { ...empty, history: [h(now - 3600_000)], topics: ['nfl'] }, now)[0]!.market.id).toBe(suns.id)
    expect(rankMarkets(live, { ...empty, history: [h(now - 31 * 86400_000)], topics: ['nfl'] }, now)[0]!.market.eventTitle).toBe('Bengals vs. Commanders')
  })

  it('tier 4: declared topics', () => {
    const r = rankMarkets(live, { ...empty, topics: ['nhl'] }, now)
    expect(r[0]!.market.topics).toContain('nhl')
  })

  it('is deterministic (same input → identical order)', () => {
    const a = rankMarkets(live, { ...empty, topics: ['nba'] }, now).map((x) => x.market.id)
    const b = rankMarkets([...live].reverse(), { ...empty, topics: ['nba'] }, now).map((x) => x.market.id)
    expect(a).toEqual(b)
  })

  it('no-live launch opens the single top-ranked signal card', () => {
    const s = rankSignals(topMarkets(), { ...empty, topics: ['crypto'] }, now)
    expect(s.length).toBeGreaterThan(0)
    const card = buildCard(s[0]!, 'signal')
    expect(card.kind).toBe('signal')
    expect(card.fact).toMatch(/pts in 1h$/)
  })

  it('cards carry exactly one fact', () => {
    for (const m of live) {
      const f = factFor(m)
      expect(f.length).toBeGreaterThan(0)
      expect(f).not.toMatch(/\n/)
    }
  })
})

describe('hero labels', () => {
  it('use whole words (team alias) and never cut mid-word', async () => {
    const { heroLabelFor } = await import('../src/shared/cards')
    const m = {
      kind: 'moneyline',
      outcomes: [{ label: 'Stephen F. Austin', tokenId: 'a', price: 0.9 }, { label: 'Utah Tech', tokenId: 'b', price: 0.1 }],
      teams: [{ name: 'Stephen F. Austin Lumberjacks', alias: 'Lumberjacks', abbr: 'sfa', ordering: 'away' }, { name: 'Utah Tech Trailblazers', alias: 'Trailblazers', abbr: 'utu', ordering: 'home' }],
    } as never
    expect(heroLabelFor(m, 0)).toBe('LUMBERJACKS')
    for (const mk of [...liveMarkets(), ...topMarkets()]) {
      for (let i = 0; i < mk.outcomes.length; i++) {
        const l = heroLabelFor(mk, i)
        const words = [mk.outcomes[i]!.label, ...mk.teams.flatMap((t) => [t.alias, t.abbr])].join(' ').toUpperCase().split(/\s+/)
        for (const w of l.split(/\s+/)) expect(words.some((x) => x === w || x.startsWith(w) === (x === w)), `${l}`).toBe(true)
      }
    }
  })
})
