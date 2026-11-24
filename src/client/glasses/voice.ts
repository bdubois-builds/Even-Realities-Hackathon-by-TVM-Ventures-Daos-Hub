// F5 voice capture: raw 16 kHz mono s16le PCM from the glasses mic while
// "Listening…" is shown, max 10 s, then wrapped as WAV for POST /v1/stt.
// PCM lives only in memory for the duration of one utterance; nothing is
// stored, cached or logged on the device.

export const SAMPLE_RATE = 16_000
export const MAX_MS = 10_000
const MAX_BYTES = (SAMPLE_RATE * 2 * MAX_MS) / 1000
const SILENCE_RMS = 0.012
const TRAILING_SILENCE_MS = 1300

export function pcmToWav(pcm: Uint8Array, sampleRate = SAMPLE_RATE): Uint8Array {
  const out = new Uint8Array(44 + pcm.length)
  const dv = new DataView(out.buffer)
  const w = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i)
  }
  w(0, 'RIFF')
  dv.setUint32(4, 36 + pcm.length, true)
  w(8, 'WAVE')
  w(12, 'fmt ')
  dv.setUint32(16, 16, true)
  dv.setUint16(20, 1, true)
  dv.setUint16(22, 1, true)
  dv.setUint32(24, sampleRate, true)
  dv.setUint32(28, sampleRate * 2, true)
  dv.setUint16(32, 2, true)
  dv.setUint16(34, 16, true)
  w(36, 'data')
  dv.setUint32(40, pcm.length, true)
  out.set(pcm, 44)
  return out
}

/** RMS of a little-endian s16 frame, normalised to 0..1. */
export function rms(frame: Uint8Array): number {
  const n = Math.floor(frame.length / 2)
  if (!n) return 0
  const dv = new DataView(frame.buffer, frame.byteOffset, n * 2)
  let s = 0
  for (let i = 0; i < n; i++) {
    const v = dv.getInt16(i * 2, true) / 32768
    s += v * v
  }
  return Math.sqrt(s / n)
}

export class Recorder {
  private chunks: Uint8Array[] = []
  private bytes = 0
  private startedAt = 0
  private heardSpeech = false
  private lastLoudAt = 0
  readonly levels: number[] = Array(9).fill(0)
  active = false

  start(now: number): void {
    this.chunks = []
    this.bytes = 0
    this.startedAt = now
    this.heardSpeech = false
    this.lastLoudAt = now
    this.levels.fill(0)
    this.active = true
  }

  /** Feed one PCM frame. Returns true when capture should stop (10 s cap or end of speech). */
  push(frame: Uint8Array, now: number): boolean {
    if (!this.active) return false
    const room = MAX_BYTES - this.bytes
    const piece = frame.length > room ? frame.subarray(0, room) : frame
    this.chunks.push(piece.slice())
    this.bytes += piece.length
    const level = rms(piece)
    this.levels.shift()
    this.levels.push(Math.min(1, level * 6))
    if (level > SILENCE_RMS) {
      this.heardSpeech = true
      this.lastLoudAt = now
    }
    if (this.bytes >= MAX_BYTES) return true
    return this.heardSpeech && now - this.lastLoudAt > TRAILING_SILENCE_MS
  }

  elapsed(now: number): number {
    return now - this.startedAt
  }

  /** Stop and return a WAV (pads 0.4 s of silence when no frames arrived, e.g. simulator without a mic). */
  stop(): Uint8Array {
    this.active = false
    let pcm: Uint8Array
    if (this.bytes === 0) pcm = new Uint8Array(SAMPLE_RATE * 2 * 0.4)
    else {
      pcm = new Uint8Array(this.bytes)
      let o = 0
      for (const c of this.chunks) {
        pcm.set(c, o)
        o += c.length
      }
    }
    this.chunks = []
    this.bytes = 0
    return pcmToWav(pcm)
  }

  cancel(): void {
    this.active = false
    this.chunks = []
    this.bytes = 0
  }
}
