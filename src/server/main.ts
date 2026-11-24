import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Topic } from '../shared/types'
import { createApp } from './app'
import { makeBrain } from './brain'
import { systemClock, VirtualClock } from './clock'
import { loadConfig } from './config'
import { openDb, resetDb } from './db'
import { LiveHub } from './live/hub'
import { PolymarketLive } from './live/polymarket-ws'
import { ReplayDriver } from './live/replay'
import { installProxyFromEnv } from './proxy'
import { Service } from './service'
import { FixtureStore, PolymarketStore, type MarketStore } from './store'
import { makeStt, MockStt } from './stt'

async function main() {
  try {
    process.loadEnvFile()
  } catch {
    /* no .env file: use the process environment */
  }
  installProxyFromEnv()
  const cfg = loadConfig()
  const mockStt = new MockStt()
  const stt = makeStt(cfg, mockStt)
  const brain = makeBrain(cfg)

  if (cfg.demo === 'replay') {
    const meta = JSON.parse(readFileSync(join(cfg.fixturesDir, 'meta.json'), 'utf8')) as { t0: number }
    const persona = JSON.parse(readFileSync(join(cfg.fixturesDir, 'demo-persona.json'), 'utf8')) as {
      wallet: string
      topics: Topic[]
      defaultStake: number
      handle: string
    }
    const clock = new VirtualClock(meta.t0, cfg.replaySpeed)
    const store = new FixtureStore(clock, cfg.fixturesDir, cfg.demoScenario)
    await store.init()
    const hub = new LiveHub(store)
    const db = openDb(':memory:')
    const service = new Service(db, store, clock, brain, { demo: true, demoPersona: persona })
    const reset = () => {
      resetDb(db)
      store.reset()
      hub.reset()
      clock.reset(meta.t0)
      driver?.rewind()
    }
    const driver = store.replay
      ? new ReplayDriver(store.replay, hub, () => clock.now(), () => {
          store.reset()
          hub.reset()
          clock.reset(meta.t0)
        })
      : null
    driver?.start()
    const server = createApp({
      cfg,
      service,
      hub,
      stt,
      mockStt,
      demo: {
        reset,
        state: () => ({
          virtualNow: clock.now(),
          t0: meta.t0,
          elapsedMs: clock.now() - meta.t0,
          scenario: cfg.demoScenario,
          replayDurationMs: store.replay?.durationMs ?? 0,
        }),
      },
    })
    server.listen(cfg.port, cfg.host, () =>
      console.log(`OddsUp backend (DEMO replay, scenario=${cfg.demoScenario}, speed=${cfg.replaySpeed}x, stt=${stt.name}, brain=${brain.mode}) on :${cfg.port}`),
    )
    return
  }

  const store: MarketStore = new PolymarketStore(systemClock)
  await store.init()
  const hub = new LiveHub(store)
  const live = new PolymarketLive(hub, () => store.liveTokens())
  live.start()
  setInterval(() => void (store as PolymarketStore).refresh().catch(() => undefined), 15_000)
  const db = openDb(cfg.dbPath)
  const service = new Service(db, store, systemClock, brain, { demo: false })
  const server = createApp({ cfg, service, hub, stt, mockStt })
  server.listen(cfg.port, cfg.host, () => console.log(`OddsUp backend (LIVE Polymarket, stt=${stt.name}, brain=${brain.mode}) on :${cfg.port}`))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
