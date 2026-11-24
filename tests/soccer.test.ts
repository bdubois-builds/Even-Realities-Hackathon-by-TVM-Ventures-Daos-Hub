import { describe, expect, it } from 'vitest'
import { getTextWidth } from '@evenrealities/pretext'
import { buildCard, factFor, heroLabelFor, soccerClock } from '../src/shared/cards'
import { TITLE_MAX_PX } from '../src/shared/layout'
import { rankMarkets } from '../src/shared/ranking'
import { combinedMoneyline, primaryMarket, shortTeamName, type GammaEvent } from '../src/server/polymarket/gamma'
import { normalizePositions } from '../src/server/polymarket/data'
import { matchOutcome } from '../src/server/service'
import { ManualClock } from '../src/server/clock'
import { LiveHub } from '../src/server/live/hub'
import { runReplay, type ReplayFile } from '../src/server/live/replay'
import { FixtureStore } from '../src/server/store'
import type { LiveUpdate } from '../src/shared/types'
import { FIX, readFix } from './helpers'

const events = readFix<GammaEvent[]>('final/live-events.json')

describe('soccer 1X2 (UCL final PSG vs Arsenal, real Polymarket legs)', () => {
  const m = primaryMarket(events[0]!)!

  it('combines the three Yes/No legs into PSG · Draw · Arsenal', () => {
    expect(m.outcomes.map((o) => o.label)).toEqual(['PSG', 'Draw', 'Arsenal'])
    expect(m.legs).toHaveLength(3)
    expect(m.kind).toBe('moneyline')
    expect(m.topics).toContain('soccer')
    expect(m.icon).toBe('soccer')
  })

  it('titles and labels are short and fit the firmware font', () => {
    const card = buildCard(rankMarkets([m], { walletPositions: [], openPaper: [], history: [], topics: [] }, 0)[0]!, 'live')
    expect(card.title).toBe('PSG vs Arsenal')
    expect(getTextWidth(card.title)).toBeLessThanOrEqual(TITLE_MAX_PX)
    expect(heroLabelFor(m, 0)).toBe('PSG')
    expect(heroLabelFor(m, 1)).toBe('DRAW')
    expect(heroLabelFor(m, 2)).toBe('ARSENAL')
  })

  it('the trophy market keeps its own title', () => {
    const t = primaryMarket(events[1]!)!
    const card = buildCard(rankMarkets([t], { walletPositions: [], openPaper: [], history: [], topics: [] }, 0)[0]!, 'live')
    expect(card.title).toBe('UEFA Champions League Winner')
    expect(t.outcomes.map((o) => o.label)).toEqual(['PSG', 'Arsenal'])
  })

  it('a wallet position on any leg ranks the combined market and sets the focus', () => {
    const pos = normalizePositions(readFix<{ data: never[] }>('final/positions-demo.json').data)
    const r = rankMarkets([primaryMarket(events[1]!)!, m], { walletPositions: pos, openPaper: [], history: [], topics: [] }, 0)
    expect(r[0]!.market.id).toBe(m.id)
    expect(r[0]!.reason.tier).toBe('wallet')
    expect(r[0]!.preferredOutcome).toBe(0)
  })

  it('voice targets resolve to the right outcome', () => {
    expect(matchOutcome(m, 'psg')).toBe(0)
    expect(matchOutcome(m, 'paris')).toBe(0)
    expect(matchOutcome(m, 'the draw')).toBe(1)
    expect(matchOutcome(m, 'arsenal')).toBe(2)
  })

  it('reads the clock like a fan', () => {
    const g = { slug: '', league: 'ucl', score: '0-1', live: true, ended: false, startTime: null }
    expect(soccerClock({ ...g, period: '1H', elapsed: '06:20' })).toBe("7'")
    expect(soccerClock({ ...g, period: '1H', elapsed: '46:30' })).toBe("45+2'")
    expect(soccerClock({ ...g, period: 'HT', elapsed: '' })).toBe('Half')
    expect(soccerClock({ ...g, period: '2H', elapsed: '91:10' })).toBe("90+2'")
    expect(soccerClock({ ...g, period: 'ET1', elapsed: '95:00' })).toBe("ET 96'")
    expect(soccerClock({ ...g, period: 'PEN', elapsed: '' })).toBe('Penalties')
    expect(factFor({ ...m, game: { ...g, period: '1H', elapsed: '06:20' } })).toBe("7' · 0–1")
  })

  it('short team names', () => {
    expect(shortTeamName('Paris Saint-Germain FC', 'psg')).toBe('PSG')
    expect(shortTeamName('Arsenal FC', 'ars')).toBe('Arsenal')
    expect(shortTeamName('AS Roma', 'rom')).toBe('Roma')
    expect(combinedMoneyline({ id: 'x', slug: 'x', title: 'A vs B', markets: [] })).toBeNull()
  })

  it('replays the real odds: goals, equalizer, shootout, PSG lift the trophy', async () => {
    const meta = readFix<{ t0: number }>('final/meta.json')
    const clock = new ManualClock(meta.t0)
    const store = new FixtureStore(clock, FIX, 'final')
    await store.init()
    const hub = new LiveHub(store)
    const out: LiveUpdate[] = []
    hub.subscribe((u) => out.push(u))
    const file = store.replay as ReplayFile
    runReplay(file, hub, 0, file.t0 + file.durationMs)
    const hl = out.filter((u) => u.highlight).map((u) => u.highlight!)
    expect(hl).toContain('Goal Arsenal 0–1')
    expect(hl).toContain('Goal PSG 1–1')
    expect(hl.some((h) => h.startsWith('Penalties'))).toBe(true)
    expect(hl).toContain('Final 1–1 (4–3 pens)')
    const trophy = store.get('33506-ml')!
    expect(trophy.outcomes[0]!.label).toBe('PSG')
    expect(trophy.outcomes[0]!.price).toBeGreaterThan(0.99)
    expect(store.get('507693-ml')!.outcomes[1]!.price).toBeGreaterThan(0.99) // regulation ended in a draw
  })
})
