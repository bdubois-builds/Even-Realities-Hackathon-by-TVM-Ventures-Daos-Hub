// Minimal PNG encoder (8-bit greyscale or RGBA) with zlib "stored" blocks.
// No dependencies and no compression step: the SDK LZ4-compresses image data
// itself before it crosses BLE, and a 288×144 frame is only ~41 KB raw.

let CRC_TABLE: Uint32Array | null = null

function crcTable(): Uint32Array {
  if (CRC_TABLE) return CRC_TABLE
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  CRC_TABLE = t
  return t
}

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  const t = crcTable()
  let c = 0xffffffff
  for (let i = start; i < end; i++) c = t[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function adler32(bytes: Uint8Array): number {
  let a = 1
  let b = 0
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]!) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

function zlibStored(raw: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(raw.length / 65535))
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4)
  let o = 0
  out[o++] = 0x78
  out[o++] = 0x01
  for (let b = 0; b < blocks; b++) {
    const start = b * 65535
    const len = Math.min(65535, raw.length - start)
    out[o++] = b === blocks - 1 ? 1 : 0
    out[o++] = len & 0xff
    out[o++] = (len >>> 8) & 0xff
    out[o++] = ~len & 0xff
    out[o++] = (~len >>> 8) & 0xff
    out.set(raw.subarray(start, start + len), o)
    o += len
  }
  const ad = adler32(raw)
  out[o++] = (ad >>> 24) & 0xff
  out[o++] = (ad >>> 16) & 0xff
  out[o++] = (ad >>> 8) & 0xff
  out[o++] = ad & 0xff
  return out
}

function u32(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  out.set(u32(data.length), 0)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  const crc = crc32(out, 4, 8 + data.length)
  out.set(u32(crc), 8 + data.length)
  return out
}

/**
 * Encode pixels as PNG. `channels` 1 = greyscale, 4 = RGBA. Pass `deflate`
 * (a zlib-format compressor, e.g. node:zlib deflateSync) for compressed output;
 * otherwise stored blocks are used (fine for the small glasses frames).
 */
export function encodePng(pixels: Uint8Array, width: number, height: number, channels: 1 | 4 = 1, deflate?: (raw: Uint8Array) => Uint8Array): Uint8Array {
  const stride = width * channels
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter: none
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  }
  const ihdr = new Uint8Array([...u32(width), ...u32(height), 8, channels === 1 ? 0 : 6, 0, 0, 0])
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflate ? deflate(raw) : zlibStored(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]
  const total = parts.reduce((s, p) => s + p.length, 0)
  const png = new Uint8Array(total)
  let o = 0
  for (const p of parts) {
    png.set(p, o)
    o += p.length
  }
  return png
}

/** Green-on-black RGBA rendering of 0..15 levels, matching how the waveguide looks (for previews). */
export function levelsToGreenRgba(levels: Uint8Array, alphaBackground = false): Uint8Array {
  const out = new Uint8Array(levels.length * 4)
  for (let i = 0; i < levels.length; i++) {
    const v = levels[i]! / 15
    out[i * 4] = Math.round(20 * v)
    out[i * 4 + 1] = Math.round(255 * v)
    out[i * 4 + 2] = Math.round(60 * v)
    out[i * 4 + 3] = alphaBackground ? Math.round(255 * v) : 255
  }
  return out
}

export function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}
