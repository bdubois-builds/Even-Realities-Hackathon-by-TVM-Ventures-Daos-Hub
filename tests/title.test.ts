import { describe, expect, it } from 'vitest'
import { getTextWidth } from '@evenrealities/pretext'
import { FACT_MAX_PX, TITLE_MAX_PX } from '../src/shared/layout'
import { factFor } from '../src/shared/cards'
import { cleanTitle, fitMarketTitle, wordFit } from '../src/shared/title'
import { liveMarkets, topMarkets } from './helpers'

describe('titles never truncate (measured with the firmware font)', () => {
  const all = [...liveMarkets(), ...topMarkets()]
  it(`all ${'fixture'} titles fit one line without an ellipsis`, () => {
    for (const m of all) {
      const t = fitMarketTitle(m, TITLE_MAX_PX)
      expect(t.length, m.question).toBeGreaterThan(0)
      expect(getTextWidth(t), t).toBeLessThanOrEqual(TITLE_MAX_PX)
      expect(t).not.toMatch(/\.\.\.|…$/)
    }
  })
  it('facts fit too', () => {
    for (const m of all) expect(getTextWidth(factFor(m))).toBeLessThanOrEqual(FACT_MAX_PX)
  })
  it('shortens real Polymarket questions sensibly', () => {
    expect(cleanTitle('Will Bitcoin dip to $52,000 November 23-29?')).toBe('Will Bitcoin dip to $52k Nov 23-29')
    expect(fitMarketTitle({ eventTitle: 'Bengals vs. Commanders', question: 'Bengals vs. Commanders', teams: [], kind: 'moneyline' }, TITLE_MAX_PX)).toBe('Bengals vs Commanders')
  })
  it('wordFit keeps whole words only', () => {
    const t = wordFit('Will the Federal Reserve decrease interest rates by 25 basis points after the December meeting of the committee', 200)
    expect(getTextWidth(t)).toBeLessThanOrEqual(200)
    expect(t.endsWith(' ')).toBe(false)
  })
})
