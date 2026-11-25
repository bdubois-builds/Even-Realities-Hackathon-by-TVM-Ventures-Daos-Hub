import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardFact, cardPage, positionPage, positionPnl, resultPage } from '../src/client/glasses/pages'
import { createApp } from '../src/server/app'
import { makeBrain } from '../src/server/brain'
import { ManualClock } from '../src/server/clock'
import { loadConfig } from '../src/server/config'
import { openDb } from '../src/server/db'
import { LiveHub } from '../src/server/live/hub'
import { Service } from '../src/server/service'
import { FixtureStore } from '../src/server/store'
import { MockStt } from '../src/server/stt'
import { saleValue } from '../src/shared/guardrails'
import { parseIntent } from '../src/shared/intents'
import type { Card, CashoutQuote, CashoutResult, LaunchPayload, PaperBet, PortfolioSummary, UserEvent } from '../src/shared/types'
import { FIX, meta, readFix } from './helpers'

// Closing the loop on a paper bet: live position on the card → cash out with one
// explicit tap → or settlement when the game ends. Same guardrail contract as betting.

let base = ''
let clock: ManualClock
let store: FixtureStore
let service: Service
let hub: LiveHub
let close = () => {}

beforeAll(async () => {
  const cfg = { ...loadConfig({}), demo: 'replay' as const, demoScenario: 'live' as const }
  clock = new ManualClock(meta().t0)
  store = new FixtureStore(clock, FIX, 'live')
  await store.init()
  const persona = readFix<{ wallet: string; topics: never[]; defaultStake: number; handle: string }>('demo-persona.json')
  service = new Service(openDb(':memory:'), store, clock, makeBrain(cfg), { demo: true, demoPersona: persona })
  hub = new LiveHub(store)
  const mock = new MockStt()
  const server = createApp({ cfg, service, hub, stt: mock, mockStt: mock, log: () => {} })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  close = () => server.close()
})
afterAll(() => close())

async function session() {
  const { token } = (await (await fetch(`${base}/v1/session`, { method: 'POST', body: '{}' })).json()) as { token: string }
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> =>
    (await (await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })).json()) as T
  return { token, call }
}

async function bet(call: Awaited<ReturnType<typeof session>>['call'], marketId: string, outcomeIndex: number, stake: number): Promise<PaperBet> {
  const q = await call<{ quote: { quoteId: string } }>('POST', '/v1/paper/quote', { marketId, outcomeIndex, stake })
  return (await call<{ bet: PaperBet }>('POST', '/v1/paper/confirm', { quoteId: q.quote.quoteId, confirmation: 'tap' })).bet
}

describe('cash out', () => {
  it('shows the position on the card, then closes it with one explicit tap', async () => {
    const { call } = await session()
    const first = (await call<LaunchPayload>('GET', '/v1/launch')).cards[0]!
    const id = first.market.id
    expect(first.position ?? null).toBeNull()
    const placed = await bet(call, id, 0, 10)

    // The card now carries the position and focuses the side that was backed.
    const card = (await call<LaunchPayload>('GET', '/v1/launch')).cards[0]!
    expect(card.market.id).toBe(id)
    expect(card.position).toMatchObject({ outcomeIndex: 0, stake: 10, bets: 1, shares: placed.shares })
    expect(card.focus).toBe(0)

    // Price runs 12 points in our favour.
    const entry = placed.price
    store.applyPrice(id, 0, entry + 0.12, clock.now())
    const q = (await call<{ quote: CashoutQuote }>('POST', '/v1/paper/cashout/quote', { marketId: id })).quote
    expect(q).toMatchObject({ outcomeIndex: 0, stake: 10, shares: placed.shares })
    expect(q.price).toBeCloseTo(entry + 0.12, 5)
    expect(q.value).toBe(saleValue([placed.shares], entry + 0.12))
    expect(q.pnl).toBeCloseTo(q.value - 10, 2)
    expect(q.pnl).toBeGreaterThan(0)
    // The card the wearer was looking at shows exactly the amount the cash-out screen offers.
    const moved = (await call<{ card: Card }>('GET', `/v1/markets/${id}/card`)).card
    expect(positionPnl(moved)).toBe(q.pnl)

    // No tap, no cash-out.
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/cashout/confirm', { quoteId: q.quoteId })).block.code).toBe('NO_CONFIRM')
    expect((await call<PortfolioSummary>('GET', '/v1/portfolio')).paper.openCount).toBe(1)
    const sale = (await call<{ sale: CashoutResult }>('POST', '/v1/paper/cashout/confirm', { quoteId: q.quoteId, confirmation: 'tap' })).sale
    expect(sale).toMatchObject({ stake: 10, value: q.value, pnl: q.pnl, betIds: [placed.id] })
    // Single-use, and the position is gone.
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/cashout/confirm', { quoteId: q.quoteId, confirmation: 'tap' })).block.code).toBe('UNKNOWN_QUOTE')
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/cashout/quote', { marketId: id })).block.code).toBe('NO_POSITION')
    const pf = await call<PortfolioSummary>('GET', '/v1/portfolio')
    expect(pf.paper).toMatchObject({ openCount: 0, realizedPnl: q.pnl })
    expect(pf.bets[0]).toMatchObject({ status: 'sold', value: q.value })
    expect((await call<{ card: Card }>('GET', `/v1/markets/${id}/card`)).card.position ?? null).toBeNull()
    // A buy quote can never be used to cash out, and the reverse.
    clock.advance(21_000)
    const buy = await call<{ quote: { quoteId: string } }>('POST', '/v1/paper/quote', { marketId: id, outcomeIndex: 0, stake: 5 })
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/cashout/confirm', { quoteId: buy.quote.quoteId, confirmation: 'tap' })).block.code).toBe('UNKNOWN_QUOTE')
  })

  it('re-quotes when the price moved, and adds up several bets on the same side', async () => {
    const { call } = await session()
    const id = (await call<LaunchPayload>('GET', '/v1/launch')).cards[0]!.market.id
    store.applyPrice(id, 0, 0.5, clock.now())
    const a = await bet(call, id, 0, 10)
    clock.advance(21_000)
    const b = await bet(call, id, 0, 25)
    const card = (await call<{ card: Card }>('GET', `/v1/markets/${id}/card`)).card
    expect(card.position).toMatchObject({ stake: 35, bets: 2, shares: Math.round((a.shares + b.shares) * 100) / 100 })
    const q = (await call<{ quote: CashoutQuote }>('POST', '/v1/paper/cashout/quote', { marketId: id })).quote
    store.applyPrice(id, 0, 0.6, clock.now()) // 10 points away from the quote
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/cashout/confirm', { quoteId: q.quoteId, confirmation: 'tap' })).block.code).toBe('PRICE_MOVED')
    const q2 = (await call<{ quote: CashoutQuote }>('POST', '/v1/paper/cashout/quote', { marketId: id })).quote
    // Two bets, one position: the card, the quote and the sale all show the same cent.
    const held = (await call<{ card: Card }>('GET', `/v1/markets/${id}/card`)).card
    expect(held.position?.lots).toEqual([a.shares, b.shares])
    expect(positionPnl(held)).toBe(q2.pnl)
    const sale = (await call<{ sale: CashoutResult }>('POST', '/v1/paper/cashout/confirm', { quoteId: q2.quoteId, confirmation: 'tap' })).sale
    expect(sale.betIds.sort()).toEqual([a.id, b.id].sort())
    expect(sale.value).toBeCloseTo(a.shares * 0.6 + b.shares * 0.6, 1)
    expect(sale.value).toBe(q2.value)
    expect(sale.pnl).toBeGreaterThan(0)
  })

  it('voice only opens the cash-out screen', async () => {
    const { call } = await session()
    const id = (await call<LaunchPayload>('GET', '/v1/launch')).cards[0]!.market.id
    expect((await call<{ result: { action: string; message: string } }>('POST', '/v1/intent', { text: 'cash out', marketId: id })).result).toMatchObject({ action: 'none', message: 'No open paper bet' })
    await bet(call, id, 0, 10)
    const r = (await call<{ intent: { type: string }; result: { action: string; quote: CashoutQuote } }>('POST', '/v1/intent', { text: 'cash out', marketId: id }))
    expect(r.intent.type).toBe('cashout')
    expect(r.result.action).toBe('cashout')
    expect(r.result.quote.stake).toBe(10)
    // Still open until the tap.
    expect((await call<PortfolioSummary>('GET', '/v1/portfolio')).paper.openCount).toBe(1)
  })

  it('parses cash-out phrases without stealing bets or "back"', () => {
    for (const t of ['cash out', 'Cash me out.', 'sell it', 'sell my position', 'close my bet', 'take profit', 'take the profits']) expect(parseIntent(t).type, t).toBe('cashout')
    expect(parseIntent('close this').type).toBe('back')
    expect(parseIntent('bet ten on PSG').type).toBe('bet')
    expect(parseIntent('take the Bucks for 10').type).toBe('bet')
  })
})

describe('settlement', () => {
  it('records won/lost when the game ends and tells the owner once over the stream', async () => {
    const { call, token } = await session()
    const other = await session()
    const id = (await call<LaunchPayload>('GET', '/v1/launch')).cards[0]!.market.id
    store.applyPrice(id, 0, 0.5, clock.now())
    const win = await bet(call, id, 0, 10)
    const lose = await bet(other.call, id, 1, 10)

    // Open the wearer's live stream and collect its `user` events.
    const ctrl = new AbortController()
    const res = await fetch(`${base}/v1/stream?markets=${id}&token=${token}`, { signal: ctrl.signal })
    const reader = res.body!.getReader()
    const seen: UserEvent[] = []
    const pump = (async () => {
      let buf = ''
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }))
        if (done) return
        buf += new TextDecoder().decode(value)
        for (const m of buf.matchAll(/event: user\ndata: (.+)\n\n/g)) seen.push(JSON.parse(m[1]!) as UserEvent)
        buf = buf.slice(buf.lastIndexOf('\n\n') + 2)
      }
    })()

    // Not decided yet: nothing settles.
    expect(service.settleMarket(id)).toBe(0)
    store.applyPrice(id, 0, 0.995, clock.now())
    const game = store.get(id)!.game!
    store.applyGame(id, { ...game, live: false, ended: true })
    // Every open bet on the market settles (these two, plus one left open by an earlier test's user).
    expect(service.settleMarket(id)).toBeGreaterThanOrEqual(2)
    expect(service.settleMarket(id)).toBe(0) // idempotent
    await new Promise((r) => setTimeout(r, 150))
    ctrl.abort()
    await pump
    // Only this wearer's bet arrives on this wearer's stream.
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ type: 'settled', bet: { id: win.id, status: 'won', value: win.shares } })

    const mine = await call<PortfolioSummary>('GET', '/v1/portfolio')
    expect(mine.bets[0]).toMatchObject({ status: 'won', value: win.shares })
    expect(mine.paper.realizedPnl).toBeCloseTo(win.shares - 10, 2)
    const theirs = await other.call<PortfolioSummary>('GET', '/v1/portfolio')
    expect(theirs.bets.find((b) => b.id === lose.id)).toMatchObject({ status: 'lost', value: 0 })
    // A finished market can't be cashed out or bet on.
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/cashout/quote', { marketId: id })).block.code).toBe('MARKET_CLOSED')
  })
})

describe('glasses pages for positions', () => {
  const card = (): Card => {
    const m = structuredClone(store.liveMarkets()[0]!)
    m.live = true
    m.ended = false
    m.outcomes = m.outcomes.map((o, i) => ({ ...o, price: i === 0 ? 0.27 : 0.73 }))
    return { kind: 'live', market: m, focus: 0, title: 'PSG vs Arsenal', heroLabel: 'PSG', fact: "66' · 1–1", reason: { tier: 'paper', label: 'Your paper bet' }, position: { outcomeIndex: 0, outcomeLabel: 'PSG', stake: 10, shares: 76.92, avgPrice: 0.13, bets: 1 } }
  }

  it('turns the fact into score + how you are doing, and the tap into Cash out', () => {
    const c = card()
    expect(positionPnl(c)).toBe(10.77)
    expect(cardFact(c)).toBe("66' · 1–1 · You ▲$10.77")
    const page = cardPage({ card: c, index: 0, total: 1, curve: [0.13, 0.27], pulse: 0, highlight: null, delta: null, root: true })
    expect(page.texts.find((t) => t.name === 'foot')!.content).toContain('● Cash out')
    c.market.outcomes[0]!.price = 0.05
    expect(cardFact(c)).toBe("66' · 1–1 · You ▼$6.15")
    c.position = null
    expect(cardFact(c)).toBe("66' · 1–1")
    expect(cardPage({ card: c, index: 0, total: 1, curve: [0.13, 0.27], pulse: 0, highlight: null, delta: null, root: true }).texts.find((t) => t.name === 'foot')!.content).toContain('● Paper bet')
  })

  it('a goal takes over the curve image, not the layout', () => {
    const c = card()
    const calm = cardPage({ card: c, index: 0, total: 1, curve: [0.13, 0.27], pulse: 0, highlight: null, delta: null, root: true })
    const goal = cardPage({ card: c, index: 0, total: 1, curve: [0.13, 0.27], pulse: 0, highlight: 'Goal PSG 1–1', delta: null, root: true, burst: { word: 'Goal', sub: 'PSG 1–1', phase: 0 } })
    expect(goal.images.map((i) => i.name)).toEqual(calm.images.map((i) => i.name))
    expect(goal.images[1]!.key).toMatch(/^burst\|Goal/)
    expect(goal.images[1]!.frame.litPixels()).toBeGreaterThan(500)
  })

  it('cash-out and result screens stay within the G2 limits and always say PAPER', () => {
    const q: CashoutQuote = { quoteId: 'q', marketId: 'm', outcomeIndex: 0, outcomeLabel: 'PSG', title: 'PSG vs Arsenal', stake: 10, shares: 76.92, avgPrice: 0.13, price: 0.27, value: 20.76, pnl: 10.76, expiresAt: 0 }
    for (const page of [positionPage(q, null), positionPage(q, 'Price moved · tap again'), resultPage({ head: 'Cashed out', pnl: 10.76, detail: '$10 on PSG → $20.76', pulse: 1, share: 'ready', shareNote: null }), resultPage({ head: 'Paper bet lost', pnl: -10, detail: '$10 on PSG at 13¢', pulse: 0, share: 'off', shareNote: null })]) {
      expect(page.texts.filter((t) => t.capture)).toHaveLength(1)
      expect(page.texts.length + page.images.length).toBeLessThanOrEqual(12)
      expect(page.images.length).toBeLessThanOrEqual(4)
      expect(page.texts.find((t) => t.name === 'chip')!.content.trim()).toBe('PAPER')
    }
    expect(positionPage(q, null).texts.find((t) => t.name === 'fact')!.content).toBe('$10 at 13¢ → 27¢ now')
    expect(positionPage(q, null).texts.find((t) => t.name === 'foot')!.content).toBe('● Cash out   ▼ Bet more   ●● Back')
  })
})
