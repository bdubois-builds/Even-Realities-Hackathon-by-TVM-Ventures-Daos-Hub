import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

// Drives the official evenhub-simulator through its automation HTTP API
// (--automation-port): input, glasses screenshots (576×288 RGBA) and console.

export type SimAction = 'up' | 'down' | 'click' | 'double_click' | 'long_press' | 'long_press_release' | 'context_menu'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface ConsoleEntry {
  id: number
  level: string
  message: string
  ts: number
}

export class Sim {
  private lastId = -1
  constructor(readonly port: number) {}
  private url(p: string) {
    return `http://127.0.0.1:${this.port}${p}`
  }
  async ping(): Promise<boolean> {
    try {
      const r = await fetch(this.url('/api/ping'), { signal: AbortSignal.timeout(1000) })
      return (await r.text()).includes('pong')
    } catch {
      return false
    }
  }
  async input(action: SimAction, settleMs = 900): Promise<void> {
    const r = await fetch(this.url('/api/input'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) })
    if (!r.ok) throw new Error(`input ${action} failed: ${r.status}`)
    await sleep(settleMs)
  }
  async screenshot(file: string): Promise<Uint8Array> {
    const r = await fetch(this.url('/api/screenshot/glasses'))
    const buf = new Uint8Array(await r.arrayBuffer())
    writeFileSync(file, buf)
    return buf
  }
  async webviewShot(file: string): Promise<void> {
    const r = await fetch(this.url('/api/screenshot/webview'), { signal: AbortSignal.timeout(15000) })
    if (r.ok) writeFileSync(file, new Uint8Array(await r.arrayBuffer()))
  }
  async console(all = false): Promise<ConsoleEntry[]> {
    const q = all || this.lastId < 0 ? '' : `?since_id=${this.lastId}`
    const r = await fetch(this.url(`/api/console${q}`))
    const j = (await r.json()) as { entries: ConsoleEntry[] }
    for (const e of j.entries) this.lastId = Math.max(this.lastId, e.id)
    return j.entries
  }
  /** Wait until a console line matches. Scans everything logged since the last call. */
  async waitFor(re: RegExp, timeoutMs = 15000): Promise<string> {
    const deadline = Date.now() + timeoutMs
    const seen: string[] = []
    while (Date.now() < deadline) {
      for (const e of await this.console()) {
        seen.push(e.message)
        if (re.test(e.message)) return e.message
      }
      await sleep(200)
    }
    throw new Error(`timed out waiting for ${re} — recent console:\n${seen.slice(-15).join('\n')}`)
  }
}

export interface Stack {
  sim: Sim
  backendPort: number
  stop(): Promise<void>
}

function simBinary(): string {
  const require = createRequire(import.meta.url)
  const pkg = require.resolve(`@evenrealities/sim-${process.platform}-${process.arch}/package.json`)
  return join(dirname(pkg), 'bin', process.platform === 'win32' ? 'evenhub-simulator.exe' : 'evenhub-simulator')
}

async function waitHttp(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1000) })
      if (r.ok) return
    } catch {
      /* retry */
    }
    await sleep(250)
  }
  throw new Error(`timeout waiting for ${url}`)
}

/** Start backend (demo replay), Vite, a virtual display if needed, and the simulator. */
export async function startStack(opts: {
  scenario: 'live' | 'nolive' | 'final'
  backendPort?: number
  webPort?: number
  simPort?: number
  replaySpeed?: number
  env?: Record<string, string>
}): Promise<Stack> {
  const backendPort = opts.backendPort ?? 8801
  const webPort = opts.webPort ?? 5181
  const simPort = opts.simPort ?? 9901
  const procs: ChildProcess[] = []
  const env = { ...process.env, NODE_OPTIONS: '--disable-warning=ExperimentalWarning' }
  const quiet = process.env.E2E_VERBOSE ? 'inherit' : 'ignore'
  procs.push(
    spawn('npx', ['tsx', 'src/server/main.ts'], {
      detached: true,
      env: { ...env, DEMO_MODE: 'replay', DEMO_SCENARIO: opts.scenario, PORT: String(backendPort), REPLAY_SPEED: String(opts.replaySpeed ?? 1), STT_PROVIDER: 'mock', BRAIN_MODE: 'rules', ...opts.env },
      stdio: quiet,
    }),
  )
  procs.push(spawn('npx', ['vite', '--port', String(webPort), '--strictPort'], { detached: true, env: { ...env, ODDSUP_BACKEND: `http://127.0.0.1:${backendPort}` }, stdio: quiet }))
  await waitHttp(`http://127.0.0.1:${backendPort}/v1/health`, 30000)
  await waitHttp(`http://127.0.0.1:${webPort}/`, 30000)
  let display = process.env.DISPLAY
  if (!display && process.platform === 'linux') {
    display = ':97'
    if (!existsSync('/tmp/.X97-lock')) procs.push(spawn('Xvfb', [display, '-screen', '0', '1600x1000x24'], { stdio: 'ignore' }))
    await sleep(800)
  }
  const sim = spawn(simBinary(), [`http://127.0.0.1:${webPort}/`, '--automation-port', String(simPort)], { detached: true, env: { ...env, DISPLAY: display }, stdio: quiet })
  procs.push(sim)
  const s = new Sim(simPort)
  const deadline = Date.now() + 30000
  while (!(await s.ping())) {
    if (Date.now() > deadline) throw new Error('simulator did not start')
    await sleep(300)
  }
  return {
    sim: s,
    backendPort,
    async stop() {
      // Kill whole process groups: `npx` wrappers would otherwise leave tsx/vite running on the port.
      for (const p of procs.reverse()) {
        try {
          if (p.pid) process.kill(-p.pid, 'SIGTERM')
        } catch {
          p.kill('SIGTERM')
        }
      }
      await sleep(1200)
    },
  }
}
