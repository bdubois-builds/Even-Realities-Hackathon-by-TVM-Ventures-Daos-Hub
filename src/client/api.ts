import type {
  Card,
  CashoutQuote,
  CashoutResult,
  GuardrailBlock,
  Intent,
  LaunchPayload,
  LiveUpdate,
  PaperBet,
  PaperQuote,
  PortfolioSummary,
  UserEvent,
  UserSettings,
} from '../shared/types'

// The ONLY network surface of the WebView: our own backend. No Polymarket,
// STT or LLM hosts and no API keys ever appear in the client bundle.

export type VoiceAction =
  | { action: 'confirm'; quote: PaperQuote; card: Card }
  | { action: 'blocked'; block: GuardrailBlock; card: Card | null }
  | { action: 'card'; card: Card }
  | { action: 'live' }
  | { action: 'portfolio' }
  | { action: 'next' }
  | { action: 'back' }
  | { action: 'share'; ok: boolean; target: string | null; message: string }
  | { action: 'cashout'; quote: CashoutQuote; card: Card }
  | { action: 'none'; message: string }

export interface VoiceResult {
  intent: Intent
  echo: string
  via: 'rules' | 'llm'
  result: VoiceAction
}

export type QuoteResult = { quote: PaperQuote } | { block: GuardrailBlock }
export type ConfirmResult = { bet: PaperBet } | { block: GuardrailBlock }

export interface Health {
  ok: boolean
  demo: 'off' | 'replay'
  scenario: string | null
  stt: string
  brain: string
}

function apiBase(): string {
  const q = new URLSearchParams(location.search).get('api')
  // `?api=` is a development convenience. In a shipped build a link must never be able to point the
  // app, and the session token it sends, at someone else's backend.
  const override = q && (import.meta.env.DEV || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(q)) ? q : null
  return (override ?? (import.meta.env.VITE_API_BASE as string | undefined) ?? '').replace(/\/$/, '')
}

export interface TelegramStatus {
  enabled: boolean
  botUsername: string | null
  linked: boolean
  username: string | null
  alerts: boolean
  shareTarget: string | null
}

export class Api {
  readonly base = apiBase()
  private token: string | null = null
  /** Demo-only: the next voice request carries this utterance (ignored by a live backend). */
  demoUtterance: string | null = new URLSearchParams(location.search).get('voice')

  /** Called with every newly issued session token, so the host can store it. */
  onToken: ((token: string) => void) | null = null
  private renewing: Promise<void> | null = null

  setToken(t: string): void {
    this.token = t
  }

  getToken(): string | null {
    return this.token
  }

  /**
   * Get a fresh device session (first launch with the backend down, or the backend lost the old
   * one). Shared by concurrent callers, so a burst of 401s issues one session, not five.
   */
  private renew(): Promise<void> {
    this.renewing ??= (async () => {
      const res = await fetch(`${this.base}/v1/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(8000) })
      if (!res.ok) throw new ApiError(res.status, 'session failed')
      const { token } = (await res.json()) as { token: string }
      this.token = token
      this.onToken?.(token)
    })().finally(() => (this.renewing = null))
    return this.renewing
  }

  private async req<T>(method: string, path: string, body?: unknown, timeoutMs = 8000, retried = false): Promise<T> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await fetch(`${this.base}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      })
      if (res.status === 401 && !retried && path !== '/v1/session') {
        // No session, or one the backend no longer knows: get a new one once and repeat the request.
        await this.renew()
        return await this.req<T>(method, path, body, timeoutMs, true)
      }
      if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as { error?: string }).error ?? res.statusText)
      return (await res.json()) as T
    } finally {
      clearTimeout(timer)
    }
  }

  health = () => this.req<Health>('GET', '/v1/health')
  /** An opaque device session. No account id is sent: the token stored on the device is the only credential. */
  session = () => this.req<{ token: string; userId: string }>('POST', '/v1/session', {})
  launch = () => this.req<LaunchPayload>('GET', '/v1/launch')
  live = () => this.req<{ cards: Card[] }>('GET', '/v1/live')
  signals = () => this.req<{ cards: Card[] }>('GET', '/v1/signals')
  card = (marketId: string, focus?: number) => this.req<{ card: Card }>('GET', `/v1/markets/${encodeURIComponent(marketId)}/card${focus != null ? `?focus=${focus}` : ''}`)
  curve = (marketId: string, focus: number) => this.req<{ points: number[] }>('GET', `/v1/markets/${encodeURIComponent(marketId)}/curve?focus=${focus}`)
  event = (marketId: string, kind: 'tap' | 'view') => this.req<{ ok: true }>('POST', '/v1/events', { marketId, kind })
  quote = (marketId: string, outcomeIndex: number, stake: number, source: 'tap' | 'voice') => this.req<QuoteResult>('POST', '/v1/paper/quote', { marketId, outcomeIndex, stake, source })
  /** `confirmation` must be the literal 'tap' — only an explicit tap/ring press confirms. */
  confirm = (quoteId: string, confirmation: 'tap') => this.req<ConfirmResult>('POST', '/v1/paper/confirm', { quoteId, confirmation })
  cashoutQuote = (marketId: string, outcomeIndex?: number) =>
    this.req<{ quote: CashoutQuote } | { block: GuardrailBlock }>('POST', '/v1/paper/cashout/quote', { marketId, outcomeIndex })
  /** Closing a position also takes the literal 'tap'. */
  cashoutConfirm = (quoteId: string, confirmation: 'tap') =>
    this.req<{ sale: CashoutResult } | { block: GuardrailBlock }>('POST', '/v1/paper/cashout/confirm', { quoteId, confirmation })
  portfolio = () => this.req<PortfolioSummary>('GET', '/v1/portfolio')
  settings = () => this.req<{ settings: UserSettings }>('GET', '/v1/settings')
  saveSettings = (patch: Partial<UserSettings>) => this.req<{ settings: UserSettings; handleResolved: boolean | null }>('PUT', '/v1/settings', patch)
  intent = (text: string, marketId: string | null, focus: number | null) => this.req<VoiceResult>('POST', '/v1/intent', { text, marketId, focus })
  armDemoUtterance = (utterance: string) => this.req<{ ok: true }>('POST', '/v1/demo/voice-test', { utterance })
  demoRetake = () => this.req<{ ok: true }>('POST', '/v1/demo/retake')
  /** Jump the replay forward to a minute after kickoff; the paper ledger is kept. */
  demoSkip = (minute: number) => this.req<{ ok: true }>('POST', '/v1/demo/skip', { minute })
  /** Glasses app on screen or not: while away, alerts go to Telegram instead. */
  presence = (foreground: boolean) => this.req<{ ok: true }>('POST', '/v1/presence', { foreground })
  telegramStatus = () => this.req<TelegramStatus>('GET', '/v1/telegram/status')
  telegramPair = () => this.req<{ code: string; deepLink: string | null; botUsername: string | null; expiresAt: number }>('POST', '/v1/telegram/pair')
  telegramAlerts = (alerts: boolean) => this.req<TelegramStatus>('PUT', '/v1/telegram/settings', { alerts })
  telegramShare = (betId?: string) => this.req<{ ok: boolean; target: string | null; message: string }>('POST', '/v1/telegram/share', { betId })

  async stt(wav: Uint8Array, marketId: string | null, focus: number | null): Promise<VoiceResult> {
    const q = new URLSearchParams()
    if (marketId) q.set('marketId', marketId)
    if (focus != null) q.set('focus', String(focus))
    const headers: Record<string, string> = { 'content-type': 'audio/wav' }
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (this.demoUtterance) {
      headers['x-oddsup-demo-utterance'] = encodeURIComponent(this.demoUtterance)
      this.demoUtterance = null
    }
    const res = await fetch(`${this.base}/v1/stt?${q}`, { method: 'POST', headers, body: wav as BodyInit, signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new ApiError(res.status, 'voice failed')
    return (await res.json()) as VoiceResult
  }

  /** Live updates via Server-Sent Events (EventSource reconnects automatically). */
  stream(marketIds: string[], onUpdate: (u: LiveUpdate) => void, onUser?: (e: UserEvent) => void, onState?: (up: boolean, closed: boolean) => void): () => void {
    const q = new URLSearchParams({ markets: marketIds.join(','), token: this.token ?? '' })
    const es = new EventSource(`${this.base}/v1/stream?${q}`)
    es.addEventListener('update', (e) => onUpdate(JSON.parse((e as MessageEvent).data) as LiveUpdate))
    es.addEventListener('user', (e) => onUser?.(JSON.parse((e as MessageEvent).data) as UserEvent))
    es.addEventListener('hello', () => onState?.(true, false))
    // readyState CLOSED: the browser gave up (e.g. the session is gone) and will not retry by itself.
    es.onerror = () => onState?.(false, es.readyState === EventSource.CLOSED)
    return () => es.close()
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
