import type { LiveHub, RawTick } from './hub'

// Deterministic replay of a real Polymarket WebSocket recording
// (fixtures/replay/live-replay.json). Events are fed to the LiveHub with their
// recorded virtual timestamps, so the same file always yields the same updates.

export interface ReplayFile {
  t0: number
  durationMs: number
  tokens: string[]
  events: Array<Array<number | string | boolean>>
}

export function decodeEvent(file: ReplayFile, e: Array<number | string | boolean>): { at: number; tick: RawTick } | null {
  const at = file.t0 + Number(e[0])
  if (e[1] === 'p') return { at, tick: { kind: 'price', tokenId: file.tokens[Number(e[2])]!, p: Number(e[3]) } }
  if (e[1] === 's')
    return {
      at,
      tick: {
        kind: 'game',
        gameId: Number(e[2]),
        score: String(e[3]),
        period: String(e[4]),
        elapsed: String(e[5]),
        live: Boolean(e[6]),
        ended: Boolean(e[7]),
      },
    }
  return null
}

/** Feed every event up to `untilAt` (absolute virtual ms) synchronously. Returns the next index. */
export function runReplay(file: ReplayFile, hub: LiveHub, fromIndex: number, untilAt: number): number {
  let i = fromIndex
  for (; i < file.events.length; i++) {
    const d = decodeEvent(file, file.events[i]!)
    if (!d) continue
    if (d.at > untilAt) break
    hub.flush(d.at)
    hub.ingest(d.tick, d.at)
  }
  hub.flush(untilAt)
  return i
}

/** Real-time pacing driven by a (virtual) clock; loops back to the start at the end. */
export class ReplayDriver {
  private idx = 0
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private file: ReplayFile,
    private hub: LiveHub,
    private now: () => number,
    private onLoop: () => void,
  ) {}

  start(): void {
    this.stop()
    this.timer = setInterval(() => this.step(), 100)
  }

  step(): void {
    const now = this.now()
    if (now > this.file.t0 + this.file.durationMs + 2000) {
      this.onLoop()
      return
    }
    this.idx = runReplay(this.file, this.hub, this.idx, now)
  }

  rewind(): void {
    this.idx = 0
  }

  /** Skip every event at or before `at` (state is rebuilt separately with runReplay). */
  seek(at: number): void {
    let i = 0
    while (i < this.file.events.length && this.file.t0 + Number(this.file.events[i]![0]) <= at) i++
    this.idx = i
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}
