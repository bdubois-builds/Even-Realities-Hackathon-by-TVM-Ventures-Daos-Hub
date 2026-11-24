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
  replaySpeed: number
  sttProvider: SttProvider
  openaiKey: string | null
  openaiSttModel: string
  deepgramKey: string | null
  brainMode: BrainMode
  openrouterKey: string | null
  openrouterModel: string
  fixturesDir: string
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
    replaySpeed: Math.max(0.1, Math.min(20, Number(env.REPLAY_SPEED ?? 1))),
    sttProvider: pick(env.STT_PROVIDER, ['mock', 'openai', 'deepgram'] as const, 'mock'),
    openaiKey: env.OPENAI_API_KEY || null,
    openaiSttModel: env.OPENAI_STT_MODEL ?? 'gpt-4o-mini-transcribe',
    deepgramKey: env.DEEPGRAM_API_KEY || null,
    brainMode: pick(env.BRAIN_MODE, ['rules', 'llm'] as const, 'rules'),
    openrouterKey: env.OPENROUTER_API_KEY || null,
    openrouterModel: env.OPENROUTER_MODEL ?? 'anthropic/claude-haiku-4.5',
    fixturesDir: env.FIXTURES_DIR ?? 'fixtures',
  }
}
