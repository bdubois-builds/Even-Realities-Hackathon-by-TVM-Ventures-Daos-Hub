import { OsEventTypeList } from '@evenrealities/even_hub_sdk'
import { cents, money, pct, signedMoney } from '../../shared/format'
import { TOPIC_LABEL } from '../../shared/topics'
import { TOPICS, type Card, type PortfolioSummary, type Topic, type UserSettings } from '../../shared/types'
import type { Api, Health, TelegramStatus } from '../api'
import type { Controller, Screen } from '../glasses/controller'
import type { Page } from '../glasses/display'
import { BrowserHost, type GlassesHost } from '../glasses/host'
import { drawMirror } from './mirror'

// Phone companion (same WebView, on the phone screen). Everything detailed —
// portfolio, paper ledger, setup — lives here so the glasses stay glanceable.

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const VOICE_TESTS = ['bet ten on the Bucks', 'put 25 on the Raptors', "what's live", 'odds on bitcoin', 'show my portfolio']
const VOICE_TESTS_FINAL = ['bet ten on PSG', 'share it', 'cash out', "what's live", 'show my portfolio']
/** Moments of the final worth jumping to, in minutes after kickoff (62' is just before the equalizer). */
const SKIPS_FINAL = [
  { label: "62'", minute: 84 },
  { label: 'Shootout', minute: 166 },
]

export class PhoneUi {
  private root: HTMLElement
  private canvas!: HTMLCanvasElement
  private settings: UserSettings | null = null
  private portfolio: PortfolioSummary | null = null
  private card: Card | null = null
  private screenName = 'loading'
  private ctl: Controller | null = null

  constructor(
    el: HTMLElement,
    private api: Api,
    private host: GlassesHost,
    private health: Health | null,
  ) {
    this.root = el
    this.root.innerHTML = this.shell()
    this.canvas = this.root.querySelector('#mirror') as HTMLCanvasElement
    this.bind()
  }

  attach(ctl: Controller): void {
    this.ctl = ctl
  }

  private tgPoll: number | null = null

  async refreshTelegram(): Promise<void> {
    try {
      this.renderTelegram(await this.api.telegramStatus())
    } catch {
      /* offline */
    }
  }

  private renderTelegram(st: TelegramStatus, pairing?: { code: string; deepLink: string | null; botUsername: string | null }): void {
    const el = this.root.querySelector('#tg')!
    if (!st.enabled) {
      el.innerHTML = `<div class="empty">Telegram isn't set up on this backend yet (the bot token is configured server-side).</div>`
      return
    }
    if (st.linked) {
      el.innerHTML = `
        <div class="row"><div><div class="t">Linked${st.username ? ` as @${esc(st.username)}` : ''}</div><div class="s">via @${esc(st.botUsername ?? 'bot')}</div></div><div class="v up">●</div></div>
        <div class="row"><div><div class="t">Alerts when your glasses are off</div><div class="s">Goals, big swings and results on your markets. The G2 shows no background alerts, so they come here.</div></div>
          <button class="chip ${st.alerts ? 'on' : ''}" id="tg-alerts">${st.alerts ? 'On' : 'Off'}</button></div>
        <div class="row"><div><div class="t">Watch party</div><div class="s">${esc(st.shareTarget ?? '')} · swipe ▼ on a receipt or say “share it”. Type /watchparty in a group to post there.</div></div></div>`
      el.querySelector('#tg-alerts')?.addEventListener('click', async () => {
        const next = await this.api.telegramAlerts(!st.alerts).catch(() => null)
        if (next) this.renderTelegram(next)
      })
      return
    }
    el.innerHTML = pairing
      ? `<div class="q">Code <b style="letter-spacing:0.12em">${esc(pairing.code)}</b></div>
         <div class="note">Tap below and press <b>Start</b> in Telegram, or send <b>/start ${esc(pairing.code)}</b> to @${esc(pairing.botUsername ?? 'the bot')}. Valid 10 minutes.</div>
         ${pairing.deepLink ? `<a class="btn primary" style="display:inline-block;margin-top:12px;text-decoration:none" href="${esc(pairing.deepLink)}" target="_blank" rel="noopener">Open Telegram</a>` : ''}`
      : `<div class="note" style="margin-top:0">Link a Telegram chat: alerts when your glasses are off, share paper bets to your watch-party group, /odds for friends without glasses. No sign-in or password, and only your chat id is stored.</div>
         <button class="btn primary" id="tg-connect" style="margin-top:12px">Connect Telegram</button>`
    el.querySelector('#tg-connect')?.addEventListener('click', async () => {
      const p = await this.api.telegramPair().catch(() => null)
      if (!p) return this.toast('Telegram unavailable')
      this.renderTelegram(st, p)
      if (p.deepLink) window.open(p.deepLink, '_blank')
      this.watchLink(Date.now() + 10 * 60_000) // own clock: in demo mode the server's expiresAt is replay time
    })
  }

  /** Poll until the bot confirms the link (or the code expires). */
  private watchLink(until: number): void {
    if (this.tgPoll) clearInterval(this.tgPoll)
    this.tgPoll = window.setInterval(async () => {
      const st = await this.api.telegramStatus().catch(() => null)
      if (st?.linked || Date.now() > until) {
        clearInterval(this.tgPoll!)
        this.tgPoll = null
        if (st?.linked) {
          this.toast('Telegram linked')
          this.ctl?.setTelegramLinked(true)
        }
        if (st) this.renderTelegram(st)
      }
    }, 2500)
  }

  private shell(): string {
    const demo = this.health?.demo === 'replay'
    const browser = this.host.kind === 'browser'
    return `
      <header class="top">
        <div class="brand">Odds<i>Up</i></div>
        <div class="pills">
          <span class="pill paper">Paper only</span>
          <span class="pill live">${demo ? `Demo replay${this.health?.scenario === 'nolive' ? ' · no live' : ''}` : 'Live Polymarket'}</span>
          ${demo ? '<button class="pill retake" id="retake" title="Back to the start minute with an empty paper ledger. Your Telegram link stays.">⟲ Restart replay</button>' : ''}
          ${demo && this.health?.scenario === 'final' ? SKIPS_FINAL.map((s) => `<button class="pill retake" data-skip="${s.minute}" title="Jump the replay forward to ${esc(s.label)}. Your paper bets stay.">⏩ ${esc(s.label)}</button>`).join('') : ''}
        </div>
      </header>
      <section class="glasses" aria-label="What your glasses show">
        <canvas id="mirror" width="1152" height="576"></canvas>
        <div class="cap"><span id="mirror-screen">G2 · 576×288</span><span>${browser ? 'Keyboard: ↑ ↓ ⏎ Esc · hold Space to talk' : 'Live mirror'}</span></div>
      </section>
      ${
        browser
          ? `<div class="controls" role="group" aria-label="Glasses controls">
              <button data-g="up">▲<span>Swipe up</span></button>
              <button data-g="down">▼<span>Swipe down</span></button>
              <button data-g="tap">●<span>Tap</span></button>
              <button data-g="double">●●<span>Double</span></button>
              <button data-g="talk" class="talk">Talk<span>Hold</span></button>
            </div>`
          : ''
      }
      <h2>On your glasses</h2>
      <div id="now" class="card"><div class="empty">Finding the market that matters to you…</div></div>
      <h2>Say or type a command</h2>
      <div class="card">
        <form class="cmd" id="cmd"><input id="cmd-text" placeholder="${this.health?.scenario === 'final' ? "bet ten on PSG · share it · what's live" : "bet ten on the Bucks · what's live · odds on bitcoin"}" autocomplete="off" /><button class="btn primary">Go</button></form>
        ${demo ? `<div class="note">Voice test (simulator has no mic): tap a phrase, it is spoken into the same voice pipeline.</div><div class="chips" id="vt" style="margin-top:10px">${(this.health?.scenario === 'final' ? VOICE_TESTS_FINAL : VOICE_TESTS).map((v) => `<button class="chip" data-vt="${esc(v)}">“${esc(v)}”</button>`).join('')}</div>` : ''}
      </div>
      <h2>Telegram</h2>
      <div id="tg" class="card"><div class="empty">Checking Telegram…</div></div>
      <h2>Paper portfolio</h2>
      <div id="pf" class="card"><div class="empty">Loading…</div></div>
      <h2>Paper ledger</h2>
      <div id="ledger" class="card"><div class="empty">No paper bets yet.</div></div>
      <h2>Polymarket account (read-only)</h2>
      <div class="card" id="acct"></div>
      <h2>Topics</h2>
      <div class="card"><div class="chips" id="topics"></div></div>
      <h2>Guardrails</h2>
      <div class="card" id="guard"></div>
      <footer>
        OddsUp is a paper-trading companion. It never places real orders, never holds funds and does not give financial advice.
        Market data: Polymarket public APIs (read-only). Voice is processed in memory and never stored.
      </footer>
      <div class="toast" id="toast"></div>`
  }

  private bind(): void {
    this.root.querySelectorAll<HTMLButtonElement>('.controls button').forEach((b) => {
      const g = b.dataset.g!
      const h = this.host as BrowserHost
      if (g === 'talk') {
        b.addEventListener('pointerdown', () => h.emitSys(OsEventTypeList.LONG_PRESS_EVENT))
        b.addEventListener('pointerup', () => h.emitSys(OsEventTypeList.LONG_PRESS_RELEASE_EVENT))
        return
      }
      b.addEventListener('click', () => {
        if (g === 'up') h.emitScroll(OsEventTypeList.SCROLL_TOP_EVENT)
        else if (g === 'down') h.emitScroll(OsEventTypeList.SCROLL_BOTTOM_EVENT)
        else if (g === 'tap') h.emitSys(OsEventTypeList.CLICK_EVENT)
        else if (g === 'double') h.emitSys(OsEventTypeList.DOUBLE_CLICK_EVENT)
      })
    })
    this.root.querySelector('#cmd')?.addEventListener('submit', async (e) => {
      e.preventDefault()
      const input = this.root.querySelector('#cmd-text') as HTMLInputElement
      const text = input.value.trim()
      if (!text || !this.ctl) return
      input.value = ''
      try {
        const r = await this.api.intent(text, this.card?.market.id ?? null, this.card?.focus ?? null)
        this.toast(r.echo)
        await this.ctl.applyVoice(r.result)
      } catch {
        this.toast('Backend unreachable')
      }
    })
    this.root.querySelector<HTMLButtonElement>('#retake')?.addEventListener('click', async () => {
      try {
        await this.api.demoRetake()
        location.reload() // the glasses start over on the launch card; the Telegram link is kept
      } catch {
        this.toast('Backend unreachable')
      }
    })
    this.root.querySelectorAll<HTMLButtonElement>('[data-skip]').forEach((b) =>
      b.addEventListener('click', async () => {
        try {
          await this.api.demoSkip(Number(b.dataset.skip))
          location.reload() // the glasses reopen on the launch card, later in the match, with the same paper bets
        } catch {
          this.toast('The replay is already past that minute')
        }
      }),
    )
    this.root.querySelectorAll<HTMLButtonElement>('[data-vt]').forEach((b) =>
      b.addEventListener('click', async () => {
        const phrase = b.dataset.vt!
        await this.api.armDemoUtterance(phrase).catch(() => undefined)
        this.toast(`Voice test: “${phrase}”`)
        await this.ctl?.voiceTest()
      }),
    )
  }

  toast(text: string): void {
    const t = this.root.querySelector('#toast') as HTMLElement
    t.textContent = text
    t.classList.add('show')
    clearTimeout((t as unknown as { _t?: number })._t)
    ;(t as unknown as { _t?: number })._t = window.setTimeout(() => t.classList.remove('show'), 2200)
  }

  private lastPage: Page | null = null

  mirror(page: Page): void {
    this.lastPage = page
    const h = this.host
    if (h instanceof BrowserHost) {
      // In a plain browser this page is the glasses: keep the list highlight where the keyboard put it.
      h.onListMove = () => this.lastPage && drawMirror(this.canvas, this.lastPage, h.listIndex)
      return drawMirror(this.canvas, page, h.listIndex)
    }
    drawMirror(this.canvas, page)
  }

  onScreen(s: Screen): void {
    this.screenName = s.name
    const label = this.root.querySelector('#mirror-screen')
    if (label) label.textContent = `G2 · ${s.name}`
    if (s.name === 'cards') {
      this.card = s.cards[s.index] ?? null
      this.renderNow()
    } else if (s.name === 'confirm') {
      this.card = s.card
      this.renderNow()
    }
  }

  private renderNow(): void {
    const el = this.root.querySelector('#now')!
    const c = this.card
    if (!c) return
    const m = c.market
    const odds = m.outcomes
      .slice(0, 3)
      .map((o, i) => `<div><small>${esc(o.label)}</small><b class="${i === c.focus ? '' : ''}">${pct(o.price)}%</b><small>${cents(o.price)} paper price</small></div>`)
      .join('')
    const vol = m.volume24h >= 1e6 ? `$${(m.volume24h / 1e6).toFixed(1)}M` : `$${Math.round(m.volume24h / 1e3)}k`
    el.innerHTML = `
      <div class="why">${esc(c.reason.label)} · ${esc(this.screenName === 'confirm' ? 'confirming on glasses' : c.kind === 'live' ? 'live now' : c.kind)}</div>
      <div class="q">${esc(m.kind === 'moneyline' ? m.eventTitle : m.question)}</div>
      <div class="odds">${odds}</div>
      <div class="note">${esc(c.fact)}${m.volume24h >= 1000 ? ` · ${vol} traded in 24h` : ''} · <a href="https://polymarket.com/event/${encodeURIComponent(m.eventSlug)}" target="_blank" rel="noopener" style="color:inherit">view on Polymarket</a></div>`
  }

  async refresh(): Promise<void> {
    try {
      const [s, p] = await Promise.all([this.api.settings(), this.api.portfolio()])
      this.settings = s.settings
      this.portfolio = p
      this.renderPortfolio()
      this.renderSetup()
    } catch {
      /* offline: keep last */
    }
  }

  private renderPortfolio(): void {
    const p = this.portfolio
    if (!p) return
    const pnl = p.paper.openValue - p.paper.openStake + p.paper.realizedPnl
    const usedPct = Math.min(100, (p.paper.todaySpent / Math.max(1, p.paper.dailyCap)) * 100)
    this.root.querySelector('#pf')!.innerHTML = `
      <div class="stats">
        <div class="stat"><b class="${pnl >= 0 ? 'up' : 'down'}">${signedMoney(pnl)}</b><small>Paper P/L</small></div>
        <div class="stat"><b>${p.paper.openCount}</b><small>Open bets</small></div>
        <div class="stat"><b>${money(p.paper.openStake)}</b><small>Staked</small></div>
      </div>
      <div class="bar"><i style="width:${usedPct}%"></i></div>
      <div class="note">${money(p.paper.todaySpent)} of ${money(p.paper.dailyCap)} daily paper cap used.</div>`
    const rows = p.bets
      .map((b) => {
        const d = b.value - b.stake
        return `<div class="row"><div><div class="t">${esc(b.outcomeLabel)} · ${esc(b.title)}</div><div class="s">${money(b.stake)} at ${cents(b.price)} · ${b.source === 'voice' ? 'voice' : 'tap'} · ${new Date(b.placedAt).toUTCString().slice(17, 22)} UTC · ${b.status === "sold" ? `cashed out at ${cents(b.closePrice ?? b.price)}` : b.status}</div></div><div class="v ${d >= 0 ? 'up' : 'down'}">${signedMoney(d)}</div></div>`
      })
      .join('')
    this.root.querySelector('#ledger')!.innerHTML = rows || '<div class="empty">No paper bets yet. Tap a card on your glasses, or say “bet ten on …”.</div>'
    const w = p.wallet
    const pos = w.positions
      .slice(0, 6)
      .map((x) => `<div class="row"><div><div class="t">${esc(x.outcome)} · ${esc(x.title)}</div><div class="s">${x.size.toFixed(1)} shares</div></div><div class="v">${money(x.currentValue, { cents: true })}</div></div>`)
      .join('')
    this.root.querySelector('#acct')!.innerHTML = `
      <label class="field">Polymarket username or wallet (0x…)
        <input id="acct-in" value="${esc(w.handle ?? w.address ?? '')}" placeholder="@username or 0x…" autocomplete="off" />
      </label>
      <div class="note" id="acct-note">${w.address ? `Reading public positions for ${esc(w.address.slice(0, 6))}…${esc(w.address.slice(-4))}. Used only to rank what your glasses open first.` : 'Optional. Positions in your wallet launch first on your glasses. Read-only, no keys, no sign-in.'}</div>
      ${pos ? `<div style="margin-top:12px">${pos}</div>` : ''}`
    const input = this.root.querySelector('#acct-in') as HTMLInputElement
    input.addEventListener('change', async () => {
      const v = input.value.trim()
      // An emptied field unlinks the wallet too, not just the handle.
      const patch = /^0x[0-9a-fA-F]{40}$/.test(v) ? { walletAddress: v, polymarketHandle: null } : v ? { polymarketHandle: v } : { polymarketHandle: null, walletAddress: null }
      const r = await this.api.saveSettings(patch).catch(() => null)
      if (r?.handleResolved === false) this.toast('Username not found publicly · paste your 0x wallet')
      else if (r) this.toast('Saved')
      await this.refresh()
    })
  }

  private renderSetup(): void {
    const s = this.settings
    if (!s) return
    const box = this.root.querySelector('#topics')!
    box.innerHTML = TOPICS.map((t) => `<button class="chip ${s.topics.includes(t) ? 'on' : ''}" data-topic="${t}">${esc(TOPIC_LABEL[t])}</button>`).join('')
    box.querySelectorAll<HTMLButtonElement>('[data-topic]').forEach((b) =>
      b.addEventListener('click', async () => {
        const t = b.dataset.topic as Topic
        const topics = s.topics.includes(t) ? s.topics.filter((x) => x !== t) : [...s.topics, t]
        await this.api.saveSettings({ topics }).catch(() => undefined)
        await this.refresh()
      }),
    )
    const g = s.guardrails
    this.root.querySelector('#guard')!.innerHTML = `
      <div class="guard">
        <div class="stat"><b>${money(g.dailyCapUsd)}</b><small>Daily paper cap</small></div>
        <div class="stat"><b>${money(g.maxStakeUsd)}</b><small>Max per bet</small></div>
        <div class="stat"><b>${g.cooldownSec}s</b><small>Cool-down</small></div>
      </div>
      <div class="note">Every bet needs one explicit tap (or ring press) on the confirm screen, even when you set it up by voice. Quotes expire after ${g.quoteTtlSec}s and re-quote if odds move more than ${g.maxPriceMovePts} pts.</div>`
  }
}
