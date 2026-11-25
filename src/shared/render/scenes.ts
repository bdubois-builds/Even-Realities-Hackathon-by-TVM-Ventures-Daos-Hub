import { cents, deltaPts, money, pct } from '../format'
import type { IconKey } from '../types'
import { arcPoints, Gray4, type Pt } from './canvas'
import { drawText, measureText } from './font'
import { drawCheck, drawIcon } from './icons'

// Image-container scenes. Each returns a 288×144 (max G2 image size) frame.

export const IMG_W = 288
export const IMG_H = 144

export interface HeroInput {
  /** Probability 0..1 of the focus outcome. */
  p: number
  label: string
  icon: IconKey
  /** 1h (or since-open) delta in probability units. */
  delta: number | null
  /** All outcome prices (moneyline) → label-free split bar; `focus` is the big number. */
  split?: number[]
  focus?: number
}

export function heroScene(h: HeroInput): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  drawIcon(c, h.icon, 12, 14, 38, 15)
  const digits = pct(h.p)
  const size = digits.length >= 3 ? 74 : 86
  const x0 = 62
  const y0 = 12
  const w = drawText(c, digits, x0, y0, { size, weight: size / 15, tracking: 2.4, level: 15 })
  drawText(c, '%', x0 + w + 6, y0 + 2, { size: 34, weight: 2.6, tracking: 1.6, level: 12 })
  c.glow(3, 0.5)
  // Outcome label under the number, widely tracked for a calm HUD look.
  const label = h.label.toUpperCase()
  let labelSize = 15
  while (labelSize > 9 && measureText(label, { size: labelSize, tracking: 3.4 }) > IMG_W - x0 - 4) labelSize--
  drawText(c, label, x0, 116, { size: labelSize, weight: 1.45, tracking: 3.4, level: 13 })
  const d = deltaPts(h.delta)
  if (d) drawText(c, d, 12, 64, { size: 12, weight: 1.25, tracking: 1.4, level: 11 })
  if (h.split && h.split.length >= 2) splitBar(c, h.split, h.focus ?? 0, x0, 138, IMG_W - 10 - x0)
  return c
}

/** Thin segmented bar: one segment per outcome, the focused one at full brightness. */
export function splitBar(c: Gray4, prices: readonly number[], focus: number, x: number, y: number, w: number): void {
  const total = prices.reduce((a, p) => a + Math.max(0, p), 0) || 1
  const gap = 4
  const usable = w - gap * (prices.length - 1)
  let cx = x
  prices.forEach((p, i) => {
    const sw = Math.max(3, (Math.max(0, p) / total) * usable)
    c.roundRect(cx, y, sw, 4, 2, i === focus ? 15 : i === 1 && prices.length === 3 ? 4 : 7)
    cx += sw + gap
  })
}

/** Fritsch–Carlson monotone cubic interpolation: smooth, never overshoots. */
export function monotoneSample(ys: readonly number[], samples: number): number[] {
  const n = ys.length
  if (n === 0) return []
  if (n === 1) return Array(samples).fill(ys[0])
  const d: number[] = []
  for (let i = 0; i < n - 1; i++) d.push(ys[i + 1]! - ys[i]!)
  const m: number[] = [d[0]!]
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2)
  m.push(d[n - 2]!)
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0
      m[i + 1] = 0
      continue
    }
    const a = m[i]! / d[i]!
    const b = m[i + 1]! / d[i]!
    const s = a * a + b * b
    if (s > 9) {
      const t = 3 / Math.sqrt(s)
      m[i] = t * a * d[i]!
      m[i + 1] = t * b * d[i]!
    }
  }
  const out: number[] = []
  for (let k = 0; k < samples; k++) {
    const x = (k / (samples - 1)) * (n - 1)
    const i = Math.min(n - 2, Math.floor(x))
    const t = x - i
    const h00 = 2 * t ** 3 - 3 * t ** 2 + 1
    const h10 = t ** 3 - 2 * t ** 2 + t
    const h01 = -2 * t ** 3 + 3 * t ** 2
    const h11 = t ** 3 - t ** 2
    out.push(h00 * ys[i]! + h10 * m[i]! + h01 * ys[i + 1]! + h11 * m[i + 1]!)
  }
  return out
}

export function downsample(values: readonly number[], max: number): number[] {
  if (values.length <= max) return [...values]
  const out: number[] = []
  for (let i = 0; i < max; i++) {
    const a = Math.floor((i * values.length) / max)
    const b = Math.max(a + 1, Math.floor(((i + 1) * values.length) / max))
    let s = 0
    for (let j = a; j < b; j++) s += values[j]!
    out.push(s / (b - a))
  }
  out[out.length - 1] = values[values.length - 1]!
  return out
}

export interface CurveInput {
  points: readonly number[]
  /** Alternates 0/1 on each live tick so the endpoint halo "breathes". */
  pulse: number
}

export function curveScene(ci: CurveInput): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  const pts = downsample(ci.points.filter((v) => Number.isFinite(v)), 48)
  if (pts.length < 2) {
    c.capsule(10, IMG_H / 2, IMG_W - 20, IMG_H / 2, 1.2, 6)
    return c
  }
  const L = 8
  const R = IMG_W - 18
  const T = 18
  const B = 124
  let lo = Math.min(...pts)
  let hi = Math.max(...pts)
  const span = Math.max(0.12, hi - lo)
  const mid = (hi + lo) / 2
  lo = Math.max(0, mid - span * 0.6)
  hi = Math.min(1, mid + span * 0.6)
  if (hi - lo < span) {
    if (lo === 0) hi = Math.min(1, lo + span * 1.2)
    else lo = Math.max(0, hi - span * 1.2)
  }
  const yOf = (v: number) => B - ((v - lo) / (hi - lo)) * (B - T)
  // label-free 50% guide, dotted
  if (lo < 0.5 && hi > 0.5) {
    const gy = Math.round(yOf(0.5))
    for (let x = L; x < R; x += 7) c.disc(x, gy, 0.8, 3)
  }
  const samples = Math.round((R - L) / 2)
  const ys = monotoneSample(pts, samples).map(yOf)
  const line: Pt[] = ys.map((y, i) => ({ x: L + (i / (samples - 1)) * (R - L), y }))
  // area gradient under the line
  for (let i = 0; i < line.length - 1; i++) {
    const p = line[i]!
    for (let x = Math.floor(p.x); x < Math.ceil(line[i + 1]!.x); x++) {
      const yTop = p.y + ((line[i + 1]!.y - p.y) * (x - p.x)) / (line[i + 1]!.x - p.x)
      for (let y = Math.ceil(yTop + 2); y <= B + 14; y++) {
        const f = 1 - (y - yTop) / (B + 14 - yTop)
        c.plot(x, y, 5.2 * f ** 1.6)
      }
    }
  }
  c.polyline(line, 1.7, 15)
  c.glow(2, 0.4)
  const end = line[line.length - 1]!
  c.disc(end.x, end.y, 4.4, 15)
  c.ring(end.x, end.y, ci.pulse ? 10.5 : 8, 1.6, ci.pulse ? 6 : 8)
  if (ci.pulse) c.ring(end.x, end.y, 15, 1.2, 3)
  return c
}

export function stakeScene(stake: number, label: string): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  const text = money(stake)
  // Largest size that fits the frame ("$12.50" must not run off the edge).
  let size = 84
  while (size > 40 && measureText(text, { size, weight: size / 15, tracking: 2.2 }) > IMG_W - 22) size -= 4
  drawText(c, text, 14, 14 + (84 - size) / 2, { size, weight: size / 15, tracking: 2.2, level: 15 })
  c.glow(3, 0.45)
  const l = `ON ${label.toUpperCase()}`
  let s = 15
  while (s > 9 && measureText(l, { size: s, tracking: 3.2 }) > IMG_W - 20) s--
  drawText(c, l, 16, 116, { size: s, weight: 1.45, tracking: 3.2, level: 13 })
  return c
}

export function quoteScene(price: number, payout: number, label = 'PAYS IF RIGHT'): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  // price pill
  const priceText = cents(price)
  // The pill grows with the label ("38.5¢" is wider than "40¢") so the price never shrinks.
  const style = { size: 34, weight: 2.8, tracking: 2, level: 15 }
  const textW = measureText(priceText, style)
  const pillW = Math.min(IMG_W - 28, Math.max(128, Math.ceil(textW) + 44))
  c.roundRect(14, 14, pillW, 58, 29, 4, 2)
  drawText(c, priceText, 14 + (pillW - textW) / 2, 26, style)
  drawText(c, label, 16, 84, { size: 11, weight: 1.15, tracking: 3, level: 9 })
  drawText(c, money(payout, { cents: true }), 16, 104, { size: 26, weight: 2.3, tracking: 2, level: 15 })
  return c
}

export function receiptScene(pulse: number): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  const cx = IMG_W / 2
  const cy = IMG_H / 2
  c.ring(cx, cy, 46, 4, 15)
  if (pulse) c.ring(cx, cy, 60, 1.6, 4)
  drawCheck(c, cx, cy, 70, 15)
  c.glow(3, 0.5)
  return c
}

export function blockedScene(kind: 'cooldown' | 'cap' | 'other', fraction: number): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  const cx = IMG_W / 2
  const cy = IMG_H / 2
  c.ring(cx, cy, 46, 3, 5)
  const sweep = Math.max(0.02, Math.min(1, fraction)) * 360
  c.polyline(arcPoints(cx, cy, 46, 46, -90, -90 + sweep, 64), 3.2, 15)
  if (kind === 'cap') {
    c.capsule(cx - 18, cy, cx + 18, cy, 4, 15)
  } else if (kind === 'cooldown') {
    c.capsule(cx, cy, cx, cy - 26, 3, 15)
    c.capsule(cx, cy, cx + 18, cy + 8, 3, 15)
  } else {
    c.capsule(cx, cy - 24, cx, cy + 6, 4, 15)
    c.disc(cx, cy + 22, 4.5, 15)
  }
  c.glow(3, 0.4)
  return c
}

export function pnlScene(pnl: number, label: string): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  const sign = pnl > 0.004 ? '+' : pnl < -0.004 ? '-' : ''
  const text = `${sign}$${Math.abs(pnl).toFixed(2)}`
  let size = 62
  while (size > 30 && measureText(text, { size, weight: size / 15, tracking: 2 }) > IMG_W - 24) size -= 4
  drawText(c, text, 14, 22, { size, weight: size / 15, tracking: 2, level: 15 })
  c.glow(3, 0.45)
  drawText(c, label.toUpperCase(), 16, 116, { size: 14, weight: 1.4, tracking: 3.4, level: 12 })
  return c
}

/** Centred P/L for result screens (cashed out, won, lost). */
export function resultScene(pnl: number, pulse: number): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  const sign = pnl > 0.004 ? '+' : pnl < -0.004 ? '-' : ''
  const text = `${sign}$${Math.abs(pnl).toFixed(2)}`
  let size = 58
  while (size > 28 && measureText(text, { size, weight: size / 15, tracking: 2 }) > IMG_W - 28) size -= 4
  const w = measureText(text, { size, weight: size / 15, tracking: 2 })
  drawText(c, text, (IMG_W - w) / 2, 34, { size, weight: size / 15, tracking: 2, level: 15 })
  c.glow(3, 0.5)
  // An underline that widens once: a calm "done" beat.
  const half = pulse ? 96 : 54
  c.capsule(IMG_W / 2 - half, 124, IMG_W / 2 + half, 124, 1.4, pnl >= 0 ? 12 : 6)
  return c
}

/**
 * Big-moment frame shown in the curve slot for a few seconds ("GOAL", "FINAL"):
 * one word, rays around it, and the line that matters underneath.
 */
export function burstScene(word: string, sub: string, phase: number): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  const cx = IMG_W / 2
  const cy = 56
  const rays = 14
  for (let i = 0; i < rays; i++) {
    const a = ((i + (phase ? 0.5 : 0)) / rays) * Math.PI * 2
    // No rays pointing down: that is where the score line sits.
    if (Math.sin(a) > 0.45) continue
    const r0 = phase ? 122 : 108
    const r1 = phase ? 150 : 132
    c.capsule(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0 * 0.5, cx + Math.cos(a) * r1, cy + Math.sin(a) * r1 * 0.5, 1.5, phase ? 6 : 9)
  }
  const text = word.toUpperCase()
  let size = 56
  while (size > 26 && measureText(text, { size, weight: size / 14, tracking: 4 }) > 196) size -= 4
  const w = measureText(text, { size, weight: size / 14, tracking: 4 })
  drawText(c, text, cx - w / 2, cy - size / 2, { size, weight: size / 14, tracking: 4, level: 15 })
  c.glow(3, 0.55)
  const label = sub.toUpperCase()
  let s2 = 17
  while (s2 > 10 && measureText(label, { size: s2, weight: 1.5, tracking: 3 }) > IMG_W - 16) s2--
  const w2 = measureText(label, { size: s2, weight: 1.5, tracking: 3 })
  drawText(c, label, cx - w2 / 2, 118, { size: s2, weight: 1.5, tracking: 3, level: 13 })
  return c
}

export function barsScene(values: readonly number[]): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  const n = Math.max(1, values.length)
  const max = Math.max(1, ...values.map(Math.abs))
  const bw = Math.min(36, (IMG_W - 40) / n - 8)
  values.forEach((v, i) => {
    const h = Math.max(4, (Math.abs(v) / max) * 96)
    const x = 20 + i * (bw + 8)
    c.roundRect(x, 120 - h, bw, h, Math.min(6, bw / 2), v >= 0 ? 14 : 6)
  })
  c.capsule(14, 122, IMG_W - 14, 122, 0.8, 4)
  return c
}

/** Loading: a quiet ring with one bright quarter. Not the microphone: nobody is listening. */
export function loadingScene(): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  const cx = IMG_W / 2
  const cy = IMG_H / 2 + 4
  c.ring(cx, cy, 40, 2.4, 4)
  c.polyline(arcPoints(cx, cy, 40, 40, -90, 0, 24), 3.4, 15)
  c.glow(3, 0.4)
  return c
}

export function micScene(level: number): Gray4 {
  const c = new Gray4(IMG_W, IMG_H)
  const cx = IMG_W / 2
  const cy = IMG_H / 2 + 4
  const s = 92
  c.roundRect(cx - s * 0.16, cy - s * 0.46, s * 0.32, s * 0.56, s * 0.16, 15)
  c.polyline(arcPoints(cx, cy - s * 0.04, s * 0.27, s * 0.27, 0, 180, 24), s * 0.035, 15)
  c.capsule(cx, cy + s * 0.23, cx, cy + s * 0.38, s * 0.035, 15)
  c.capsule(cx - s * 0.14, cy + s * 0.4, cx + s * 0.14, cy + s * 0.4, s * 0.035, 15)
  const rings = Math.round(Math.min(3, Math.max(1, level * 3)))
  for (let i = 0; i < rings; i++) c.ring(cx, cy - 12, 52 + i * 12, 1.6, 7 - i * 2)
  c.glow(3, 0.4)
  return c
}
