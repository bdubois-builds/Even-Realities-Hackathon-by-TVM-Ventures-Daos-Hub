import type { CurvePoint } from '../../shared/types'
import { getJson } from './http'

// CLOB API — READ-ONLY market data. OddsUp never calls order, cancel or any
// authenticated endpoint (enforced by http.ts and scripts/check-rules.ts).

export const CLOB = process.env.POLYMARKET_CLOB_URL ?? 'https://clob.polymarket.com'

export async function fetchPriceHistory(tokenId: string, opts: { startTs?: number; endTs?: number; interval?: string; fidelity?: number }): Promise<CurvePoint[]> {
  const q = new URLSearchParams({ market: tokenId })
  if (opts.startTs) q.set('startTs', String(Math.floor(opts.startTs)))
  if (opts.endTs) q.set('endTs', String(Math.floor(opts.endTs)))
  if (opts.interval && !opts.startTs) q.set('interval', opts.interval)
  q.set('fidelity', String(opts.fidelity ?? 5))
  const res = await getJson<{ history?: Array<{ t: number; p: number }> }>(`${CLOB}/prices-history?${q}`)
  return (res.history ?? []).map((h) => ({ t: h.t * 1000, p: h.p }))
}

export async function fetchMidpoints(tokenIds: string[]): Promise<Record<string, number>> {
  if (tokenIds.length === 0) return {}
  const out: Record<string, number> = {}
  for (let i = 0; i < tokenIds.length; i += 100) {
    const batch = tokenIds.slice(i, i + 100)
    const res = await getJson<Record<string, string>>(`${CLOB}/midpoints?token_ids=${batch.join(',')}`)
    for (const [k, v] of Object.entries(res)) out[k] = Number(v)
  }
  return out
}
