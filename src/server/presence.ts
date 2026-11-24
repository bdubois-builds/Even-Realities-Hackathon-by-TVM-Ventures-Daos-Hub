// Is the wearer looking at OddsUp right now? The G2 shows one app at a time
// and no background alerts, so Telegram alerts go out only while the glasses
// app is away: FOREGROUND_EXIT reported by the client, or no live stream open.

export class Presence {
  private streams = new Map<string, number>()
  private foreground = new Map<string, boolean>()

  streamOpened(userId: string): void {
    this.streams.set(userId, (this.streams.get(userId) ?? 0) + 1)
  }

  streamClosed(userId: string): void {
    const n = (this.streams.get(userId) ?? 1) - 1
    if (n <= 0) this.streams.delete(userId)
    else this.streams.set(userId, n)
  }

  setForeground(userId: string, on: boolean): void {
    this.foreground.set(userId, on)
  }

  isWatching(userId: string): boolean {
    return (this.streams.get(userId) ?? 0) > 0 && this.foreground.get(userId) !== false
  }
}
