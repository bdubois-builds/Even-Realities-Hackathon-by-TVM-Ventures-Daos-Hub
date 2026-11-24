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

const REWRITES: Array<[RegExp, string]> = [
  [/\?+$/, ''],
  [/\s+vs\.\s+/gi, ' vs '],
  [new RegExp(`\\s+(by|before|on|in|after)\\s+(the end of\\s+)?(${MONTHS})(\\s+\\d{1,2}(st|nd|rd|th)?)?(,?\\s+\\d{4})?`, 'gi'), ''],
  [/\s+(by|before|in)\s+(end of\s+)?(20\d\d|Q[1-4]( 20\d\d)?|this year|year end|EOY)\b/gi, ''],
  [/\s+on\s+20\d\d-\d\d-\d\d\b/gi, ''],
  [/\$(\d{1,3}),(\d{3}),(\d{3}),(\d{3})\b/g, '$$$1B'],
  [/\$(\d{1,3}),(\d{3}),(\d{3})\b/g, '$$$1M'],
  [/\$(\d{1,3}),(\d{3})\b/g, '$$$1k'],
  [/\bUnited States\b/g, 'US'],
  [/\bJanuary\b/g, 'Jan'],
  [/\bFebruary\b/g, 'Feb'],
  [/\bSeptember\b/g, 'Sep'],
  [/\bOctober\b/g, 'Oct'],
  [/\bNovember\b/g, 'Nov'],
  [/\bDecember\b/g, 'Dec'],
  [/\bAugust\b/g, 'Aug'],
  [/\bMarch\b/g, 'Mar'],
  [/\bApril\b/g, 'Apr'],
  [/\b(\d{1,3}),(\d{3})\b/g, '$1k'],
  [/\bUnited Kingdom\b/g, 'UK'],
  [/\bPresidential Election\b/gi, 'election'],
  [/\bFederal Reserve\b/gi, 'Fed'],
  [/\binterest rates?\b/gi, 'rates'],
  [/\bbasis points?\b/gi, 'bps'],
  [/\s{2,}/g, ' '],
]

const SHORTER: Array<[RegExp, string]> = [
  [/^Will\s+/i, ''],
  [/\bBitcoin\b/g, 'BTC'],
  [/\bEthereum\b/g, 'ETH'],
  [/\bSolana\b/g, 'SOL'],
  [/\b(reach|hit|be above|close above)\b/gi, '≥'],
  [/\b(dip to|fall to|drop to|be below|close below)\b/gi, '≤'],
  [/\bwin the\b/gi, 'wins'],
  [/\bwin\b/gi, 'wins'],
]

export function cleanTitle(raw: string): string {
  let s = raw.trim()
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
  const last = candidates.filter((c) => c.trim()).at(-1) ?? ''
  return wordFit(last, maxPx)
}

type TitleInput = Pick<Market, 'eventTitle' | 'question' | 'teams' | 'kind'> & { group?: string | null }

export function titleCandidates(m: TitleInput): string[] {
  const out: string[] = []
  const push = (s: string | undefined | null) => {
    if (!s) return
    const c = cleanTitle(s)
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
      push(shorter(cleanTitle(templ)))
      push(templ)
    }
    push(shorter(cleanTitle(m.question)))
    push(`${shorter(cleanTitle(m.eventTitle))}: ${g}`)
    push(m.question)
    return out
  }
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
