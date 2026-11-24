// Starts the OddsUp backend and the Vite dev server together.
//   npm run dev    → live Polymarket data (backend :8787, WebView :5173)
//   npm run demo   → deterministic replay of real Polymarket fixtures
// Then: npx evenhub-simulator http://localhost:5173  (or scan `npx evenhub qr --url http://<ip>:5173`)
import { spawn } from 'node:child_process'

const demo = process.argv.includes('--demo')
const env = {
  ...process.env,
  NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
  ...(demo ? { DEMO_MODE: process.env.DEMO_MODE ?? 'replay' } : {}),
}
const procs = [
  spawn('npx', ['tsx', 'src/server/main.ts'], { stdio: 'inherit', env }),
  spawn('npx', ['vite'], { stdio: 'inherit', env }),
]
const stop = () => procs.forEach((p) => p.kill('SIGTERM'))
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const p of procs) p.on('exit', (code) => (code ? (stop(), process.exit(code)) : undefined))
