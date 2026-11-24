import { parseIntent } from '../shared/intents'
import type { Intent } from '../shared/types'
import type { Config } from './config'

// Intent "brain". BRAIN_MODE=rules (default) is the deterministic parser in
// src/shared/intents.ts. BRAIN_MODE=llm asks an OpenRouter model to fill the
// SAME schema and falls back to rules on any error, timeout or invalid output.

export interface BrainContext {
  /** Title + outcomes of the card on screen, to resolve "bet ten on them". */
  card?: { title: string; outcomes: string[] } | null
}

export interface Brain {
  mode: 'rules' | 'llm'
  parse(text: string, ctx?: BrainContext): Promise<{ intent: Intent; via: 'rules' | 'llm' }>
}

const SCHEMA = {
  name: 'oddsup_intent',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      type: { type: 'string', enum: ['bet', 'ask', 'live', 'portfolio', 'next', 'back', 'share', 'cashout', 'unknown'] },
      stake: { type: ['number', 'null'] },
      outcome: { type: ['string', 'null'] },
      market: { type: ['string', 'null'] },
      query: { type: ['string', 'null'] },
    },
    required: ['type', 'stake', 'outcome', 'market', 'query'],
  },
}

const SYSTEM = `You convert one short spoken command for a Polymarket PAPER-betting app on smart glasses into JSON.
Types: bet (stake in USD, outcome = team/side/yes/no, market = optional market words), ask (query = what to look up),
live (list live games), portfolio, next, back, share (post the last paper bet to Telegram), cashout (close/sell the open paper bet), unknown. Never give advice. Output only the JSON object.`

export function validateIntent(v: unknown): Intent | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim().toLowerCase().slice(0, 80) : null)
  switch (o.type) {
    case 'bet': {
      const stake = typeof o.stake === 'number' && Number.isFinite(o.stake) && o.stake > 0 ? o.stake : null
      return { type: 'bet', stake, outcome: str(o.outcome), market: str(o.market) }
    }
    case 'ask': {
      const q = str(o.query) ?? str(o.market) ?? str(o.outcome)
      return q ? { type: 'ask', query: q } : null
    }
    case 'live':
    case 'portfolio':
    case 'next':
    case 'back':
    case 'share':
    case 'cashout':
    case 'unknown':
      return { type: o.type }
    default:
      return null
  }
}

export function makeBrain(cfg: Config): Brain {
  const rules: Brain = { mode: 'rules', parse: async (text) => ({ intent: parseIntent(text), via: 'rules' }) }
  if (cfg.brainMode !== 'llm' || !cfg.openrouterKey) return rules
  const key = cfg.openrouterKey
  return {
    mode: 'llm',
    async parse(text, ctx) {
      try {
        const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'x-title': 'OddsUp' },
          body: JSON.stringify({
            model: cfg.openrouterModel,
            temperature: 0,
            max_tokens: 120,
            response_format: { type: 'json_schema', json_schema: SCHEMA },
            messages: [
              { role: 'system', content: SYSTEM },
              { role: 'user', content: JSON.stringify({ said: text, on_screen: ctx?.card ?? null }) },
            ],
          }),
          signal: AbortSignal.timeout(4000),
        })
        if (!res.ok) throw new Error(String(res.status))
        const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
        const intent = validateIntent(JSON.parse(j.choices?.[0]?.message?.content ?? 'null'))
        if (!intent) throw new Error('invalid')
        return { intent, via: 'llm' }
      } catch {
        return { intent: parseIntent(text), via: 'rules' }
      }
    },
  }
}
