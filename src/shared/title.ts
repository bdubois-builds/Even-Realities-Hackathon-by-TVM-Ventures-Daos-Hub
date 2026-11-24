import { getTextWidth } from '@evenrealities/pretext'
import type { Market } from './types'

// Titles on the glasses must never truncate. We generate progressively shorter
// candidates and pick the first that fits the container's inner width, measured
// with Even's own LVGL font tables (@evenrealities/pretext). No ellipsis, ever.

export function textWidth(text: string): number {
  return getTextWidth(text)
}

export function fits(text: string, maxPx: number): boolean {
  return getTextWidth(text) <= maxPx
}

const FILLER = new Set(['the', 'a', 'an', 'of', 'by', 'in', 'on', 'to', 'at', 'for', 'and', 'or', 'with', 'vs', 'vs.', '-', '–'])

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec'

/** " by December 31, 2026" · " in November" · " after the December 2026 meeting" */
// Month names are whole words ("win by decision" is not December, "in Augsburg" is not August)
// and must not be the first word of a name ("March Madness").
const DATE_PHRASE = new RegExp(
  `\\s+(by|before|on|in|after)\\s+(the end of\\s+|the\\s+)?(${MONTHS})\\b(?!\\s+[A-Z][a-z])(\\s+\\d{1,2}(?:st|nd|rd|th)?\\b)?(,?\\s+\\d{4}\\b)?(\\s+meeting\\b)?`,
  'g',
)
const YEAR_PHRASE = /\s+(by|before|in)\s+(end of\s+)?(20\d\d|Q[1-4]( 20\d\d)?|this year|year end|EOY)\b/gi

const REWRITES: Array<[RegExp, string]> = [
  [/\?+$/, ''],
  [/\s+vs\.\s+/gi, ' vs '],
  [/\s+on\s+20\d\d-\d\d-\d\d\b/gi, ''],
  [/\bUnited States\b/g, 'US'],
  [/\bJanuary\b(?=\s+\d)/g, 'Jan'],
  [/\bFebruary\b(?=\s+\d)/g, 'Feb'],
  [/\bSeptember\b(?=\s+\d)/g, 'Sep'],
  [/\bOctober\b(?=\s+\d)/g, 'Oct'],
  [/\bNovember\b(?=\s+\d)/g, 'Nov'],
  [/\bDecember\b(?=\s+\d)/g, 'Dec'],
  [/\bAugust\b(?=\s+\d)/g, 'Aug'],
  [/\bMarch\b(?=\s+\d)/g, 'Mar'],
  [/\bApril\b(?=\s+\d)/g, 'Apr'],
  [/\bUnited Kingdom\b/g, 'UK'],
  [/\bPresidential Election\b/gi, 'election'],
  [/\bFederal Reserve\b/gi, 'Fed'],
  [/\binterest rates?\b/gi, 'rates'],
  [/\bbasis points?\b/gi, 'bps'],
  [/\bPrime Minister\b/g, 'PM'],
  [/\s{2,}/g, ' '],
]

const SHORTER: Array<[RegExp, string]> = [
  [/^Will\s+/i, ''],
  [/\bbe the next\b/gi, 'next'],
  [/\bBitcoin\b/g, 'BTC'],
  [/\bEthereum\b/g, 'ETH'],
  [/\bSolana\b/g, 'SOL'],
  // Only in front of a number: "reach $100k" is "≥ $100k", "reach a ceasefire" stays words.
  [/\b(reach|hit|be above|close above)\b(?=\s+\$?\d)/gi, '≥'],
  [/\b(dip to|fall to|drop to|be below|close below)\b(?=\s+\$?\d)/gi, '≤'],
  [/\bwin the\b/gi, 'wins'],
  [/\bwin\b/gi, 'wins'],
]

/**
 * Normalise a market question. Dates are dropped by default (shortest title); with
 * `keepDates` they are kept in compact form (" by Dec 31", " in Nov"), which is what tells
 * "BTC ≤ $50k in Nov" from "BTC ≤ $50k by Dec 31".
 */
/** 60,000 → 60k · 2,300 → 2.3k · 1,650 → 1.65k · 1,500,000 → 1.5M. Never rounds a threshold away. */
export function compactNumber(digits: string): string {
  const n = Number(digits.replace(/,/g, ''))
  if (!Number.isFinite(n) || n < 1000) return digits
  const [div, unit] = n >= 1e9 ? [1e9, 'B'] : n >= 1e6 ? [1e6, 'M'] : [1e3, 'k']
  const v = n / div
  // Up to three decimals, so $1,234 stays exact; anything finer keeps its full digits.
  const short = String(Math.round(v * 1000) / 1000)
  return Math.round(v * 1000) / 1000 === v ? `${short}${unit}` : digits
}

export function cleanTitle(raw: string, keepDates = false): string {
  let s = raw.trim().replace(/\?+$/, '')
  s = s.replace(/\b\d{1,3}(?:,\d{3})+\b/g, (d) => compactNumber(d))
  s = keepDates
    ? s.replace(DATE_PHRASE, (_m, prep: string, _the: string | undefined, month: string, day: string | undefined) => ` ${prep.toLowerCase()} ${month.slice(0, 3)}${day ? ` ${parseInt(day, 10)}` : ''}`)
    : s.replace(DATE_PHRASE, '').replace(YEAR_PHRASE, '')
  for (const [re, rep] of REWRITES) s = s.replace(re, rep)
  return s.trim()
}

function shorter(raw: string): string {
  let s = raw
  for (const [re, rep] of SHORTER) s = s.replace(re, rep)
  return s.replace(/\s{2,}/g, ' ').trim()
}

/** Keep whole leading words that fit, dropping dangling filler words. Never adds an ellipsis. */
export function wordFit(text: string, maxPx: number): string {
  const words = text.split(/\s+/).filter(Boolean)
  let best = ''
  for (let i = 1; i <= words.length; i++) {
    const cand = words.slice(0, i).join(' ')
    if (fits(cand, maxPx)) best = cand
    else break
  }
  const kept = best.split(' ')
  while (kept.length > 1 && FILLER.has(kept[kept.length - 1]!.toLowerCase())) kept.pop()
  const out = kept.join(' ')
  if (out) return out
  // A single enormous word: hard-cut by characters (still no ellipsis).
  let cut = ''
  for (const ch of [...text]) {
    if (!fits(cut + ch, maxPx)) break
    cut += ch
  }
  return cut
}

/** Titles should read at a glance: prefer candidates under this width, but accept up to maxPx. */
export const GLANCE_PX = 330

export function fitFirst(candidates: readonly string[], maxPx: number, preferPx = maxPx): string {
  for (const limit of preferPx < maxPx ? [preferPx, maxPx] : [maxPx]) {
    for (const c of candidates) {
      const t = c.trim()
      if (t && fits(t, limit)) return t
    }
  }
  // Nothing fits as written: drop low-information words (years, articles, "Will") before ever cutting the tail.
  for (const c of candidates) {
    const q = squeeze(c, maxPx)
    if (q) return q
  }
  const last = candidates.filter((c) => c.trim()).at(-1) ?? ''
  return wordFit(last, maxPx)
}

const NOISE: RegExp[] = [/^Will\s+/i, /\b20\d\d(-\d\d)?\b\s*/g, /\b(the|a|an)\s+/gi, /\b(Championship|presidential|official|officially|national)\b\s*/gi, /\s+\((BO\d|[-+]\d+(\.\d+)?)\)/gi]

/** The whole sentence minus filler, or null when even that is too wide. Never cuts a title short. */
export function squeeze(text: string, maxPx: number): string | null {
  let s = text.replace(/\?+$/, '').trim()
  if (!s) return null
  for (const re of NOISE) {
    s = s.replace(re, '').replace(/\s{2,}/g, ' ').trim()
    if (s && fits(s, maxPx)) return s
  }
  return null
}

type TitleInput = Pick<Market, 'eventTitle' | 'question' | 'teams' | 'kind'> & { group?: string | null }

export function titleCandidates(m: TitleInput): string[] {
  const out: string[] = []
  const push = (s: string | undefined | null) => {
    if (!s) return
    const c = cleanTitle(s)
    if (c && !out.includes(c)) out.push(c)
  }
  /** Already normalised (keeps its compact date). */
  const pushRaw = (s: string) => {
    const c = s.replace(/\s{2,}/g, ' ').trim()
    if (c && !out.includes(c)) out.push(c)
  }
  if (m.kind === 'moneyline' && m.teams.length === 2) {
    const [a, b] = m.teams as [Market['teams'][0], Market['teams'][0]]
    const t = m.eventTitle.toLowerCase()
    const named = (x: Market['teams'][0]) => [x.name, x.alias].some((n) => n && t.includes(n.toLowerCase()))
    if (named(a) && named(b)) {
      // A match: short team names read fastest ("PSG vs Arsenal" over "Paris Saint-Germain FC vs. Arsenal FC").
      push(`${a.alias} vs ${b.alias}`)
      push(m.eventTitle)
    } else {
      // Same teams, different question (e.g. "UEFA Champions League Winner"): keep the event title.
      push(m.eventTitle)
      push(`${a.alias} or ${b.alias}`)
    }
    push(`${a.abbr.toUpperCase()} vs ${b.abbr.toUpperCase()}`)
    return out
  }
  if (m.kind === 'moneyline') {
    push(m.eventTitle)
    return out
  }
  if (m.group) {
    const g = m.group.replace(/^[↑↓]\s*/, '')
    const templ = m.eventTitle.includes('__') ? m.eventTitle.replace(/_{2,}/, g) : null
    if (templ) {
      pushRaw(shorter(cleanTitle(templ, true)))
      push(shorter(cleanTitle(templ)))
      push(templ)
    }
    pushRaw(shorter(cleanTitle(m.question, true)))
    push(shorter(cleanTitle(m.question)))
    pushRaw(`${shorter(cleanTitle(m.eventTitle, true))}: ${g}`)
    push(`${shorter(cleanTitle(m.eventTitle))}: ${g}`)
    push(m.question)
    return out
  }
  // With its date first ("BTC ≤ $50k by Dec 31"), then without.
  pushRaw(shorter(cleanTitle(m.question, true)))
  push(shorter(cleanTitle(m.question)))
  push(m.question)
  if (m.eventTitle && m.eventTitle !== m.question) {
    push(m.eventTitle)
    push(shorter(cleanTitle(m.eventTitle)))
  }
  return out
}

export function fitMarketTitle(m: TitleInput, maxPx: number): string {
  return fitFirst(titleCandidates(m), maxPx, Math.min(maxPx, GLANCE_PX))
}
