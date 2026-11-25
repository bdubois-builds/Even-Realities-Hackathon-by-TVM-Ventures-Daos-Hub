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
import { ReplayDriver, runReplay } from './live/replay'
import { installProxyFromEnv } from './proxy'
import { Service } from './service'
import { FixtureStore, PolymarketStore, type MarketStore } from './store'
import { makeStt, MockStt } from './stt'
import { Presence } from './presence'
import { TelegramApi } from './telegram/api'
import { TelegramBot } from './telegram/bot'
import type { Clock } from './clock'
import type { Config } from './config'
import type { Db } from './db'

/** Start the Telegram bot when a token is configured (polling in dev, webhook in prod). */
async function startTelegram(cfg: Config, db: Db, service: Service, hub: LiveHub, presence: Presence, clock: Clock): Promise<TelegramBot | null> {
  if (!cfg.telegramToken || cfg.telegramMode === 'off') return null
  const bot = new TelegramBot(new TelegramApi(cfg.telegramToken, cfg.telegramApiBase), db, service, hub, presence, clock, {
    botUsername: cfg.telegramBotUsername,
    alertCooldownSec: cfg.alertCooldownSec,
  })
  try {
    await bot.init()
  } catch (err) {
    console.warn(`telegram init failed: ${(err as Error).message}`)
  }
  service.setSharer((userId, betId) => bot.shareBet(userId, betId))
  if (cfg.telegramMode === 'polling') bot.startPolling()
  return bot
}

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
    const sub = cfg.demoScenario === 'final' ? 'final' : ''
    const meta = JSON.parse(readFileSync(join(cfg.fixturesDir, sub, 'meta.json'), 'utf8')) as { t0: number }
    const persona = JSON.parse(readFileSync(join(cfg.fixturesDir, sub, 'demo-persona.json'), 'utf8')) as {
      wallet: string
      topics: Topic[]
      defaultStake: number
      handle: string
    }
    const startAt = meta.t0 + cfg.demoStartMin * 60_000
    const clock = new VirtualClock(startAt, cfg.replaySpeed)
    const store = new FixtureStore(clock, cfg.fixturesDir, cfg.demoScenario)
    await store.init()
    const hub = new LiveHub(store)
    const db = openDb(cfg.demoDbPath)
    // A restart is a fresh take: empty paper ledger, but sessions, settings and Telegram links stay.
    db.exec('DELETE FROM paper_bets; DELETE FROM quotes; DELETE FROM history; DELETE FROM telegram_mutes; DELETE FROM telegram_pairing;')
    const service = new Service(db, store, clock, brain, { demo: true, demoPersona: persona })
    /** Rebuild market state up to a minute of the replay (the start minute by default), then let the clock run from there. */
    const rewind = (at = startAt) => {
      store.reset()
      hub.reset()
      // Rebuild the match up to that minute without telling anyone: connected glasses must
      // not be flooded with an hour of old updates, and old goals are not news.
      hub.muted = true
      if (store.replay && at > meta.t0) runReplay(store.replay, hub, 0, at)
      hub.muted = false
      hub.reset()
      clock.reset(at)
      driver?.seek(at)
    }
    const reset = () => {
      resetDb(db)
      telegram?.resetAlerts()
      rewind()
    }
    /** Retake for filming: back to the start minute with a clean paper ledger, but keep the
     *  device session and the Telegram pairing so nothing has to be re-linked. */
    const retake = () => {
      db.exec('DELETE FROM paper_bets; DELETE FROM quotes; DELETE FROM history; DELETE FROM telegram_mutes;')
      telegram?.resetAlerts()
      rewind()
    }
    /** "Later that evening": jump forward to a minute of the match and keep the paper ledger, so a bet
     *  placed at kickoff is still there at 62'. Forward only: going back is a retake. Bets on a market
     *  that was decided in between settle at once. */
    const skip = (minute: number): boolean => {
      const at = meta.t0 + minute * 60_000
      if (!store.replay || at <= clock.now() || at >= meta.t0 + store.replay.durationMs) return false
      rewind(at)
      service.settleOpen()
      return true
    }
    /** The replay reached its end and starts over: time went backwards, so the paper ledger must not be read against it. */
    const loop = () => {
      // Open bets were priced on a game that just restarted: refund them. Age everything, so the
      // cool-down and the daily cap (both measured on the replay clock) start fresh with the new loop.
      db.prepare("UPDATE paper_bets SET status = 'void', close_value = stake, closed_at = ? WHERE status = 'open'").run(startAt)
      db.prepare("UPDATE paper_bets SET day_key = 'earlier-loop', placed_at = MIN(placed_at, ?)").run(startAt - 3600_000)
      db.exec('DELETE FROM quotes; DELETE FROM telegram_mutes;')
      telegram?.resetAlerts() // the same goals are news again
      rewind()
    }
    const driver = store.replay ? new ReplayDriver(store.replay, hub, () => clock.now(), loop) : null
    rewind()
    driver?.start()
    const presence = new Presence()
    const telegram = await startTelegram(cfg, db, service, hub, presence, clock)
    const server = createApp({
      cfg,
      service,
      hub,
      stt,
      mockStt,
      presence,
      telegram,
      demo: {
        reset,
        retake,
        skip,
        state: () => ({
          virtualNow: clock.now(),
          t0: meta.t0,
          elapsedMs: clock.now() - meta.t0,
          startAt,
          scenario: cfg.demoScenario,
          replayDurationMs: store.replay?.durationMs ?? 0,
        }),
      },
    })
    server.listen(cfg.port, cfg.host, () =>
      console.log(`OddsUp backend (DEMO replay, scenario=${cfg.demoScenario}, speed=${cfg.replaySpeed}x, stt=${stt.name}, brain=${brain.mode}, telegram=${cfg.telegramMode}) on :${cfg.port}`),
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
  const presence = new Presence()
  const telegram = await startTelegram(cfg, db, service, hub, presence, systemClock)
  // Paper bets settle from Polymarket's resolution once their market leaves the open feeds.
  setInterval(() => void service.settleResolved().catch(() => undefined), 60_000)
  const server = createApp({ cfg, service, hub, stt, mockStt, presence, telegram })
  server.listen(cfg.port, cfg.host, () => console.log(`OddsUp backend (LIVE Polymarket, stt=${stt.name}, brain=${brain.mode}, telegram=${cfg.telegramMode}) on :${cfg.port}`))
}

// A bug in one request or one upstream frame should cost that request, not the service.
process.on('unhandledRejection', (err) => console.error(`unhandled rejection: ${(err as Error)?.message ?? err}`))
process.on('uncaughtException', (err) => console.error(`uncaught exception: ${err.message}`))

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
