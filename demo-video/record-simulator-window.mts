// Screen-records the Even Hub simulator window for the "it runs in the simulator" part of the video:
// the 62' card, a tap to the cash-out screen, back to the card. Real replay speed.
//   DISPLAY=:99 npx tsx demo-video/record-simulator-window.mts demo-video/assets/simwin.mp4
import { spawn } from 'node:child_process'
import { startStack } from '../e2e/sim.ts'
const OUT = process.argv[2]!
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const BACK = 8841
const st = await startStack({ scenario: 'final', replaySpeed: 1, backendPort: BACK, webPort: 5197, simPort: 9941, env: { DEMO_START_MIN: '4', DEMO_DB_PATH: 'data/oddsup-simgrab.sqlite' } })
const sim = st.sim
const api = async (m: string, p: string, b?: unknown) => (await fetch(`http://127.0.0.1:${BACK}${p}`, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })).json()
try {
  await sim.waitFor(/APP_READY/, 40000)
  await api('POST', '/v1/demo/retake')
  await sleep(5000)
  // a paper bet so the card has a position to show
  await sim.input('click', 1500)
  await sim.input('click', 2500)
  await sim.input('click', 1500)
  await api('POST', '/v1/demo/skip', { minute: 84 })
  await sleep(14000)
  const rec = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'x11grab', '-framerate', '30', '-video_size', '1600x1000', '-i', process.env.DISPLAY ?? ':99', '-t', '14', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p', OUT], { stdio: 'inherit' })
  await sleep(3500)
  await sim.input('click', 3500)
  await sim.input('double_click', 3500)
  await new Promise((r) => rec.on('exit', r))
  for (const e of (await sim.console(true)).slice(-12)) console.log(e.message)
} finally {
  await st.stop()
  process.exit(0)
}
