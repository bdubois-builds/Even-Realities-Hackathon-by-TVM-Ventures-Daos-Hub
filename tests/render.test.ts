import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { getTextWidth } from '@evenrealities/pretext'
import { buildCard } from '../src/shared/cards'
import { rankMarkets } from '../src/shared/ranking'
import { Gray4 } from '../src/shared/render/canvas'
import { ICON_KEYS, drawIcon } from '../src/shared/render/icons'
import { encodePng } from '../src/shared/render/png'
import { curveScene, heroScene, monotoneSample } from '../src/shared/render/scenes'
import { blockedPage, cardPage, confirmPage, listeningPage, loadingPage, menuPage, messagePage, portfolioPage, receiptPage, topicsPage } from '../src/client/glasses/pages'
import type { Page } from '../src/client/glasses/display'
import { liveMarkets, meta } from './helpers'

function decodePng(png: Uint8Array) {
  expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const dv = new DataView(png.buffer, png.byteOffset)
  const w = dv.getUint32(16)
  const h = dv.getUint32(20)
  let o = 8
  const idat: Uint8Array[] = []
  while (o < png.length) {
    const len = dv.getUint32(o)
    const type = String.fromCharCode(...png.slice(o + 4, o + 8))
    if (type === 'IDAT') idat.push(png.slice(o + 8, o + 8 + len))
    o += 12 + len
  }
  const raw = inflateSync(Buffer.concat(idat))
  return { w, h, raw }
}

const card = buildCard(rankMarkets(liveMarkets(), { walletPositions: [], openPaper: [], history: [], topics: [] }, meta().t0)[0]!, 'live')
const quote = { quoteId: 'q', marketId: card.market.id, outcomeIndex: 0, outcomeLabel: 'Bengals', title: 't', stake: 10, price: 0.735, shares: 13.6, payout: 13.6, expiresAt: 0 }
const bet = { id: 'b', marketId: card.market.id, conditionId: 'c', eventId: 'e', title: 't', outcomeIndex: 0, outcomeLabel: 'Bengals', stake: 10, price: 0.735, shares: 13.6, placedAt: 0, source: 'tap' as const, status: 'open' as const, value: 10 }
const portfolio = { paper: { openCount: 1, openStake: 10, openValue: 11, realizedPnl: 0, todaySpent: 10, dailyCap: 100 }, wallet: { address: null, handle: null, positions: [], totalValue: 0, resolved: false }, bets: [bet] }

const pages: Array<[string, Page]> = [
  ['card', cardPage({ card, index: 0, total: 8, curve: [0.6, 0.62, 0.7, 0.735], pulse: 1, highlight: null, delta: 0.04, root: true })],
  ['card-highlight', cardPage({ card, index: 3, total: 8, curve: [0.6, 0.7], pulse: 0, highlight: 'Touchdown Bengals 17–7', delta: null, root: false })],
  ['confirm', confirmPage(quote, card, null)],
  ['receipt', receiptPage(bet, 1)],
  ['receipt-share', receiptPage(bet, 0, 'ready')],
  ['receipt-shared', receiptPage(bet, 1, 'done', 'Shared to Final watch party')],
  ['blocked', blockedPage({ ok: false, code: 'COOLDOWN', message: 'Cool-down 14s', retryInSec: 14 }, 0.3)],
  ['listening', listeningPage({ secondsLeft: 9, levels: [0.1, 0.5, 0.9], hold: true, phase: 'listening' })],
  ['thinking', listeningPage({ secondsLeft: 0, levels: [0], hold: false, phase: 'thinking', echo: 'Bet $10 bucks' })],
  ['portfolio', portfolioPage(portfolio)],
  ['menu', menuPage()],
  ['topics', topicsPage(['nba'])],
  ['message', messagePage('Nothing live', 'Check back soon')],
  ['loading', loadingPage()],
]

describe('glasses pages respect G2 firmware limits', () => {
  it.each(pages)('%s', (_name, p) => {
    const textCount = p.texts.length + (p.list ? 1 : 0)
    expect(textCount + p.images.length).toBeLessThanOrEqual(12)
    expect(textCount).toBeLessThanOrEqual(8)
    expect(p.images.length).toBeLessThanOrEqual(4)
    const capture = p.texts.filter((t) => t.capture).length + (p.list ? 1 : 0)
    expect(capture).toBe(1)
    const ids = [...p.texts.map((t) => t.id), ...p.images.map((i) => i.id), ...(p.list ? [p.list.id] : [])]
    expect(new Set(ids).size).toBe(ids.length)
    const z = [...p.texts.map((t) => t.z), ...p.images.map((i) => i.z), ...(p.list ? [p.list.z] : [])]
    expect(new Set(z).size).toBe(z.length)
    for (const t of p.texts) {
      expect(t.name.length).toBeLessThanOrEqual(16)
      expect(t.x + t.w).toBeLessThanOrEqual(576)
      expect(t.y + t.h).toBeLessThanOrEqual(288)
      expect(t.content.length).toBeLessThanOrEqual(1000)
      if (t.color != null) expect(t.color).toBeGreaterThanOrEqual(0)
      if (t.color != null) expect(t.color).toBeLessThanOrEqual(4)
      if (!t.capture) {
        const inner = t.h - 2 * ((t.padding ?? 0) + (t.border ?? 0))
        expect(inner, `${t.name} would show a scrollbar`).toBeGreaterThanOrEqual(27)
        expect(getTextWidth(t.content), `${t.name}: "${t.content}"`).toBeLessThanOrEqual(t.w - 2 * ((t.padding ?? 0) + (t.border ?? 0)))
      }
    }
    for (const i of p.images) {
      expect(i.w).toBeGreaterThanOrEqual(20)
      expect(i.w).toBeLessThanOrEqual(288)
      expect(i.h).toBeGreaterThanOrEqual(20)
      expect(i.h).toBeLessThanOrEqual(144)
      expect(i.frame.w).toBe(i.w)
      expect(i.frame.h).toBe(i.h)
    }
    if (p.list) {
      expect(p.list.items.length).toBeLessThanOrEqual(20)
      for (const it of p.list.items) expect(it.length).toBeLessThanOrEqual(64)
    }
    for (const m of p.menu) expect(new TextEncoder().encode(m.name).length).toBeLessThanOrEqual(32)
  })

  it('bet screens always show PAPER', () => {
    for (const name of ['confirm', 'receipt', 'blocked', 'portfolio']) {
      const p = pages.find(([n]) => n === name)![1]
      expect(p.texts.some((t) => t.content.includes('PAPER')), name).toBe(true)
    }
  })

  it('glance budget: ≤ ~8 short words of copy outside the footer', () => {
    for (const [name, p] of pages.filter(([n]) => n.startsWith('card') || ['confirm', 'receipt', 'blocked'].includes(n))) {
      const words = p.texts.filter((t) => t.name !== 'foot' && t.name !== 'evt').flatMap((t) => t.content.trim().split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)))
      expect(words.length, `${name}: ${words.join(' ')}`).toBeLessThanOrEqual(10)
    }
  })
})

describe('renderer', () => {
  it('encodes valid greyscale PNGs of the right size', () => {
    const g = heroScene({ p: 0.735, label: 'Bengals', icon: 'football', delta: 0.04 })
    const { w, h, raw } = decodePng(encodePng(g.toGray8(), g.w, g.h, 1))
    expect([w, h]).toEqual([288, 144])
    expect(raw.length).toBe((288 + 1) * 144)
  })
  it('renders deterministically', () => {
    const a = curveScene({ points: [0.4, 0.5, 0.45, 0.6], pulse: 1 }).toLevels()
    const b = curveScene({ points: [0.4, 0.5, 0.45, 0.6], pulse: 1 }).toLevels()
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
  })
  it('uses the 16-level range and lights pixels', () => {
    const g = heroScene({ p: 0.5, label: 'Yes', icon: 'crypto', delta: null })
    const lv = g.toLevels()
    expect(Math.max(...lv)).toBe(15)
    expect(new Set(lv).size).toBeGreaterThan(8)
    expect(g.litPixels()).toBeGreaterThan(1500)
  })
  it('every topic icon draws', () => {
    for (const k of ICON_KEYS) {
      const g = new Gray4(40, 40)
      drawIcon(g, k, 0, 0, 40)
      expect(g.litPixels(), k).toBeGreaterThan(80)
    }
  })
  it('monotone curve never overshoots', () => {
    const ys = [0.2, 0.8, 0.8, 0.3]
    for (const v of monotoneSample(ys, 100)) {
      expect(v).toBeGreaterThanOrEqual(0.2 - 1e-9)
      expect(v).toBeLessThanOrEqual(0.8 + 1e-9)
    }
  })
})
