import type { Config } from './config'

// POST /v1/stt — speech-to-text. PRIVACY RULES (checked by scripts/check-rules.ts):
//   • audio stays in memory: never written to disk, never forwarded anywhere
//     except the configured STT provider;
//   • the transcript is never logged — callers only log intent type + latency.

export const SAMPLE_RATE = 16_000
export const MAX_SECONDS = 10
export const MAX_WAV_BYTES = 44 + SAMPLE_RATE * 2 * MAX_SECONDS + 4096

export interface WavInfo {
  sampleRate: number
  channels: number
  bitsPerSample: number
  dataBytes: number
  durationMs: number
}

export class SttError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export function parseWav(buf: Uint8Array): WavInfo {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const tag = (o: number) => String.fromCharCode(buf[o]!, buf[o + 1]!, buf[o + 2]!, buf[o + 3]!)
  if (buf.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new SttError(415, 'expected a RIFF/WAVE file')
  let off = 12
  let fmt: Omit<WavInfo, 'dataBytes' | 'durationMs'> | null = null
  let dataBytes = -1
  while (off + 8 <= buf.length) {
    const id = tag(off)
    const size = dv.getUint32(off + 4, true)
    if (id === 'fmt ') {
      if (off + 24 > buf.length) throw new SttError(415, 'truncated fmt chunk')
      const format = dv.getUint16(off + 8, true)
      if (format !== 1) throw new SttError(415, 'expected PCM')
      fmt = { channels: dv.getUint16(off + 10, true), sampleRate: dv.getUint32(off + 12, true), bitsPerSample: dv.getUint16(off + 22, true) }
    } else if (id === 'data') {
      dataBytes = Math.min(size, buf.length - off - 8)
      break
    }
    off += 8 + size + (size % 2)
  }
  if (!fmt || dataBytes < 0) throw new SttError(415, 'missing fmt or data chunk')
  if (fmt.sampleRate !== SAMPLE_RATE || fmt.channels !== 1 || fmt.bitsPerSample !== 16) throw new SttError(415, 'expected 16 kHz mono s16le')
  const durationMs = Math.round((dataBytes / 2 / SAMPLE_RATE) * 1000)
  if (durationMs > MAX_SECONDS * 1000 + 250) throw new SttError(413, 'max 10 s of audio')
  return { ...fmt, dataBytes, durationMs }
}

export interface SttProviderImpl {
  name: string
  transcribe(wav: Uint8Array, info: WavInfo, demoUtterance?: string | null): Promise<string>
}

/** Deterministic provider for demos/tests: returns an armed utterance. */
export class MockStt implements SttProviderImpl {
  name = 'mock'
  private queue: string[] = []
  arm(utterance: string): void {
    this.queue.push(utterance)
  }
  async transcribe(_wav: Uint8Array, info: WavInfo, demoUtterance?: string | null): Promise<string> {
    if (demoUtterance) return demoUtterance
    const armed = this.queue.shift()
    if (armed) return armed
    // No armed phrase: a short clip reads as "next", a longer one as "what's live".
    return info.durationMs < 900 ? 'next' : "what's live"
  }
}

class OpenAiStt implements SttProviderImpl {
  name = 'openai'
  constructor(
    private key: string,
    private model: string,
  ) {}
  async transcribe(wav: Uint8Array): Promise<string> {
    const form = new FormData()
    form.append('file', new Blob([wav as BlobPart], { type: 'audio/wav' }), 'voice.wav')
    form.append('model', this.model)
    form.append('language', 'en')
    form.append('prompt', 'Polymarket paper betting commands: bet ten on the Bucks, what are the odds, what is live, portfolio, next, back.')
    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.key}` },
      body: form,
      signal: AbortSignal.timeout(12_000),
    })
    if (!res.ok) throw new SttError(502, `stt provider ${res.status}`)
    const j = (await res.json()) as { text?: string }
    return j.text ?? ''
  }
}

class DeepgramStt implements SttProviderImpl {
  name = 'deepgram'
  constructor(private key: string) {}
  async transcribe(wav: Uint8Array): Promise<string> {
    const q = new URLSearchParams({ model: 'nova-3', smart_format: 'true', language: 'en' })
    const res = await fetch(`https://api.deepgram.com/v1/listen?${q}`, {
      method: 'POST',
      headers: { authorization: `Token ${this.key}`, 'content-type': 'audio/wav' },
      body: wav as BodyInit,
      signal: AbortSignal.timeout(12_000),
    })
    if (!res.ok) throw new SttError(502, `stt provider ${res.status}`)
    const j = (await res.json()) as { results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> } }
    return j.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? ''
  }
}

export function makeStt(cfg: Config, mock: MockStt): SttProviderImpl {
  if (cfg.sttProvider === 'openai') {
    if (!cfg.openaiKey) throw new Error('STT_PROVIDER=openai requires OPENAI_API_KEY')
    return new OpenAiStt(cfg.openaiKey, cfg.openaiSttModel)
  }
  if (cfg.sttProvider === 'deepgram') {
    if (!cfg.deepgramKey) throw new Error('STT_PROVIDER=deepgram requires DEEPGRAM_API_KEY')
    return new DeepgramStt(cfg.deepgramKey)
  }
  return mock
}

/** Build a WAV container around raw 16 kHz mono s16le PCM (also used by the client). */
export function pcmToWav(pcm: Uint8Array, sampleRate = SAMPLE_RATE): Uint8Array {
  const out = new Uint8Array(44 + pcm.length)
  const dv = new DataView(out.buffer)
  const w = (o: number, s: string) => [...s].forEach((c, i) => (out[o + i] = c.charCodeAt(0)))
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
