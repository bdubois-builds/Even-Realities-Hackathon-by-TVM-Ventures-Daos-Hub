import type { Intent } from './types'

// BRAIN_MODE=rules — the deterministic default. Pure function: same text in,
// same intent out. The LLM brain (server/brain/llm.ts) must produce the same
// Intent shape and falls back to this parser on any failure.

const UNITS: Record<string, number> = {
  zero: 0,
  one: 1,
  a: 1,
  an: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
}
const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fourty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
}
const SLANG: Record<string, number> = { fiver: 5, tenner: 10, twenty: 20, grand: 1000, buck: 1 }

/** Lowercase, strip punctuation that STT likes to add, normalise currency. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[“”"]/g, '')
    .replace(/(\d),(\d{3})/g, '$1$2')
    // "twenty-five" is how STT writes it; the number parser reads words.
    .replace(/\b(twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety)-(one|two|three|four|five|six|seven|eight|nine)\b/g, '$1 $2')
    .replace(/\$\s*(\d+(?:\.\d+)?)/g, '$1 dollars')
    .replace(/[!?.,;:]+(\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Convert spelled-out numbers ("twenty five", "a hundred") into digits.
 * Leaves other words untouched.
 */
export function wordsToNumbers(text: string): string {
  const words = text.split(' ')
  const out: string[] = []
  let i = 0
  while (i < words.length) {
    const w = words[i]!
    let consumed = 0
    let value: number | null = null
    // "a" / "an" only count as 1 when followed by hundred/thousand/buck.
    const next = words[i + 1]
    if ((w === 'a' || w === 'an') && !(next === 'hundred' || next === 'thousand' || next === 'buck' || next === 'dollar')) {
      out.push(w)
      i++
      continue
    }
    if (w in TENS) {
      value = TENS[w]!
      consumed = 1
      const u = words[i + 1]
      if (u && u in UNITS && UNITS[u]! > 0 && UNITS[u]! < 10 && u !== 'a' && u !== 'an') {
        value += UNITS[u]!
        consumed = 2
      }
    } else if (w in UNITS) {
      value = UNITS[w]!
      consumed = 1
    }
    if (value != null) {
      const mul = words[i + consumed]
      if (mul === 'hundred') {
        value *= 100
        consumed++
      } else if (mul === 'thousand' || mul === 'grand') {
        value *= 1000
        consumed++
      }
      out.push(String(value))
      i += consumed
      continue
    }
    out.push(w)
    i++
  }
  return out.join(' ')
}

const MONEY_UNIT = '(?:dollars?|bucks?|usd|usdc|paper dollars?)'

/** Extract a stake in dollars from normalized text. */
export function extractStake(t: string): number | null {
  const slang = t.match(/\b(fiver|tenner)\b/)
  if (slang) return SLANG[slang[1]!]!
  const m =
    t.match(new RegExp(`\\b(\\d+(?:\\.\\d+)?)\\s*${MONEY_UNIT}\\b`)) ??
    t.match(/\b(?:bet|put|wager|stake|place|risk|back\s+\S+(?:\s+\S+)?\s+(?:for|with))\s+(\d+(?:\.\d+)?)\b/) ??
    t.match(/^(\d+(?:\.\d+)?)\s+on\b/) ??
    t.match(/\bfor\s+(\d+(?:\.\d+)?)\b/)
  if (!m) return null
  const v = Number(m[1])
  return Number.isFinite(v) && v > 0 ? v : null
}

const TRAILING_NOISE =
  /\s+(?:to win|to cover|winning|wins|win|please|now|right now|for me|then|okay|ok|thanks|thank you|tonight|today|game|match)$/

function cleanTarget(s: string): string {
  let out = s.trim()
  for (let i = 0; i < 4; i++) out = out.replace(TRAILING_NOISE, '').trim()
  out = out.replace(/^(?:the|a|an)\s+/, '').trim()
  out = out.replace(new RegExp(`\\s*\\d+(?:\\.\\d+)?\\s*${MONEY_UNIT}?$`), '').trim()
  return out
}

function parseBet(t: string): Intent | null {
  const betVerb = /\b(bet|wager|put|place|back|stake|go|buy|take)\b/
  const hasVerb = betVerb.test(t)
  const stake = extractStake(t)
  const startsWithAmountOn =
    /^\d+(?:\.\d+)?\s*(?:dollars?|bucks?)?\s+on\b/.test(t) || /^(?:a\s+)?(?:fiver|tenner)\s+on\b/.test(t)
  if (!hasVerb && !startsWithAmountOn) return null
  if (!hasVerb && stake == null) return null
  // A question that happens to contain "bet", "put", "place" or "back" ("is this a good bet",
  // "how much did I put on PSG", "what place are the Bucks in") asks; it does not stake money.
  if (/^(?:is|are|was|were|did|does|do|how|what|whats|what's|why|when|who|whos|who's|where|will)\b/.test(t)) return null
  // Commands like "go back" or "take me to live" are not bets.
  if (/\b(go back|take me|go to|go live)\b/.test(t)) return null

  let outcome: string | null = null
  let market: string | null = null

  const sideFirst = t.match(/\b(yes|no)\s+(?:on|for)\s+(.+)$/)
  const onMatch = sideFirst ? null : t.match(/\bon\s+(.+)$/)
  if (sideFirst) {
    outcome = sideFirst[1]!
    market = cleanTarget(sideFirst[2]!)
  }
  if (onMatch) outcome = cleanTarget(onMatch[1]!)
  if (!outcome) {
    const backMatch = t.match(/\bback\s+(?:the\s+)?(.+?)(?:\s+(?:for|with)\s+\d.*)?$/)
    if (backMatch) outcome = cleanTarget(backMatch[1]!)
  }
  if (!outcome) {
    const takeMatch = t.match(/\b(?:take|buy)\s+(?:the\s+)?(.+?)(?:\s+(?:for|with)\s+\d.*)?$/)
    if (takeMatch) outcome = cleanTarget(takeMatch[1]!)
  }
  if (outcome && !sideFirst) {
    // "yes on bitcoin above 100k" or "bitcoin above 100k yes"
    const yn = outcome.match(/^(yes|no)\s+(?:on|for)\s+(.+)$/) ?? outcome.match(/^(.+?)\s+(yes|no)$/)
    if (yn) {
      const [a, b] = [yn[1]!, yn[2]!]
      if (a === 'yes' || a === 'no') {
        outcome = a
        market = cleanTarget(b)
      } else {
        outcome = b
        market = cleanTarget(a)
      }
    }
    if (/^(it|this|that|this one|them|him|her|the favorite|favorite|favourite)$/.test(outcome)) outcome = null
    if (outcome && /^\d+(?:\.\d+)?$/.test(outcome)) outcome = null
  }
  return { type: 'bet', stake, outcome: outcome || null, market: market || null }
}

export function parseIntent(raw: string): Intent {
  const t = wordsToNumbers(normalize(raw))
  if (!t) return { type: 'unknown' }

  // "share it", "post my bet to the group", "share my cash out" → post the last paper bet to Telegram.
  if (
    /^(?:please )?(?:share|post|send)(?: (?:it|this|that|(?:my|the) (?:paper )?(?:bet|win|cash ?out|result)))?(?: please| now)?$/.test(t) ||
    /^(?:please )?(?:share|post|send) (?:it|this|that|(?:my|the) (?:paper )?(?:bet|win|cash ?out|result))\b/.test(t) ||
    /\b(?:share|post|send)\b.*\b(?:to|with|in|on) (?:the |my |our )?(?:group|telegram|watch ?party|party|chat|friends)\b/.test(t)
  )
    return { type: 'share' }

  // "cash out", "sell it", "close my bet", "take profit" → close the open paper position (still one tap to confirm).
  if (/\b(cash(?:ing)? ?(?:me )?out|sell(?: it| my bet| my position| everything| now)?|close (?:my|the|this) (?:bet|position)|take (?:my |the )?profits?)\b/.test(t) && !/\bsell ?out\b/.test(t))
    return { type: 'cashout' }
  if (/^(?:go\s+)?back$|\b(go back|never ?mind|cancel|forget it|close this|stop that|exit)\b/.test(t)) return { type: 'back' }
  if (/^(?:next|skip|another|next one|show (?:me )?(?:the )?next(?: one)?|swipe)$|\b(next game|next market|next card|skip (?:it|this))\b/.test(t))
    return { type: 'next' }
  if (/\b(portfolio|my bets|my positions|positions|my paper|balance|p ?n ?l|profit|how am i doing|how'?s my|ledger)\b/.test(t))
    return { type: 'portfolio' }

  // "take me to Chiefs Bills", "switch to the Rangers game": going somewhere is never a bet.
  const nav = t.match(/^(?:please\s+)?(?:take me to|go to|switch to|jump to|pull up|bring up)\s+(.+)$/)
  if (nav) {
    if (/^(?:the\s+)?live\b/.test(nav[1]!)) return { type: 'live' }
    const q = cleanTarget(nav[1]!)
    if (q) return { type: 'ask', query: q }
  }

  const bet = parseBet(t)
  if (bet) return bet

  if (/^(?:what'?s |whats |show (?:me )?|any |go )?live(?: games| now| matches| scores)?$|\b(what'?s live|whats live|live games|live scores|games on now|what'?s on)\b/.test(t))
    return { type: 'live' }

  const ask =
    t.match(/\b(?:what(?:'s| is| are)?|whats)\s+(?:the\s+)?(?:odds|chances?|probability|price|line)\s+(?:of|on|for|that)?\s*(.+)$/) ??
    t.match(/\b(?:odds|chances?)\s+(?:of|on|for|that)\s+(.+)$/) ??
    t.match(/\bhow likely (?:is|are|will|does)?\s*(.+)$/) ??
    t.match(/\b(?:will|can|does|do|is|are)\s+(.+?)\s*(?:win|make it|happen|hit|reach)?$/) ??
    t.match(/\b(?:show|find|open|check|search|look up|tell me about)\s+(?:me\s+)?(?:the\s+)?(.+)$/) ??
    t.match(/\b(?:who'?s|whos|who is)\s+(winning|leading.*)$/) ??
    t.match(/\bwhat'?s the score(?:\s+(?:in|of|for)\s+(.+))?$/)
  if (ask) {
    const q = cleanTarget((ask[1] ?? '').replace(/\s+(?:win|winning|odds)$/, ''))
    // No target named: "what's the score" means the game on screen.
    if (!q && /\bscore\b/.test(t)) return { type: 'ask', query: 'score' }
    return { type: 'ask', query: q || t }
  }
  if (/\b(odds|chance|price|score)\b/.test(t)) return { type: 'ask', query: t }
  // Last resort: a bare noun phrase ("bengals", "bitcoin") is a lookup.
  if (t.split(' ').length <= 4) return { type: 'ask', query: t }
  return { type: 'unknown' }
}

/** Short, privacy-safe echo shown on the glasses (never logged). */
export function describeIntent(i: Intent): string {
  switch (i.type) {
    case 'bet':
      return ['Bet', i.stake != null ? `$${i.stake}` : '', i.outcome ?? ''].filter(Boolean).join(' ')
    case 'ask':
      return `Ask: ${i.query}`
    case 'live':
      return 'Live games'
    case 'portfolio':
      return 'Portfolio'
    case 'next':
      return 'Next'
    case 'back':
      return 'Back'
    case 'share':
      return 'Share to Telegram'
    case 'cashout':
      return 'Cash out'
    default:
      return 'Not sure'
  }
}
