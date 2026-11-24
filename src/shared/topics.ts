import type { IconKey, Topic } from './types'

// Gamma tag slugs → OddsUp topics. Order matters: first match wins for the icon.
const TAG_TOPIC: Array<[RegExp, Topic]> = [
  [/^(nfl|cfb|ncaaf|football|super-bowl)$/, 'nfl'],
  [/^(nba|wnba|cbb|ncaab|basketball|euroleague)$/, 'nba'],
  [/^(nhl|hockey|khl)$/, 'nhl'],
  [/^(mlb|baseball|kbo|npb)$/, 'mlb'],
  [/^(tennis|atp|wta|wimbledon|us-open-tennis)$/, 'tennis'],
  [/^(cricket|ipl|t20|odi|sheffield-shield|test-cricket)$/, 'cricket'],
  [/^(ufc|mma|boxing)$/, 'mma'],
  [/^(esports|cs2|csgo|league-of-legends|dota-2|valorant)$/, 'esports'],
  [
    /^(soccer|epl|premier-league|ucl|champions-league|la-liga|serie-a|bundesliga|ligue-1|mls|fifa|world-cup|national-league|.*-liha|.*-liga|.*-league-soccer|europa-league|efl.*)$/,
    'soccer',
  ],
  [/^(crypto|bitcoin|btc|ethereum|eth|solana|xrp|crypto-prices|memecoins|stablecoins)$/, 'crypto'],
  [/^(politics|elections|us-politics|trump|congress|senate|world-elections|geopolitics|global-elections|uk-politics|midterms)$/, 'politics'],
  [/^(economy|fed|fed-rates|finance|business|inflation|stocks|equities|commodities|interest-rates)$/, 'economy'],
  [/^(tech|ai|openai|apple|big-tech|science|space)$/, 'tech'],
  [/^(culture|pop-culture|movies|music|awards|oscars|celebrities|tv|gaming)$/, 'culture'],
]

const SPORT_TOPIC: Record<string, Topic> = {
  nfl: 'nfl',
  cfb: 'nfl',
  nba: 'nba',
  wnba: 'nba',
  cbb: 'nba',
  nhl: 'nhl',
  mlb: 'mlb',
  atp: 'tennis',
  wta: 'tennis',
  ufc: 'mma',
  ucl: 'soccer',
  uel: 'soccer',
  epl: 'soccer',
  mls: 'soccer',
}

export const TOPIC_ICON: Record<Topic, IconKey> = {
  nfl: 'football',
  nba: 'basketball',
  nhl: 'hockey',
  mlb: 'baseball',
  soccer: 'soccer',
  tennis: 'tennis',
  cricket: 'cricket',
  mma: 'mma',
  esports: 'esports',
  crypto: 'crypto',
  politics: 'politics',
  economy: 'economy',
  tech: 'tech',
  culture: 'culture',
}

export const TOPIC_LABEL: Record<Topic, string> = {
  nfl: 'NFL',
  nba: 'NBA',
  nhl: 'NHL',
  mlb: 'MLB',
  soccer: 'Soccer',
  tennis: 'Tennis',
  cricket: 'Cricket',
  mma: 'UFC & boxing',
  esports: 'Esports',
  crypto: 'Crypto',
  politics: 'Politics',
  economy: 'Economy',
  tech: 'Tech & AI',
  culture: 'Culture',
}

export function topicsFromTags(tagSlugs: readonly string[], sport?: string | null): Topic[] {
  const out: Topic[] = []
  const push = (t: Topic) => {
    if (!out.includes(t)) out.push(t)
  }
  if (sport) {
    const t = SPORT_TOPIC[sport.toLowerCase()]
    if (t) push(t)
  }
  for (const raw of tagSlugs) {
    const slug = raw.toLowerCase()
    for (const [re, topic] of TAG_TOPIC) {
      if (re.test(slug)) {
        push(topic)
        break
      }
    }
  }
  return out
}

export function iconFor(topics: readonly Topic[]): IconKey {
  const first = topics[0]
  return first ? TOPIC_ICON[first] : 'generic'
}

export function isTopic(v: unknown): v is Topic {
  return typeof v === 'string' && v in TOPIC_ICON
}
