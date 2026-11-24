// Shared HTTP helper for read-only Polymarket calls: timeout, gzip (Gamma
// requires it for large pages; undici fetch sends Accept-Encoding by default),
// small retry on 429/5xx, and a strict allow-list of hosts.

const ALLOWED_HOSTS = new Set([
  'gamma-api.polymarket.com',
  'clob.polymarket.com',
  'data-api.polymarket.com',
])

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function getJson<T>(url: string, opts: { timeoutMs?: number; retries?: number } = {}): Promise<T> {
  const u = new URL(url)
  if (!ALLOWED_HOSTS.has(u.hostname)) throw new Error(`host not allowed: ${u.hostname}`)
  if (u.pathname.includes('/order')) throw new Error('order endpoints are forbidden (paper trading only)')
  const retries = opts.retries ?? 1
  let lastErr: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 8000)
    try {
      const res = await fetch(u, { signal: ctrl.signal, headers: { accept: 'application/json', 'user-agent': 'oddsup/1.0' } })
      if (res.status === 429 || res.status >= 500) throw new HttpError(res.status, `${res.status} ${u.pathname}`)
      if (!res.ok) throw new HttpError(res.status, `${res.status} ${u.pathname}`)
      return (await res.json()) as T
    } catch (err) {
      lastErr = err
      if (err instanceof HttpError && err.status < 500 && err.status !== 429) throw err
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)))
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastErr
}
