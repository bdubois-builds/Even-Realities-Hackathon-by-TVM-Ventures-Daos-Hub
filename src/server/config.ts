// Backend configuration from environment variables. Secrets stay server-side;
// the WebView bundle never sees any of these values.

export type SttProvider = 'mock' | 'openai' | 'deepgram'
export type BrainMode = 'rules' | 'llm'
export type DemoMode = 'off' | 'replay'
export type DemoScenario = 'live' | 'nolive' | 'final'

export interface Config {
  port: number
  host: string
  dbPath: string
  corsOrigins: string[]
  demo: DemoMode
  demoScenario: DemoScenario
  /** Start the replay this many minutes after its first event (e.g. 4 → just before Arsenal's goal). */
  demoStartMin: number
  /** Demo database: ':memory:' (tests, E2E) or a file so a restart keeps sessions and the Telegram link. */
  demoDbPath: string
  replaySpeed: number
  sttProvider: SttProvider
  openaiKey: string | null
  openaiSttModel: string
  deepgramKey: string | null
  brainMode: BrainMode
  openrouterKey: string | null
  openrouterModel: string
  fixturesDir: string
  /** Telegram bot (server-side only). Token from @BotFather. */
  telegramToken: string | null
  telegramMode: 'off' | 'polling' | 'webhook'
  telegramApiBase: string
  telegramWebhookSecret: string | null
  telegramBotUsername: string | null
  /** Min seconds between two Telegram alerts for the same user and market. */
  alertCooldownSec: number
  /** New device sessions per IP per minute, and voice commands per user per minute. */
  rateSessionsPerMin: number
  rateVoicePerMin: number
}

function pick<T extends string>(v: string | undefined, allowed: readonly T[], dflt: T): T {
  return v && (allowed as readonly string[]).includes(v) ? (v as T) : dflt
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.PORT ?? 8787),
    host: env.HOST ?? '0.0.0.0',
    dbPath: env.DB_PATH ?? 'data/oddsup.sqlite',
    corsOrigins: (env.CORS_ORIGINS ?? '*').split(',').map((s) => s.trim()).filter(Boolean),
    demo: pick(env.DEMO_MODE, ['off', 'replay'] as const, 'off'),
    demoScenario: pick(env.DEMO_SCENARIO, ['live', 'nolive', 'final'] as const, 'live'),
    demoStartMin: Math.max(0, Number(env.DEMO_START_MIN ?? 0) || 0),
    demoDbPath: env.DEMO_DB_PATH || ':memory:',
    replaySpeed: Math.max(0.1, Math.min(20, Number(env.REPLAY_SPEED ?? 1))),
    sttProvider: pick(env.STT_PROVIDER, ['mock', 'openai', 'deepgram'] as const, 'mock'),
    openaiKey: env.OPENAI_API_KEY || null,
    openaiSttModel: env.OPENAI_STT_MODEL ?? 'gpt-4o-mini-transcribe',
    deepgramKey: env.DEEPGRAM_API_KEY || null,
    brainMode: pick(env.BRAIN_MODE, ['rules', 'llm'] as const, 'rules'),
    openrouterKey: env.OPENROUTER_API_KEY || null,
    openrouterModel: env.OPENROUTER_MODEL ?? 'anthropic/claude-haiku-4.5',
    fixturesDir: env.FIXTURES_DIR ?? 'fixtures',
    telegramToken: env.TELEGRAM_BOT_TOKEN || null,
    telegramMode: env.TELEGRAM_BOT_TOKEN ? pick(env.TELEGRAM_MODE, ['off', 'polling', 'webhook'] as const, env.TELEGRAM_WEBHOOK_SECRET ? 'webhook' : 'polling') : 'off',
    telegramApiBase: (env.TELEGRAM_API_BASE ?? 'https://api.telegram.org').replace(/\/$/, ''),
    telegramWebhookSecret: env.TELEGRAM_WEBHOOK_SECRET || null,
    telegramBotUsername: env.TELEGRAM_BOT_USERNAME || null,
    alertCooldownSec: Math.max(0, Number(env.ALERT_COOLDOWN_SEC ?? 300)),
    rateSessionsPerMin: Math.max(1, Number(env.RATE_SESSIONS_PER_MIN ?? 60) || 60),
    rateVoicePerMin: Math.max(1, Number(env.RATE_VOICE_PER_MIN ?? 30) || 30),
  }
}
