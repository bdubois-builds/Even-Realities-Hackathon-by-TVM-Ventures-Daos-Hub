import { describe, expect, it } from 'vitest'
import type { Api } from '../src/client/api'
import { Controller } from '../src/client/glasses/controller'
import { Display } from '../src/client/glasses/display'
import type { GlassesHost } from '../src/client/glasses/host'
import type { Card, CashoutQuote, LiveUpdate, Market, PaperBet, PaperQuote, PortfolioSummary, UserEvent } from '../src/shared/types'

// The glasses controller under realistic timing: every bridge call takes a while (BLE), requests
// take a while (network), and the wearer does not wait for either before tapping again.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function market(id: string, title: string): Market {
  return {
    id,
    conditionId: `c-${id}`,
    eventId: `e-${id}`,
    eventSlug: id,
    eventTitle: title,
    question: title,
    kind: 'moneyline',
    group: null,
    outcomes: [
      { label: 'Bucks', tokenId: `${id}-0`, price: 0.5 },
      { label: 'Raptors', tokenId: `${id}-1`, price: 0.5 },
    ],
    volume24h: 1000,
    change1h: null,
    change1d: null,
    topics: ['nba'],
    icon: 'basketball',
    live: true,
    ended: false,
    closed: false,
    teams: [],
    game: { slug: id, league: 'nba', score: '10-8', period: 'Q1', elapsed: '05:00', live: true, ended: false, startTime: null },
    endDate: null,
  } as unknown as Market
}

const card = (id: string, title: string): Card => ({ kind: 'live', market: market(id, title), focus: 0, title, heroLabel: 'Bucks', fact: 'Q1 · 10–8', reason: { tier: 'popular', label: '' } })

function harness(opts: { bridgeMs?: number; quoteMs?: number; confirmMs?: number; cardMs?: number } = {}) {
  const bridge: string[] = []
  const calls: string[] = []
  const listeners = new Set<(e: never) => void>()
  const tick = () => sleep(opts.bridgeMs ?? 15)
  const host: GlassesHost = {
    kind: 'even',
    create: async () => (await tick(), bridge.push('create'), true),
    rebuild: async () => (await tick(), bridge.push('rebuild'), true),
    setText: async (_id, name) => (await tick(), bridge.push(`text:${name}`), true),
    setImage: async (_id, name) => (await tick(), bridge.push(`image:${name}`), true),
    audio: async (on) => (await tick(), bridge.push(on ? 'MIC ON' : 'MIC OFF'), true),
    exit: async () => (bridge.push('exit'), true),
    onEvent: (fn) => (listeners.add(fn as never), () => listeners.delete(fn as never)),
    getItem: async () => null,
    setItem: async () => undefined,
    userUid: async () => null,
  }
  const cards = [card('A', 'Bucks vs Raptors'), card('B', 'Thunder vs Pacers')]
  const bets: PaperBet[] = []
  let stream: { onUpdate: (u: LiveUpdate) => void; onUser?: (e: UserEvent) => void; open: boolean } | null = null
  const quoteFor = (marketId: string, outcomeIndex: number, stake: number): PaperQuote => ({
    quoteId: `q${calls.length}`,
    marketId,
    outcomeIndex,
    outcomeLabel: outcomeIndex ? 'Raptors' : 'Bucks',
    title: 'Bucks vs Raptors',
    stake,
    price: 0.5,
    shares: stake * 2,
    payout: stake * 2,
    expiresAt: Date.now() + 30_000,
  })
  const api = {
    settings: async () => ({ settings: { topics: [], defaultStake: 10 } }),
    presence: async (on: boolean) => (calls.push(`presence:${on}`), { ok: true }),
    telegramStatus: async () => ({ linked: false }),
    portfolio: async (): Promise<PortfolioSummary> => (calls.push('portfolio'), { bets } as unknown as PortfolioSummary),
    launch: async () => ({ mode: 'live', cards, generatedAt: 0 }),
    live: async () => ({ cards }),
    signals: async () => ({ cards }),
    card: async (id: string) => {
      calls.push(`card:${id}`)
      await sleep(opts.cardMs ?? 5)
      return { card: cards.find((c) => c.market.id === id)! }
    },
    curve: async () => ({ points: [0.4, 0.45, 0.5] }),
    event: async () => ({ ok: true }),
    quote: async (marketId: string, outcomeIndex: number, stake: number) => {
      calls.push(`quote:${marketId}:${outcomeIndex}:${stake}`)
      await sleep(opts.quoteMs ?? 20)
      return { quote: quoteFor(marketId, outcomeIndex, stake) }
    },
    confirm: async (quoteId: string) => {
      calls.push(`confirm:${quoteId}`)
      await sleep(opts.confirmMs ?? 20)
      const bet = { id: `b${bets.length}`, marketId: 'A', conditionId: 'c', eventId: 'e', title: 't', outcomeIndex: 0, outcomeLabel: 'Bucks', stake: 10, price: 0.5, shares: 20, placedAt: 0, source: 'tap', status: 'open', value: 10 } as PaperBet
      bets.push(bet)
      return { bet }
    },
    cashoutQuote: async (marketId: string): Promise<{ quote: CashoutQuote }> => {
      calls.push(`cashoutQuote:${marketId}`)
      return { quote: { quoteId: 'cq', marketId, outcomeIndex: 0, outcomeLabel: 'Bucks', title: 't', stake: 10, shares: 20, avgPrice: 0.5, price: 0.6, value: 12, pnl: 2, expiresAt: 0 } }
    },
    cashoutConfirm: async () => (calls.push('cashoutConfirm'), { sale: { marketId: 'A', outcomeIndex: 0, outcomeLabel: 'Bucks', title: 't', stake: 10, avgPrice: 0.5, price: 0.6, value: 12, pnl: 2, betIds: ['b0'], closedAt: 0 } }),
    stt: async () => (calls.push('stt'), { intent: { type: 'live' }, echo: 'Live games', via: 'rules', result: { action: 'none', message: 'ok' } }),
    stream: (_ids: string[], onUpdate: (u: LiveUpdate) => void, onUser?: (e: UserEvent) => void) => {
      calls.push('stream:open')
      const s = { onUpdate, onUser, open: true }
      stream = s
      return () => {
        s.open = false
        calls.push('stream:close')
      }
    },
    telegramShare: async () => ({ ok: true, target: 'party', message: '' }),
    saveSettings: async () => ({ settings: {}, handleResolved: null }),
  }
  const display = new Display(host)
  const ctl = new Controller(host, display, api as unknown as Api)
  return { ctl, display, bridge, calls, cards, bets, stream: () => stream }
}

describe('Controller: a tap confirms only what the wearer has seen', () => {
  it('ignores a second tap that arrives before the confirm screen is drawn', async () => {
    const h = harness({ bridgeMs: 40 })
    await h.ctl.start()
    // Two quick taps on the card: the second one lands while the confirm page is still being sent.
    const first = h.ctl.onGesture({ kind: 'tap' })
    await sleep(60)
    await h.ctl.onGesture({ kind: 'tap' })
    await first
    expect(h.calls.filter((c) => c.startsWith('confirm:'))).toHaveLength(0)
    expect(h.ctl.top.name).toBe('confirm')
    // Once it is on screen (and a moment has passed), one tap places the paper bet.
    await sleep(450)
    await h.ctl.onGesture({ kind: 'tap' })
    expect(h.calls.filter((c) => c.startsWith('confirm:'))).toHaveLength(1)
    expect(h.ctl.top.name).toBe('receipt')
  })

  it('quotes once for two taps, and never stacks two confirm screens', async () => {
    const h = harness({ quoteMs: 80 })
    await h.ctl.start()
    await Promise.all([h.ctl.onGesture({ kind: 'tap' }), h.ctl.onGesture({ kind: 'tap' })])
    expect(h.calls.filter((c) => c.startsWith('quote:'))).toHaveLength(1)
    expect(h.ctl.screens().filter((s) => s.name === 'confirm')).toHaveLength(1)
  })

  it('drops a quote for a card the wearer has already swiped away from', async () => {
    const h = harness({ quoteMs: 80 })
    await h.ctl.start()
    const tap = h.ctl.onGesture({ kind: 'tap' })
    await sleep(10)
    await h.ctl.onGesture({ kind: 'down' })
    await tap
    expect(h.ctl.top).toMatchObject({ name: 'cards', index: 1 })
  })

  it('sends a confirm once even if the wearer taps again while it is in flight', async () => {
    const h = harness({ confirmMs: 120 })
    await h.ctl.start()
    await h.ctl.onGesture({ kind: 'tap' })
    await sleep(450)
    await Promise.all([h.ctl.onGesture({ kind: 'tap' }), sleep(30).then(() => h.ctl.onGesture({ kind: 'tap' }))])
    expect(h.calls.filter((c) => c.startsWith('confirm:'))).toHaveLength(1)
    expect(h.ctl.top.name).toBe('receipt')
  })

  it('swipes on the confirm screen: up = next amount, down = other side', async () => {
    const h = harness()
    await h.ctl.start()
    await h.ctl.onGesture({ kind: 'tap' })
    await h.ctl.onGesture({ kind: 'up' })
    expect(h.calls.at(-1)).toBe('quote:A:0:25')
    await h.ctl.onGesture({ kind: 'down' })
    expect(h.calls.at(-1)).toBe('quote:A:1:25')
    const top = h.ctl.top
    expect(top.name === 'confirm' && top.quote.outcomeLabel).toBe('Raptors')
  })

  it('holding a paper bet turns the tap into a cash-out screen, itself armed', async () => {
    const h = harness()
    await h.ctl.start()
    h.cards[0]!.position = { outcomeIndex: 0, outcomeLabel: 'Bucks', stake: 10, shares: 20, avgPrice: 0.5, bets: 1 }
    await h.ctl.onGesture({ kind: 'tap' })
    expect(h.ctl.top.name).toBe('position')
    await h.ctl.onGesture({ kind: 'tap' }) // too early: just drawn
    expect(h.calls).not.toContain('cashoutConfirm')
    await sleep(450)
    await h.ctl.onGesture({ kind: 'tap' })
    expect(h.calls.filter((c) => c === 'cashoutConfirm')).toHaveLength(1)
    expect(h.ctl.top).toMatchObject({ name: 'result', head: 'Cashed out', pnl: 2 })
  })
})

describe('Controller: microphone', () => {
  it('ends with the mic off after a release that beats the Listening screen', async () => {
    const h = harness({ bridgeMs: 40 })
    await h.ctl.start()
    const hold = h.ctl.onGesture({ kind: 'hold' })
    await sleep(5)
    const release = h.ctl.onGesture({ kind: 'release' })
    await Promise.all([hold, release])
    await sleep(300)
    const mic = h.bridge.filter((c) => c.startsWith('MIC'))
    expect(mic.at(-1)).toBe('MIC OFF')
    expect(h.calls.filter((c) => c === 'stt')).toHaveLength(1)
  })

  it('closes the mic when the app leaves the foreground mid-sentence', async () => {
    const h = harness({ bridgeMs: 30 })
    await h.ctl.start()
    const hold = h.ctl.onGesture({ kind: 'hold' })
    await sleep(10)
    await h.ctl.onGesture({ kind: 'foreground', on: false })
    await hold
    await sleep(250)
    expect(h.bridge.filter((c) => c.startsWith('MIC')).at(-1)).toBe('MIC OFF')
    expect(h.ctl.top.name).not.toBe('listening')
    expect(h.calls).not.toContain('stt')
  })

  it('closes the mic when a firmware-menu pick interrupts listening', async () => {
    const h = harness()
    await h.ctl.start()
    await h.ctl.onGesture({ kind: 'hold' })
    await h.ctl.onGesture({ kind: 'menu', id: 5 })
    await sleep(120)
    expect(h.bridge.filter((c) => c.startsWith('MIC')).at(-1)).toBe('MIC OFF')
    expect(h.ctl.top.name).toBe('topics')
  })
})

describe('Controller: one app on screen at a time', () => {
  it('stops drawing and streaming on FOREGROUND_EXIT, redraws exactly once on FOREGROUND_ENTER', async () => {
    const h = harness()
    await h.ctl.start()
    await sleep(80)
    await h.ctl.onGesture({ kind: 'foreground', on: false })
    expect(h.display.isPaused).toBe(true)
    expect(h.calls).toContain('stream:close')
    expect(h.calls).toContain('presence:false')
    h.bridge.length = 0
    h.ctl.onUpdate({ marketId: 'A', prices: [0.7, 0.3], ts: 1 })
    await sleep(60)
    expect(h.bridge).toEqual([]) // nothing drawn while away
    await h.ctl.onGesture({ kind: 'foreground', on: true })
    await sleep(60)
    expect(h.bridge.filter((c) => c === 'rebuild')).toHaveLength(1)
    expect(h.calls.filter((c) => c === 'stream:open')).toHaveLength(2)
    expect(h.calls).toContain('presence:true')
  })

  it('draws nothing if the app leaves again while the return refresh is in flight', async () => {
    const h = harness({ cardMs: 150 })
    await h.ctl.start()
    await sleep(60)
    await h.ctl.onGesture({ kind: 'foreground', on: false })
    h.bridge.length = 0
    const enter = h.ctl.onGesture({ kind: 'foreground', on: true })
    await sleep(20)
    await h.ctl.onGesture({ kind: 'foreground', on: false })
    await enter
    await sleep(250)
    expect(h.bridge).toEqual([])
    expect(h.display.isPaused).toBe(true)
  })

  it('shows a bet that settled while the app was away as the one redraw on return', async () => {
    const h = harness()
    await h.ctl.start()
    await h.ctl.onGesture({ kind: 'tap' })
    await sleep(450)
    await h.ctl.onGesture({ kind: 'tap' }) // paper bet placed
    await h.ctl.onGesture({ kind: 'tap' }) // receipt: Done
    await h.ctl.onGesture({ kind: 'foreground', on: false })
    h.bets[0] = { ...h.bets[0]!, status: 'won', value: 20 }
    h.bridge.length = 0
    await h.ctl.onGesture({ kind: 'foreground', on: true })
    await sleep(60)
    expect(h.ctl.top).toMatchObject({ name: 'result', head: 'Paper bet won', pnl: 10 })
    expect(h.bridge.filter((c) => c === 'rebuild')).toHaveLength(1)
  })

  it('goes silent after the app is closed on the glasses', async () => {
    const h = harness()
    await h.ctl.start()
    await sleep(60)
    await h.ctl.onGesture({ kind: 'exit' })
    h.bridge.length = 0
    h.ctl.onUpdate({ marketId: 'A', prices: [0.9, 0.1], ts: 2 })
    await sleep(60)
    expect(h.bridge.filter((c) => !c.startsWith('MIC'))).toEqual([])
    expect(h.calls).toContain('presence:false')
    expect(h.stream()?.open).toBe(false)
  })
})

describe('Controller: live', () => {
  it('redraws a moving price at most once per second, a goal at once', async () => {
    const h = harness({ bridgeMs: 1 })
    await h.ctl.start()
    await sleep(80)
    h.bridge.length = 0
    for (let i = 0; i < 8; i++) {
      h.ctl.onUpdate({ marketId: 'A', prices: [0.5 + (i + 1) / 100, 0.5 - (i + 1) / 100], ts: i })
      await sleep(40)
    }
    await sleep(60)
    // One immediate draw; the seven that followed inside the same second are held back.
    expect(h.bridge.filter((c) => c === 'image:hero').length).toBeLessThanOrEqual(1)
    h.bridge.length = 0
    h.ctl.onUpdate({ marketId: 'A', highlight: 'Goal PSG 1–1', ts: 99 })
    await sleep(80)
    expect(h.bridge).toContain('text:fact')
  })

  it('shows a watch-party line from Telegram on that card', async () => {
    const h = harness()
    await h.ctl.start()
    await sleep(60)
    h.stream()!.onUser!({ type: 'social', marketId: 'A', text: '@gooner: $10 on Raptors' })
    await sleep(60)
    expect(h.display.current()!.texts.find((t) => t.name === 'fact')!.content).toBe('@gooner: $10 on Raptors')
  })
})
