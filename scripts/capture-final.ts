// Builds fixtures/final/: a deterministic replay of the 2026 UEFA Champions
// League final, Paris Saint-Germain vs Arsenal (30 May 2026), from REAL
// Polymarket data:
//   • Gamma event 507693 (1X2: PSG win / Draw / Arsenal win) and the two
//     finalist legs of the "UEFA Champions League Winner" event 33506;
//   • CLOB /prices-history at 1-minute fidelity for all five Yes tokens.
// Polymarket does not archive the live score feed, so the match clock and the
// goals come from fixtures/final/timeline.json. Its defaults are estimated
// from the odds (a goal = a one-minute jump); edit them to match the
// broadcast and re-run:  npx tsx scripts/capture-final.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fetchPriceHistory } from '../src/server/polymarket/clob'
import { GAMMA, trimEvent, type GammaEvent, type GammaMarket } from '../src/server/polymarket/gamma'
import { getJson } from '../src/server/polymarket/http'
import { installProxyFromEnv } from '../src/server/proxy'

installProxyFromEnv()
const DIR = join(process.cwd(), 'fixtures', 'final')
mkdirSync(DIR, { recursive: true })

interface Timeline {
  _note: string
  kickoff: string
  end: string
  periods: Array<{ period: string; start: string; clock?: string }>
  goals: Array<{ at: string; score: string; team: string; scorer?: string }>
  /** Score shown once the match is over, e.g. "1-1 (4-3 pens)". */
  finalScore?: string
  result: string
}

const DEFAULT_TIMELINE: Timeline = {
  _note: "Goal minutes and shootout from match reports (ESPN, TheScore, Ligue 1: Havertz 6', Dembélé pen 65', PSG win 4-3 on penalties). Kickoff 16:00 UTC (18:00 Paris). Half-time, full time and extra-time boundaries are ESTIMATED from the 1-minute Polymarket odds (full time = draw market reaching ~100%; shootout = trophy swings). Edit and re-run `npm run fixtures:final`.",
  kickoff: "2026-05-30T16:00:00Z",
  end: "2026-05-30T19:01:30Z",
  periods: [
    {
      "period": "1H",
      "start": "2026-05-30T16:00:00Z",
      "clock": "00:00"
    },
    {
      "period": "HT",
      "start": "2026-05-30T16:48:00Z"
    },
    {
      "period": "2H",
      "start": "2026-05-30T17:07:30Z",
      "clock": "45:00"
    },
    {
      "period": "FT",
      "start": "2026-05-30T18:00:30Z"
    },
    {
      "period": "ET1",
      "start": "2026-05-30T18:06:00Z",
      "clock": "90:00"
    },
    {
      "period": "ETHT",
      "start": "2026-05-30T18:22:00Z"
    },
    {
      "period": "ET2",
      "start": "2026-05-30T18:24:00Z",
      "clock": "105:00"
    },
    {
      "period": "PEN",
      "start": "2026-05-30T18:46:00Z"
    }
  ],
  goals: [
    {
      "at": "2026-05-30T16:05:40Z",
      "score": "0-1",
      "team": "Arsenal",
      "scorer": "Havertz 6'"
    },
    {
      "at": "2026-05-30T17:27:00Z",
      "score": "1-1",
      "team": "PSG",
      "scorer": "Dembélé 65' (pen)"
    }
  ],
  finalScore: "1-1 (4-3 pens)",
  result: "PSG win 4-3 on penalties"
}

const ts = (iso: string) => Date.parse(iso)
const mmss = (ms: number) => `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`

async function main() {
  const tlPath = join(DIR, 'timeline.json')
  if (!existsSync(tlPath)) writeFileSync(tlPath, JSON.stringify(DEFAULT_TIMELINE, null, 2))
  const tl = JSON.parse(readFileSync(tlPath, 'utf8')) as Timeline
  const kickoff = ts(tl.kickoff)
  const end = ts(tl.end) + 90_000
  const t0 = kickoff

  const finalRaw = await getJson<Record<string, unknown> & { markets: Array<Record<string, unknown>> }>(`${GAMMA}/events/507693`)
  const trophyRaw = await getJson<Record<string, unknown> & { markets: Array<Record<string, unknown>> }>(`${GAMMA}/events/33506`)
  // The markets resolved after the match; reopen them for the kickoff snapshot.
  const final = trimEvent({ ...finalRaw, markets: finalRaw.markets.map((m) => ({ ...m, closed: false })) }, 6)
  // Only the two finalists remain in the winner market for this match.
  const trophyLegs = trophyRaw.markets.filter((m) => m.groupItemTitle === 'PSG' || m.groupItemTitle === 'Arsenal')
  const trophy = trimEvent({ ...trophyRaw, markets: trophyLegs.map((m) => ({ ...m, closed: false })) }, 6)

  const legs: GammaMarket[] = [...(final.markets ?? []), ...(trophy.markets ?? [])]
  const tokenOf = (m: GammaMarket) => (JSON.parse(m.clobTokenIds) as string[])[0]!

  // ---- 1-minute price history for every Yes token (pre-match context + the whole match)
  const history: Record<string, Array<[number, number]>> = {}
  for (const m of legs) {
    const tok = tokenOf(m)
    const pre = await fetchPriceHistory(tok, { startTs: (kickoff - 6 * 3600_000) / 1000, endTs: (kickoff - 60_000) / 1000, fidelity: 10 })
    const live = await fetchPriceHistory(tok, { startTs: (kickoff - 60_000) / 1000, endTs: end / 1000, fidelity: 1 })
    history[tok] = [...pre, ...live].map((p) => [Math.round(p.t / 1000), p.p])
    console.log(`history ${m.groupItemTitle}: ${pre.length} pre-match + ${live.length} in-match points`)
  }
  const priceAt = (tok: string, t: number) => {
    let p = history[tok]![0]![1]
    for (const [s, v] of history[tok]!) if (s * 1000 <= t) p = v
    return p
  }

  // ---- event snapshots as they looked at kickoff (live, 0–0, pre-match prices)
  const atKickoff = (e: GammaEvent, title?: string): GammaEvent => ({
    ...e,
    ...(title ? { title } : {}),
    gameId: final.gameId,
    teams: final.teams,
    sport: final.sport,
    startTime: tl.kickoff,
    live: true,
    ended: false,
    closed: false,
    score: '0-0',
    period: '1H',
    elapsed: '00:00',
    volume24hr: e.volume24hr,
    markets: (e.markets ?? []).map((m) => {
      const yes = priceAt(tokenOf(m), t0)
      return {
        ...m,
        closed: false,
        sportsMarketType: 'moneyline',
        outcomePrices: JSON.stringify([String(yes), String(Math.round((1 - yes) * 1000) / 1000)]),
        oneHourPriceChange: Math.round((yes - priceAt(tokenOf(m), t0 - 3600_000)) * 1000) / 1000,
      }
    }),
  })
  writeFileSync(join(DIR, 'live-events.json'), JSON.stringify([atKickoff(final), atKickoff(trophy)], null, 1))
  writeFileSync(join(DIR, 'price-history.json'), JSON.stringify(history))

  // ---- replay: real minute-by-minute odds + timeline-driven match clock
  const tokens = legs.map(tokenOf)
  const events: Array<Array<number | string | boolean>> = []
  const last = new Map<number, number>()
  for (let i = 0; i < tokens.length; i++) {
    for (const [s, p] of history[tokens[i]!]!) {
      const t = s * 1000
      if (t < t0 || t > end) continue
      if (Math.abs(p - (last.get(i) ?? -1)) < 0.003) continue
      last.set(i, p)
      events.push([t - t0, 'p', i, p])
    }
  }
  const periods = tl.periods.map((p) => ({ ...p, at: ts(p.start) }))
  const scoreAt = (t: number) => tl.goals.filter((g) => ts(g.at) <= t).at(-1)?.score ?? '0-0'
  const stateAt = (t: number) => {
    const cur = [...periods].reverse().find((p) => p.at <= t) ?? periods[0]!
    const clockStart = cur.clock ? Number(cur.clock.split(':')[0]) * 60_000 : 0
    const elapsed = cur.clock ? mmss(clockStart + (t - cur.at)) : ''
    const ended = t >= ts(tl.end)
    return { score: ended && tl.finalScore ? tl.finalScore : scoreAt(t), period: ended ? 'FT' : cur.period, elapsed: ended ? '' : elapsed, live: !ended, ended }
  }
  const tickTimes = new Set<number>()
  for (let t = t0; t <= end; t += 20_000) tickTimes.add(t)
  for (const p of periods) tickTimes.add(p.at)
  for (const g of tl.goals) tickTimes.add(ts(g.at))
  tickTimes.add(ts(tl.end))
  for (const t of [...tickTimes].sort((a, b) => a - b)) {
    const s = stateAt(t)
    events.push([t - t0, 's', Number(final.gameId), s.score, s.period, s.elapsed, s.live, s.ended])
  }
  events.sort((a, b) => (a[0] as number) - (b[0] as number) || (a[1] === 's' ? -1 : 1))
  writeFileSync(join(DIR, 'live-replay.json'), JSON.stringify({ t0, durationMs: end - t0, tokens, events }))
  writeFileSync(
    join(DIR, 'meta.json'),
    JSON.stringify({ t0, capturedAt: new Date().toISOString(), event: 'https://polymarket.com/event/ucl-psg-ars-2026-05-30', note: 'Odds: real CLOB 1-minute history. Score/clock: timeline.json (see its note).' }, null, 1),
  )
  // Demo persona for this scenario: a PSG fan holding the PSG leg (synthetic wallet and size).
  const psgLeg = final.markets!.find((m) => (m.groupItemTitle ?? '').startsWith('Paris'))!
  const trophyPsg = trophy.markets!.find((m) => m.groupItemTitle === 'PSG')!
  writeFileSync(
    join(DIR, 'positions-demo.json'),
    JSON.stringify(
      {
        _note: 'Synthetic demo wallet in the Data API v2 /v2/positions shape; market and token are real.',
        data: [
          {
            proxy_wallet: '0x0dd500000000000000000000000000000000d3a0',
            condition_id: psgLeg.conditionId,
            token_id: tokenOf(psgLeg),
            outcome: 'Yes',
            title: psgLeg.question,
            event_id: final.id,
            status: 'OPEN',
            current_size: 50,
            current_value: Math.round(50 * priceAt(tokenOf(psgLeg), t0) * 100) / 100,
          },
          {
            proxy_wallet: '0x0dd500000000000000000000000000000000d3a0',
            condition_id: trophyPsg.conditionId,
            token_id: tokenOf(trophyPsg),
            outcome: 'Yes',
            title: trophyPsg.question,
            event_id: trophy.id,
            status: 'OPEN',
            current_size: 20,
            current_value: Math.round(20 * priceAt(tokenOf(trophyPsg), t0) * 100) / 100,
          },
        ],
      },
      null,
      1,
    ),
  )
  writeFileSync(join(DIR, 'demo-persona.json'), JSON.stringify({ handle: 'psg-fan', wallet: '0x0dd500000000000000000000000000000000d3a0', topics: ['soccer'], defaultStake: 10 }, null, 1))
  console.log(`replay: ${events.length} events over ${Math.round((end - t0) / 60000)} min → fixtures/final/`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
