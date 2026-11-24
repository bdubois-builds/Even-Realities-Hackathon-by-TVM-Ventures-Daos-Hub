// One clock for the whole backend. Live mode uses wall time; replay mode runs a
// virtual clock anchored at the recording's start so demo runs are identical.

export interface Clock {
  now(): number
}

export const systemClock: Clock = { now: () => Date.now() }

export class VirtualClock implements Clock {
  private anchorReal: number
  private anchorVirtual: number
  constructor(
    start: number,
    private speed = 1,
    private real: () => number = Date.now,
  ) {
    this.anchorReal = real()
    this.anchorVirtual = start
  }
  now(): number {
    return Math.floor(this.anchorVirtual + (this.real() - this.anchorReal) * this.speed)
  }
  reset(start: number): void {
    this.anchorReal = this.real()
    this.anchorVirtual = start
  }
}

export class ManualClock implements Clock {
  constructor(public t: number) {}
  now(): number {
    return this.t
  }
  advance(ms: number): void {
    this.t += ms
  }
}
