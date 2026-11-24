// Sends WAV files (16 kHz mono s16le) through the real voice pipeline of a
// running backend: POST /v1/stt → STT provider → brain → action.
//
//   STT_PROVIDER=openai npm run server            (in another terminal)
//   npx tsx scripts/stt-smoke.ts http://127.0.0.1:8787 bet.wav odds.wav
//
// Prints the parsed intent and the resulting glasses action. The transcript
// itself is never printed or logged (privacy rule), only the intent.
import { readFileSync } from 'node:fs'

const [base = 'http://127.0.0.1:8787', ...files] = process.argv.slice(2)
if (!files.length) {
  console.error('usage: npx tsx scripts/stt-smoke.ts <backend-url> <file.wav> [...]')
  process.exit(1)
}
const health = (await (await fetch(`${base}/v1/health`)).json()) as { stt: string; brain: string }
console.log(`backend stt=${health.stt} brain=${health.brain}`)
const { token } = (await (await fetch(`${base}/v1/session`, { method: 'POST', body: '{}' })).json()) as { token: string }
for (const f of files) {
  const t0 = Date.now()
  const res = await fetch(`${base}/v1/stt`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'audio/wav' }, body: readFileSync(f) })
  const j = (await res.json()) as { intent?: unknown; result?: { action: string }; error?: string }
  console.log(`${f}: ${res.status} intent=${JSON.stringify(j.intent ?? j.error)} action=${j.result?.action ?? '-'} (${Date.now() - t0} ms)`)
}
