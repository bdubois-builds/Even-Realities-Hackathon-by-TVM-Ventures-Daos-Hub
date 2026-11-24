import type { IconKey } from '../types'
import { arcPoints, type Gray4, type Pt } from './canvas'

// Topic icons designed at native size (default 40×40) with simple silhouettes,
// as the Even design guidelines recommend. All strokes are round-capped and
// anti-aliased so they read clearly through the waveguide.

type Draw = (c: Gray4, x: number, y: number, s: number, lv: number) => void

const rot = (p: Pt, cx: number, cy: number, deg: number): Pt => {
  const a = (deg * Math.PI) / 180
  const dx = p.x - cx
  const dy = p.y - cy
  return { x: cx + dx * Math.cos(a) - dy * Math.sin(a), y: cy + dx * Math.sin(a) + dy * Math.cos(a) }
}

const basketball: Draw = (c, x, y, s, lv) => {
  const cx = x + s / 2
  const cy = y + s / 2
  const r = s * 0.44
  const w = s * 0.045
  c.ring(cx, cy, r, w * 2, lv)
  c.capsule(cx, cy - r, cx, cy + r, w, lv)
  c.capsule(cx - r, cy, cx + r, cy, w, lv)
  c.polyline(arcPoints(cx - r * 1.15, cy, r * 0.75, r * 0.82, -62, 62), w, lv)
  c.polyline(arcPoints(cx + r * 1.15, cy, r * 0.75, r * 0.82, 118, 242), w, lv)
}

const football: Draw = (c, x, y, s, lv) => {
  const cx = x + s / 2
  const cy = y + s / 2
  const pts = arcPoints(0, 0, s * 0.46, s * 0.27, 0, 360, 64).map((p) => rot({ x: cx + p.x, y: cy + p.y }, cx, cy, -35))
  c.polygon(pts, lv)
  // laces knocked out of the solid ball
  const a = rot({ x: cx - s * 0.18, y: cy }, cx, cy, -35)
  const b = rot({ x: cx + s * 0.18, y: cy }, cx, cy, -35)
  c.capsule(a.x, a.y, b.x, b.y, s * 0.035, 0, 'erase')
  for (const t of [-0.12, -0.04, 0.04, 0.12]) {
    const p = rot({ x: cx + s * t, y: cy - s * 0.07 }, cx, cy, -35)
    const q = rot({ x: cx + s * t, y: cy + s * 0.07 }, cx, cy, -35)
    c.capsule(p.x, p.y, q.x, q.y, s * 0.03, 0, 'erase')
  }
}

const hockey: Draw = (c, x, y, s, lv) => {
  const w = s * 0.06
  c.polyline(
    [
      { x: x + s * 0.72, y: y + s * 0.08 },
      { x: x + s * 0.36, y: y + s * 0.74 },
      { x: x + s * 0.12, y: y + s * 0.74 },
    ],
    w,
    lv,
  )
  const px = x + s * 0.7
  const py = y + s * 0.76
  c.polygon(arcPoints(px, py, s * 0.17, s * 0.08, 0, 360, 40), lv)
  c.polygon(arcPoints(px, py - s * 0.07, s * 0.17, s * 0.08, 0, 360, 40), lv)
  c.polyline(arcPoints(px, py - s * 0.07, s * 0.17, s * 0.08, 0, 180, 20), s * 0.02, 0)
}

const soccer: Draw = (c, x, y, s, lv) => {
  const cx = x + s / 2
  const cy = y + s / 2
  const r = s * 0.44
  c.ring(cx, cy, r, s * 0.08, lv)
  const pent: Pt[] = []
  for (let i = 0; i < 5; i++) {
    const a = ((-90 + i * 72) * Math.PI) / 180
    pent.push({ x: cx + Math.cos(a) * s * 0.15, y: cy + Math.sin(a) * s * 0.15 })
  }
  c.polygon(pent, lv)
  for (let i = 0; i < 5; i++) {
    const a = ((-90 + i * 72) * Math.PI) / 180
    c.capsule(cx + Math.cos(a) * s * 0.15, cy + Math.sin(a) * s * 0.15, cx + Math.cos(a) * r, cy + Math.sin(a) * r, s * 0.035, lv)
  }
}

const baseball: Draw = (c, x, y, s, lv) => {
  const cx = x + s / 2
  const cy = y + s / 2
  const r = s * 0.44
  c.ring(cx, cy, r, s * 0.08, lv)
  c.polyline(arcPoints(cx - r * 1.25, cy, r * 0.8, r * 0.8, -48, 48), s * 0.035, lv)
  c.polyline(arcPoints(cx + r * 1.25, cy, r * 0.8, r * 0.8, 132, 228), s * 0.035, lv)
  for (const k of [-0.5, -0.2, 0.1, 0.4]) {
    const yy = cy + r * 0.8 * k * 1.4
    c.capsule(cx - r * 0.62, yy, cx - r * 0.42, yy - s * 0.03, s * 0.02, lv)
    c.capsule(cx + r * 0.62, yy, cx + r * 0.42, yy - s * 0.03, s * 0.02, lv)
  }
}

const tennis: Draw = (c, x, y, s, lv) => {
  const cx = x + s / 2
  const cy = y + s / 2
  const r = s * 0.44
  c.ring(cx, cy, r, s * 0.08, lv)
  c.polyline(arcPoints(cx - r * 1.05, cy, r * 0.72, r * 0.9, -62, 62), s * 0.045, lv)
  c.polyline(arcPoints(cx + r * 1.05, cy, r * 0.72, r * 0.9, 118, 242), s * 0.045, lv)
}

const cricket: Draw = (c, x, y, s, lv) => {
  const bat = [
    { x: x + s * 0.18, y: y + s * 0.08 },
    { x: x + s * 0.3, y: y + s * 0.2 },
  ]
  c.capsule(bat[0]!.x, bat[0]!.y, bat[1]!.x, bat[1]!.y, s * 0.04, lv)
  const blade = [
    { x: x + s * 0.27, y: y + s * 0.24 },
    { x: x + s * 0.35, y: y + s * 0.16 },
    { x: x + s * 0.8, y: y + s * 0.62 },
    { x: x + s * 0.72, y: y + s * 0.7 },
  ]
  c.polygon(blade, lv)
  c.disc(x + s * 0.3, y + s * 0.75, s * 0.12, lv)
}

const mma: Draw = (c, x, y, s, lv) => {
  const cx = x + s / 2
  const cy = y + s / 2
  const pts: Pt[] = []
  for (let i = 0; i <= 8; i++) {
    const a = ((22.5 + i * 45) * Math.PI) / 180
    pts.push({ x: cx + Math.cos(a) * s * 0.44, y: cy + Math.sin(a) * s * 0.44 })
  }
  c.polyline(pts, s * 0.045, lv)
  c.disc(cx, cy, s * 0.13, lv)
}

const esports: Draw = (c, x, y, s, lv) => {
  c.roundRect(x + s * 0.04, y + s * 0.26, s * 0.92, s * 0.5, s * 0.2, lv, s * 0.08)
  const cx = x + s * 0.3
  const cy = y + s * 0.51
  c.capsule(cx - s * 0.09, cy, cx + s * 0.09, cy, s * 0.035, lv)
  c.capsule(cx, cy - s * 0.09, cx, cy + s * 0.09, s * 0.035, lv)
  c.disc(x + s * 0.66, y + s * 0.45, s * 0.045, lv)
  c.disc(x + s * 0.76, y + s * 0.57, s * 0.045, lv)
}

const crypto: Draw = (c, x, y, s, lv) => {
  const cx = x + s / 2
  const cy = y + s / 2
  c.ring(cx, cy, s * 0.44, s * 0.07, lv)
  // ₿ built from strokes
  const w = s * 0.04
  const l = cx - s * 0.12
  const t = cy - s * 0.2
  const b = cy + s * 0.2
  c.capsule(l, t, l, b, w, lv)
  c.polyline([{ x: l, y: t }, ...arcPoints(cx + s * 0.02, cy - s * 0.1, s * 0.11, s * 0.1, 270, 450), { x: l, y: cy }], w, lv)
  c.polyline([{ x: l, y: cy }, ...arcPoints(cx + s * 0.04, cy + s * 0.1, s * 0.12, s * 0.1, 270, 450), { x: l, y: b }], w, lv)
  c.capsule(l + s * 0.06, t - s * 0.07, l + s * 0.06, t, w * 0.8, lv)
  c.capsule(l + s * 0.06, b, l + s * 0.06, b + s * 0.07, w * 0.8, lv)
}

const politics: Draw = (c, x, y, s, lv) => {
  // A capitol dome: dome, drum, columns, base.
  const cx = x + s / 2
  c.polygon(arcPoints(cx, y + s * 0.42, s * 0.2, s * 0.2, 180, 360, 24), lv)
  c.capsule(cx, y + s * 0.06, cx, y + s * 0.2, s * 0.03, lv)
  c.fillRect(x + s * 0.18, y + s * 0.44, s * 0.64, s * 0.06, lv)
  for (const k of [0.24, 0.39, 0.54, 0.69]) c.fillRect(x + s * k, y + s * 0.53, s * 0.07, s * 0.26, lv)
  c.fillRect(x + s * 0.1, y + s * 0.82, s * 0.8, s * 0.08, lv)
}

const economy: Draw = (c, x, y, s, lv) => {
  const base = y + s * 0.9
  const bars = [0.35, 0.55, 0.42, 0.75]
  bars.forEach((h, i) => c.fillRect(x + s * (0.08 + i * 0.22), base - s * h, s * 0.14, s * h, lv * 0.55))
  c.polyline(
    [
      { x: x + s * 0.1, y: y + s * 0.6 },
      { x: x + s * 0.38, y: y + s * 0.38 },
      { x: x + s * 0.58, y: y + s * 0.48 },
      { x: x + s * 0.9, y: y + s * 0.12 },
    ],
    s * 0.045,
    lv,
  )
  c.polygon(
    [
      { x: x + s * 0.94, y: y + s * 0.06 },
      { x: x + s * 0.92, y: y + s * 0.3 },
      { x: x + s * 0.72, y: y + s * 0.12 },
    ],
    lv,
  )
}

const tech: Draw = (c, x, y, s, lv) => {
  c.roundRect(x + s * 0.24, y + s * 0.24, s * 0.52, s * 0.52, s * 0.06, lv, s * 0.07)
  c.roundRect(x + s * 0.38, y + s * 0.38, s * 0.24, s * 0.24, s * 0.03, lv)
  for (const k of [0.34, 0.5, 0.66]) {
    c.capsule(x + s * k, y + s * 0.06, x + s * k, y + s * 0.2, s * 0.03, lv)
    c.capsule(x + s * k, y + s * 0.8, x + s * k, y + s * 0.94, s * 0.03, lv)
    c.capsule(x + s * 0.06, y + s * k, x + s * 0.2, y + s * k, s * 0.03, lv)
    c.capsule(x + s * 0.8, y + s * k, x + s * 0.94, y + s * k, s * 0.03, lv)
  }
}

const star = (c: Gray4, x: number, y: number, s: number, lv: number) => {
  const cx = x + s / 2
  const cy = y + s * 0.53
  const pts: Pt[] = []
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? s * 0.46 : s * 0.19
    const a = ((-90 + i * 36) * Math.PI) / 180
    pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r })
  }
  c.polygon(pts, lv)
}

const generic: Draw = (c, x, y, s, lv) => {
  const cx = x + s / 2
  const cy = y + s / 2
  c.ring(cx, cy, s * 0.42, s * 0.06, lv)
  c.ring(cx, cy, s * 0.24, s * 0.06, lv)
  c.disc(cx, cy, s * 0.08, lv)
}

const DRAW: Record<IconKey, Draw> = {
  football,
  basketball,
  hockey,
  baseball,
  soccer,
  tennis,
  cricket,
  mma,
  esports,
  crypto,
  politics,
  economy,
  tech,
  culture: star,
  generic,
}

export function drawIcon(c: Gray4, key: IconKey, x: number, y: number, size = 40, level = 15): void {
  DRAW[key](c, x, y, size, level)
}

export const ICON_KEYS = Object.keys(DRAW) as IconKey[]

/** Microphone glyph for the listening screen. */
export function drawMic(c: Gray4, cx: number, cy: number, s: number, level = 15): void {
  c.roundRect(cx - s * 0.16, cy - s * 0.46, s * 0.32, s * 0.56, s * 0.16, level)
  c.polyline(arcPoints(cx, cy - s * 0.04, s * 0.27, s * 0.27, 0, 180, 24), s * 0.035, level)
  c.capsule(cx, cy + s * 0.23, cx, cy + s * 0.38, s * 0.035, level)
  c.capsule(cx - s * 0.14, cy + s * 0.4, cx + s * 0.14, cy + s * 0.4, s * 0.035, level)
}

/** Check mark (the firmware font has no ✓, so we draw one). */
export function drawCheck(c: Gray4, cx: number, cy: number, s: number, level = 15): void {
  c.polyline(
    [
      { x: cx - s * 0.32, y: cy + s * 0.02 },
      { x: cx - s * 0.08, y: cy + s * 0.26 },
      { x: cx + s * 0.36, y: cy - s * 0.24 },
    ],
    s * 0.07,
    level,
  )
}
