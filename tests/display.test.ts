import { describe, expect, it } from 'vitest'
import { Display, type Page } from '../src/client/glasses/display'
import type { GlassesHost, PageSpec } from '../src/client/glasses/host'
import { messagePage, menuPage } from '../src/client/glasses/pages'

function fakeHost() {
  const calls: string[] = []
  const host: GlassesHost = {
    kind: 'browser',
    create: async (_p: PageSpec) => (calls.push('create'), true),
    rebuild: async () => (calls.push('rebuild'), true),
    setText: async (_id, name) => (calls.push(`text:${name}`), true),
    setImage: async (_id, name) => (calls.push(`image:${name}`), true),
    audio: async () => true,
    exit: async () => true,
    onEvent: () => () => undefined,
    getItem: async () => null,
    setItem: async () => undefined,
    userUid: async () => null,
  }
  return { host, calls }
}

describe('Display', () => {
  it('creates once, then updates text in place for the same layout', async () => {
    const { host, calls } = fakeHost()
    const d = new Display(host)
    await d.show(messagePage('Hello', 'one'))
    expect(calls).toEqual(['create', 'image:center'])
    calls.length = 0
    await d.show(messagePage('Hello', 'two'))
    expect(calls).toEqual(['text:fact'])
  })

  it('rebuilds on layout change', async () => {
    const { host, calls } = fakeHost()
    const d = new Display(host)
    await d.show(messagePage('A', 'b'))
    calls.length = 0
    await d.show(menuPage())
    expect(calls[0]).toBe('rebuild')
  })

  it('pauses all draws on FOREGROUND_EXIT and redraws exactly once on FOREGROUND_ENTER', async () => {
    const { host, calls } = fakeHost()
    const mirrored: Page[] = []
    const d = new Display(host, (p) => mirrored.push(p))
    await d.show(messagePage('A', 'b'))
    calls.length = 0
    d.pause()
    for (let i = 0; i < 5; i++) await d.show(messagePage('A', `update ${i}`))
    expect(calls).toEqual([])
    expect(d.stats.skippedWhilePaused).toBe(5)
    await d.resume()
    expect(calls.filter((c) => c === 'rebuild').length).toBe(1)
    expect(calls).toContain('image:center')
  })

  it('never sends a stale frame (latest wins)', async () => {
    const { host, calls } = fakeHost()
    const d = new Display(host)
    const p1 = d.show(messagePage('A', '1'))
    const p2 = d.show(messagePage('B', '2'))
    const p3 = d.show(messagePage('C', '3'))
    await Promise.all([p1, p2, p3])
    // created with the latest desired page, then nothing stale
    expect(calls.filter((c) => c.startsWith('text')).length).toBeLessThanOrEqual(2)
    expect(d.current()!.texts.find((t) => t.name === 'title')!.content).toBe('C')
  })
})
