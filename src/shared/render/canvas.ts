// A tiny 4-bit (16 level) greyscale raster engine for the G2 display.
// Shapes are rendered from signed distance functions with 1px anti-aliasing,
// and composited with `max` so overlapping strokes merge seamlessly (light is
// additive on a waveguide: black is transparent, 15 is full-bright green).
// Pure TypeScript, no DOM, so the exact same pixels are produced on the
// glasses WebView, the phone mirror and in Node unit tests.

export type Level = number // 0..15

export interface Pt {
  x: number
  y: number
}

export class Gray4 {
  readonly w: number
  readonly h: number
  readonly px: Float32Array

  constructor(w: number, h: number) {
    this.w = w
    this.h = h
    this.px = new Float32Array(w * h)
  }

  clear(): this {
    this.px.fill(0)
    return this
  }

  get(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0
    return this.px[y * this.w + x]!
  }

  /** Max-blend a value (0..15) scaled by coverage (0..1). */
  plot(x: number, y: number, level: Level, coverage = 1): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || coverage <= 0) return
    const i = y * this.w + x
    const v = level * (coverage > 1 ? 1 : coverage)
    if (v > this.px[i]!) this.px[i] = v
  }

  /** Overwrite (used to cut gaps / knock-outs). */
  erase(x: number, y: number, coverage = 1): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || coverage <= 0) return
    const i = y * this.w + x
    this.px[i] = this.px[i]! * (1 - Math.min(1, coverage))
  }

  fillRect(x0: number, y0: number, w: number, h: number, level: Level): void {
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.h, Math.ceil(y0 + h)); y++)
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.w, Math.ceil(x0 + w)); x++) this.plot(x, y, level)
  }

  /** Generic SDF rasterizer over a bounding box. sdf(px,py) < 0 inside. */
  sdf(bx0: number, by0: number, bx1: number, by1: number, level: Level, f: (x: number, y: number) => number, mode: 'add' | 'erase' = 'add'): void {
    const x0 = Math.max(0, Math.floor(bx0 - 1))
    const y0 = Math.max(0, Math.floor(by0 - 1))
    const x1 = Math.min(this.w - 1, Math.ceil(bx1 + 1))
    const y1 = Math.min(this.h - 1, Math.ceil(by1 + 1))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = f(x + 0.5, y + 0.5)
        const cov = 0.5 - d
        if (cov <= 0) continue
        if (mode === 'add') this.plot(x, y, level, cov)
        else this.erase(x, y, cov)
      }
    }
  }

  capsule(ax: number, ay: number, bx: number, by: number, r: number, level: Level, mode: 'add' | 'erase' = 'add'): void {
    const dx = bx - ax
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    this.sdf(Math.min(ax, bx) - r, Math.min(ay, by) - r, Math.max(ax, bx) + r, Math.max(ay, by) + r, level, (x, y) => {
      let t = len2 === 0 ? 0 : ((x - ax) * dx + (y - ay) * dy) / len2
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const qx = ax + t * dx - x
      const qy = ay + t * dy - y
      return Math.sqrt(qx * qx + qy * qy) - r
    }, mode)
  }

  polyline(pts: readonly Pt[], r: number, level: Level): void {
    if (pts.length === 1) this.capsule(pts[0]!.x, pts[0]!.y, pts[0]!.x, pts[0]!.y, r, level)
    for (let i = 1; i < pts.length; i++) this.capsule(pts[i - 1]!.x, pts[i - 1]!.y, pts[i]!.x, pts[i]!.y, r, level)
  }

  disc(cx: number, cy: number, r: number, level: Level, mode: 'add' | 'erase' = 'add'): void {
    this.sdf(cx - r, cy - r, cx + r, cy + r, level, (x, y) => Math.hypot(x - cx, y - cy) - r, mode)
  }

  ring(cx: number, cy: number, r: number, thickness: number, level: Level): void {
    const R = r + thickness
    this.sdf(cx - R, cy - R, cx + R, cy + R, level, (x, y) => Math.abs(Math.hypot(x - cx, y - cy) - r) - thickness / 2)
  }

  /** Rounded rectangle (filled or outline when `stroke` > 0). */
  roundRect(x: number, y: number, w: number, h: number, radius: number, level: Level, stroke = 0): void {
    const cx = x + w / 2
    const cy = y + h / 2
    const hx = w / 2 - radius
    const hy = h / 2 - radius
    this.sdf(x, y, x + w, y + h, level, (px, py) => {
      const qx = Math.abs(px - cx) - hx
      const qy = Math.abs(py - cy) - hy
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0))
      const inside = Math.min(Math.max(qx, qy), 0)
      const d = outside + inside - radius
      return stroke > 0 ? Math.abs(d + stroke / 2) - stroke / 2 : d
    })
  }

  /** Filled convex/concave polygon via even-odd scanline with 4× vertical supersampling. */
  polygon(pts: readonly Pt[], level: Level): void {
    if (pts.length < 3) return
    const ys = pts.map((p) => p.y)
    const minY = Math.max(0, Math.floor(Math.min(...ys)))
    const maxY = Math.min(this.h - 1, Math.ceil(Math.max(...ys)))
    const SS = 4
    const acc = new Float32Array(this.w)
    for (let y = minY; y <= maxY; y++) {
      acc.fill(0)
      for (let s = 0; s < SS; s++) {
        const sy = y + (s + 0.5) / SS
        const xs: number[] = []
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i]!
          const b = pts[(i + 1) % pts.length]!
          if ((a.y <= sy && b.y > sy) || (b.y <= sy && a.y > sy)) xs.push(a.x + ((sy - a.y) / (b.y - a.y)) * (b.x - a.x))
        }
        xs.sort((p, q) => p - q)
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const xa = xs[k]!
          const xb = xs[k + 1]!
          for (let x = Math.max(0, Math.floor(xa)); x <= Math.min(this.w - 1, Math.ceil(xb)); x++) {
            const cov = Math.max(0, Math.min(x + 1, xb) - Math.max(x, xa))
            acc[x]! += cov / SS
          }
        }
      }
      for (let x = 0; x < this.w; x++) if (acc[x]! > 0) this.plot(x, y, level, acc[x]!)
    }
  }

  /** Separable box blur of the current image, composited back at `strength`. Gives a soft HUD glow. */
  glow(radius: number, strength: number): void {
    const { w, h } = this
    const tmp = new Float32Array(w * h)
    const out = new Float32Array(w * h)
    for (let y = 0; y < h; y++) {
      let sum = 0
      for (let x = -radius; x <= radius; x++) sum += this.px[y * w + Math.min(w - 1, Math.max(0, x))]!
      for (let x = 0; x < w; x++) {
        tmp[y * w + x] = sum / (2 * radius + 1)
        const xa = Math.min(w - 1, x + radius + 1)
        const xr = Math.max(0, x - radius)
        sum += this.px[y * w + xa]! - this.px[y * w + xr]!
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0
      for (let y = -radius; y <= radius; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x]!
      for (let y = 0; y < h; y++) {
        out[y * w + x] = sum / (2 * radius + 1)
        const ya = Math.min(h - 1, y + radius + 1)
        const yr = Math.max(0, y - radius)
        sum += tmp[ya * w + x]! - tmp[yr * w + x]!
      }
    }
    for (let i = 0; i < w * h; i++) {
      const g = out[i]! * strength
      if (g > this.px[i]!) this.px[i] = g
    }
  }

  /** Max-composite another frame at (x, y). */
  blit(src: Gray4, x: number, y: number): void {
    for (let sy = 0; sy < src.h; sy++) {
      const ty = y + sy
      if (ty < 0 || ty >= this.h) continue
      for (let sx = 0; sx < src.w; sx++) {
        const tx = x + sx
        if (tx < 0 || tx >= this.w) continue
        const v = src.px[sy * src.w + sx]!
        const i = ty * this.w + tx
        if (v > this.px[i]!) this.px[i] = v
      }
    }
  }

  /** Nearest-neighbour upscale (for sharing crisp cards outside the glasses). */
  scaled(k: number): Gray4 {
    const out = new Gray4(this.w * k, this.h * k)
    for (let y = 0; y < out.h; y++) for (let x = 0; x < out.w; x++) out.px[y * out.w + x] = this.px[Math.floor(y / k) * this.w + Math.floor(x / k)]!
    return out
  }

  /** Quantize to integer levels 0..15 (what the panel can show). */
  toLevels(): Uint8Array {
    const out = new Uint8Array(this.w * this.h)
    for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(15, Math.round(this.px[i]!)))
    return out
  }

  /** 8-bit greyscale bytes (level × 17), the form the SDK/PNG accept. */
  toGray8(): Uint8Array {
    const lv = this.toLevels()
    for (let i = 0; i < lv.length; i++) lv[i] = lv[i]! * 17
    return lv
  }

  litPixels(threshold = 1): number {
    let n = 0
    for (let i = 0; i < this.px.length; i++) if (Math.round(this.px[i]!) >= threshold) n++
    return n
  }
}

export function arcPoints(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, steps?: number): Pt[] {
  const n = steps ?? Math.max(6, Math.ceil((Math.abs(a1 - a0) / 360) * 48))
  const pts: Pt[] = []
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180
    pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) })
  }
  return pts
}
