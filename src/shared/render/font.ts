import { arcPoints, type Gray4, type Pt } from './canvas'

// "OddsUp Mono" — a monoline, round-cap vector typeface designed for the G2
// waveguide. Glyphs live on a 10-unit-tall grid (y down) and are drawn as
// anti-aliased capsule strokes, so they stay crisp at 14 px labels and at the
// 100 px hero percentage. Arcs use degrees, y-down (90° = bottom, 270° = top).

type Seg = Array<[number, number] | Arc>
interface Arc {
  c: [number, number]
  r: [number, number]
  a: [number, number]
}
interface Glyph {
  w: number
  strokes: Seg[]
  fill?: Array<Array<[number, number]>>
}

const A = (cx: number, cy: number, rx: number, ry: number, a0: number, a1: number): Arc => ({ c: [cx, cy], r: [rx, ry], a: [a0, a1] })

const G: Record<string, Glyph> = {
  A: { w: 6.4, strokes: [[[0, 10], [3.2, 0], [6.4, 10]], [[1.2, 6.6], [5.2, 6.6]]] },
  B: { w: 6, strokes: [[[0, 10], [0, 0], [3.4, 0], A(3.4, 2.5, 2.5, 2.5, 270, 450), [0, 5], [3.6, 5], A(3.6, 7.5, 2.5, 2.5, 270, 450), [0, 10]]] },
  C: { w: 6.4, strokes: [[A(3.7, 5, 3.7, 5, 318, 42)]] },
  D: { w: 6.2, strokes: [[[0, 0], [0, 10], [2.4, 10], A(2.4, 5, 3.8, 5, 90, -90), [0, 0]]] },
  E: { w: 5.6, strokes: [[[5.6, 0], [0, 0], [0, 10], [5.6, 10]], [[0, 5], [4.4, 5]]] },
  F: { w: 5.4, strokes: [[[5.4, 0], [0, 0], [0, 10]], [[0, 5], [4.2, 5]]] },
  G: { w: 6.8, strokes: [[A(3.6, 5, 3.6, 5, 318, 0), [7.2, 5], [4.2, 5]]] },
  H: { w: 6, strokes: [[[0, 0], [0, 10]], [[6, 0], [6, 10]], [[0, 5], [6, 5]]] },
  I: { w: 0, strokes: [[[0, 0], [0, 10]]] },
  J: { w: 5, strokes: [[[5, 0], [5, 7.2], A(2.5, 7.2, 2.5, 2.8, 0, 180)]] },
  K: { w: 6, strokes: [[[0, 0], [0, 10]], [[5.8, 0], [0, 6.2]], [[1.9, 4.2], [6, 10]]] },
  L: { w: 5.4, strokes: [[[0, 0], [0, 10], [5.4, 10]]] },
  M: { w: 7.4, strokes: [[[0, 10], [0, 0], [3.7, 7], [7.4, 0], [7.4, 10]]] },
  N: { w: 6, strokes: [[[0, 10], [0, 0], [6, 10], [6, 0]]] },
  O: { w: 7.2, strokes: [[A(3.6, 5, 3.6, 5, 0, 360)]] },
  P: { w: 6, strokes: [[[0, 10], [0, 0], [3.4, 0], A(3.4, 2.75, 2.75, 2.75, 270, 450), [0, 5.5]]] },
  Q: { w: 7.2, strokes: [[A(3.6, 5, 3.6, 5, 0, 360)], [[4.4, 7], [7.4, 10.4]]] },
  R: { w: 6, strokes: [[[0, 10], [0, 0], [3.4, 0], A(3.4, 2.75, 2.75, 2.75, 270, 450), [0, 5.5]], [[3.1, 5.5], [6, 10]]] },
  S: { w: 6, strokes: [[A(3, 2.5, 2.9, 2.5, 330, 90), A(3, 7.5, 3, 2.5, 270, 510)]] },
  T: { w: 6.4, strokes: [[[0, 0], [6.4, 0]], [[3.2, 0], [3.2, 10]]] },
  U: { w: 6, strokes: [[[0, 0], [0, 7], A(3, 7, 3, 3, 180, 0), [6, 0]]] },
  V: { w: 6.4, strokes: [[[0, 0], [3.2, 10], [6.4, 0]]] },
  W: { w: 8.4, strokes: [[[0, 0], [2.1, 10], [4.2, 2.6], [6.3, 10], [8.4, 0]]] },
  X: { w: 6, strokes: [[[0, 0], [6, 10]], [[6, 0], [0, 10]]] },
  Y: { w: 6.4, strokes: [[[0, 0], [3.2, 5.2], [6.4, 0]], [[3.2, 5.2], [3.2, 10]]] },
  Z: { w: 6, strokes: [[[0, 0], [6, 0], [0, 10], [6, 10]]] },
  '0': { w: 6.2, strokes: [[A(3.1, 5, 3.1, 5, 0, 360)]] },
  '1': { w: 3.4, strokes: [[[0, 2.4], [3.4, 0], [3.4, 10]]] },
  '2': { w: 6, strokes: [[A(3, 3, 3, 3, 195, 380), [0, 10], [6, 10]]] },
  '3': { w: 6, strokes: [[A(3, 2.5, 2.8, 2.5, 205, 450), A(3, 7.5, 3, 2.5, 270, 515)]] },
  '4': { w: 6.2, strokes: [[[4.6, 10], [4.6, 0], [0, 7], [6.2, 7]]] },
  '5': { w: 6, strokes: [[[5.6, 0], [0.9, 0], [0.6, 4.7], A(3, 6.8, 3, 3.2, 222, 500)]] },
  '6': { w: 6, strokes: [[[5, 0.2], [0.85, 4.6], A(3, 6.8, 3, 3.2, 222, 582)]] },
  '7': { w: 6, strokes: [[[0, 0], [6, 0], [2.2, 10]]] },
  '8': { w: 6, strokes: [[A(3, 2.45, 2.6, 2.45, 0, 360)], [A(3, 7.35, 3, 2.65, 0, 360)]] },
  '9': { w: 6, strokes: [[A(3, 3.2, 3, 3.2, 42, 402), [1, 9.8]]] },
  '%': { w: 6.4, strokes: [[[5.8, 0], [0.6, 10]], [A(1.3, 1.7, 1.3, 1.7, 0, 360)], [A(5.1, 8.3, 1.3, 1.7, 0, 360)]] },
  $: { w: 6, strokes: [[A(3, 2.9, 2.8, 2.1, 330, 90), A(3, 7.1, 3, 2.1, 270, 510)], [[3, -0.6], [3, 10.6]]] },
  '¢': { w: 5.4, strokes: [[A(3, 5.4, 2.8, 3.2, 318, 42)], [[3, 0.8], [3, 10]]] },
  '.': { w: 0, strokes: [[[0, 10], [0, 10]]] },
  ',': { w: 0.6, strokes: [[[0.6, 9.6], [0, 11.2]]] },
  ':': { w: 0, strokes: [[[0, 3], [0, 3]], [[0, 9.2], [0, 9.2]]] },
  '-': { w: 4, strokes: [[[0, 5.6], [4, 5.6]]] },
  '–': { w: 5, strokes: [[[0, 5.6], [5, 5.6]]] },
  '+': { w: 5.6, strokes: [[[0, 5.4], [5.6, 5.4]], [[2.8, 2.6], [2.8, 8.2]]] },
  "'": { w: 0, strokes: [[[0, 0], [0, 2.6]]] },
  '/': { w: 4.4, strokes: [[[4.4, 0], [0, 10]]] },
  '!': { w: 0, strokes: [[[0, 0], [0, 6.6]], [[0, 9.8], [0, 9.8]]] },
  '?': { w: 5.4, strokes: [[A(2.7, 2.7, 2.7, 2.7, 190, 420), [2.7, 6.8]], [[2.7, 9.8], [2.7, 9.8]]] },
  '&': { w: 5.6, strokes: [[[0, 5.4], [5.6, 5.4]], [[2.8, 2.6], [2.8, 8.2]]] },
  '→': { w: 6.6, strokes: [[[0, 5], [6.4, 5]], [[3.6, 2], [6.6, 5], [3.6, 8]]] },
  '<': { w: 5.4, strokes: [[[5.4, 1.4], [0, 5.4], [5.4, 9.4]]] },
  '>': { w: 5.4, strokes: [[[0, 1.4], [5.4, 5.4], [0, 9.4]]] },
  // Titles use these ("BTC ≤ $60k"); Telegram cards draw them in this font.
  '≤': { w: 5.4, strokes: [[[5.4, 0.8], [0, 4.2], [5.4, 7.6]], [[0, 10], [5.4, 10]]] },
  '≥': { w: 5.4, strokes: [[[0, 0.8], [5.4, 4.2], [0, 7.6]], [[0, 10], [5.4, 10]]] },
  '×': { w: 5, strokes: [[[0, 3], [5, 8]], [[5, 3], [0, 8]]] },
  '·': { w: 0, strokes: [[[0, 5.4], [0, 5.4]]] },
  '(': { w: 2.4, strokes: [[A(4, 5, 3.6, 6, 125, 235)]] },
  ')': { w: 2.4, strokes: [[A(-1.6, 5, 3.6, 6, -55, 55)]] },
  '@': { w: 7.2, strokes: [[A(3.6, 5.4, 1.6, 2, 0, 360)], [[5.2, 3.4], [5.2, 6.4], A(6.2, 6.4, 1, 1.2, 180, 90), A(3.6, 5.4, 3.6, 4.6, 20, -330)]] },
  '#': { w: 6, strokes: [[[2, 0.5], [1.4, 9.5]], [[4.6, 0.5], [4, 9.5]], [[0.2, 3.4], [6, 3.4]], [[0, 6.6], [5.8, 6.6]]] },
  '▲': { w: 7, strokes: [], fill: [[[3.5, 1.4], [7, 8.6], [0, 8.6]]] },
  '▼': { w: 7, strokes: [], fill: [[[0, 1.4], [7, 1.4], [3.5, 8.6]]] },
  ' ': { w: 2.6, strokes: [] },
}

export interface TextStyle {
  /** Cap height in pixels. */
  size: number
  /** Stroke radius in pixels (half the line weight). */
  weight?: number
  /** Extra spacing between glyphs, in grid units (default 2.2). */
  tracking?: number
  level?: number
  /** Italic slant (x shift per unit y, e.g. 0.12). */
  slant?: number
}

/** Letters Unicode cannot decompose into base + accent, and typographic punctuation. */
const LOOKALIKE: Record<string, string> = { Ø: 'O', Ł: 'L', Đ: 'D', Æ: 'A', Œ: 'O', ß: 'S', Þ: 'P', '’': "'", '‘': "'", '“': '"', '”': '"', '−': '-', '—': '-' }

function glyphFor(ch: string): Glyph {
  const up = ch.toUpperCase()
  if (G[ch]) return G[ch]!
  if (G[up]) return G[up]!
  // Any accented letter (Á Ã Č Ć Ś Ą É …) draws as its base letter: "BODØ/GLIMT", never "BOD /GLIMT".
  const base = LOOKALIKE[ch] ?? LOOKALIKE[up] ?? up.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  // Truly unknown characters render as a space rather than a "?" so names never look broken.
  return G[base] ?? G[' ']!
}

function strokePoints(seg: Seg, ox: number, oy: number, u: number, slant: number): Pt[] {
  const pts: Pt[] = []
  const tx = (x: number, y: number): Pt => ({ x: ox + x * u + (10 - y) * u * slant, y: oy + y * u })
  for (const s of seg) {
    if (Array.isArray(s)) pts.push(tx(s[0], s[1]))
    else for (const p of arcPoints(s.c[0], s.c[1], s.r[0], s.r[1], s.a[0], s.a[1])) pts.push(tx(p.x, p.y))
  }
  return pts
}

export function measureText(text: string, style: TextStyle): number {
  const u = style.size / 10
  const tracking = style.tracking ?? 2.2
  const weight = style.weight ?? Math.max(1, style.size / 14)
  let w = 0
  const chars = [...text]
  chars.forEach((ch, i) => {
    w += glyphFor(ch).w * u
    if (i < chars.length - 1) w += tracking * u
  })
  return w + 2 * weight
}

/** Draw text with its top-left at (x, y). Returns the advance width in px. */
export function drawText(c: Gray4, text: string, x: number, y: number, style: TextStyle): number {
  const u = style.size / 10
  const tracking = style.tracking ?? 2.2
  const r = style.weight ?? Math.max(1, style.size / 14)
  const level = style.level ?? 15
  const slant = style.slant ?? 0
  let cx = x + r
  const cy = y
  const chars = [...text]
  chars.forEach((ch, i) => {
    const g = glyphFor(ch)
    for (const seg of g.strokes) c.polyline(strokePoints(seg, cx, cy, u, slant), r, level)
    for (const poly of g.fill ?? []) {
      c.polygon(
        poly.map(([px, py]) => ({ x: cx + px * u + (10 - py) * u * slant, y: cy + py * u })),
        level,
      )
    }
    cx += g.w * u + (i < chars.length - 1 ? tracking * u : 0)
  })
  return cx + r - x
}

export function hasGlyph(ch: string): boolean {
  return ch in G || ch.toUpperCase() in G
}
