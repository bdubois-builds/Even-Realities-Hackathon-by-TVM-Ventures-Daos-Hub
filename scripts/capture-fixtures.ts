// Builds the deterministic demo fixtures in ./fixtures from REAL Polymarket data.
//
//   npx tsx scripts/capture-fixtures.ts \
//     [--snapshot live-events.json] [--top top-events.json] [--recording recording.jsonl]
//
// Without --snapshot/--top it fetches fresh data from Gamma. --recording is the
// raw JSONL written by scripts/record-live.ts (market + sports WebSockets); it is
// compacted into fixtures/replay/live-replay.json. Price histories come from the
// CLOB /prices-history endpoint up to the moment the replay starts, so the
// trend curve continues seamlessly into the replayed ticks.
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { installProxyFromEnv } from '../src/server/proxy'
import { fetchLiveEvents, fetchTopEvents, isSubEvent, primaryMarket, trimEvent, type GammaEvent } from '../src/server/polymarket/gamma'
import { fetchPriceHistory } from '../src/server/polymarket/clob'
import { isSignal } from '../src/shared/ranking'

installProxyFromEnv()

const args = new Map<string, string>()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ''), process.argv[i + 1]!)

const FIX = join(process.cwd(), 'fixtures')
for (const d of ['gamma', 'clob', 'replay', 'data-api']) mkdirSync(join(FIX, d), { recursive: true })

function loadEvents(path: string): GammaEvent[] {
  const raw = JSON.parse(readFileSync(path, 'utf8'))
  const list: Array<Record<string, unknown>> = Array.isArray(raw) ? raw : (raw.events ?? raw.data ?? [])
  return list.map((e) => trimEvent(e)).filter((e) => !isSubEvent(e))
}

function thin(pts: Array<[number, number]>, max = 240): Array<[number, number]> {
  if (pts.length <= max) return pts
  const step = pts.length / max
  const out: Array<[number, number]> = []
  for (let i = 0; i < max; i++) out.push(pts[Math.floor(i * step)]!)
  out[out.length - 1] = pts[pts.length - 1]!
  return out
}

async function firstRecordingTs(path: string): Promise<number | null> {
  const rl = createInterface({ input: createReadStream(path) })
  for await (const line of rl) {
    const r = JSON.parse(line) as { t: number; msg: { timestamp?: string } }
    if (r.msg?.timestamp) {
      rl.close()
      return Number(r.msg.timestamp) - r.t
    }
  }
  return null
}

async function main() {
  const live = args.has('snapshot') ? loadEvents(args.get('snapshot')!) : await fetchLiveEvents()
  const top = args.has('top') ? loadEvents(args.get('top')!) : await fetchTopEvents(50)
  // Gamma keeps some suspended/multi-day games flagged live for weeks; a glance card wants real-time games.
  const nowish = Date.now()
  const liveWithMarket = live.filter(
    (e) => e.live && primaryMarket(e) && e.period !== 'SUS' && (!e.startTime || nowish - Date.parse(e.startTime) < 12 * 3600_000),
  )
  const signals = top
    .filter((e) => !e.live)
    .filter((e) => (e.markets ?? []).length > 0)
    .slice(0, 40)
  const recording = args.get('recording')
  const t0 = (recording ? await firstRecordingTs(recording) : null) ?? Date.now()
  console.log(`live events: ${liveWithMarket.length}, signal events: ${signals.length}, replay t0: ${new Date(t0).toISOString()}`)

  writeFileSync(join(FIX, 'gamma', 'live-events.json'), JSON.stringify(liveWithMarket, null, 1))
  writeFileSync(join(FIX, 'gamma', 'top-events.json'), JSON.stringify(signals, null, 1))

  // ---- price histories (outcome 0 token of each primary / signal market)
  const history: Record<string, Array<[number, number]>> = {}
  for (const e of liveWithMarket) {
    const m = primaryMarket(e)!
    const tok = m.outcomes[0]!.tokenId
    const start = e.startTime ? Date.parse(e.startTime) - 20 * 60_000 : t0 - 3 * 3600_000
    try {
      const pts = await fetchPriceHistory(tok, { startTs: start / 1000, endTs: t0 / 1000, fidelity: 1 })
      history[tok] = thin(pts.map((p) => [Math.round(p.t / 1000), p.p]))
      console.log(`history ${e.slug}: ${pts.length} pts`)
    } catch (err) {
      console.warn(`history failed for ${e.slug}: ${(err as Error).message}`)
    }
  }
  // Signal markets first (they can become the launch card), then the most traded ones.
  const signalMarkets = signals
    .flatMap((e) => (e.markets ?? []).map((gm) => ({ e, gm })))
    .map((x) => ({ ...x, sig: isSignal({ live: false, closed: false, ended: false, change1h: x.gm.oneHourPriceChange ?? null, volume24h: x.gm.volume24hr ?? 0 } as never) }))
    .sort((a, b) => Number(b.sig) - Number(a.sig) || Number(b.gm.volume24hr ?? 0) - Number(a.gm.volume24hr ?? 0))
  let n = 0
  for (const { e, gm } of signalMarkets) {
    const tokens = JSON.parse(gm.clobTokenIds) as string[]
    if (n >= 110) break
    try {
      const pts = await fetchPriceHistory(tokens[0]!, { startTs: t0 / 1000 - 24 * 3600, endTs: t0 / 1000, fidelity: 15 })
      if (pts.length) {
        history[tokens[0]!] = thin(pts.map((p) => [Math.round(p.t / 1000), p.p]))
        n++
      }
    } catch (err) {
      console.warn(`history failed for ${e.slug}: ${(err as Error).message}`)
    }
  }
  writeFileSync(join(FIX, 'clob', 'price-history.json'), JSON.stringify(history))
  console.log(`price histories: ${Object.keys(history).length}`)

  // ---- compact replay of the live WebSocket recording
  if (recording) {
    const tokenIndex = new Map<string, number>()
    const tokens: string[] = []
    const gameIds = new Set<number>()
    for (const e of liveWithMarket) {
      const m = primaryMarket(e)!
      for (const o of m.outcomes) {
        tokenIndex.set(o.tokenId, tokens.length)
        tokens.push(o.tokenId)
      }
      if (e.gameId) gameIds.add(Number(e.gameId))
    }
    const events: Array<Array<number | string | boolean | null>> = []
    const lastMid = new Map<number, number>()
    const lastScore = new Map<number, string>()
    const rl = createInterface({ input: createReadStream(recording) })
    for await (const line of rl) {
      const r = JSON.parse(line) as { t: number; ch: string; msg: Record<string, unknown> }
      if (r.ch === 'market') {
        const idx = tokenIndex.get(String(r.msg.asset_id))
        if (idx == null || r.msg.event_type === 'last_trade_price') continue
        const bid = Number(r.msg.best_bid)
        const ask = Number(r.msg.best_ask)
        if (!Number.isFinite(bid) || !Number.isFinite(ask) || ask <= 0 || ask - bid > 0.2) continue
        const mid = Math.round(((bid + ask) / 2) * 1000) / 1000
        if (Math.abs(mid - (lastMid.get(idx) ?? -1)) < 0.005) continue
        lastMid.set(idx, mid)
        events.push([r.t, 'p', idx, mid])
      } else if (r.ch === 'sports') {
        const gid = Number(r.msg.gameId)
        if (!gameIds.has(gid)) continue
        const key = [r.msg.score, r.msg.period, r.msg.elapsed, r.msg.live, r.msg.ended].join('|')
        if (lastScore.get(gid) === key) continue
        lastScore.set(gid, key)
        events.push([r.t, 's', gid, String(r.msg.score ?? ''), String(r.msg.period ?? ''), String(r.msg.elapsed ?? ''), Boolean(r.msg.live), Boolean(r.msg.ended)])
      }
    }
    const out = { t0, durationMs: events.length ? (events[events.length - 1]![0] as number) : 0, tokens, events }
    writeFileSync(join(FIX, 'replay', 'live-replay.json'), JSON.stringify(out))
    console.log(`replay events: ${events.length} over ${Math.round(out.durationMs / 1000)}s`)
  }

  writeFileSync(
    join(FIX, 'meta.json'),
    JSON.stringify(
      {
        capturedAt: new Date().toISOString(),
        replayStartedAt: new Date(t0).toISOString(),
        t0,
        sources: {
          liveEvents: 'GET https://gamma-api.polymarket.com/events/keyset?live=true&closed=false',
          topEvents: 'GET https://gamma-api.polymarket.com/events/keyset?closed=false&order=volume24hr&ascending=false',
          priceHistory: 'GET https://clob.polymarket.com/prices-history',
          replay: 'wss://ws-subscriptions-clob.polymarket.com/ws/market + wss://sports-api.polymarket.com/ws',
        },
      },
      null,
      1,
    ),
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
