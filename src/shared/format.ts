// Tiny, deterministic formatters. Glyphs used here are all present in the
// G2 firmware font (verified with @evenrealities/pretext getAdvW > 0):
// ▲ ▼ · – ¢ $ % ● ○ ━ ─ → …

export const UP = '▲'
export const DOWN = '▼'
export const DOT = '·'
export const EN_DASH = '–'

/** Probability (0..1) → whole percent string without the % sign. */
export function pct(p: number): string {
  if (!Number.isFinite(p)) return '–'
  const v = p * 100
  if (v > 0 && v < 1) return '<1'
  if (v < 100 && v > 99) return '>99'
  return String(Math.round(v))
}

/**
 * Probability → price in cents, to a tenth: 0.4 → `40¢`, 0.125 → `12.5¢`.
 * Polymarket mids often sit on a half cent. Rounding the label to a whole cent would show
 * "$10 at 13¢ pays $80.00", which does not add up: the price on screen is the price filled.
 */
export function cents(p: number): string {
  const v = p * 100
  if (v > 0 && v < 1) return '<1¢'
  const tenths = Math.round(v * 10) / 10
  return `${Number.isInteger(tenths) ? tenths : tenths.toFixed(1)}¢`
}

export function money(usd: number, opts: { cents?: boolean } = {}): string {
  const neg = usd < 0
  const abs = Math.abs(usd)
  const whole = Number.isInteger(abs) && !opts.cents
  const body = whole ? abs.toFixed(0) : abs.toFixed(2)
  return `${neg ? '-' : ''}$${body}`
}

export function signedMoney(usd: number): string {
  if (Math.abs(usd) < 0.005) return '$0.00'
  return `${usd > 0 ? '+' : '-'}$${Math.abs(usd).toFixed(2)}`
}

/** Probability delta → points with arrow, e.g. 0.04 → `▲4`. Returns '' for |Δ| < 0.5pt. */
export function deltaPts(d: number | null | undefined): string {
  if (d == null || !Number.isFinite(d)) return ''
  const pts = Math.round(d * 100)
  if (pts === 0) return ''
  return `${pts > 0 ? UP : DOWN}${Math.abs(pts)}`
}

/** `10-7` → `10–7` (typographic en dash). */
export function prettyScore(score: string | null | undefined): string {
  if (!score) return ''
  return score.replace(/\s*-\s*/g, EN_DASH)
}

const PERIOD_LABELS: Record<string, string> = {
  HT: 'Half',
  FT: 'Final',
  OT: 'OT',
  PEN: 'Pens',
  ET: 'Extra time',
  ET1: 'ET',
  ET2: 'ET',
  ETHT: 'ET break',
  SUS: 'Paused',
  POST: 'Postponed',
  CAN: 'Canceled',
  INT: 'Paused',
  AB: 'Abandoned',
}

export function prettyPeriod(period: string | null | undefined): string {
  if (!period) return ''
  const p = period.trim()
  return PERIOD_LABELS[p] ?? p
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

export function round(v: number, digits = 4): number {
  const f = 10 ** digits
  return Math.round(v * f) / f
}

export function titleCase(s: string): string {
  return s.replace(/\b([a-z])/g, (m) => m.toUpperCase())
}
