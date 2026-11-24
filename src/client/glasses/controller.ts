import { changeFor, factFor } from '../../shared/cards'
import { STAKE_STEPS } from '../../shared/guardrails'
import { cents, money } from '../../shared/format'
import type { Card, CashoutQuote, GuardrailBlock, LiveUpdate, Market, PaperBet, PaperQuote, PortfolioSummary, Topic, UserEvent } from '../../shared/types'
import type { Api, VoiceAction, VoiceResult } from '../api'
import type { Display, Page } from './display'
import type { GlassesHost } from './host'
import { toGesture, type Gesture } from './input'
import {
  blockedPage,
  burstFor,
  cardPage,
  confirmPage,
  listeningPage,
  loadingPage,
  menuPage,
  MENU_ITEMS,
  messagePage,
  portfolioPage,
  positionPage,
  receiptPage,
  resultPage,
  topicsPage,
  type ShareState,
} from './pages'
import { MAX_MS, Recorder } from './voice'

export type CardSource = 'now' | 'live' | 'signals' | 'answer'

export type Screen =
  | { name: 'loading'; text?: string }
  | { name: 'cards'; source: CardSource; cards: Card[]; index: number }
  | { name: 'menu' }
  | { name: 'topics' }
  | { name: 'portfolio'; data: PortfolioSummary }
  /** `armedAt`: from when a tap confirms. Never before the screen has been drawn and seen. */
  | { name: 'confirm'; quote: PaperQuote; card: Card; note: string | null; busy: boolean; source: 'tap' | 'voice'; armedAt: number }
  | { name: 'receipt'; bet: PaperBet; pulse: number; share: ShareState; shareNote: string | null }
  /** Cash-out confirm for the open paper position on `card`. */
  | { name: 'position'; quote: CashoutQuote; card: Card; note: string | null; busy: boolean; armedAt: number }
  /** A paper bet closed: cashed out, won or lost. */
  | { name: 'result'; head: string; pnl: number; detail: string; betId: string | null; pulse: number; share: ShareState; shareNote: string | null }
  /** `retry`: the bet that hit the cool-down, offered again with one tap once it has passed. */
  | { name: 'blocked'; block: GuardrailBlock; until: number | null; total: number; retry: { card: Card; outcomeIndex: number; stake: number; source: 'tap' | 'voice' } | null }
  | { name: 'listening'; hold: boolean; startedAt: number; phase: 'listening' | 'thinking'; echo: string | null }
  | { name: 'message'; head: string; detail: string }

export interface ControllerEvents {
  onScreen?: (s: Screen, stack: Screen[]) => void
  onBet?: (b: PaperBet) => void
  /** The paper ledger changed some other way (cash-out, settlement). */
  onLedger?: () => void
  onVoice?: (r: VoiceResult) => void
}

const HIGHLIGHT_MS = 4500
const CURVE_MIN_REDRAW_MS = 3000
/** How long a goal / final takes over the curve, and when its rays move once. */
const BURST_MS = 3200
const BURST_PHASE_MS = 900
/** A watch-party line stays a little longer than a score highlight: it has a name to read. */
const SOCIAL_MS = 6500
/** After the final whistle, the card shows FINAL first; the bet's result follows. */
const RESULT_DELAY_MS = 2600
/** Live price redraws: at most one per second of REAL time, whatever the replay speed. */
const LIVE_RENDER_MIN_MS = 1000
/** A confirm screen takes its confirming tap this long after it is fully drawn, not before. */
const CONFIRM_ARM_MS = 350
/** On FOREGROUND_ENTER the redraw does not wait longer than this for fresh data. */
const ENTER_REFRESH_MAX_MS = 1500

export class Controller {
  private stack: Screen[] = [{ name: 'loading' }]
  private topics: Topic[] = []
  private defaultStake = 10
  private curves = new Map<string, number[]>()
  private shownCurve = new Map<string, { pts: number[]; at: number; pulse: number }>()
  private baseline = new Map<string, number>()
  private highlight = new Map<string, { text: string; until: number }>()
  private burst = new Map<string, { word: string; sub: string; at: number }>()
  /** Paper bets this wearer has open, so a result that landed while the app was away is shown on return. */
  private openBets = new Set<string>()
  private lastLiveRender = 0
  private liveRenderQueued = false
  /** A card tap is being quoted: further taps wait for its answer. */
  private opening = false
  private micOn = false
  /** The live stream is not delivering: cards say OFFLINE instead of LIVE. */
  private streamDown = false
  private enterGen = 0
  private moved = new Set<string>()
  private closeStream: (() => void) | null = null
  private streamKey = ''
  private recorder = new Recorder()
  private ticker: ReturnType<typeof setInterval> | null = null
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private foreground = true
  private unsubscribe: (() => void) | null = null
  private now: () => number = () => Date.now()
  /** Telegram linked on the phone → the receipt offers "▼ Share to Telegram". */
  private telegramLinked = false

  constructor(
    private host: GlassesHost,
    private display: Display,
    private api: Api,
    private events: ControllerEvents = {},
  ) {}

  get top(): Screen {
    return this.stack[this.stack.length - 1]!
  }

  screens(): readonly Screen[] {
    return this.stack
  }

  async start(): Promise<void> {
    this.unsubscribe = this.host.onEvent((e) => {
      const pcm = e.audioEvent?.audioPcm
      if (pcm) this.onAudio(pcm)
      const g = toGesture(e)
      if (g) void this.onGesture(g)
    })
    await this.render()
    try {
      const s = await this.api.settings()
      this.topics = s.settings.topics
      this.defaultStake = s.settings.defaultStake
    } catch {
      /* defaults */
    }
    void this.api.presence(true).catch(() => undefined)
    void this.refreshTelegram()
    void this.api
      .portfolio()
      .then((p) => p.bets.filter((b) => b.status === 'open').forEach((b) => this.openBets.add(b.id)))
      .catch(() => undefined)
    await this.loadRoot()
  }

  async refreshTelegram(): Promise<void> {
    try {
      this.telegramLinked = (await this.api.telegramStatus()).linked
    } catch {
      this.telegramLinked = false
    }
  }

  /** Called by the phone companion right after linking. */
  setTelegramLinked(on: boolean): void {
    this.telegramLinked = on
    const t = this.top
    if ((t.name === 'receipt' || t.name === 'result') && t.share === 'off' && on) {
      t.share = 'ready'
      void this.render()
    }
  }

  private async shareReceipt(): Promise<void> {
    const s = this.top
    if ((s.name !== 'receipt' && s.name !== 'result') || s.share !== 'ready') return
    s.share = 'sending'
    await this.render()
    const r = await this.api.telegramShare(s.name === 'receipt' ? s.bet.id : (s.betId ?? undefined)).catch(() => null)
    if (this.top !== s) return
    s.share = r?.ok ? 'done' : 'failed'
    s.shareNote = r?.ok ? `Shared to ${r.target ?? 'Telegram'}` : (r?.message ?? 'Share failed')
    console.log(`[oddsup] telegram share ${r?.ok ? 'ok' : 'failed'} target="${r?.target ?? ''}"`)
    await this.render()
  }

  /** Launch: straight into the single best live market (or top signal), no dashboard. */
  async loadRoot(): Promise<void> {
    try {
      const launch = await this.api.launch()
      if (!launch.cards.length) {
        this.stack = [{ name: 'message', head: 'Nothing to show', detail: 'Pick topics on your phone' }]
      } else {
        for (const c of launch.cards) this.baseline.set(c.market.id, c.market.outcomes[c.focus]!.price)
        this.stack = [{ name: 'cards', source: 'now', cards: launch.cards, index: 0 }]
        console.log(`[oddsup] launch mode=${launch.mode} first="${launch.cards[0]!.title}" reason="${launch.cards[0]!.reason.label}"`)
      }
    } catch (err) {
      console.warn('[oddsup] launch failed', err)
      this.stack = [{ name: 'message', head: 'Offline', detail: 'Backend unreachable · tap to retry' }]
    }
    this.syncStream()
    await this.render()
    void this.ensureCurve()
  }

  // ------------------------------------------------------------------ input
  async onGesture(g: Gesture): Promise<void> {
    if (g.kind === 'foreground') return g.on ? this.enterForeground() : this.exitForeground()
    if (g.kind === 'exit') return this.cleanup()
    // Input can only reach an app that is on screen. The simulator sends
    // FOREGROUND_EXIT after a firmware-menu pick while the app stays visible, so
    // an input while paused counts as FOREGROUND_ENTER: refresh once, then act.
    if (!this.foreground) await this.enterForeground()
    if (g.kind === 'menu') {
      // A firmware-menu pick while listening must not leave the mic open behind the new screen.
      if (this.top.name === 'listening') await this.cancelListening(false)
      return this.openMenuItem(g.id)
    }
    const s = this.top
    console.log(`[oddsup] gesture=${g.kind} screen=${s.name}`)

    if (s.name === 'listening') {
      if (g.kind === 'release' || g.kind === 'tap') return this.finishListening()
      if (g.kind === 'double') return this.cancelListening()
      return
    }
    if (g.kind === 'hold') return this.startListening(true)
    if (g.kind === 'release') return

    switch (s.name) {
      case 'cards':
        if (g.kind === 'down') return this.moveCard(1)
        if (g.kind === 'up') return s.index === 0 ? this.push({ name: 'menu' }) : this.moveCard(-1)
        if (g.kind === 'tap') return s.cards[s.index]?.position ? this.openPosition() : this.betFromCard()
        if (g.kind === 'double') return this.back()
        return
      case 'position':
        if (g.kind === 'tap') return this.confirmCashout()
        if (g.kind === 'down') return this.betMore()
        if (g.kind === 'double') return this.back()
        return
      case 'result':
        if (g.kind === 'down' && s.share === 'ready') return this.shareReceipt()
        if (g.kind === 'tap' || g.kind === 'double') return this.back()
        return
      case 'menu':
        if (g.kind === 'select') return this.openMenuItem(MENU_ITEMS[g.index]?.id ?? 2, true)
        if (g.kind === 'double') return this.back()
        return
      case 'topics':
        if (g.kind === 'select') return this.toggleTopic(g.index)
        if (g.kind === 'double') return this.back()
        return
      case 'confirm':
        if (g.kind === 'tap') return this.confirmBet()
        if (g.kind === 'up') return this.changeStake()
        if (g.kind === 'down') return this.changeSide()
        if (g.kind === 'double') return this.back()
        return
      case 'receipt':
        if (g.kind === 'down' && s.share === 'ready') return this.shareReceipt()
        if (g.kind === 'tap' || g.kind === 'double') return this.back()
        return
      case 'blocked':
        if (g.kind === 'tap' && s.retry && s.until != null && this.now() >= s.until) return this.retryBlocked(s)
        if (g.kind === 'tap' || g.kind === 'double') return this.back()
        return
      case 'message':
        // At the root (nothing loaded yet) a tap retries; a double tap is still the way out.
        if (g.kind === 'tap') return this.stack.length === 1 ? this.loadRoot() : this.back()
        if (g.kind === 'double') return this.back()
        return
      case 'portfolio':
        if (g.kind === 'up') return this.push({ name: 'menu' })
        if (g.kind === 'double' || g.kind === 'tap') return this.back()
        return
      default:
        return
    }
  }

  private async back(): Promise<void> {
    if (this.stack.length <= 1) {
      // Launch screen: hand over to the firmware's exit confirmation dialog.
      console.log('[oddsup] system exit dialog')
      await this.display.call('exit', () => this.host.exit(true))
      return
    }
    this.stack.pop()
    this.syncStream()
    await this.render()
  }

  private async push(s: Screen): Promise<void> {
    this.stack.push(s)
    this.syncStream()
    await this.render()
  }

  private async replaceTop(s: Screen): Promise<void> {
    this.stack[this.stack.length - 1] = s
    this.syncStream()
    await this.render()
  }

  private async openMenuItem(id: number, fromList = false): Promise<void> {
    console.log(`[oddsup] menu item=${MENU_ITEMS.find((m) => m.id === id)?.name ?? id} via=${fromList ? 'list' : 'firmware'}`)
    if (this.top.name === 'menu') this.stack.pop()
    if (id === 1) return this.startListening(false)
    // A menu destination replaces the previous one: one double tap always leads back to the launch card.
    this.stack = this.stack.slice(0, 1)
    switch (id) {
      case 2:
        return this.loadRoot()
      case 3:
        return this.openList('live')
      case 4:
        return this.openList('signals')
      case 5:
        return this.push({ name: 'topics' })
      case 6:
        return this.openPortfolio()
    }
  }

  /**
   * Show "Loading…" at once, then swap in what the request returned. If the wearer left the
   * loading screen in the meantime, the late answer is dropped instead of landing on another screen.
   */
  private async loadInto(load: () => Promise<Screen>, offline: string): Promise<boolean> {
    const wait: Screen = { name: 'loading', text: 'Loading…' }
    await this.push(wait)
    const next = await load().catch((): Screen => ({ name: 'message', head: 'Offline', detail: offline }))
    if (this.top !== wait) {
      const i = this.stack.indexOf(wait)
      if (i >= 0) this.stack.splice(i, 1)
      return false
    }
    await this.replaceTop(next)
    return true
  }

  private async openList(source: 'live' | 'signals'): Promise<void> {
    const shown = await this.loadInto(async () => {
      const { cards } = source === 'live' ? await this.api.live() : await this.api.signals()
      if (!cards.length) return { name: 'message', head: source === 'live' ? 'Nothing live' : 'No signals', detail: 'Check back soon' }
      for (const c of cards) if (!this.baseline.has(c.market.id)) this.baseline.set(c.market.id, c.market.outcomes[c.focus]!.price)
      return { name: 'cards', source, cards, index: 0 }
    }, 'Try again in a moment')
    if (shown) void this.ensureCurve()
  }

  private async openPortfolio(): Promise<void> {
    await this.loadInto(async () => ({ name: 'portfolio', data: await this.api.portfolio() }), 'Portfolio unavailable')
  }

  private async toggleTopic(index: number): Promise<void> {
    const { TOPICS } = await import('../../shared/types')
    const t = TOPICS[index]
    if (!t) return
    this.topics = this.topics.includes(t) ? this.topics.filter((x) => x !== t) : [...this.topics, t]
    await this.render()
    void this.api.saveSettings({ topics: this.topics }).catch(() => undefined)
  }

  private async moveCard(delta: number): Promise<void> {
    const s = this.top
    if (s.name !== 'cards') return
    s.index = (s.index + delta + s.cards.length) % s.cards.length
    const c = s.cards[s.index]!
    void this.api.event(c.market.id, 'view').catch(() => undefined)
    await this.render()
    void this.ensureCurve()
  }

  // ------------------------------------------------------------------ paper bets
  private currentCard(): Card | null {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const s = this.stack[i]!
      if (s.name === 'cards') return s.cards[s.index] ?? null
      if (s.name === 'confirm' || s.name === 'position') return s.card
    }
    return null
  }

  private async betFromCard(): Promise<void> {
    const from = this.top
    const c = this.currentCard()
    if (!c || this.opening) return
    if (c.market.ended || c.market.closed) return // a finished market takes no bet (its footer offers none)
    this.opening = true
    try {
      void this.api.event(c.market.id, 'tap').catch(() => undefined)
      const r = await this.api.quote(c.market.id, c.focus, this.defaultStake, 'tap').catch(() => null)
      // The wearer swiped on or backed out while the quote was in flight: it is no longer what they asked for.
      if (this.top !== from || this.currentCard() !== c) return
      if (!r) return await this.push({ name: 'message', head: 'Offline', detail: 'Could not quote' })
      if ('block' in r) return await this.push(this.blockedScreen(r.block, { card: c, outcomeIndex: c.focus, stake: this.defaultStake, source: 'tap' }))
      await this.showConfirm({ name: 'confirm', quote: r.quote, card: c, note: null, busy: false, source: 'tap', armedAt: Infinity })
    } finally {
      this.opening = false
    }
  }

  /**
   * Put a confirm (or cash-out) screen up and arm it only once it has been drawn: a second tap that
   * was already on its way can never confirm a screen the wearer has not seen.
   */
  private async showConfirm(s: Extract<Screen, { name: 'confirm' | 'position' }>, replace = false): Promise<void> {
    s.armedAt = Infinity
    await (replace ? this.replaceTop(s) : this.push(s))
    if (this.top === s) s.armedAt = this.now() + CONFIRM_ARM_MS
  }

  private blockedScreen(block: GuardrailBlock, retry: Extract<Screen, { name: 'blocked' }>['retry'] = null): Screen {
    const total = block.retryInSec ?? 0
    return { name: 'blocked', block, until: block.retryInSec ? this.now() + block.retryInSec * 1000 : null, total, retry: block.code === 'COOLDOWN' ? retry : null }
  }

  /** The cool-down has passed: one tap goes straight back to the confirm screen for the same bet. */
  private async retryBlocked(s: Extract<Screen, { name: 'blocked' }>): Promise<void> {
    const want = s.retry
    if (!want || this.opening) return
    this.opening = true
    try {
      const r = await this.api.quote(want.card.market.id, want.outcomeIndex, want.stake, want.source).catch(() => null)
      if (this.top !== s) return
      if (!r) return await this.replaceTop({ name: 'message', head: 'Offline', detail: 'Could not quote' })
      if ('block' in r) return await this.replaceTop(this.blockedScreen(r.block, want))
      await this.showConfirm({ name: 'confirm', quote: r.quote, card: want.card, note: null, busy: false, source: want.source, armedAt: Infinity }, true)
    } finally {
      this.opening = false
    }
  }

  /** ▲ on the confirm screen: next amount ($5 → $10 → $25 → $50 → $5; a spoken $20 goes on to $25). */
  private changeStake(): Promise<void> {
    const s = this.top
    if (s.name !== 'confirm') return Promise.resolve()
    const stake = STAKE_STEPS.find((x) => x > s.quote.stake) ?? STAKE_STEPS[0]!
    return this.requoteConfirm(s.quote.outcomeIndex, stake)
  }

  /** ▼ on the confirm screen: next side of the same market (PSG → Draw → Arsenal, or Yes ↔ No). */
  private changeSide(): Promise<void> {
    const s = this.top
    if (s.name !== 'confirm') return Promise.resolve()
    return this.requoteConfirm((s.quote.outcomeIndex + 1) % s.card.market.outcomes.length, s.quote.stake)
  }

  private async requoteConfirm(outcomeIndex: number, stake: number): Promise<void> {
    const s = this.top
    if (s.name !== 'confirm' || s.busy) return
    s.busy = true
    s.armedAt = Infinity // what is on screen is about to change: no confirming tap until it has
    const r = await this.api.quote(s.quote.marketId, outcomeIndex, stake, s.source).catch(() => null)
    s.busy = false
    if (this.top !== s) return
    if (r && 'quote' in r) {
      s.quote = r.quote
      s.note = null
    } else s.note = r ? r.block.message : 'Offline · try again'
    await this.render()
    if (this.top === s) s.armedAt = this.now() + CONFIRM_ARM_MS
  }

  /** The ONLY path that places a paper bet: an explicit tap on the confirm screen. */
  private async confirmBet(): Promise<void> {
    const s = this.top
    if (s.name !== 'confirm' || s.busy) return
    if (this.now() < s.armedAt) return void console.log('[oddsup] tap ignored: confirm not on screen yet')
    // `busy` stays set until this screen is replaced: a second tap can never re-send the quote.
    s.busy = true
    const r = await this.api.confirm(s.quote.quoteId, 'tap').catch(() => null)
    if (!r) {
      s.busy = false
      // A timeout does not say whether the server placed it: send the wearer to the ledger, not to a false "no".
      return this.top === s ? this.replaceTop({ name: 'message', head: 'No answer', detail: 'Check Portfolio before betting again' }) : undefined
    }
    if ('block' in r) {
      console.log(`[oddsup] confirm blocked code=${r.block.code}`)
      if (r.block.code === 'PRICE_MOVED' || r.block.code === 'QUOTE_EXPIRED') {
        const q = await this.api.quote(s.quote.marketId, s.quote.outcomeIndex, s.quote.stake, s.source).catch(() => null)
        if (q && 'quote' in q) {
          s.quote = q.quote
          s.note = `${r.block.message} · tap again`
          s.busy = false
          if (this.top !== s) return
          s.armedAt = Infinity
          await this.render()
          if (this.top === s) s.armedAt = this.now() + CONFIRM_ARM_MS
          return
        }
      }
      s.busy = false
      return this.top === s ? this.replaceTop(this.blockedScreen(r.block, { card: s.card, outcomeIndex: s.quote.outcomeIndex, stake: s.quote.stake, source: s.source })) : undefined
    }
    console.log(`[oddsup] paper bet placed stake=${r.bet.stake} outcome="${r.bet.outcomeLabel}" price=${r.bet.price}`)
    this.events.onBet?.(r.bet)
    this.openBets.add(r.bet.id)
    await Promise.all([this.refreshTelegram(), this.refreshPosition(r.bet.marketId)])
    const receipt: Screen = { name: 'receipt', bet: r.bet, pulse: 0, share: this.telegramLinked ? 'ready' : 'off', shareNote: null }
    // If the wearer backed out while the confirm was in flight, the bet still happened: show it.
    await (this.top === s ? this.replaceTop(receipt) : this.push(receipt))
    this.pulseLater()
  }

  /** One extra frame ~0.7 s after a receipt/result appears (ring or underline widens once). */
  private pulseLater(): void {
    this.later(() => {
      const t = this.top
      if ((t.name === 'receipt' || t.name === 'result') && !t.pulse) {
        t.pulse = 1
        void this.render()
      }
    }, 700)
  }

  // ------------------------------------------------------------------ cash out
  /** Re-read the user's paper position on a market into every card that shows it. */
  private async refreshPosition(marketId: string): Promise<void> {
    const cards: Card[] = []
    for (const s of this.stack) if (s.name === 'cards') for (const c of s.cards) if (c.market.id === marketId) cards.push(c)
    if (!cards.length) return
    const fresh = await this.api
      .card(marketId, cards[0]!.focus)
      .then((r) => r.card)
      .catch(() => null)
    if (fresh) for (const c of cards) c.position = fresh.position ?? null
  }

  /** Tap on a card where you hold a paper bet: what closing it now would return. */
  private async openPosition(): Promise<void> {
    const from = this.top
    const card = this.currentCard()
    if (!card || this.opening) return
    this.opening = true
    try {
      const r = await this.api.cashoutQuote(card.market.id, card.position?.outcomeIndex).catch(() => null)
      if (this.top !== from || this.currentCard() !== card) return
      if (!r) return await this.push({ name: 'message', head: 'Offline', detail: 'Could not quote' })
      if ('block' in r) {
        // The position is gone (settled or closed elsewhere): drop the stale marker and say so.
        card.position = null
        return await this.push({ name: 'message', head: r.block.message, detail: 'Nothing was changed' })
      }
      await this.showConfirm({ name: 'position', quote: r.quote, card, note: null, busy: false, armedAt: Infinity })
    } finally {
      this.opening = false
    }
  }

  /** "▼ Bet more" on the cash-out screen: swap it for the regular bet confirm. */
  private async betMore(): Promise<void> {
    const s = this.top
    if (s.name !== 'position' || s.busy) return
    const r = await this.api.quote(s.quote.marketId, s.quote.outcomeIndex, this.defaultStake, 'tap').catch(() => null)
    if (this.top !== s) return
    if (!r) return this.replaceTop({ name: 'message', head: 'Offline', detail: 'Could not quote' })
    if ('block' in r) return this.replaceTop(this.blockedScreen(r.block, { card: s.card, outcomeIndex: s.quote.outcomeIndex, stake: this.defaultStake, source: 'tap' }))
    await this.showConfirm({ name: 'confirm', quote: r.quote, card: s.card, note: null, busy: false, source: 'tap', armedAt: Infinity }, true)
  }

  /** The ONLY path that closes a paper bet early: an explicit tap on the cash-out screen. */
  private async confirmCashout(): Promise<void> {
    const s = this.top
    if (s.name !== 'position' || s.busy) return
    if (this.now() < s.armedAt) return void console.log('[oddsup] tap ignored: cash-out not on screen yet')
    s.busy = true
    const r = await this.api.cashoutConfirm(s.quote.quoteId, 'tap').catch(() => null)
    if (!r) {
      s.busy = false
      return this.top === s ? this.replaceTop({ name: 'message', head: 'No answer', detail: 'Check Portfolio before trying again' }) : undefined
    }
    if ('block' in r) {
      console.log(`[oddsup] cashout blocked code=${r.block.code}`)
      if (r.block.code === 'PRICE_MOVED' || r.block.code === 'QUOTE_EXPIRED') {
        const q = await this.api.cashoutQuote(s.quote.marketId, s.quote.outcomeIndex).catch(() => null)
        if (q && 'quote' in q) {
          s.quote = q.quote
          s.note = `${r.block.message} · tap again`
          s.busy = false
          if (this.top !== s) return
          s.armedAt = Infinity
          await this.render()
          if (this.top === s) s.armedAt = this.now() + CONFIRM_ARM_MS
          return
        }
      }
      s.busy = false
      return this.top === s ? this.replaceTop({ name: 'message', head: r.block.message, detail: 'Nothing was changed' }) : undefined
    }
    const sale = r.sale
    console.log(`[oddsup] cashed out stake=${sale.stake} value=${sale.value} pnl=${sale.pnl} outcome="${sale.outcomeLabel}"`)
    this.events.onLedger?.()
    for (const id of sale.betIds) this.openBets.delete(id)
    await Promise.all([this.refreshTelegram(), this.refreshPosition(sale.marketId)])
    const done: Screen = {
      name: 'result',
      head: 'Cashed out',
      pnl: sale.pnl,
      detail: `${money(sale.stake)} on ${sale.outcomeLabel} → ${money(sale.value, { cents: true })}`,
      betId: sale.betIds[0] ?? null,
      pulse: 0,
      share: this.telegramLinked ? 'ready' : 'off',
      shareNote: null,
    }
    await (this.top === s ? this.replaceTop(done) : this.push(done))
    this.pulseLater()
  }

  /** The stream says one of this wearer's paper bets settled: show the result once. */
  private onUserEvent(e: UserEvent): void {
    if (!this.foreground) return
    if (e.type === 'social') {
      // A friend backed a side in the Telegram watch party: one line on that market's card.
      console.log(`[oddsup] watch party market=${e.marketId}`)
      this.highlight.set(e.marketId, { text: e.text, until: this.now() + SOCIAL_MS })
      this.later(() => void this.renderIfShowing(e.marketId), SOCIAL_MS + 50)
      return void this.renderIfShowing(e.marketId)
    }
    const b = e.bet
    console.log(`[oddsup] paper bet settled status=${b.status} pnl=${(b.value - b.stake).toFixed(2)}`)
    this.events.onLedger?.()
    this.openBets.delete(b.id)
    for (const s of this.stack) if (s.name === 'cards') for (const c of s.cards) if (c.market.id === b.marketId) c.position = null
    // Let the final whistle land on the card first, then show what it meant for the bet.
    this.later(() => this.showResult(b), RESULT_DELAY_MS)
  }

  /** "Paper bet won/lost" for a settled bet. Never interrupts speaking or a confirm in progress. */
  private showResult(b: PaperBet): void {
    const t = this.top.name
    if (t === 'listening' || t === 'confirm' || t === 'position' || t === 'result') return
    void this.push({
      name: 'result',
      head: b.status === 'won' ? 'Paper bet won' : 'Paper bet lost',
      pnl: Math.round((b.value - b.stake) * 100) / 100,
      detail: `${money(b.stake)} on ${b.outcomeLabel} at ${cents(b.price)}`,
      betId: b.id,
      pulse: 0,
      share: this.telegramLinked ? 'ready' : 'off',
      shareNote: null,
    }).then(() => this.pulseLater())
  }

  // ------------------------------------------------------------------ voice
  /** Simulator voice-test trigger: run the full voice pipeline with an armed demo utterance. */
  async voiceTest(): Promise<void> {
    if (this.top.name === 'listening') return
    await this.startListening(false)
    this.later(() => void this.finishListening(), 1200)
  }

  /**
   * Mic on/off through the display's serialized bridge queue, so calls reach the glasses in the
   * order they were asked for: a quick release can never end with "off" followed by a late "on".
   */
  private mic(on: boolean): Promise<unknown> {
    if (this.micOn === on) return Promise.resolve()
    this.micOn = on
    return this.display.call(on ? 'mic on' : 'mic off', () => this.host.audio(on)).catch(() => undefined)
  }

  private async startListening(hold: boolean): Promise<void> {
    if (this.recorder.active || this.top.name === 'listening') return
    this.recorder.start(this.now())
    const screen: Screen = { name: 'listening', hold, startedAt: this.now(), phase: 'listening', echo: null }
    // Open the mic first (it queues ahead of the page draw): the first word is not lost to a redraw.
    void this.mic(true)
    await this.push(screen)
    // Released, cancelled or backgrounded while the page was being drawn: there is nothing to tick for.
    const top: Screen = this.stack[this.stack.length - 1]!
    if (top !== screen || top.name !== 'listening' || top.phase !== 'listening' || !this.recorder.active) return
    this.stopTicker()
    this.ticker = setInterval(() => {
      const s = this.top
      if (s.name !== 'listening' || s.phase !== 'listening') return
      if (this.recorder.elapsed(this.now()) >= MAX_MS) return void this.finishListening()
      void this.render()
    }, 500)
  }

  /** Stop recording and close the mic without sending anything (the screen is handled by the caller). */
  private abortListening(): Promise<unknown> {
    this.stopTicker()
    this.recorder.cancel()
    return this.mic(false)
  }

  private onAudio(pcm: Uint8Array): void {
    if (!this.recorder.active) return
    if (this.recorder.push(pcm, this.now())) void this.finishListening()
  }

  private stopTicker(): void {
    if (this.ticker) clearInterval(this.ticker)
    this.ticker = null
  }

  private async cancelListening(render = true): Promise<void> {
    void this.abortListening()
    if (render) return this.back()
    if (this.top.name === 'listening') this.stack.pop()
  }

  private async finishListening(): Promise<void> {
    const s = this.top
    if (s.name !== 'listening' || s.phase !== 'listening') return
    // Set first, synchronously: a second release or tap cannot send the audio twice.
    s.phase = 'thinking'
    this.stopTicker()
    const wav = this.recorder.stop()
    void this.mic(false)
    const card = this.currentCard()
    // Upload while "Thinking…" is being drawn, not after.
    const pending = this.api.stt(wav, card?.market.id ?? null, card?.focus ?? null).catch(() => null)
    await this.render()
    const r = await pending
    if (this.top !== s) return
    if (!r) return this.replaceTop({ name: 'message', head: 'Voice failed', detail: 'Try again or tap to bet' })
    console.log(`[oddsup] voice intent=${r.intent.type} action=${r.result.action} via=${r.via}`)
    this.events.onVoice?.(r)
    await this.applyVoice(r.result)
  }

  /** Voice results always land on a screen; bets land on the confirm screen and still need one tap. */
  async applyVoice(a: VoiceAction): Promise<void> {
    if (this.top.name === 'listening') {
      // A command typed on the phone while the glasses were listening: stop recording, close the mic.
      if (this.recorder.active) void this.abortListening()
      this.stack.pop()
    }
    switch (a.action) {
      case 'confirm':
        this.trackCard(a.card)
        // Already on a confirm screen ("make it twenty five")? Replace it: never two confirms on the stack.
        return this.showConfirm({ name: 'confirm', quote: a.quote, card: a.card, note: null, busy: false, source: 'voice', armedAt: Infinity }, this.top.name === 'confirm')
      case 'blocked':
        return this.push(this.blockedScreen(a.block))
      case 'card':
        this.trackCard(a.card)
        await this.push({ name: 'cards', source: 'answer', cards: [a.card], index: 0 })
        return void this.ensureCurve()
      case 'live':
        return this.openList('live')
      case 'portfolio':
        return this.openPortfolio()
      case 'next':
        if (this.top.name === 'cards') return this.moveCard(1)
        return this.render()
      case 'back':
        return this.stack.length > 1 ? this.back() : this.render()
      case 'cashout':
        // Voice only opens the cash-out screen; closing the bet still takes one tap.
        this.trackCard(a.card)
        return this.showConfirm({ name: 'position', quote: a.quote, card: a.card, note: null, busy: false, armedAt: Infinity }, this.top.name === 'position')
      case 'share': {
        const t = this.top
        if (t.name === 'receipt' || t.name === 'result') {
          t.share = a.ok ? 'done' : 'failed'
          t.shareNote = a.ok ? `Shared to ${a.target ?? 'Telegram'}` : a.message
          return this.render()
        }
        return this.push({ name: 'message', head: a.ok ? `Shared to ${a.target ?? 'Telegram'}` : a.message, detail: a.ok ? 'Your paper bet is on Telegram' : 'Connect Telegram on your phone' })
      }
      default:
        return this.push({ name: 'message', head: a.message, detail: 'Hold to try again' })
    }
  }

  private trackCard(c: Card): void {
    if (!this.baseline.has(c.market.id)) this.baseline.set(c.market.id, c.market.outcomes[c.focus]!.price)
  }

  // ------------------------------------------------------------------ live data
  private trackedMarkets(): string[] {
    const ids = new Set<string>()
    for (const s of this.stack) {
      if (s.name === 'cards') for (const c of s.cards) ids.add(c.market.id)
      if (s.name === 'confirm' || s.name === 'position') ids.add(s.card.market.id)
    }
    return [...ids].sort()
  }

  private syncStream(): void {
    const ids = this.trackedMarkets()
    const key = ids.join(',')
    if (key === this.streamKey && this.closeStream) return
    this.closeStream?.()
    this.closeStream = null
    this.streamKey = key
    if (!ids.length || !this.foreground) return
    this.closeStream = this.api.stream(
      ids,
      (u) => this.onUpdate(u),
      (e) => this.onUserEvent(e),
      (up, closed) => this.onStreamState(key, up, closed),
    )
  }

  /** The stream connected, dropped (the browser retries by itself) or was closed for good (we retry). */
  private onStreamState(key: string, up: boolean, closed: boolean): void {
    if (key !== this.streamKey) return
    if (closed) {
      this.closeStream?.()
      this.closeStream = null
      this.streamKey = ''
      this.later(() => this.syncStream(), 5000)
    }
    if (this.streamDown === !up) return
    this.streamDown = !up
    console.log(`[oddsup] live stream ${up ? 'up' : 'down'}`)
    if (this.top.name === 'cards') void this.render()
  }

  onUpdate(u: LiveUpdate): void {
    // One market object can sit in several screens (a card and its confirm): update each once.
    const seen = new Set<Card>()
    for (const s of this.stack) {
      const cards = s.name === 'cards' ? s.cards : s.name === 'confirm' || s.name === 'position' ? [s.card] : []
      for (const c of cards) {
        if (c.market.id !== u.marketId || seen.has(c)) continue
        seen.add(c)
        applyUpdate(c.market, u)
        c.fact = factFor(c.market, c.market.game, c.market.change1h, c.focus)
      }
    }
    if (!seen.size) return
    if (u.prices) {
      this.moved.add(u.marketId)
      const card = this.findCard(u.marketId)
      if (card) {
        const series = this.curves.get(u.marketId)
        if (series) {
          series.push(card.market.outcomes[card.focus]!.price)
          if (series.length > 400) series.shift()
        }
      }
    }
    if (u.highlight) {
      this.highlight.set(u.marketId, { text: u.highlight, until: this.now() + HIGHLIGHT_MS })
      this.later(() => void this.render(), HIGHLIGHT_MS + 50)
      console.log(`[oddsup] highlight market=${u.marketId} "${u.highlight}"`)
      // A goal or the final whistle takes over the curve for a moment (two frames, then back).
      const b = burstFor(u.highlight)
      if (b) {
        this.burst.set(u.marketId, { ...b, at: this.now() })
        this.later(() => void this.renderIfShowing(u.marketId), BURST_PHASE_MS)
        this.later(() => void this.renderIfShowing(u.marketId), BURST_MS + 50)
      }
    }
    const top = this.top
    if (top.name === 'position' && top.card.market.id === u.marketId && u.prices) return void this.requote(top)
    const cur = this.currentCard()
    if (cur?.market.id !== u.marketId || (top.name !== 'cards' && top.name !== 'confirm')) return
    // Highlights draw at once; plain price ticks are held to one redraw per real second.
    if (u.highlight) return void this.render()
    const wait = LIVE_RENDER_MIN_MS - (this.now() - this.lastLiveRender)
    if (wait <= 0) {
      this.lastLiveRender = this.now()
      return void this.render()
    }
    if (this.liveRenderQueued) return
    this.liveRenderQueued = true
    this.later(() => {
      this.liveRenderQueued = false
      this.lastLiveRender = this.now()
      if (this.top.name === 'cards' || this.top.name === 'confirm') void this.render()
    }, wait)
  }

  private async renderIfShowing(marketId: string): Promise<void> {
    if (this.top.name === 'cards' && this.currentCard()?.market.id === marketId) await this.render()
  }

  /** The cash-out screen follows the live price (at most one request in flight). */
  private async requote(s: Extract<Screen, { name: 'position' }>): Promise<void> {
    if (s.busy) return
    s.busy = true
    const q = await this.api.cashoutQuote(s.quote.marketId, s.quote.outcomeIndex).catch(() => null)
    s.busy = false
    if (this.top !== s || !q || !('quote' in q)) return
    // New numbers are about to be drawn: the confirming tap waits until they are on screen.
    s.quote = q.quote
    s.armedAt = Infinity
    await this.render()
    if (this.top === s) s.armedAt = this.now() + CONFIRM_ARM_MS
  }

  private findCard(marketId: string): Card | null {
    for (const s of this.stack) {
      if (s.name === 'cards') for (const c of s.cards) if (c.market.id === marketId) return c
      if ((s.name === 'confirm' || s.name === 'position') && s.card.market.id === marketId) return s.card
    }
    return null
  }

  private async ensureCurve(): Promise<void> {
    const s = this.top
    if (s.name !== 'cards') return
    const want = [s.cards[s.index], s.cards[(s.index + 1) % s.cards.length]].filter(Boolean) as Card[]
    for (const c of want) {
      if (this.curves.has(c.market.id)) continue
      try {
        const { points } = await this.api.curve(c.market.id, c.focus)
        this.curves.set(c.market.id, points)
        if (this.currentCard()?.market.id === c.market.id) await this.render()
      } catch {
        /* curve is decorative; the card still works */
      }
    }
  }

  // ------------------------------------------------------------------ lifecycle
  private async exitForeground(): Promise<void> {
    console.log('[oddsup] foreground exit: pausing draws')
    this.foreground = false
    void this.api.presence(false).catch(() => undefined)
    this.display.pause()
    this.enterGen++
    this.stopTicker()
    this.recorder.cancel()
    // Close the mic whenever it is (or is about to be) open, not only while the recorder is active.
    // Through the same queue as "mic on": if that call is still waiting behind a draw, "off" lands after it.
    void this.mic(false)
    if (this.top.name === 'listening') this.stack.pop()
    this.opening = false
    this.closeStream?.()
    this.closeStream = null
    this.streamKey = ''
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
  }

  private async enterForeground(): Promise<void> {
    if (this.foreground) return
    console.log('[oddsup] foreground enter: refreshing once')
    this.foreground = true
    const gen = ++this.enterGen
    void this.api.presence(true).catch(() => undefined)
    // Fresh data for the one redraw, but never at the price of a blank display: after a short wait, draw what we have.
    const fresh = Promise.all([this.refreshTop(), this.settledWhileAway()])
    const [, settled] = await Promise.race([fresh, new Promise<[void, null]>((r) => setTimeout(() => r([undefined, null]), ENTER_REFRESH_MAX_MS))])
    // The app went away again while we were waiting: draw nothing.
    if (!this.foreground || gen !== this.enterGen) return
    if (settled && this.top.name !== 'result') {
      // A paper bet settled while the app was away: that is what the single redraw shows.
      console.log(`[oddsup] settled while away status=${settled.status}`)
      this.stack.push({
        name: 'result',
        head: settled.status === 'won' ? 'Paper bet won' : 'Paper bet lost',
        pnl: Math.round((settled.value - settled.stake) * 100) / 100,
        detail: `${money(settled.stake)} on ${settled.outcomeLabel} at ${cents(settled.price)}`,
        betId: settled.id,
        pulse: 1,
        share: this.telegramLinked ? 'ready' : 'off',
        shareNote: null,
      })
    }
    this.syncStream()
    // The phone companion follows the same refresh (its "On your glasses" card would otherwise keep pre-background numbers).
    this.events.onScreen?.(this.top, this.stack)
    await this.display.resume(this.pageFor(this.top))
  }

  /** Of the bets that were open when we last looked, the first that has since been settled. */
  private async settledWhileAway(): Promise<PaperBet | null> {
    if (!this.openBets.size) return null
    const p = await this.api.portfolio().catch(() => null)
    if (!p) return null
    const done = p.bets.filter((b) => this.openBets.has(b.id) && b.status !== 'open')
    for (const b of done) this.openBets.delete(b.id)
    return done.find((b) => b.status === 'won' || b.status === 'lost') ?? null
  }

  /** Re-fetch the data behind the current screen so the single redraw is fresh. */
  private async refreshTop(): Promise<void> {
    const s = this.top
    try {
      if (s.name === 'cards') {
        const fresh = await Promise.all(s.cards.map((c) => this.api.card(c.market.id, c.focus).then((r) => r.card).catch(() => c)))
        s.cards = fresh
      } else if (s.name === 'portfolio') s.data = await this.api.portfolio()
    } catch {
      /* keep last state */
    }
  }

  /** The app was closed on the glasses: nothing may draw or listen afterwards, and alerts move to Telegram. */
  cleanup(): void {
    this.foreground = false
    this.enterGen++
    this.display.pause()
    this.stopTicker()
    this.recorder.cancel()
    if (this.micOn) void this.mic(false)
    else void this.host.audio(false).catch(() => undefined)
    void this.api.presence(false).catch(() => undefined)
    this.closeStream?.()
    this.closeStream = null
    this.streamKey = ''
    this.unsubscribe?.()
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
  }

  private later(fn: () => void, ms: number): void {
    const t = setTimeout(() => {
      this.timers.delete(t)
      if (this.foreground) fn()
    }, ms)
    this.timers.add(t)
  }

  // ------------------------------------------------------------------ render
  pageFor(s: Screen): Page {
    switch (s.name) {
      case 'loading':
        return loadingPage(s.text)
      case 'cards': {
        const c = s.cards[s.index]!
        const id = c.market.id
        const now = this.now()
        const series = this.curves.get(id) ?? [c.market.outcomes[c.focus]!.price, c.market.outcomes[c.focus]!.price]
        let shown = this.shownCurve.get(id)
        if (!shown || shown.pts.length < 3 || (now - shown.at >= CURVE_MIN_REDRAW_MS && (shown.pts.length !== series.length || shown.pts.at(-1) !== series.at(-1)))) {
          // One image per refresh: the halo flips here, so the curve PNG goes out at most every 3 s.
          shown = { pts: [...series], at: now, pulse: shown ? 1 - shown.pulse : 0 }
          this.shownCurve.set(id, shown)
        }
        const hl = this.highlight.get(id)
        const price = c.market.outcomes[c.focus]!.price
        const base = this.baseline.get(id)
        // Live cards show the move since you started watching; signal/answer cards already state the 1h move in their fact.
        const delta = c.market.game ? (this.moved.has(id) && base != null ? price - base : changeFor(c.market, c.focus)) : null
        const b = this.burst.get(id)
        const burst = b && now - b.at < BURST_MS ? { word: b.word, sub: b.sub, phase: now - b.at >= BURST_PHASE_MS ? 1 : 0 } : null
        return cardPage({
          card: c,
          index: s.index,
          total: s.cards.length,
          curve: shown.pts,
          pulse: shown.pulse,
          offline: this.streamDown,
          highlight: hl && hl.until > now ? hl.text : null,
          delta,
          root: this.stack[0] === s,
          burst,
        })
      }
      case 'position':
        return positionPage(s.quote, s.note)
      case 'result':
        return resultPage({ head: s.head, pnl: s.pnl, detail: s.detail, pulse: s.pulse, share: s.share, shareNote: s.shareNote })
      case 'menu':
        return menuPage()
      case 'topics':
        return topicsPage(this.topics)
      case 'portfolio':
        return portfolioPage(s.data)
      case 'confirm':
        return confirmPage(s.quote, s.card, s.note)
      case 'receipt':
        return receiptPage(s.bet, s.pulse, s.share, s.shareNote)
      case 'blocked': {
        const left = s.until ? Math.max(0, s.until - this.now()) : 0
        if (s.until && left > 0) this.later(() => void this.render(), 1000)
        const msg = s.block.code === 'COOLDOWN' && s.until ? { ...s.block, message: left > 0 ? `Cool-down ${Math.ceil(left / 1000)}s` : 'Ready' } : s.block
        return blockedPage(msg, s.total ? 1 - left / (s.total * 1000) : 1, Boolean(s.retry) && s.until != null && left <= 0)
      }
      case 'listening': {
        const left = Math.max(0, Math.ceil((MAX_MS - this.recorder.elapsed(this.now())) / 1000))
        return listeningPage({ secondsLeft: left, levels: this.recorder.levels, hold: s.hold, phase: s.phase, echo: s.echo })
      }
      case 'message':
        return messagePage(s.head, s.detail)
    }
  }

  async render(): Promise<void> {
    const s = this.top
    const page = this.pageFor(s)
    const title = page.texts.find((t) => t.name === 'title')?.content.trim() ?? ''
    console.log(`[oddsup] screen=${s.name} title="${title}"`)
    this.events.onScreen?.(s, this.stack)
    await this.display.show(page)
  }
}

export function applyUpdate(m: Market, u: LiveUpdate): void {
  if (u.prices && u.prices.length === m.outcomes.length) m.outcomes = m.outcomes.map((o, i) => ({ ...o, price: u.prices![i]! }))
  if (u.game) {
    m.game = u.game
    m.live = u.game.live && !u.game.ended
    m.ended = u.game.ended
  }
}
