import { HttpsProxyAgent } from 'https-proxy-agent'
import WebSocket from 'ws'
import type { LiveHub } from './hub'

// Live sources: the public CLOB market channel (odds) and the public Sports
// channel (scores). Read-only, no auth. Reconnects with backoff; keeps the
// subscription in sync with the markets the store is tracking.

const MARKET_WS = process.env.POLYMARKET_MARKET_WS ?? 'wss://ws-subscriptions-clob.polymarket.com/ws/market'
const SPORTS_WS = process.env.POLYMARKET_SPORTS_WS ?? 'wss://sports-api.polymarket.com/ws'

function agent() {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy
  return proxy ? new HttpsProxyAgent(proxy) : undefined
}

export class PolymarketLive {
  private market: WebSocket | null = null
  private sports: WebSocket | null = null
  private tokens: string[] = []
  private ping: ReturnType<typeof setInterval> | null = null
  private flushTimer: ReturnType<typeof setInterval> | null = null
  private stopped = false
  private backoff = 1000

  constructor(
    private hub: LiveHub,
    private tokensFn: () => string[],
  ) {}

  start(): void {
    this.stopped = false
    this.connectMarket()
    this.connectSports()
    this.flushTimer = setInterval(() => {
      this.hub.flush(Date.now())
      this.syncTokens()
    }, 250)
  }

  stop(): void {
    this.stopped = true
    if (this.ping) clearInterval(this.ping)
    if (this.flushTimer) clearInterval(this.flushTimer)
    this.market?.close()
    this.sports?.close()
  }

  private syncTokens(): void {
    const next = this.tokensFn()
    const add = next.filter((t) => !this.tokens.includes(t))
    if (add.length && this.market?.readyState === WebSocket.OPEN) {
      this.market.send(JSON.stringify({ operation: 'subscribe', assets_ids: add, custom_feature_enabled: true }))
      this.tokens.push(...add)
    }
  }

  private connectMarket(): void {
    if (this.stopped) return
    const ws = new WebSocket(MARKET_WS, { agent: agent() })
    this.market = ws
    ws.on('open', () => {
      this.backoff = 1000
      this.tokens = this.tokensFn()
      ws.send(JSON.stringify({ assets_ids: this.tokens, type: 'market', custom_feature_enabled: true }))
      if (this.ping) clearInterval(this.ping)
      this.ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('PING'), 10_000)
    })
    ws.on('message', (data) => {
      const s = data.toString()
      if (s === 'PONG') return
      let msg: unknown
      try {
        msg = JSON.parse(s)
      } catch {
        return
      }
      const now = Date.now()
      for (const e of Array.isArray(msg) ? msg : [msg]) {
        // One odd frame from upstream (null, a book without sides…) must never take the process down.
        try {
          if (e && typeof e === 'object') this.onMarketEvent(e as Record<string, unknown>, now)
        } catch {
          /* skip the frame */
        }
      }
    })
    ws.on('close', () => this.retry(() => this.connectMarket()))
    ws.on('error', () => ws.close())
  }

  private onMarketEvent(e: Record<string, unknown>, now: number): void {
    const push = (asset: unknown, bid: unknown, ask: unknown) => {
      const b = Number(bid)
      const a = Number(ask)
      if (!Number.isFinite(b) || !Number.isFinite(a) || a <= 0 || a - b > 0.2) return
      this.hub.ingest({ kind: 'price', tokenId: String(asset), p: Math.round(((a + b) / 2) * 1000) / 1000 }, now)
    }
    if (e.event_type === 'best_bid_ask') push(e.asset_id, e.best_bid, e.best_ask)
    else if (e.event_type === 'price_change' && Array.isArray(e.price_changes))
      for (const pc of e.price_changes as Array<Record<string, unknown> | null>) {
        if (pc && typeof pc === 'object') push(pc.asset_id, pc.best_bid, pc.best_ask)
      }
    else if (Array.isArray(e.bids) && Array.isArray(e.asks)) {
      const bids = (e.bids as Array<{ price: string } | null>).map((x) => Number(x?.price)).filter(Number.isFinite)
      const asks = (e.asks as Array<{ price: string } | null>).map((x) => Number(x?.price)).filter(Number.isFinite)
      if (bids.length && asks.length) push(e.asset_id, Math.max(...bids), Math.min(...asks))
    }
  }

  private connectSports(): void {
    if (this.stopped) return
    const ws = new WebSocket(SPORTS_WS, { agent: agent() })
    this.sports = ws
    ws.on('message', (data) => {
      const s = data.toString()
      if (s === 'ping') {
        ws.send('pong')
        return
      }
      let m: Record<string, unknown>
      try {
        m = JSON.parse(s)
      } catch {
        return
      }
      if (!m || typeof m !== 'object' || m.gameId == null || !Number.isFinite(Number(m.gameId))) return
      this.hub.ingest(
        {
          kind: 'game',
          gameId: Number(m.gameId),
          score: String(m.score ?? ''),
          period: String(m.period ?? ''),
          elapsed: String(m.elapsed ?? ''),
          live: Boolean(m.live),
          ended: Boolean(m.ended),
        },
        Date.now(),
      )
    })
    ws.on('close', () => this.retry(() => this.connectSports()))
    ws.on('error', () => ws.close())
  }

  private retry(fn: () => void): void {
    if (this.stopped) return
    const wait = this.backoff
    this.backoff = Math.min(30_000, this.backoff * 2)
    setTimeout(fn, wait)
  }
}
