import { describe, expect, it } from 'vitest'
import { OsEventTypeList, type EvenHubEvent } from '@evenrealities/even_hub_sdk'
import { toGesture } from '../src/client/glasses/input'
import { MAX_MS, pcmToWav, Recorder, SAMPLE_RATE } from '../src/client/glasses/voice'
import { parseWav } from '../src/server/stt'

const ev = (e: unknown) => e as EvenHubEvent

describe('gesture vocabulary (temples + R1 ring)', () => {
  it('maps protobuf-zero taps correctly per envelope', () => {
    expect(toGesture(ev({ sysEvent: { eventSource: 1 } }))).toEqual({ kind: 'tap' })
    expect(toGesture(ev({ sysEvent: { eventSource: 2 } }))).toEqual({ kind: 'tap' })
    expect(toGesture(ev({ sysEvent: { eventType: OsEventTypeList.DOUBLE_CLICK_EVENT } }))).toEqual({ kind: 'double' })
    expect(toGesture(ev({ textEvent: { eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT } }))).toEqual({ kind: 'down' })
    expect(toGesture(ev({ textEvent: { eventType: OsEventTypeList.SCROLL_TOP_EVENT } }))).toEqual({ kind: 'up' })
    expect(toGesture(ev({ listEvent: { currentSelectItemName: 'Ask' } }))).toEqual({ kind: 'select', index: 0 })
    expect(toGesture(ev({ listEvent: { currentSelectItemIndex: 3 } }))).toEqual({ kind: 'select', index: 3 })
    expect(toGesture(ev({ menuItemClickEvent: { itemID: 6 } }))).toEqual({ kind: 'menu', id: 6 })
    expect(toGesture(ev({ sysEvent: { eventType: OsEventTypeList.LONG_PRESS_EVENT, eventSource: 2 } }))).toEqual({ kind: 'hold' })
    expect(toGesture(ev({ sysEvent: { eventType: OsEventTypeList.LONG_PRESS_RELEASE_EVENT } }))).toEqual({ kind: 'release' })
    expect(toGesture(ev({ sysEvent: { eventType: OsEventTypeList.FOREGROUND_EXIT_EVENT } }))).toEqual({ kind: 'foreground', on: false })
    expect(toGesture(ev({ sysEvent: { eventType: OsEventTypeList.FOREGROUND_ENTER_EVENT } }))).toEqual({ kind: 'foreground', on: true })
  })
  it('audio frames are never mistaken for taps', () => {
    expect(toGesture(ev({ audioEvent: { audioPcm: new Uint8Array(3200) } }))).toBeNull()
    expect(toGesture(ev({ sysEvent: { eventType: OsEventTypeList.IMU_DATA_REPORT } }))).toBeNull()
  })
})

describe('voice capture (16 kHz mono PCM → WAV)', () => {
  const tone = (amp: number) => {
    const b = new Uint8Array(3200)
    const dv = new DataView(b.buffer)
    for (let i = 0; i < 1600; i++) dv.setInt16(i * 2, Math.round(Math.sin(i / 3) * amp * 32767), true)
    return b
  }
  it('wraps PCM in a valid WAV the backend accepts', () => {
    const wav = pcmToWav(tone(0.3))
    const info = parseWav(wav)
    expect(info).toMatchObject({ sampleRate: SAMPLE_RATE, channels: 1, bitsPerSample: 16, durationMs: 100 })
  })
  it('stops after trailing silence once speech was heard', () => {
    const r = new Recorder()
    r.start(0)
    let t = 0
    for (let i = 0; i < 8; i++) expect(r.push(tone(0.3), (t += 100))).toBe(false)
    let stopped = false
    for (let i = 0; i < 20 && !stopped; i++) stopped = r.push(tone(0), (t += 100))
    expect(stopped).toBe(true)
  })
  it('caps capture at 10 s', () => {
    const r = new Recorder()
    r.start(0)
    let stop = false
    let n = 0
    while (!stop && n < 200) stop = r.push(tone(0.3), ++n * 100)
    expect(n).toBe(MAX_MS / 100)
    expect(parseWav(r.stop()).durationMs).toBe(MAX_MS)
  })
  it('sends a short silent clip when no frames arrived (simulator without a mic)', () => {
    const r = new Recorder()
    r.start(0)
    expect(parseWav(r.stop()).durationMs).toBe(400)
  })
})
