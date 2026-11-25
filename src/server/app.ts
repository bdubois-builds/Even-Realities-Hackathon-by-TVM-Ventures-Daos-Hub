import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { LiveUpdate } from '../shared/types'
import type { Config } from './config'
import type { Presence } from './presence'
import type { TelegramBot } from './telegram/bot'
import type { TgUpdate } from './telegram/api'
import type { LiveHub } from './live/hub'
import type { Service } from './service'
import { MAX_WAV_BYTES, parseWav, SttError, type MockStt, type SttProviderImpl } from './stt'

// OddsUp HTTP API. Everything the glasses WebView needs goes through here —
// the client never talks to Polymarket, STT or LLM providers directly.

export interface AppDeps {
  cfg: Config
  service: Service
  hub: LiveHub
  stt: SttProviderImpl
  mockStt: MockStt
  demo?: { reset: () => void; retake?: () => void; skip?: (minute: number) => boolean; state: () => Record<string, unknown> }
  presence?: Presence
  telegram?: TelegramBot | null
  log?: (line: string) => void
}

type Handler = (ctx: Ctx) => Promise<unknown> | unknown
interface Ctx {
  req: IncomingMessage
  res: ServerResponse
  url: URL
  params: Record<string, string>
  userId: string | null
  body: () => Promise<unknown>
  raw: (limit: number) => Promise<Uint8Array>
}

class HttpErr extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

async function readRaw(req: IncomingMessage, limit: number): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > limit) throw new HttpErr(413, 'payload too large')
    chunks.push(c as Buffer)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

export function createApp(deps: AppDeps): Server {
  const { cfg, service, hub } = deps
  const log = deps.log ?? ((l: string) => console.log(l))
  const routes: Array<{ method: string; re: RegExp; keys: string[]; auth: boolean; h: Handler }> = []
  const route = (method: string, path: string, h: Handler, auth = true) => {
    const keys: string[] = []
    const re = new RegExp(`^${path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)'))}$`)
    routes.push({ method, re, keys, auth, h })
  }
  const need = (u: string | null): string => {
    if (!u) throw new HttpErr(401, 'unauthorized')
    return u
  }
  // When a game ends, settle its open paper bets (each owner is told once, on glasses or Telegram).
  hub.subscribe((u) => {
    if (u.game?.ended || service.store.get(u.marketId)?.ended) service.settleMarket(u.marketId)
  })
  const ctxOf = (q: URLSearchParams) => ({ marketId: q.get('marketId'), focus: q.has('focus') ? Number(q.get('focus')) : null })
  // Fixed one-minute windows, in memory: enough to stop a loop from minting sessions or burning STT quota.
  const windows = new Map<string, { start: number; n: number }>()
  const limit = (key: string, perMinute: number): void => {
    const now = Date.now()
    if (windows.size > 5000) for (const [k, w] of windows) if (now - w.start >= 60_000) windows.delete(k)
    const w = windows.get(key)
    if (!w || now - w.start >= 60_000) return void windows.set(key, { start: now, n: 1 })
    if (++w.n > perMinute) throw new HttpErr(429, 'rate limited')
  }
  const ipOf = (req: IncomingMessage) => req.socket.remoteAddress ?? 'unknown'

  route('GET', '/v1/health', () => ({
    ok: true,
    demo: cfg.demo,
    scenario: cfg.demo === 'replay' ? cfg.demoScenario : null,
    stt: deps.stt.name,
    brain: cfg.brainMode,
    paperOnly: true,
  }), false)

  route('POST', '/v1/session', async (c) => {
    limit(`session|${ipOf(c.req)}`, cfg.rateSessionsPerMin)
    return service.createSession()
  }, false)

  route('GET', '/v1/launch', (c) => service.launch(need(c.userId)))
  route('GET', '/v1/live', async (c) => ({ cards: await service.liveCards(need(c.userId)) }))
  route('GET', '/v1/signals', async (c) => ({ cards: await service.signalCards(need(c.userId)) }))

  route('GET', '/v1/markets/:id/curve', async (c) => {
    need(c.userId)
    const focus = Number(c.url.searchParams.get('focus') ?? 0)
    if (!Number.isInteger(focus) || focus < 0) throw new HttpErr(400, 'focus must be an outcome index')
    return { points: await service.store.curve(c.params.id!, focus) }
  })

  route('GET', '/v1/markets/:id/card', async (c) => {
    const m = service.store.get(c.params.id!)
    if (!m) throw new HttpErr(404, 'unknown market')
    const focus = c.url.searchParams.has('focus') ? Number(c.url.searchParams.get('focus')) : undefined
    return { card: await service.cardFor(m, m.live ? 'live' : 'signal', need(c.userId), focus) }
  })

  route('POST', '/v1/events', async (c) => {
    const b = (await c.body()) as { marketId?: string; kind?: string }
    if (!b?.marketId || !['tap', 'view', 'bet'].includes(b.kind ?? '')) throw new HttpErr(400, 'marketId and kind required')
    service.recordEvent(need(c.userId), b.marketId, b.kind as 'tap' | 'view')
    return { ok: true }
  })

  route('POST', '/v1/ask', async (c) => {
    const b = (await c.body()) as { query?: string; marketId?: string }
    if (typeof b?.query !== 'string' || !b.query.trim()) throw new HttpErr(400, 'query required')
    const card = await service.ask(need(c.userId), b.query, b.marketId)
    if (!card) throw new HttpErr(404, 'no market found')
    return { card }
  })

  // Typed command path (phone companion, tests). Same pipeline as voice minus audio.
  route('POST', '/v1/intent', async (c) => {
    const b = (await c.body()) as { text?: string; marketId?: string; focus?: number }
    if (typeof b?.text !== 'string' || !b.text.trim()) throw new HttpErr(400, 'text required')
    const r = await service.voice(need(c.userId), b.text, { marketId: b.marketId ?? null, focus: b.focus ?? null })
    log(`intent via=${r.via} type=${r.intent.type} action=${r.result.action}`)
    return r
  })

  route('POST', '/v1/stt', async (c) => {
    const userId = need(c.userId)
    limit(`stt|${userId}`, cfg.rateVoicePerMin)
    const t0 = Date.now()
    const wav = await c.raw(MAX_WAV_BYTES)
    const info = parseWav(wav)
    const demoUtterance = cfg.demo === 'replay' ? (c.req.headers['x-oddsup-demo-utterance'] as string | undefined) : undefined
    const text = await deps.stt.transcribe(wav, info, demoUtterance ? decodeURIComponent(demoUtterance) : null)
    // `wav` and `text` go out of scope here; neither is persisted or logged.
    const r = await service.voice(userId, text, ctxOf(c.url.searchParams))
    log(`stt provider=${deps.stt.name} audio_ms=${info.durationMs} via=${r.via} intent=${r.intent.type} action=${r.result.action} ms=${Date.now() - t0}`)
    return r
  })

  route('POST', '/v1/paper/quote', async (c) => {
    const b = (await c.body()) as { marketId?: string; outcomeIndex?: number; stake?: number; source?: 'tap' | 'voice' }
    if (!b?.marketId || typeof b.outcomeIndex !== 'number' || typeof b.stake !== 'number') throw new HttpErr(400, 'marketId, outcomeIndex, stake required')
    return service.quote(need(c.userId), b.marketId, b.outcomeIndex, b.stake, b.source === 'voice' ? 'voice' : 'tap')
  })

  route('POST', '/v1/paper/confirm', async (c) => {
    const b = (await c.body()) as { quoteId?: string; confirmation?: unknown }
    if (!b?.quoteId) throw new HttpErr(400, 'quoteId required')
    return service.confirm(need(c.userId), b.quoteId, b.confirmation)
  })

  // Close an open paper position at the current price. Same contract as a bet: quote, then an explicit tap.
  route('POST', '/v1/paper/cashout/quote', async (c) => {
    const b = (await c.body()) as { marketId?: string; outcomeIndex?: number }
    if (!b?.marketId) throw new HttpErr(400, 'marketId required')
    return service.cashoutQuote(need(c.userId), b.marketId, typeof b.outcomeIndex === 'number' ? b.outcomeIndex : null)
  })

  route('POST', '/v1/paper/cashout/confirm', async (c) => {
    const b = (await c.body()) as { quoteId?: string; confirmation?: unknown }
    if (!b?.quoteId) throw new HttpErr(400, 'quoteId required')
    return service.cashoutConfirm(need(c.userId), b.quoteId, b.confirmation)
  })

  route('GET', '/v1/portfolio', (c) => service.portfolio(need(c.userId)))

  // Glasses app on screen or not (FOREGROUND_ENTER / FOREGROUND_EXIT): routes alerts to Telegram while away.
  route('POST', '/v1/presence', async (c) => {
    const b = (await c.body()) as { foreground?: boolean }
    deps.presence?.setForeground(need(c.userId), b?.foreground !== false)
    return { ok: true }
  })

  // ---- Telegram (bot token stays on the server; the WebView only sees these routes)
  const tg = () => {
    if (!deps.telegram) throw new HttpErr(503, 'Telegram bot not configured on the backend')
    return deps.telegram
  }
  route('GET', '/v1/telegram/status', (c) => (deps.telegram ? deps.telegram.status(need(c.userId)) : { enabled: false, botUsername: null, linked: false, username: null, alerts: false, shareTarget: null }))
  route('POST', '/v1/telegram/pair', (c) => tg().createPairing(need(c.userId)))
  route('PUT', '/v1/telegram/settings', async (c) => {
    const b = (await c.body()) as { alerts?: boolean }
    return tg().setAlerts(need(c.userId), b?.alerts !== false)
  })
  route('POST', '/v1/telegram/share', async (c) => {
    const b = ((await c.body()) ?? {}) as { betId?: string }
    tg()
    return service.share(need(c.userId), b.betId ?? null)
  })
  if (cfg.telegramMode === 'webhook' && cfg.telegramWebhookSecret) {
    const secret = cfg.telegramWebhookSecret
    route('POST', '/v1/telegram/webhook/:secret', async (c) => {
      if (c.params.secret !== secret) throw new HttpErr(404, 'not found')
      // Always 200: an error here would make Telegram re-deliver the same update over and over.
      const update = (await c.body().catch(() => null)) as TgUpdate | null
      if (update && typeof update === 'object') await tg().handleUpdate(update).catch((e) => log(`telegram update failed: ${(e as Error).message}`))
      return { ok: true }
    }, false)
  }
  route('GET', '/v1/settings', (c) => ({ settings: service.getSettings(need(c.userId)) }))
  route('PUT', '/v1/settings', async (c) => {
    const b = ((await c.body()) ?? {}) as Record<string, unknown>
    if (typeof b !== 'object' || Array.isArray(b)) throw new HttpErr(400, 'settings object required')
    for (const k of ['walletAddress', 'polymarketHandle']) if (b[k] != null && typeof b[k] !== 'string') throw new HttpErr(400, `${k} must be a string`)
    return service.updateSettings(need(c.userId), b as never)
  })

  if (cfg.demo === 'replay') {
    const local = (c: Ctx) => {
      const ip = c.req.socket.remoteAddress ?? ''
      if (!/^(::1|::ffff:127\.|127\.)/.test(ip)) throw new HttpErr(403, 'demo controls are local only')
    }
    route('POST', '/v1/demo/voice-test', async (c) => {
      local(c)
      const b = (await c.body()) as { utterance?: string }
      if (!b?.utterance) throw new HttpErr(400, 'utterance required')
      deps.mockStt.arm(String(b.utterance).slice(0, 200))
      return { ok: true }
    }, false)
    route('POST', '/v1/demo/reset', (c) => {
      local(c)
      deps.demo?.reset()
      return { ok: true }
    }, false)
    route('POST', '/v1/demo/retake', (c) => {
      local(c)
      deps.demo?.retake?.()
      return { ok: true }
    }, false)
    route('POST', '/v1/demo/skip', async (c) => {
      local(c)
      const b = (await c.body()) as { minute?: unknown }
      if (typeof b?.minute !== 'number' || !Number.isFinite(b.minute) || b.minute < 0) throw new HttpErr(400, 'minute required')
      if (!deps.demo?.skip?.(b.minute)) throw new HttpErr(409, 'the replay is already past that minute')
      return { ok: true }
    }, false)
    route('GET', '/v1/demo/state', () => deps.demo?.state() ?? {}, false)
    // Demo/E2E only: a pairing code for the simulator's glasses session (stands in for the phone's "Connect Telegram").
    route('POST', '/v1/demo/telegram-pair', (c) => {
      local(c)
      const uid = service.latestUserId()
      if (!uid) throw new HttpErr(404, 'no session yet')
      return tg().createPairing(uid)
    }, false)
  }

  // Path with secrets masked: the only form of a request path that is ever logged.
  const safePath = (p: string) => p.replace(/(\/webhook\/)[^/]+/, '$1***')
  const server = createServer(async (req, res) => {
    const started = Date.now()
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://local')
    } catch {
      // e.g. "GET //": not a path we serve. Answer it; never let it reach the process as an unhandled rejection.
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'bad request' }))
      return
    }
    const origin = req.headers.origin
    const allow = cfg.corsOrigins.includes('*') ? '*' : origin && cfg.corsOrigins.includes(origin) ? origin : ''
    if (allow) {
      res.setHeader('access-control-allow-origin', allow)
      res.setHeader('access-control-allow-headers', 'authorization, content-type, x-oddsup-demo-utterance')
      res.setHeader('access-control-allow-methods', 'GET, POST, PUT, OPTIONS')
      res.setHeader('access-control-max-age', '600')
    }
    res.setHeader('cache-control', 'no-store')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }
    const auth = req.headers.authorization?.replace(/^Bearer\s+/i, '') ?? null

    if (req.method === 'GET' && url.pathname === '/v1/stream') {
      const userId = service.userFromToken(url.searchParams.get('token') ?? auth)
      if (!userId) {
        res.writeHead(401).end()
        return
      }
      const ids = new Set((url.searchParams.get('markets') ?? '').split(',').filter(Boolean))
      res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'keep-alive', 'cache-control': 'no-store' })
      res.write(`event: hello\ndata: ${JSON.stringify({ ts: service.clock.now() })}\n\n`)
      const send = (u: LiveUpdate) => {
        if (ids.size && !ids.has(u.marketId)) return
        res.write(`event: update\ndata: ${JSON.stringify(u)}\n\n`)
      }
      const unsub = hub.subscribe(send)
      // Events for this user only (a paper bet settled).
      const unsubUser = service.onUserEvent((uid, e) => {
        if (uid === userId) res.write(`event: user\ndata: ${JSON.stringify(e)}\n\n`)
      })
      deps.presence?.streamOpened(userId)
      const ka = setInterval(() => res.write(': keep-alive\n\n'), 15_000)
      req.on('close', () => {
        deps.presence?.streamClosed(userId)
        unsub()
        unsubUser()
        clearInterval(ka)
      })
      return
    }

    let status = 200
    try {
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname))
      if (!r) throw new HttpErr(404, 'not found')
      const m = url.pathname.match(r.re)!
      const params: Record<string, string> = {}
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1]!)))
      let bodyCache: unknown
      const ctx: Ctx = {
        req,
        res,
        url,
        params,
        userId: service.userFromToken(auth),
        raw: (limit) => readRaw(req, limit),
        body: async () => {
          if (bodyCache !== undefined) return bodyCache
          const buf = await readRaw(req, 64 * 1024)
          if (!buf.length) return (bodyCache = null)
          try {
            bodyCache = JSON.parse(new TextDecoder().decode(buf))
          } catch {
            throw new HttpErr(400, 'invalid JSON')
          }
          return bodyCache
        },
      }
      if (r.auth && !ctx.userId) throw new HttpErr(401, 'unauthorized')
      const out = await r.h(ctx)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(out))
    } catch (err) {
      // A malformed %-escape in the path is the caller's mistake, not ours.
      status = err instanceof HttpErr || err instanceof SttError ? err.status : err instanceof URIError ? 400 : 500
      if (status === 500) log(`error ${req.method} ${safePath(url.pathname)}: ${(err as Error).message}`)
      if (!res.headersSent) res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: status === 500 ? 'internal error' : err instanceof URIError ? 'bad request' : (err as Error).message }))
    } finally {
      // Paths only: no query strings (tokens) and no bodies (voice) are ever logged; webhook secrets are masked.
      if (url.pathname !== '/v1/health') log(`${req.method} ${safePath(url.pathname)} ${status} ${Date.now() - started}ms`)
    }
  })
  return server
}
