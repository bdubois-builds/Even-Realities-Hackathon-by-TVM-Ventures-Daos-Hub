import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/server/app'
import { makeBrain, validateIntent } from '../src/server/brain'
import { ManualClock } from '../src/server/clock'
import { loadConfig } from '../src/server/config'
import { openDb } from '../src/server/db'
import { LiveHub } from '../src/server/live/hub'
import { Service } from '../src/server/service'
import { FixtureStore } from '../src/server/store'
import { MockStt, pcmToWav } from '../src/server/stt'
import type { LaunchPayload } from '../src/shared/types'
import { FIX, meta, readFix } from './helpers'

interface Harness {
  base: string
  logs: string[]
  clock: ManualClock
  mock: MockStt
  service: Service
  store: FixtureStore
  close: () => void
}

async function boot(scenario: 'live' | 'nolive'): Promise<Harness> {
  const cfg = { ...loadConfig({}), demo: 'replay' as const, demoScenario: scenario }
  const clock = new ManualClock(meta().t0)
  const store = new FixtureStore(clock, FIX, scenario)
  await store.init()
  const persona = readFix<{ wallet: string; topics: never[]; defaultStake: number; handle: string }>('demo-persona.json')
  const service = new Service(openDb(':memory:'), store, clock, makeBrain(cfg), { demo: true, demoPersona: persona })
  const mock = new MockStt()
  const logs: string[] = []
  const server = createApp({ cfg, service, hub: new LiveHub(store), stt: mock, mockStt: mock, log: (l) => logs.push(l) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return { base: `http://127.0.0.1:${port}`, logs, clock, mock, service, store, close: () => server.close() }
}

async function session(h: Harness) {
  const r = await fetch(`${h.base}/v1/session`, { method: 'POST', body: '{}' })
  const { token } = (await r.json()) as { token: string }
  const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> => {
    const res = await fetch(`${h.base}${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, json: (await res.json()) as T }
  }
  return { token, call }
}

describe('API (live scenario)', () => {
  let h: Harness
  beforeAll(async () => (h = await boot('live')))
  afterAll(() => h.close())

  it('requires a session', async () => {
    expect((await fetch(`${h.base}/v1/launch`)).status).toBe(401)
  })

  it('launches straight into the best-matching live market', async () => {
    const { call } = await session(h)
    const { json } = await call<LaunchPayload>('GET', '/v1/launch')
    expect(json.mode).toBe('live')
    expect(json.cards[0]!.title).toBe('Bucks vs Raptors')
    expect(json.cards[0]!.reason.tier).toBe('wallet')
  })

  it('voice → prefilled confirm → explicit tap → paper bet; guardrails hold', async () => {
    const { call, token } = await session(h)
    h.mock.arm('bet ten on the Bucks')
    const wav = pcmToWav(new Uint8Array(16000 * 2))
    const res = await fetch(`${h.base}/v1/stt`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'audio/wav' }, body: wav as BodyInit })
    const v = (await res.json()) as { result: { action: string; quote: { quoteId: string; stake: number; outcomeLabel: string } } }
    expect(v.result.action).toBe('confirm')
    expect(v.result.quote).toMatchObject({ stake: 10, outcomeLabel: 'Bucks' })
    const id = v.result.quote.quoteId
    // Nothing is placed without the explicit tap.
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/confirm', { quoteId: id })).json.block.code).toBe('NO_CONFIRM')
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/confirm', { quoteId: id, confirmation: true })).json.block.code).toBe('NO_CONFIRM')
    const placed = await call<{ bet: { stake: number; outcomeLabel: string } }>('POST', '/v1/paper/confirm', { quoteId: id, confirmation: 'tap' })
    expect(placed.json.bet).toMatchObject({ stake: 10, outcomeLabel: 'Bucks' })
    // Quotes are single-use.
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/confirm', { quoteId: id, confirmation: 'tap' })).json.block.code).toBe('UNKNOWN_QUOTE')
    // Cool-down.
    const market = (await call<LaunchPayload>('GET', '/v1/launch')).json.cards[0]!.market.id
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/quote', { marketId: market, outcomeIndex: 0, stake: 10 })).json.block.code).toBe('COOLDOWN')
    // Daily cap: 10 + 50 + 50 > 100.
    h.clock.advance(21_000)
    const q2 = await call<{ quote: { quoteId: string } }>('POST', '/v1/paper/quote', { marketId: market, outcomeIndex: 0, stake: 50 })
    expect((await call<{ bet: unknown }>('POST', '/v1/paper/confirm', { quoteId: q2.json.quote.quoteId, confirmation: 'tap' })).json.bet).toBeTruthy()
    h.clock.advance(21_000)
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/quote', { marketId: market, outcomeIndex: 0, stake: 50 })).json.block.code).toBe('DAILY_CAP')
    // Expired quotes.
    const q3 = await call<{ quote: { quoteId: string } }>('POST', '/v1/paper/quote', { marketId: market, outcomeIndex: 0, stake: 5 })
    h.clock.advance(31_000)
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/confirm', { quoteId: q3.json.quote.quoteId, confirmation: 'tap' })).json.block.code).toBe('QUOTE_EXPIRED')
    // Max stake.
    expect((await call<{ block: { code: string } }>('POST', '/v1/paper/quote', { marketId: market, outcomeIndex: 0, stake: 500 })).json.block.code).toBe('STAKE_TOO_HIGH')
    const pf = await call<{ paper: { openCount: number; todaySpent: number } }>('GET', '/v1/portfolio')
    expect(pf.json.paper).toMatchObject({ openCount: 2, todaySpent: 60 })
  })

  it('never logs transcripts or audio', async () => {
    const { token } = await session(h)
    const secret = 'bet ten on the Bucks zebra-secret-phrase'
    h.mock.arm(secret)
    await fetch(`${h.base}/v1/stt`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: pcmToWav(new Uint8Array(3200)) as BodyInit })
    const all = h.logs.join('\n')
    expect(all).toContain('stt provider=mock')
    expect(all).not.toMatch(/zebra|secret-phrase|bet ten/i)
    expect(all).not.toContain(token)
  })

  it('rejects non-WAV and over-long audio', async () => {
    const { token } = await session(h)
    const post = (body: Uint8Array) => fetch(`${h.base}/v1/stt`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: body as BodyInit })
    expect((await post(new Uint8Array(100))).status).toBe(415)
    expect((await post(pcmToWav(new Uint8Array(16000 * 2 * 11)))).status).toBe(413)
  })

  it('answers ask intents with a market card', async () => {
    const { call } = await session(h)
    const r = await call<{ result: { action: string; card: { title: string } } }>('POST', '/v1/intent', { text: 'what are the odds on the thunder' })
    expect(r.json.result.action).toBe('card')
    expect(r.json.result.card.title).toBe('Thunder vs Pacers')
  })

  it('a game named without a side opens that game: voice never picks the side', async () => {
    const { call } = await session(h)
    type R = { intent: { type: string }; result: { action: string; card?: { title: string }; quote?: { outcomeLabel: string; title: string }; message?: string } }
    const say = async (text: string) => (await call<R>('POST', '/v1/intent', { text })).json
    // Both teams, no side: the card of that game, and no quote.
    const named = await say('help me place a bet on Bucks Raptors')
    expect(named.intent.type).toBe('bet')
    expect(named.result).toMatchObject({ action: 'card', card: { title: 'Bucks vs Raptors' } })
    expect(named.result.quote).toBeUndefined()
    // Going to another live game by name.
    expect((await say('switch to the Thunder game')).result).toMatchObject({ action: 'card', card: { title: 'Thunder vs Pacers' } })
    // A side named: straight to the prefilled PAPER confirm, on that game.
    expect((await say('bet on the Raptors')).result).toMatchObject({ action: 'confirm', quote: { outcomeLabel: 'Raptors' } })
    // A game that is not listed: one matching word is not enough to prefill a bet on another market.
    const absent = await say('help me bet on Juventus Manchester')
    expect(absent.result.action).not.toBe('confirm')
    expect(absent.result.quote).toBeUndefined()
    // A bare "yes" names no market, and nothing is looked up for it.
    expect((await say('bet ten on yes')).result).toMatchObject({ action: 'none', message: 'Which market?' })
  })

  it('an LLM-shaped bet with a game but no side opens the game instead of defaulting to the first team', async () => {
    const svc = h.service
    const userId = svc.createSession().userId
    const game = await svc.actOn(userId, { type: 'bet', stake: 10, outcome: null, market: 'bucks raptors' }, {})
    expect(game).toMatchObject({ action: 'card', card: { title: 'Bucks vs Raptors' } })
    // A yes/no market keeps its plain reading: no side said means Yes.
    const yesNo = h.store.all().find((m) => m.kind === 'binary')!
    const target = await svc.resolveBet({ type: 'bet', stake: 10, outcome: null, market: yesNo.question }, null, null)
    expect(target?.market.kind).toBe('binary')
    expect(target?.market.outcomes[target.outcomeIndex]?.label.toLowerCase()).toBe('yes')
  })

  it('users may only tighten guardrails', async () => {
    const { call } = await session(h)
    const r = await call<{ settings: { guardrails: { dailyCapUsd: number; cooldownSec: number; maxStakeUsd: number } } }>('PUT', '/v1/settings', {
      guardrails: { dailyCapUsd: 10_000, cooldownSec: 0, maxStakeUsd: 1_000 },
    })
    expect(r.json.settings.guardrails).toMatchObject({ dailyCapUsd: 100, cooldownSec: 20, maxStakeUsd: 50 })
  })
})

describe('API (no-live scenario)', () => {
  it('opens the single top-ranked signal card', async () => {
    const h = await boot('nolive')
    const { call } = await session(h)
    const { json } = await call<LaunchPayload>('GET', '/v1/launch')
    expect(json.mode).toBe('signal')
    expect(json.cards[0]!.kind).toBe('signal')
    expect(json.cards[0]!.fact).toMatch(/pts in 1h/)
    h.close()
  })
})

describe('LLM brain output validation', () => {
  it('accepts only the intent schema', () => {
    expect(validateIntent({ type: 'bet', stake: 10, outcome: 'Bucks', market: null, query: null })).toEqual({ type: 'bet', stake: 10, outcome: 'bucks', market: null })
    expect(validateIntent({ type: 'order', stake: 10 })).toBeNull()
    expect(validateIntent({ type: 'bet', stake: -5, outcome: 'x', market: null })).toMatchObject({ stake: null })
    expect(validateIntent('drop table')).toBeNull()
  })
})
