import { describe, expect, it } from 'vitest'
import { describeIntent, extractStake, normalize, parseIntent, wordsToNumbers } from '../src/shared/intents'

describe('rules brain (BRAIN_MODE=rules)', () => {
  it.each([
    ['bet ten on the bengals', { type: 'bet', stake: 10, outcome: 'bengals', market: null }],
    ['Bet $25 on Commanders to win.', { type: 'bet', stake: 25, outcome: 'commanders', market: null }],
    ['put twenty five dollars on the Thunder', { type: 'bet', stake: 25, outcome: 'thunder', market: null }],
    ['10 bucks on yes', { type: 'bet', stake: 10, outcome: 'yes', market: null }],
    ['a fiver on the Bucks', { type: 'bet', stake: 5, outcome: 'bucks', market: null }],
    ['bet on bengals', { type: 'bet', stake: null, outcome: 'bengals', market: null }],
    ['bet ten', { type: 'bet', stake: 10, outcome: null, market: null }],
    ['back the Pacers for 15', { type: 'bet', stake: 15, outcome: 'pacers', market: null }],
    ['bet 5 on bitcoin above 100k yes', { type: 'bet', stake: 5, outcome: 'yes', market: 'bitcoin above 100k' }],
  ])('bet: %s', (text, want) => expect(parseIntent(text)).toEqual(want))

  it.each([
    ["what's live", 'live'],
    ['show live games', 'live'],
    ['show my portfolio', 'portfolio'],
    ['how am I doing', 'portfolio'],
    ['next', 'next'],
    ['skip this', 'next'],
    ['go back', 'back'],
    ['never mind', 'back'],
  ])('%s → %s', (text, type) => expect(parseIntent(text).type).toBe(type))

  it('ask queries strip filler', () => {
    expect(parseIntent('what are the odds the Bengals win')).toEqual({ type: 'ask', query: 'bengals' })
    expect(parseIntent('odds on bitcoin')).toEqual({ type: 'ask', query: 'bitcoin' })
    expect(parseIntent('Bucks')).toEqual({ type: 'ask', query: 'bucks' })
  })

  it('is deterministic and total', () => {
    for (const t of ['', '   ', '???', 'the quick brown fox jumps over the lazy dog again and again']) {
      expect(parseIntent(t)).toEqual(parseIntent(t))
    }
    expect(parseIntent('').type).toBe('unknown')
  })

  it('number words', () => {
    expect(wordsToNumbers('twenty five')).toBe('25')
    expect(wordsToNumbers('a hundred bucks')).toBe('100 bucks')
    expect(wordsToNumbers('a team')).toBe('a team')
    expect(extractStake(normalize('$12.50 on yes'))).toBe(12.5)
  })

  it('describes intents without echoing raw speech', () => {
    expect(describeIntent({ type: 'bet', stake: 10, outcome: 'bucks', market: null })).toBe('Bet $10 bucks')
  })
})
