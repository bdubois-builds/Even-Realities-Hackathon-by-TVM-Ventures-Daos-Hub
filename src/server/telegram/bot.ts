import { randomInt } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { cents, money, pct } from '../../shared/format'
import type { Gray4 } from '../../shared/render/canvas'
import { encodePng, levelsToGreenRgba } from '../../shared/render/png'
import { betCardImage, marketCardImage, portfolioCardImage, resultCardImage } from '../../shared/render/share-card'
import type { Card, LiveUpdate, Market, PaperBet, Topic, UserEvent } from '../../shared/types'
import type { Clock } from '../clock'
import type { Db } from '../db'
import type { LiveHub } from '../live/hub'
import type { Presence } from '../presence'
import type { Service } from '../service'
import type { InlineButton, ReplyMarkup, TelegramApi, TgCallbackQuery, TgMessage, TgUpdate } from './api'

// OddsUp's "outside the glasses" layer, built on the official Bot API only:
//   • pairing: the phone gets a deep link t.me/<bot>?start=<code> → one tap links
//     the glasses session to a Telegram chat (no Google sign-in, no passwords);
//   • alerts: when the glasses app is NOT on screen, a goal / big swing / result
//     on a market you hold arrives here as the exact glasses card;
//   • share: one swipe (or "share it") on the glasses posts your paper bet to
//     your watch-party group;
//   • /odds /live /portfolio for friends without glasses.
// Privacy: only chat/user ids and preferences are stored; message texts and
// command arguments are never stored or logged.

const PAIR_TTL_MS = 10 * 60_000
const MUTE_MS = 2 * 3600_000
const STALE_MS = 2 * 60_000
/** A goal at the same score is the same goal for this long; later it is a new one (the first was ruled out). */
const MOMENT_ONCE_MS = 10 * 60_000
/** Paper dollars behind each "back this side" button in a group. */
const PARTY_STAKE = 10
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

const TOPIC_EMOJI: Partial<Record<Topic, string>> = {
  soccer: '⚽',
  nba: '🏀',
  nfl: '🏈',
  nhl: '🏒',
  mlb: '⚾',
  tennis: '🎾',
  crypto: '🪙',
  politics: '🏛️',
}

export interface TelegramStatus {
  enabled: boolean
  botUsername: string | null
  linked: boolean
  username: string | null
  alerts: boolean
  shareTarget: string | null
}

interface LinkRow {
  user_id: string
  chat_id: string
  tg_user_id: string | null
  username: string | null
  alerts: number
  share_chat_id: string | null
  share_title: string | null
}

/** What to store for a Telegram user: their @username, or "~First name" when they have none. */
function storedName(from: { username?: string; first_name?: string } | undefined): string | null {
  if (from?.username) return from.username
  return from?.first_name ? `~${from.first_name.slice(0, 32)}` : null
}

/** How a linked user is named in a message. Never invents an @mention out of a first name. */
function displayName(l: { username: string | null } | undefined, fallback = 'A friend'): string {
  if (!l?.username) return fallback
  return l.username.startsWith('~') ? l.username.slice(1) : `@${l.username}`
}

export class TelegramBot {
  username: string | null
  private offset = 0
  private polling = false
  private lastAlert = new Map<string, number>()
  /** user|game → when a "your paper bet won/lost" message went out (it replaces the generic final alert). */
  private resultSent = new Map<string, number>()
  /** Every outbound message (most recent last) — used by tests and the demo. */
  readonly outbox: Array<{ chatId: string; kind: 'text' | 'photo'; text: string }> = []

  constructor(
    private api: TelegramApi,
    private db: Db,
    private service: Service,
    hub: LiveHub,
    private presence: Presence,
    private clock: Clock,
    private opts: { botUsername?: string | null; alertCooldownSec: number; log?: (l: string) => void },
  ) {
    this.username = opts.botUsername ?? null
    hub.subscribe((u) => {
      if (u.highlight) void this.alert(u).catch((e) => this.log(`alert failed: ${(e as Error).message}`))
    })
    service.onUserEvent((userId, e) => void this.onUserEvent(userId, e).catch((err) => this.log(`result failed: ${(err as Error).message}`)))
  }

  /** A paper bet settled while the glasses were away: the result lands in the owner's private chat. */
  private async onUserEvent(userId: string, e: UserEvent): Promise<void> {
    if (e.type !== 'settled') return
    const l = this.link(userId)
    if (!l || !l.alerts || this.presence.isWatching(userId)) return
    const game = this.service.store.gameKey(e.bet.marketId)
    this.resultSent.set(`${userId}|${game}`, this.clock.now())
    const market = this.service.store.get(e.bet.marketId)
    const r = this.resultOf([e.bet])
    const fact = market ? (await this.service.cardFor(market, 'live', userId)).fact : ''
    const lead = e.bet.status === 'won' ? '🏆 Your paper bet won' : '❌ Your paper bet lost'
    await this.sendCard(
      l.chat_id,
      resultCardImage(e.bet.status === 'won' ? 'Paper bet won' : 'Paper bet lost', r, fact),
      `${lead}\n${r.line}\n${[e.bet.title, fact].filter(Boolean).join(' · ')}\n(Paper trading — not real money)`,
      market ? { inline_keyboard: [[this.polymarketButton(market)]] } : undefined,
    )
    this.log('result sent')
  }

  /** Add up closed paper bets (one cash-out can close several) into the numbers a result card shows. */
  private resultOf(bets: PaperBet[]): { label: string; stake: number; entry: number; exit: number; value: number; pnl: number; line: string } {
    const stake = bets.reduce((a, b) => a + b.stake, 0)
    const shares = bets.reduce((a, b) => a + b.shares, 0)
    const value = Math.round(bets.reduce((a, b) => a + b.value, 0) * 100) / 100
    const pnl = Math.round((value - stake) * 100) / 100
    const entry = shares > 0 ? stake / shares : bets[0]!.price
    const exit = bets[0]!.closePrice ?? (bets[0]!.status === 'won' ? 1 : 0)
    const label = bets[0]!.outcomeLabel
    const line = `${money(stake)} on ${label} at ${cents(entry)} → ${money(value, { cents: true })} (${pnl >= 0 ? '+' : '-'}${money(Math.abs(pnl), { cents: true })})`
    return { label, stake, entry, exit, value, pnl, line }
  }

  private log(line: string): void {
    ;(this.opts.log ?? console.log)(`telegram ${line}`)
  }

  async init(): Promise<void> {
    this.dedupeLinks()
    const me = await this.api.getMe()
    this.username = this.opts.botUsername ?? me.username ?? null
    await this.api
      .setMyCommands([
        { command: 'odds', description: 'Odds for a team or market, e.g. /odds psg' },
        { command: 'live', description: 'Live games right now' },
        { command: 'portfolio', description: 'Your paper portfolio' },
        { command: 'alerts', description: 'Alerts when your glasses are off: /alerts on|off' },
        { command: 'watchparty', description: 'In a group: post shared paper bets here' },
        { command: 'leaderboard', description: 'In a group: paper P/L of the watch party' },
        { command: 'help', description: 'What OddsUp can do' },
      ])
      .catch(() => undefined)
    this.log(`ready as @${this.username ?? '?'}`)
  }

  // ------------------------------------------------------------ polling / webhook
  startPolling(): void {
    if (this.polling) return
    this.polling = true
    const loop = async () => {
      while (this.polling) {
        try {
          const updates = await this.api.getUpdates(this.offset)
          for (const u of updates) {
            this.offset = Math.max(this.offset, u.update_id + 1)
            await this.handleUpdate(u).catch((e) => this.log(`update failed: ${(e as Error).message}`))
          }
        } catch (e) {
          const msg = (e as Error).message
          this.log(`poll error: ${msg}`)
          // Honour Telegram's "retry after N"; back off longer when another instance is polling this bot (409).
          const asked = Number(msg.match(/retry after (\d+)/i)?.[1])
          const wait = asked > 0 ? Math.min(asked, 120) * 1000 : /conflict|409/i.test(msg) ? 15_000 : 3000
          await new Promise((r) => setTimeout(r, wait))
        }
      }
    }
    void loop()
  }

  stop(): void {
    this.polling = false
  }

  async handleUpdate(u: TgUpdate): Promise<void> {
    if (u.message?.text) return this.onMessage(u.message)
    if (u.callback_query) return this.onCallback(u.callback_query)
  }

  // ------------------------------------------------------------ pairing & status
  createPairing(userId: string): { code: string; deepLink: string | null; botUsername: string | null; expiresAt: number } {
    const now = Date.now() // real time: the demo clock runs fast and rewinds, a pairing code must not
    this.db.prepare('DELETE FROM telegram_pairing WHERE user_id = ? OR expires_at < ?').run(userId, now)
    let code = ''
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
    const expiresAt = now + PAIR_TTL_MS
    this.db.prepare('INSERT INTO telegram_pairing (code, user_id, expires_at) VALUES (?, ?, ?)').run(code, userId, expiresAt)
    return { code, deepLink: this.username ? `https://t.me/${this.username}?start=${code}` : null, botUsername: this.username, expiresAt }
  }

  /** One Telegram chat ↔ one OddsUp user: keep only the most recent pairing per chat. */
  dedupeLinks(): number {
    const rows = this.db.prepare('SELECT user_id, chat_id FROM telegram_links ORDER BY linked_at DESC').all() as Array<{ user_id: string; chat_id: string }>
    const seen = new Set<string>()
    let removed = 0
    for (const r of rows) {
      if (seen.has(r.chat_id)) {
        this.db.prepare('DELETE FROM telegram_links WHERE user_id = ?').run(r.user_id)
        removed++
      } else seen.add(r.chat_id)
    }
    if (removed) this.log(`removed ${removed} stale link(s)`)
    return removed
  }

  private link(userId: string): LinkRow | undefined {
    return this.db.prepare('SELECT * FROM telegram_links WHERE user_id = ?').get(userId) as LinkRow | undefined
  }

  private linkByTelegramUser(tgUserId: number | undefined): LinkRow | undefined {
    if (tgUserId == null) return undefined
    return this.db.prepare('SELECT * FROM telegram_links WHERE tg_user_id = ?').get(String(tgUserId)) as LinkRow | undefined
  }

  status(userId: string): TelegramStatus {
    const l = this.link(userId)
    return {
      enabled: true,
      botUsername: this.username,
      linked: Boolean(l),
      username: l?.username ? l.username.replace(/^~/, '') : null,
      alerts: Boolean(l?.alerts),
      shareTarget: l ? (l.share_title ?? 'your private chat') : null,
    }
  }

  setAlerts(userId: string, on: boolean): TelegramStatus {
    this.db.prepare('UPDATE telegram_links SET alerts = ? WHERE user_id = ?').run(on ? 1 : 0, userId)
    return this.status(userId)
  }

  // ------------------------------------------------------------ inbound messages
  private remember(chatId: string | number, kind: 'text' | 'photo', text: string): void {
    this.outbox.push({ chatId: String(chatId), kind, text })
    if (this.outbox.length > 200) this.outbox.splice(0, this.outbox.length - 200)
  }

  private async send(chatId: string | number, text: string, markup?: ReplyMarkup): Promise<void> {
    this.remember(chatId, 'text', text)
    await this.api.sendMessage(chatId, text, markup)
  }

  private async sendCard(chatId: string | number, img: Gray4, caption: string, markup?: ReplyMarkup): Promise<void> {
    const big = img.scaled(2)
    const png = encodePng(levelsToGreenRgba(big.toLevels()), big.w, big.h, 4, (raw) => new Uint8Array(deflateSync(raw, { level: 6 })))
    this.remember(chatId, 'photo', caption)
    await this.api.sendPhoto(chatId, png, caption, markup)
  }

  private async onMessage(m: TgMessage): Promise<void> {
    const text = (m.text ?? '').trim()
    if (!text.startsWith('/')) {
      if (m.chat.type === 'private') await this.send(m.chat.id, 'Try /odds psg, /live or /portfolio. Pair your glasses from the OddsUp phone screen.')
      return
    }
    const [head = '', ...rest] = text.split(/\s+/)
    const [cmdRaw = '', forBot] = head.slice(1).split('@')
    // "/portfolio@SomeOtherBot" in a group is for that bot, not for us.
    if (forBot && this.username && forBot.toLowerCase() !== this.username.toLowerCase()) return
    const cmd = cmdRaw.toLowerCase()
    const arg = rest.join(' ').trim()
    // Command name only — never the arguments.
    this.log(`cmd=/${cmd} chat=${m.chat.type}`)
    const linked = this.linkByTelegramUser(m.from?.id)
    switch (cmd) {
      case 'start':
      case 'link':
        if (arg) return this.pair(m, arg.toUpperCase())
        return this.send(
          m.chat.id,
          'OddsUp puts the Polymarket market you care about on your Even G2 glasses (paper trading only).\n\nOpen OddsUp on your phone → Connect Telegram to link this chat. Then try /odds psg or /live.',
        )
      case 'help':
        return this.send(
          m.chat.id,
          '/odds <team or market> · /live · /portfolio · /alerts on|off · /watchparty and /leaderboard (in a group) · /unlink\n\nPaper trading only: no real orders, no funds, not financial advice.',
        )
      case 'odds':
        return this.odds(m, arg, linked?.user_id ?? null)
      case 'live':
        return this.live(m, linked?.user_id ?? null)
      case 'portfolio':
        if (!linked) return this.send(m.chat.id, 'Link your glasses first: OddsUp phone screen → Connect Telegram.')
        return this.portfolio(m.chat.id, linked.user_id)
      case 'alerts': {
        if (!linked) return this.send(m.chat.id, 'Link your glasses first: OddsUp phone screen → Connect Telegram.')
        const on = !/^(off|stop|0|no)$/i.test(arg)
        this.setAlerts(linked.user_id, on)
        return this.send(m.chat.id, on ? '🔔 Alerts on: goals, big swings and results on your markets, only while your glasses app is off.' : '🔕 Alerts off.')
      }
      case 'watchparty':
        if (m.chat.type === 'private') return this.send(m.chat.id, 'Use /watchparty inside a group (add me to the group first).')
        if (!linked) return this.send(m.chat.id, 'Only a linked OddsUp user can pick this group. Link from the OddsUp phone screen first.')
        this.db.prepare('UPDATE telegram_links SET share_chat_id = ?, share_title = ? WHERE user_id = ?').run(String(m.chat.id), m.chat.title ?? 'this group', linked.user_id)
        this.joinParty(m.chat.id, linked.user_id)
        return this.send(
          m.chat.id,
          `🟢 Watch party set. Paper bets ${displayName(linked, 'you')} share from the glasses will post here. Anyone can back a side with the buttons under a card; /leaderboard ranks the party.`,
        )
      case 'leaderboard':
      case 'party':
        return this.leaderboard(m)
      case 'unlink':
        if (!linked) return this.send(m.chat.id, 'Nothing to unlink.')
        this.db.prepare('DELETE FROM telegram_links WHERE user_id = ?').run(linked.user_id)
        return this.send(m.chat.id, 'Unlinked. Your glasses stay paired to the OddsUp app; Telegram alerts stop.')
      default:
        return this.send(m.chat.id, 'Unknown command. /help')
    }
  }

  private async pair(m: TgMessage, code: string): Promise<void> {
    if (m.chat.type !== 'private') return this.send(m.chat.id, 'Open the link in a private chat with me to pair your glasses.')
    const row = this.db.prepare('SELECT user_id, expires_at FROM telegram_pairing WHERE code = ?').get(code) as { user_id: string; expires_at: number } | undefined
    if (!row || row.expires_at < Date.now()) return this.send(m.chat.id, 'That pairing code expired. Get a fresh one on the OddsUp phone screen.')
    const prev =
      this.link(row.user_id) ??
      (this.db.prepare('SELECT * FROM telegram_links WHERE chat_id = ? ORDER BY linked_at DESC').get(String(m.chat.id)) as LinkRow | undefined)
    // Someone who already played from Telegram (party buttons) keeps their paper bets and party seats when they pair glasses.
    if (prev && prev.user_id !== row.user_id) {
      this.db.prepare('UPDATE paper_bets SET user_id = ? WHERE user_id = ?').run(row.user_id, prev.user_id)
      this.db.prepare('UPDATE OR IGNORE telegram_party SET user_id = ? WHERE user_id = ?').run(row.user_id, prev.user_id)
    }
    // Re-pairing from a new session moves the link: one chat never gets the same alert twice.
    this.db.prepare('DELETE FROM telegram_links WHERE chat_id = ? AND user_id <> ?').run(String(m.chat.id), row.user_id)
    this.db
      .prepare(
        `INSERT INTO telegram_links (user_id, chat_id, tg_user_id, username, alerts, share_chat_id, share_title, linked_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET chat_id = excluded.chat_id, tg_user_id = excluded.tg_user_id, username = excluded.username, linked_at = excluded.linked_at`,
      )
      .run(row.user_id, String(m.chat.id), m.from ? String(m.from.id) : null, storedName(m.from), prev?.share_chat_id ?? null, prev?.share_title ?? null, Date.now())
    this.db.prepare('DELETE FROM telegram_pairing WHERE code = ?').run(code)
    this.log('linked')
    await this.send(
      m.chat.id,
      '✅ Glasses linked to OddsUp.\n\n• When your glasses app is off, goals, big swings and results on your markets land here.\n• Swipe ▼ on a paper bet receipt (or say "share it") to post it to your watch party. Set one with /watchparty in a group.\n\nPaper trading only.',
    )
  }

  private polymarketButton(market: Market): InlineButton {
    return { text: 'View on Polymarket ↗', url: `https://polymarket.com/event/${encodeURIComponent(market.eventSlug)}` }
  }

  /** Card keyboard: a row of "back this side" paper buttons (open markets only), then the Polymarket link. */
  private keyboard(market: Market, sharerUserId: string | null): ReplyMarkup {
    const bets = this.betButtons(market, sharerUserId)
    return { inline_keyboard: bets.length ? [bets, [this.polymarketButton(market)]] : [[this.polymarketButton(market)]] }
  }

  // ------------------------------------------------------------ watch party: friends play from Telegram
  /** One button per outcome under a card: a tap places that PAPER bet for whoever tapped (their own guardrails apply). */
  private betButtons(market: Market, sharerUserId: string | null, stake = PARTY_STAKE): InlineButton[] {
    if (market.closed || market.ended) return []
    return market.outcomes.slice(0, 3).map((o, i) => {
      const full = `b|${market.id}|${i}|${stake}|${sharerUserId ?? ''}`
      // Telegram caps callback_data at 64 bytes; the sharer id is a nice-to-have.
      return { text: `${o.label} · ${money(stake)}`, callback_data: Buffer.byteLength(full) <= 64 ? full : `b|${market.id}|${i}|${stake}|` }
    })
  }

  private joinParty(chatId: number | string, userId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO telegram_party (chat_id, user_id) VALUES (?, ?)').run(String(chatId), userId)
  }

  /** The OddsUp user behind a Telegram account; friends without glasses get a paper account on first use. */
  private userFor(from: { id: number; username?: string; first_name?: string }): LinkRow {
    const known = this.linkByTelegramUser(from.id)
    if (known) return known
    const { userId } = this.service.createSession()
    this.db
      .prepare('INSERT INTO telegram_links (user_id, chat_id, tg_user_id, username, alerts, linked_at) VALUES (?, ?, ?, ?, 0, ?)')
      .run(userId, String(from.id), String(from.id), storedName(from), Date.now())
    return this.link(userId)!
  }

  private async partyBet(q: TgCallbackQuery): Promise<void> {
    const [, marketId = '', idx = '', stakeRaw = '', sharer = ''] = (q.data ?? '').split('|')
    const market = this.service.store.get(marketId)
    const outcomeIndex = Number(idx)
    const stake = Number(stakeRaw)
    if (!market || !market.outcomes[outcomeIndex] || !(stake > 0)) return void (await this.api.answerCallbackQuery(q.id, 'Market unavailable'))
    const who = this.userFor(q.from)
    // The button tap is the explicit confirmation for exactly this side and amount; all guardrails still apply.
    const quote = this.service.quote(who.user_id, market.id, outcomeIndex, stake, 'tap')
    if ('block' in quote) return void (await this.api.answerCallbackQuery(q.id, `Not placed: ${quote.block.message}`))
    const placed = this.service.confirm(who.user_id, quote.quote.quoteId, 'tap')
    if ('block' in placed) return void (await this.api.answerCallbackQuery(q.id, `Not placed: ${placed.block.message}`))
    const b = placed.bet
    const name = displayName(who)
    await this.api.answerCallbackQuery(q.id, `PAPER bet placed: ${money(b.stake)} on ${b.outcomeLabel} at ${cents(b.price)}`)
    const chat = q.message?.chat
    let versus = ''
    if (sharer && sharer !== who.user_id) {
      const theirs = this.service.positionFor(sharer, market)
      const sharerLink = this.link(sharer)
      if (theirs && sharerLink?.username) versus = `${theirs.outcomeIndex === outcomeIndex ? ' · with ' : ' · against '}${displayName(sharerLink)}`
      // The wearer reads it on the glasses (only while that card is on screen).
      this.service.notifyUser(sharer, { type: 'social', marketId: market.id, text: `${name}: ${money(b.stake)} on ${b.outcomeLabel}` })
    }
    if (chat && chat.type !== 'private') {
      this.joinParty(chat.id, who.user_id)
      if (sharer) this.joinParty(chat.id, sharer)
      await this.send(chat.id, `🎯 ${name}: PAPER ${money(b.stake)} on ${b.outcomeLabel} at ${cents(b.price)}${versus}`)
    }
    this.log('party bet')
  }

  private async leaderboard(m: TgMessage): Promise<void> {
    if (m.chat.type === 'private') return this.send(m.chat.id, 'Use /leaderboard in your watch-party group.')
    const members = this.db.prepare('SELECT user_id FROM telegram_party WHERE chat_id = ?').all(String(m.chat.id)) as Array<{ user_id: string }>
    const rows: Array<{ name: string; pnl: number; open: number }> = []
    for (const { user_id } of members) {
      const l = this.link(user_id)
      if (!l) continue
      const p = (await this.service.portfolio(user_id)).paper
      rows.push({ name: displayName(l), pnl: Math.round((p.openValue - p.openStake + p.realizedPnl) * 100) / 100, open: p.openCount })
    }
    if (!rows.length) return this.send(m.chat.id, 'No paper bets in this party yet. Share one from the glasses, or tap a side under a card.')
    rows.sort((a, b) => b.pnl - a.pnl || a.name.localeCompare(b.name))
    const medal = ['🥇', '🥈', '🥉']
    const lines = rows.slice(0, 10).map((r, i) => `${medal[i] ?? `${i + 1}.`} ${r.name}  ${r.pnl >= 0 ? '+' : '-'}${money(Math.abs(r.pnl), { cents: true })}${r.open ? ` · ${r.open} open` : ''}`)
    await this.send(m.chat.id, `🏆 Watch party · paper P/L\n${lines.join('\n')}\n(Paper trading — not real money)`)
  }

  private caption(card: Card, lead?: string): string {
    const m = card.market
    const o = m.outcomes[card.focus]!
    const emoji = TOPIC_EMOJI[m.topics[0] as Topic] ?? '📈'
    const line = `${emoji} ${card.title} — ${o.label} ${pct(o.price)}% · ${card.fact}`
    return lead ? `${lead}\n${line}` : line
  }

  private async odds(m: TgMessage, query: string, userId: string | null): Promise<void> {
    const uid = userId ?? 'telegram-guest'
    const card = query ? await this.service.ask(uid, query, null) : (await this.service.launch(uid)).cards[0]
    if (!card) return this.send(m.chat.id, `No open market found${query ? ' for that' : ''}. Try /live.`)
    const curve = await this.service.store.curve(card.market.id, card.focus)
    await this.sendCard(m.chat.id, marketCardImage(card, curve), this.caption(card), this.keyboard(card.market, null))
  }

  private async live(m: TgMessage, userId: string | null): Promise<void> {
    const cards = (await this.service.liveCards(userId ?? 'telegram-guest')).slice(0, 5)
    if (!cards.length) return this.send(m.chat.id, 'Nothing live right now. Try /odds <team>.')
    const top = cards[0]!
    const curve = await this.service.store.curve(top.market.id, top.focus)
    const list = cards.map((c) => `• ${c.title} — ${c.heroLabel} ${pct(c.market.outcomes[c.focus]!.price)}% · ${c.fact}`).join('\n')
    await this.sendCard(m.chat.id, marketCardImage(top, curve), `🔴 Live on Polymarket\n${list}`.slice(0, 1024), { inline_keyboard: [[this.polymarketButton(top.market)]] })
  }

  private async portfolio(chatId: number | string, userId: string): Promise<void> {
    const p = await this.service.portfolio(userId)
    const lines = p.bets
      .filter((b) => b.status === 'open')
      .slice(0, 6)
      .map((b) => `• ${money(b.stake)} on ${b.outcomeLabel} at ${cents(b.price)} — ${b.title}`)
    await this.sendCard(chatId, portfolioCardImage(p), [`📒 Paper portfolio (PAPER — not real money)`, ...lines].join('\n').slice(0, 1024))
  }

  private async onCallback(q: TgCallbackQuery): Promise<void> {
    const linked = this.linkByTelegramUser(q.from.id)
    if (q.data?.startsWith('mute:') && linked) {
      // The key is a game key (all markets of that match) or a market id.
      this.db
        .prepare('INSERT INTO telegram_mutes (user_id, market_id, until) VALUES (?, ?, ?) ON CONFLICT(user_id, market_id) DO UPDATE SET until = excluded.until')
        .run(linked.user_id, q.data.slice(5), this.clock.now() + MUTE_MS)
      await this.api.answerCallbackQuery(q.id, 'Muted for 2 hours')
      return
    }
    if (q.data?.startsWith('b|')) return this.partyBet(q)
    await this.api.answerCallbackQuery(q.id, 'OddsUp')
  }

  // ------------------------------------------------------------ share from the glasses
  async shareBet(userId: string, betId?: string | null): Promise<{ ok: boolean; target: string | null; message: string }> {
    const l = this.link(userId)
    if (!l) return { ok: false, target: null, message: 'Link Telegram on your phone' }
    const row = (
      betId
        ? this.db.prepare('SELECT id FROM paper_bets WHERE user_id = ? AND id = ?').get(userId, betId)
        : this.db.prepare('SELECT id FROM paper_bets WHERE user_id = ? ORDER BY placed_at DESC LIMIT 1').get(userId)
    ) as { id: string } | undefined
    if (!row) return { ok: false, target: null, message: 'No paper bet to share' }
    const all = (await this.service.portfolio(userId)).bets
    const bet = all.find((b) => b.id === row.id)
    if (!bet) return { ok: false, target: null, message: 'No paper bet to share' }
    const market = this.service.store.get(bet.marketId)
    const title = market?.kind === 'moneyline' ? `${bet.outcomeLabel} to win` : bet.outcomeLabel
    const where = market ? (await this.service.cardFor(market, market.live ? 'live' : 'signal', userId)).fact : ''
    const matchTitle = market ? (await this.service.cardFor(market, 'live', userId)).title : bet.title
    const fact = [matchTitle, where].filter(Boolean).join(' · ')
    const who = displayName(l)
    const target = l.share_chat_id ?? l.chat_id
    if (bet.status !== 'open') {
      // A closed bet shares its result: one cash-out may have closed several bets at once.
      const group = bet.status === 'sold' ? all.filter((b) => b.status === 'sold' && b.marketId === bet.marketId && b.outcomeIndex === bet.outcomeIndex && b.closedAt === bet.closedAt) : [bet]
      const r = this.resultOf(group)
      const verb = bet.status === 'sold' ? 'cashed out a PAPER bet' : bet.status === 'won' ? 'won a PAPER bet' : 'lost a PAPER bet'
      const head = bet.status === 'sold' ? 'Cashed out' : bet.status === 'won' ? 'Paper bet won' : 'Paper bet lost'
      await this.sendCard(
        target,
        resultCardImage(`${head} · ${title}`, r, fact),
        `${r.pnl >= 0 ? '🟢' : '🔴'} ${who} ${verb} from their Even G2 glasses:\n${r.line}\n${fact}\n(Paper trading — not real money)`,
        market ? { inline_keyboard: [[this.polymarketButton(market)]] } : undefined,
      )
      this.log('shared result')
      return { ok: true, target: l.share_title ?? 'Telegram', message: `Shared to ${l.share_title ?? 'Telegram'}` }
    }
    const payout = Math.floor(bet.shares * 100) / 100
    const caption = `🟢 ${who} placed a PAPER bet from their Even G2 glasses:\n${money(bet.stake)} on ${bet.outcomeLabel} at ${cents(bet.price)} — pays ${money(payout, { cents: true })} if right\n${fact}\n(Paper trading — not real money)`
    await this.sendCard(target, betCardImage(bet, title, fact), caption, market ? this.keyboard(market, userId) : undefined)
    this.log('shared bet')
    return { ok: true, target: l.share_title ?? 'Telegram', message: `Shared to ${l.share_title ?? 'Telegram'}` }
  }

  // ------------------------------------------------------------ alerts while the glasses are away
  async alert(u: LiveUpdate): Promise<number> {
    const market = this.service.store.get(u.marketId)
    if (!market) return 0
    const now = this.clock.now()
    // Old news: a demo rewind fast-forwards the match from kickoff, which re-emits earlier goals.
    if (u.ts < now - STALE_MS) return 0
    // One alert per real-world game: a goal moves the match odds AND the winner
    // market, but the fan should get a single message.
    const game = this.service.store.gameKey(market.id)
    const moment = momentKey(u.highlight ?? '')
    // At the final whistle, settle first: owners of a paper bet get "your bet won/lost" instead of the generic final.
    if (moment === 'final') this.service.settleMarket(market.id)
    const links = this.db.prepare('SELECT * FROM telegram_links WHERE alerts = 1').all() as unknown as LinkRow[]
    const chats = new Set<string>()
    let sent = 0
    for (const l of links) {
      if (chats.has(l.chat_id)) continue
      if (this.presence.isWatching(l.user_id)) continue // the glasses already show it
      const told = this.resultSent.get(`${l.user_id}|${game}`)
      if (moment === 'final' && told != null && now - told < STALE_MS) continue
      const muted = this.db.prepare('SELECT MAX(until) AS until FROM telegram_mutes WHERE user_id = ? AND market_id IN (?, ?)').get(l.user_id, game, market.id) as { until: number | null }
      if (muted.until != null && muted.until > now) continue
      // Big moments (goal, final, penalties…) always go out, once each — a swing alert a minute
      // earlier must not swallow the goal. Swings and lead changes share a per-game cooldown.
      const coolKey = `${l.user_id}|${game}`
      const key = moment ? `${coolKey}|${moment}` : coolKey
      const prev = this.lastAlert.get(key)
      const prevCool = this.lastAlert.get(coolKey)
      if (prev != null && (moment ? moment === 'final' || now - prev < MOMENT_ONCE_MS : now - prev < this.opts.alertCooldownSec * 1000)) continue
      // Reserve before any await, so concurrent updates (match + winner market) can't double-send;
      // a goal also starts the cooldown so its follow-up odds swing doesn't send a second message.
      this.lastAlert.set(key, now)
      this.lastAlert.set(coolKey, now)
      const signals = await this.service.userSignals(l.user_id)
      const holdsWallet = signals.walletPositions.some((p) => p.conditionId === market.conditionId || market.legs?.some((x) => x.conditionId === p.conditionId))
      const paper = signals.openPaper.filter((p) => p.marketId === market.id)
      if (!holdsWallet && !paper.length) {
        restore(this.lastAlert, key, prev)
        restore(this.lastAlert, coolKey, prevCool)
        continue
      }
      const bets = (await this.service.portfolio(l.user_id)).bets.filter((b) => b.marketId === market.id && b.status === 'open')
      // Feature the side this fan actually backed (paper bet first, then wallet).
      const card = await this.service.cardFor(market, market.live ? 'live' : 'signal', l.user_id, bets[0]?.outcomeIndex)
      const curve = await this.service.store.curve(market.id, card.focus)
      const betLine = bets.length ? `Your paper: ${bets.map((b) => `${money(b.stake)} on ${b.outcomeLabel} at ${cents(b.price)}`).join(', ')}` : 'In your Polymarket wallet'
      const lead = `${TOPIC_EMOJI[market.topics[0] as Topic] ?? '📈'} ${u.highlight}`
      chats.add(l.chat_id)
      try {
        await this.sendCard(l.chat_id, marketCardImage(card, curve, u.highlight ?? card.fact), `${lead}\n${this.caption(card)}\n${betLine}\n(Your glasses app is off — open OddsUp to follow live.)`, {
          inline_keyboard: [[{ text: '🔕 Mute this game', callback_data: `mute:${game}` }, this.polymarketButton(market)]],
        })
        sent++
      } catch (e) {
        // Blocked bot, rate limit, network: release the reservation so the next update can try again,
        // and carry on with the other recipients.
        restore(this.lastAlert, key, prev)
        restore(this.lastAlert, coolKey, prevCool)
        if (/forbidden|blocked|chat not found/i.test((e as Error).message)) this.db.prepare('UPDATE telegram_links SET alerts = 0 WHERE user_id = ?').run(l.user_id)
        this.log(`alert not delivered: ${(e as Error).message}`)
      }
    }
    if (sent) this.log(`alerts sent=${sent}`)
    return sent
  }

  /** Demo retake: the replay clock jumps back, so forget which moments were already sent. */
  resetAlerts(): void {
    this.lastAlert.clear()
    this.resultSent.clear()
  }
}

/** Key for a once-per-event alert ("Goal PSG 1–1" → goal:1–1), or null for swings and lead changes. */
export function momentKey(highlight: string): string | null {
  const m = highlight.match(/^(Goal|Touchdown|Final|Penalties|Extra time|Overtime)\b/)
  if (!m) return null
  if (m[1] === 'Final') return 'final'
  const score = highlight.match(/\d+\s*[–-]\s*\d+/)?.[0]?.replace(/\s/g, '').replace('-', '–')
  return `${m[1]!.toLowerCase()}:${score ?? highlight}`
}

function restore(map: Map<string, number>, key: string, prev: number | undefined): void {
  if (prev == null) map.delete(key)
  else map.set(key, prev)
}
