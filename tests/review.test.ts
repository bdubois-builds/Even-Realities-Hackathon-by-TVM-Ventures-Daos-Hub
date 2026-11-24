import { connect } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/server/app'
import { makeBrain } from '../src/server/brain'
import { ManualClock } from '../src/server/clock'
import { loadConfig } from '../src/server/config'
import { openDb } from '../src/server/db'
import { LiveHub } from '../src/server/live/hub'
import type { Resolution } from '../src/server/polymarket/gamma'
import { matchOutcome, Service } from '../src/server/service'
import { FixtureStore } from '../src/server/store'
import { MockStt } from '../src/server/stt'
import { paperFill } from '../src/shared/guardrails'
import { parseIntent } from '../src/shared/intents'
import { TITLE_MAX_PX } from '../src/shared/layout'
import { measureText } from '../src/shared/render/font'
import { cleanTitle, compactNumber, fitMarketTitle, fits } from '../src/shared/title'
import type { LaunchPayload, Market, PaperBet, PortfolioSummary, UserEvent } from '../src/shared/types'
import { FIX, meta, readFix } from './helpers'

// Regression tests for the defects found in the pre-submission review.

const binary = (question: string, group: string | null = null, eventTitle = question) => ({ eventTitle, question, teams: [], kind: 'binary' as const, group })

describe('titles say what the market says', () => {
  it('never rounds a threshold away', () => {
    expect(compactNumber('60,000')).toBe('60k')
    expect(compactNumber('2,300')).toBe('2.3k')
    expect(compactNumber('1,650')).toBe('1.65k')
    expect(compactNumber('77,500')).toBe('77.5k')
    expect(compactNumber('1,000,000')).toBe('1M')
    expect(compactNumber('1,500,000')).toBe('1.5M')
    expect(fitMarketTitle(binary('Will Ethereum reach $2,300 in November?'), TITLE_MAX_PX)).toBe('ETH ≥ $2.3k in Nov')
    expect(fitMarketTitle(binary('Will Ethereum dip to $1,200 in November?'), TITLE_MAX_PX)).toBe('ETH ≤ $1.2k in Nov')
    expect(cleanTitle('reach 1,000,000 views')).toBe('reach 1M views')
  })

  it('keeps the date that tells two markets apart', () => {
    const a = fitMarketTitle(binary('Will Bitcoin dip to $50,000 in November?'), TITLE_MAX_PX)
    const b = fitMarketTitle(binary('Will Bitcoin dip to $50,000 by December 31, 2026?'), TITLE_MAX_PX)
    expect(a).toBe('BTC ≤ $50k in Nov')
    expect(b).toBe('BTC ≤ $50k by Dec 31')
  })

  it('does not mistake words for months or turn verbs into symbols', () => {
    expect(fitMarketTitle(binary('Will Topuria win by decision?'), TITLE_MAX_PX)).toBe('Topuria wins by decision')
    expect(fitMarketTitle(binary('Will Bayern win in Augsburg?'), TITLE_MAX_PX)).toBe('Bayern wins in Augsburg')
    expect(fitMarketTitle(binary('Will Alcaraz be beaten by Novak Djokovic?'), TITLE_MAX_PX)).toContain('by Novak Djokovic')
    expect(fitMarketTitle(binary('Will Duke win in March Madness?'), TITLE_MAX_PX)).toContain('March Madness')
    expect(fitMarketTitle(binary('Will Russia and Ukraine reach a ceasefire?'), TITLE_MAX_PX)).toBe('Russia and Ukraine reach a ceasefire')
    expect(fitMarketTitle(binary('Will Starship land on Mars before 2030?'), TITLE_MAX_PX)).toContain('before 2030')
  })

  it('drops filler before it would ever cut a sentence short', () => {
    for (const [q, want] of [
      ['Will Paris Saint-Germain win the 2026-27 UEFA Champions League Championship?', 'Paris Saint-Germain wins UEFA Champions League'],
      ['Will Alexandria Ocasio-Cortez win the 2028 Democratic presidential nomination?', 'Alexandria Ocasio-Cortez wins Democratic nomination'],
    ] as const) {
      const t = fitMarketTitle(binary(q), TITLE_MAX_PX)
      expect(t).toBe(want)
      expect(fits(t, TITLE_MAX_PX)).toBe(true)
    }
  })

  it('draws ≤ ≥ and accented names in the card font', () => {
    const style = { size: 16, tracking: 2 }
    expect(measureText('≤', style)).toBeGreaterThan(measureText(' ', style))
    expect(measureText('BODØ/GLIMT', style)).toBe(measureText('BODO/GLIMT', style))
    expect(measureText('ŚWIĄTEK', style)).toBe(measureText('SWIATEK', style))
  })
})

describe('voice parsing', () => {
  it('only shares on an explicit request', () => {
    for (const t of ['share it', 'share', 'post my bet to the group', 'send it to telegram', 'share my cash out', 'post it in the watch party']) expect(parseIntent(t).type, t).toBe('share')
    for (const t of ['will Trump post on Truth Social', 'will Tesla share price hit 500', 'is the Washington Post going to be sold']) expect(parseIntent(t).type, t).not.toBe('share')
  })

  it('does not turn questions into bets', () => {
    for (const t of ['is this a good bet', 'how much did I put on PSG', 'what place are the Bucks in', 'did PSG come back']) expect(parseIntent(t).type, t).not.toBe('bet')
    expect(parseIntent('bet ten on PSG')).toMatchObject({ type: 'bet', stake: 10, outcome: 'psg' })
    expect(parseIntent('put twenty-five dollars on the Raptors')).toMatchObject({ type: 'bet', stake: 25, outcome: 'raptors' })
  })

  it('keeps the side when it comes before the market', () => {
    expect(parseIntent('buy no on bitcoin above 100k')).toMatchObject({ type: 'bet', outcome: 'no', market: 'bitcoin above 100k' })
    expect(parseIntent('bet ten on yes')).toMatchObject({ type: 'bet', outcome: 'yes', market: null })
  })

  it('"what\'s the score" is about the game on screen', () => {
    expect(parseIntent("what's the score")).toEqual({ type: 'ask', query: 'score' })
  })

  it('going to another game is a lookup, never a bet', () => {
    expect(parseIntent('take me to Chiefs Bills')).toEqual({ type: 'ask', query: 'chiefs bills' })
    expect(parseIntent('switch to the Rangers game')).toEqual({ type: 'ask', query: 'rangers' })
    expect(parseIntent('pull up Juventus Manchester')).toEqual({ type: 'ask', query: 'juventus manchester' })
    expect(parseIntent('go to live games')).toEqual({ type: 'live' })
    expect(parseIntent('go back')).toEqual({ type: 'back' })
    expect(parseIntent('take me to my portfolio')).toEqual({ type: 'portfolio' })
  })

  it('a word both teams share never picks a side', () => {
    const m = {
      outcomes: [{ label: 'Jets' }, { label: 'Patriots' }],
      teams: [
        { name: 'New York Jets', alias: 'Jets', abbr: 'nyj' },
        { name: 'New England Patriots', alias: 'Patriots', abbr: 'ne' },
      ],
    } as unknown as Market
    expect(matchOutcome(m, 'new england')).toBe(1)
    expect(matchOutcome(m, 'new york')).toBe(0)
    expect(matchOutcome(m, 'the jets')).toBe(0)
    expect(matchOutcome(m, 'new')).toBeNull()
    const derby = {
      outcomes: [{ label: 'Man United' }, { label: 'Man City' }],
      teams: [
        { name: 'Manchester United', alias: 'Man United', abbr: 'mun' },
        { name: 'Manchester City', alias: 'Man City', abbr: 'mci' },
      ],
    } as unknown as Market
    expect(matchOutcome(derby, 'manchester city')).toBe(1)
    expect(matchOutcome(derby, 'manchester')).toBeNull()
  })
})

describe('paper maths', () => {
  it('fills exact share counts and pays what it stores', () => {
    expect(paperFill(7, 0.28).shares).toBe(25)
    for (const [stake, price] of [
      [1, 0.029],
      [10, 0.13],
      [25, 0.515],
    ] as const) {
      const f = paperFill(stake, price)
      expect(f.payout).toBe(f.shares)
    }
  })
})

describe('backend hardening', () => {
  let base = ''
  let port = 0
  let clock: ManualClock
  let store: FixtureStore
  let service: Service
  let close = () => {}
  const logs: string[] = []
  const resolutions = new Map<string, Map<string, Resolution>>()
  const events: Array<{ uid: string; e: UserEvent }> = []

  beforeAll(async () => {
    const cfg = { ...loadConfig({}), demo: 'replay' as const, demoScenario: 'live' as const, rateSessionsPerMin: 25 }
    clock = new ManualClock(meta().t0)
    store = new FixtureStore(clock, FIX, 'live')
    await store.init()
    const persona = readFix<{ wallet: string; topics: never[]; defaultStake: number; handle: string }>('demo-persona.json')
    service = new Service(openDb(':memory:'), store, clock, makeBrain(cfg), { demo: true, demoPersona: persona, resolve: async (id) => resolutions.get(id) ?? new Map() })
    service.onUserEvent((uid, e) => events.push({ uid, e }))
    const mock = new MockStt()
    const server = createApp({ cfg, service, hub: new LiveHub(store), stt: mock, mockStt: mock, log: (l) => logs.push(l) })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    port = (server.address() as AddressInfo).port
    base = `http://127.0.0.1:${port}`
    close = () => server.close()
  })
  afterAll(() => close())

  const session = async () => {
    const r = await fetch(`${base}/v1/session`, { method: 'POST', body: JSON.stringify({ evenUid: '1001' }) })
    const { token, userId } = (await r.json()) as { token: string; userId: string }
    const call = async <T>(method: string, path: string, body?: unknown) => {
      const res = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: res.status, json: (await res.json()) as T }
    }
    return { token, userId, call }
  }

  it('survives a request target that is not a URL', async () => {
    const raw = await new Promise<string>((resolve, reject) => {
      const s = connect(port, '127.0.0.1', () => s.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'))
      let buf = ''
      s.on('data', (d) => (buf += d))
      s.on('end', () => resolve(buf))
      s.on('error', reject)
    })
    expect(raw).toMatch(/^HTTP\/1\.1 400/)
    expect((await fetch(`${base}/v1/health`)).status).toBe(200) // still alive
  })

  it('never hands out an existing account for a claimed Even uid', async () => {
    const a = await session()
    const b = await session() // same claimed uid
    expect(b.userId).not.toBe(a.userId)
    await a.call('PUT', '/v1/settings', { walletAddress: '0x' + 'a'.repeat(40) })
    expect((await b.call<{ settings: { walletAddress: string | null } }>('GET', '/v1/settings')).json.settings.walletAddress).not.toBe('0x' + 'a'.repeat(40))
  })

  it('answers bad input with 400, not 500', async () => {
    const { call } = await session()
    const id = (await call<LaunchPayload>('GET', '/v1/launch')).json.cards[0]!.market.id
    expect((await call('GET', `/v1/markets/${id}/curve?focus=abc`)).status).toBe(400)
    expect((await call('PUT', '/v1/settings', { walletAddress: 5 })).status).toBe(400)
    expect((await call('POST', '/v1/intent', { text: 5 })).status).toBe(400)
    expect((await call('POST', '/v1/ask', { query: {} })).status).toBe(400)
    expect((await call('GET', '/v1/markets/%E0%A4%A/card')).status).toBe(400)
    expect(logs.filter((l) => l.startsWith('error')).length).toBe(0)
  })

  it('rate-limits session minting', async () => {
    let limited = 0
    for (let i = 0; i < 40; i++) if ((await fetch(`${base}/v1/session`, { method: 'POST', body: '{}' })).status === 429) limited++
    expect(limited).toBeGreaterThan(0)
  })

  it('settles from the resolution of the market itself, including a void refund', async () => {
    // Two users created directly: the HTTP limiter above is already spent for this minute.
    const a = service.createSession().userId
    const b = service.createSession().userId
    // Two games still in the balance (a lopsided one would settle on price alone).
    const [m, other] = store.liveMarkets().filter((x) => !x.ended && !x.closed && x.outcomes.every((o) => o.price > 0.1 && o.price < 0.9)) as [Market, Market]
    const place = (uid: string, idx: number): PaperBet => {
      const q = service.quote(uid, m.id, idx, 10, 'tap')
      if (!('quote' in q)) throw new Error('no quote')
      const r = service.confirm(uid, q.quote.quoteId, 'tap')
      if (!('bet' in r)) throw new Error('not placed')
      return r.bet
    }
    const win = place(a, 0)
    const lose = place(b, 1)
    // Still trading: nothing is looked up.
    resolutions.set(m.eventId, new Map([[m.conditionId, { closed: true, prices: [1, 0] }]]))
    expect(await service.settleResolved()).toBe(0)
    // The game ended but the store never saw a decisive price: Polymarket's resolution decides.
    store.applyGame(m.id, { ...m.game!, live: false, ended: true })
    expect(service.settleMarket(m.id)).toBe(0)
    expect(await service.settleResolved()).toBe(2)
    expect(await service.settleResolved()).toBe(0)
    const pa = (await service.portfolio(a)) as PortfolioSummary
    const pb = (await service.portfolio(b)) as PortfolioSummary
    expect(pa.bets.find((x) => x.id === win.id)).toMatchObject({ status: 'won', value: win.shares })
    expect(pb.bets.find((x) => x.id === lose.id)).toMatchObject({ status: 'lost', value: 0 })
    expect(events.filter((x) => x.e.type === 'settled').map((x) => x.uid).sort()).toEqual([a, b].sort())
    // A finished market takes no bets and no cash-out.
    expect(service.quote(a, m.id, 0, 10, 'tap')).toMatchObject({ block: { code: 'MARKET_CLOSED' } })

    // Voided market: the stake comes back.
    clock.advance(21_000)
    const c = service.createSession().userId
    const q = service.quote(c, other.id, 0, 10, 'tap')
    if (!('quote' in q)) throw new Error('no quote')
    const placed = service.confirm(c, q.quote.quoteId, 'tap')
    if (!('bet' in placed)) throw new Error('not placed')
    store.applyGame(other.id, { ...other.game!, live: false, ended: true })
    resolutions.set(other.eventId, new Map([[placed.bet.conditionId, { closed: true, prices: [0.5, 0.5] }]]))
    expect(await service.settleResolved()).toBe(1)
    const pc = await service.portfolio(c)
    expect(pc.bets[0]).toMatchObject({ status: 'void', value: 10 })
    expect(pc.paper.realizedPnl).toBe(0)
  })

  it('takes no new bet on a side priced as already decided', () => {
    const uid = service.createSession().userId
    const m = store.liveMarkets().find((x) => !x.ended && !x.closed && x.outcomes.length === 2 && x.outcomes.every((o) => o.price > 0.1 && o.price < 0.9))!
    expect(service.quote(uid, m.id, 0, 10, 'tap')).toHaveProperty('quote')
    store.applyPrice(m.id, 0, 0.995, clock.now()) // the other side is now 0.5¢
    expect(service.quote(uid, m.id, 0, 10, 'tap')).toMatchObject({ block: { code: 'MARKET_CLOSED', message: 'Already decided' } })
    expect(service.quote(uid, m.id, 1, 10, 'tap')).toMatchObject({ block: { code: 'MARKET_CLOSED', message: 'Already decided' } })
  })
})
