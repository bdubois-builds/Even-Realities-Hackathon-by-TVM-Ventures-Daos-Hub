// Starts the OddsUp backend and the Vite dev server together.
//   npm run dev    → live Polymarket data (backend :8787, WebView :5173)
//   npm run demo   → deterministic replay of real Polymarket fixtures
//   npm run demo:final → UCL final PSG–Arsenal (30 May 2026) replayed from real 1-minute odds
//                        (DEMO_START_MIN=84 → just before the equalizer, 170 → penalty shootout)
// Then: npx evenhub-simulator http://localhost:5173  (or scan `npx evenhub qr --url http://<ip>:5173`)
import { spawn } from 'node:child_process'

const final = process.argv.includes('--final')
const demo = process.argv.includes('--demo') || final
const env = {
  ...process.env,
  NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
  ...(demo ? { DEMO_MODE: process.env.DEMO_MODE ?? 'replay', DEMO_DB_PATH: process.env.DEMO_DB_PATH ?? 'data/oddsup-demo.sqlite' } : {}),
  ...(final ? { DEMO_SCENARIO: 'final', DEMO_START_MIN: process.env.DEMO_START_MIN ?? '4' } : {}),
}
const procs = [
  spawn('npx', ['tsx', 'src/server/main.ts'], { stdio: 'inherit', env }),
  spawn('npx', ['vite'], { stdio: 'inherit', env }),
]
const stop = () => procs.forEach((p) => p.kill('SIGTERM'))
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const p of procs) p.on('exit', (code) => (code ? (stop(), process.exit(code)) : undefined))
