import type { WalletPosition } from '../../shared/types'
import { getJson } from './http'

// Data API v2 — public, read-only wallet positions (no auth, no keys).

export const DATA_API = process.env.POLYMARKET_DATA_URL ?? 'https://data-api.polymarket.com'

export interface DataPositionRow {
  proxy_wallet?: string
  condition_id: string
  token_id: string
  outcome: string
  title: string
  status?: string
  current_size: number
  current_value: number
  event_id?: string | number | null
}

export function normalizePositions(rows: DataPositionRow[]): WalletPosition[] {
  return rows
    .filter((r) => (r.current_size ?? 0) > 0 && r.status !== 'REDEEMABLE' && r.status !== 'CLOSED')
    .map((r) => ({
      conditionId: r.condition_id,
      tokenId: String(r.token_id),
      outcome: r.outcome,
      title: r.title,
      size: Number(r.current_size),
      currentValue: Number(r.current_value ?? 0),
      eventId: r.event_id != null ? String(r.event_id) : null,
    }))
}

export async function fetchPositions(wallet: string): Promise<WalletPosition[]> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) throw new Error('invalid wallet address')
  const q = new URLSearchParams({ user: wallet, limit: '100', status: 'OPEN' })
  const res = await getJson<{ data?: DataPositionRow[] | null }>(`${DATA_API}/v2/positions?${q}`)
  return normalizePositions(res.data ?? [])
}
