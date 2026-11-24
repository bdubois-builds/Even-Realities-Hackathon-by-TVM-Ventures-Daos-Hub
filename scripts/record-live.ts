// Records the public Polymarket market + sports WebSockets for the currently
// live games into a raw JSONL file (input for scripts/capture-fixtures.ts).
//
//   npx tsx scripts/record-live.ts [seconds=600] [out=recording.jsonl]
//
// Read-only public channels; no auth, no orders. Top-of-book only.
import { createWriteStream, writeFileSync } from 'node:fs'
import { HttpsProxyAgent } from 'https-proxy-agent'
import WebSocket from 'ws'
import { fetchLiveEvents, primaryMarket } from '../src/server/polymarket/gamma'
import { installProxyFromEnv } from '../src/server/proxy'

installProxyFromEnv()
const seconds = Number(process.argv[2] ?? 600)
const outPath = process.argv[3] ?? 'recording.jsonl'
const agent = process.env.HTTPS_PROXY ? new HttpsProxyAgent(process.env.HTTPS_PROXY) : undefined

const live = await fetchLiveEvents()
writeFileSync(`${outPath}.snapshot.json`, JSON.stringify(live))
const tokens = live.flatMap((e) => primaryMarket(e)?.outcomes.map((o) => o.tokenId) ?? [])
console.log(`recording ${live.length} live events (${tokens.length} tokens) for ${seconds}s → ${outPath}`)
const out = createWriteStream(outPath)
const t0 = Date.now()
const write = (ch: string, msg: unknown) => out.write(`${JSON.stringify({ t: Date.now() - t0, ch, msg })}\n`)

const market = new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market', { agent })
market.on('open', () => {
  market.send(JSON.stringify({ assets_ids: tokens, type: 'market', custom_feature_enabled: true }))
  setInterval(() => market.send('PING'), 10_000)
})
market.on('message', (d) => {
  const s = d.toString()
  if (s === 'PONG') return
  let msg: unknown
  try {
    msg = JSON.parse(s)
  } catch {
    return
  }
  for (const e of (Array.isArray(msg) ? msg : [msg]) as Array<Record<string, unknown>>) {
    if (Array.isArray(e.bids) && Array.isArray(e.asks)) {
      const bids = (e.bids as Array<{ price: string }>).map((x) => Number(x.price))
      const asks = (e.asks as Array<{ price: string }>).map((x) => Number(x.price))
      write('market', { event_type: 'book_top', asset_id: e.asset_id, best_bid: bids.length ? Math.max(...bids) : null, best_ask: asks.length ? Math.min(...asks) : null, timestamp: e.timestamp })
    } else if (e.event_type === 'price_change' && Array.isArray(e.price_changes)) {
      for (const pc of e.price_changes as Array<Record<string, unknown>>)
        write('market', { event_type: 'price_change', asset_id: pc.asset_id, best_bid: pc.best_bid, best_ask: pc.best_ask, timestamp: e.timestamp })
    } else write('market', e)
  }
})
const sports = new WebSocket('wss://sports-api.polymarket.com/ws', { agent })
sports.on('message', (d) => {
  const s = d.toString()
  if (s === 'ping') return void sports.send('pong')
  try {
    write('sports', JSON.parse(s))
  } catch {
    /* ignore */
  }
})
setTimeout(() => {
  out.end()
  market.close()
  sports.close()
  console.log('done')
  process.exit(0)
}, seconds * 1000)
