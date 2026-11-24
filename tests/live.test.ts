import { describe, expect, it } from 'vitest'
import { ManualClock } from '../src/server/clock'
import { gameHighlight, LiveHub, MIN_INTERVAL_MS } from '../src/server/live/hub'
import { runReplay, type ReplayFile } from '../src/server/live/replay'
import { FixtureStore } from '../src/server/store'
import type { LiveUpdate } from '../src/shared/types'
import { FIX, meta, readFix } from './helpers'

async function setup() {
  const clock = new ManualClock(meta().t0)
  const store = new FixtureStore(clock, FIX, 'live')
  await store.init()
  const hub = new LiveHub(store)
  const out: LiveUpdate[] = []
  hub.subscribe((u) => out.push(u))
  return { store, hub, out, file: readFix<ReplayFile>('replay/live-replay.json') }
}

describe('live hub over the recorded Polymarket WebSocket replay', () => {
  it('emits at most one update per market per second', async () => {
    const { hub, out, file } = await setup()
    runReplay(file, hub, 0, file.t0 + file.durationMs)
    expect(out.length).toBeGreaterThan(20)
    const last = new Map<string, number>()
    for (const u of out) {
      const prev = last.get(u.marketId)
      if (prev != null) expect(u.ts - prev).toBeGreaterThanOrEqual(MIN_INTERVAL_MS)
      last.set(u.marketId, u.ts)
    }
  })

  it('only emits meaningful changes (≥1 pt, score/period, highlight)', async () => {
    const { hub, out, file } = await setup()
    runReplay(file, hub, 0, file.t0 + file.durationMs)
    const prev = new Map<string, LiveUpdate>()
    for (const u of out) {
      const p = prev.get(u.marketId)
      if (p?.prices && u.prices && !u.highlight) {
        const moved = u.prices.some((x, i) => Math.abs(x - p.prices![i]!) >= 0.01 - 1e-9)
        const gameChanged = JSON.stringify([u.game?.score, u.game?.period]) !== JSON.stringify([p.game?.score, p.game?.period])
        expect(moved || gameChanged).toBe(true)
      }
      if (u.prices) prev.set(u.marketId, u)
    }
  })

  it('is deterministic: two replays produce identical updates', async () => {
    const a = await setup()
    runReplay(a.file, a.hub, 0, a.file.t0 + a.file.durationMs)
    const b = await setup()
    runReplay(b.file, b.hub, 0, b.file.t0 + b.file.durationMs)
    expect(JSON.stringify(a.out)).toBe(JSON.stringify(b.out))
  })

  it('surfaces brief highlights for the demo game (Bucks vs Raptors)', async () => {
    const { hub, out, file, store } = await setup()
    runReplay(file, hub, 0, file.t0 + file.durationMs)
    const bucks = store.liveMarkets().find((m) => m.eventTitle === 'Bucks vs. Raptors')!
    const hl = out.filter((u) => u.marketId === bucks.id && u.highlight).map((u) => u.highlight)
    expect(hl.some((h) => /Tied|lead|swing/.test(h!))).toBe(true)
    expect(store.get(bucks.id)!.outcomes[0]!.price).toBeGreaterThan(0.75)
  })

  it('derives factual highlights', async () => {
    const { store } = await setup()
    const nfl = store.liveMarkets().find((m) => m.topics.includes('nfl'))!
    const g = { ...nfl.game!, score: '10-7', period: 'Q3' }
    expect(gameHighlight(nfl, g, { ...g, score: '17-7' })).toBe('Touchdown Bengals 17–7')
    expect(gameHighlight(nfl, g, { ...g, score: '10-10' })).toBe('Field goal Commanders 10–10')
    expect(gameHighlight(nfl, g, { ...g, ended: true, live: false })).toBe('Final 10–7')
  })
})
