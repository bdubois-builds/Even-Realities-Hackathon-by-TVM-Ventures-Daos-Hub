# OddsUp — Polymarket at a glance on Even G2

**Heads Up: Even Realities Hackathon · Track 02 — Crypto & DeFi (Polymarket)**

OddsUp puts the one prediction market you care about most on your Even Realities G2 glasses: live odds, the score and a trend curve, at a glance. A paper bet takes one tap on the temple or R1 ring, or a short phrase ("bet ten on the Bucks") plus one confirming tap.

![OddsUp on the G2 display (evenhub-simulator)](docs/screenshots/gallery.png)

> **Paper trading only.** OddsUp never places real orders, never holds funds and does not give financial advice. Market data comes from Polymarket's public, read-only APIs.

---

## The problem, who it's for, how it works

**Problem.** Following a live game you have a position on means unlocking the phone, opening Polymarket and finding the market, all while you are watching the game. Prediction markets move in seconds, but the phone takes 20.

**Who it's for.** Polymarket users who follow live sports and fast-moving markets and want the number that matters in their line of sight, hands-free.

**How it works.**

1. **Launch → straight into your market.** No dashboard. OddsUp ranks every live game deterministically: **your wallet positions → open paper bets → your 30-day taps/bets → your declared topics**, then by volume. It opens the single best live market. If nothing is live, it opens the single top-ranked **signal** card (a market that moved ≥ 2 pts in the last hour).
2. **One glance = one thing.** Each screen has about 6–8 short words: a title that never truncates (measured with the firmware font), a large percentage with a sport/topic icon, a label-free trend curve, a single fact (live score/clock or the 1h move), and a minimal gesture footer.
3. **Live.** Real-time odds (CLOB market WebSocket) and scores (Sports WebSocket) arrive through the backend at **≤ 1 update/s per market, only on meaningful change** (≥ 1 pt, a new score/period, or a highlight such as *Touchdown Bengals 17–7*, *Tied 98–98* or *Odds swing ▲9 Raptors*).
4. **Act in one tap.** Tap → a prefilled **PAPER** confirm screen → tap again to confirm. Swipe changes the amount ($5/$10/$25/$50).
5. **Or by voice.** Hold the touchpad and say *"put twenty five on the Raptors"*, *"what are the odds on bitcoin"*, *"what's live"* or *"show my portfolio"*. Voice bets always land on the confirm screen and still need one tap.
6. **Details live on the phone.** The companion view in the same WebView shows a live mirror of the glasses, the paper ledger, P/L, your read-only Polymarket positions, topics and guardrails.

## Demo: the 2026 Champions League final, PSG vs Arsenal

![The UCL final on the G2 display, replayed from real Polymarket odds](docs/screenshots/final/gallery-final.png)

```bash
npm run demo:final
```

This replays **Paris Saint-Germain vs Arsenal (30 May 2026)** from Polymarket's real **1-minute** price history (`/prices-history`): the three 1X2 markets (PSG / Draw / Arsenal) and the two finalists of the *UEFA Champions League Winner* market. OddsUp opens straight on the match ("in your Polymarket wallet"), and you can watch:

| Moment | On the glasses |
|---|---|
| Kickoff | **PSG 40%** · 5' · 0–0, with the split bar showing PSG / draw / Arsenal |
| 6' | **Goal Arsenal 0–1** (Havertz). At the next minute mark the market reprices: PSG **25%** ▼15 |
| Voice bet | *"bet ten on PSG"* → PAPER confirm at the live price → one tap → swipe ▼ **shares it to the Telegram watch party** |
| 65' | **Goal PSG 1–1** (Dembélé, penalty), then PSG back up to **27%** ▲14 |
| Extra time + penalties | Swipe ▼ to *UEFA Champions League Winner*: the shootout swings it 57 → 51 → 74 → 49 → … |
| ~19:01 UTC | **PSG >99% · Final 1–1 (4–3 pens)** |

To start at a specific moment, set `DEMO_START_MIN` (minutes after kickoff): 84 is just before the equalizer, and 170 is the penalty shootout. `REPLAY_SPEED` accelerates the replay. **⟲ Restart replay** on the phone companion jumps back to that minute with an empty paper ledger and keeps the device session and Telegram link, for retakes when filming. With `DEMO_START_MIN=84`, a linked user who closes the app gets the *Goal PSG 1–1* alert on Telegram about 3 minutes later.

The odds are real minute-by-minute data. Polymarket keeps no live-score history, so the match clock comes from [`fixtures/final/timeline.json`](fixtures/final/timeline.json). The goal minutes and shootout result come from match reports (Havertz 6', Dembélé pen 65', PSG win 4–3 on penalties). The half-time, full-time and extra-time boundaries are estimated from the odds. Edit the file and run `npm run fixtures:final` to adjust. Soccer support also works in live mode, because Polymarket's per-result Yes/No legs are combined into one **PSG · Draw · Arsenal** card (`combinedMoneyline`). `npm run e2e:final` checks the three segments in the simulator.

## Screens & gestures

| Gesture (temples **or** R1 ring) | On a card | Lists / menu | Confirm screen |
|---|---|---|---|
| **Swipe ▼** | next live game / card | move selection | larger amount |
| **Swipe ▲** | previous card; on the first card **opens the Menu** | move selection | smaller amount |
| **Tap ●** | bet (opens prefilled PAPER confirm) | select | **confirm the paper bet** |
| **Double tap ●●** | back; on the launch card → system exit dialog | back | cancel |
| **Hold** | push-to-talk (release sends, max 10 s) | push-to-talk | push-to-talk |
| **Firmware menu** | Ask · Now · Live · Signals · Topics · Portfolio (also registered as the G2 contextual menu) | | |

| | | |
|---|---|---|
| ![launch](docs/screenshots/01-launch-live-card.png) Launch: wallet position, live | ![live](docs/screenshots/10-live-highlight.png) Live highlight from the replay | ![confirm](docs/screenshots/12-tap-bet-confirm.png) Tap → PAPER confirm |
| ![receipt](docs/screenshots/14-receipt.png) Paper bet placed | ![cooldown](docs/screenshots/15-guardrail-cooldown.png) Guardrail: cool-down | ![listening](docs/screenshots/16-voice-listening.png) Hold to talk |
| ![voice confirm](docs/screenshots/17-voice-confirm-prefilled.png) Voice bet, prefilled | ![menu](docs/screenshots/03-menu.png) Menu (swipe ▲) | ![signal](docs/screenshots/22-nolive-signal-card.png) Nothing live → top signal |

Every screen from the E2E run is in [`docs/screenshots/`](docs/screenshots), and the phone companion is in [`docs/screenshots/phone-companion.png`](docs/screenshots/phone-companion.png).

### Why it looks like this

The G2 shows 16 levels of green on a 576×288 waveguide where black is transparent. Instead of plain text, OddsUp draws its own visuals in a tiny **4-bit raster engine** (anti-aliased signed-distance shapes, additive "glow", 16-level gradients):

- **OddsUp Mono**, a custom monoline vector typeface for the big percentage, stakes and P/L. It stays crisp from 11 px labels up to the 86 px hero.
- **Sport/topic icons** designed at native size (football, basketball, hockey, soccer, baseball, tennis, cricket, MMA, esports, ₿, capitol, economy, chip, star).
- A **label-free trend curve** (monotone cubic, never overshoots) with a layered gradient fill. Its endpoint halo "breathes" on every live tick.
- Text containers carry everything that must update instantly (title, score, highlight, footer), with firmware brightness levels for hierarchy. Image frames only resend when their content key changes, latest frame wins.

![rendered scenes](docs/previews/hero.png) ![curve](docs/previews/curve.png)

## Architecture

```mermaid
flowchart LR
  subgraph G2[Even G2 + R1]
    D[576×288 display] --- I[temples / ring / mic]
  end
  subgraph WV[WebView · Vite + TypeScript + @evenrealities/even_hub_sdk]
    C[Controller: screens, gestures, voice] --> DSP[Display: serialized bridge,\ndiffing, foreground gating]
    C --> R[Raster engine → PNG frames]
    P[Phone companion: mirror, ledger, setup]
  end
  subgraph BE[OddsUp backend · Node + TypeScript + SQLite]
    API[HTTP API + SSE] --> S[Service: ranking, ask/bet resolution,\npaper ledger + guardrails]
    S --> ST[Market store]
    HUB[Live hub: ≤1/s, meaningful change,\nhighlights] --> ST
    STT[/v1/stt: mock · openai · deepgram/] --> BR[Brain: rules · llm/OpenRouter]
  end
  PM[(Polymarket Gamma · CLOB · Data API v2\nmarket WS · sports WS)]
  REP[(Recorded real WS replay\n+ Gamma/CLOB fixtures)]
  G2 <-- BLE --> WV
  WV -- fetch / SSE only --> API
  ST --> PM
  HUB --> PM
  HUB -. DEMO_MODE=replay .-> REP
```

- **The client talks only to the OddsUp backend.** Polymarket, STT and LLM calls all happen server-side, no API key ever ships in the WebView (checked on the built bundle), and there is no Google sign-in: the app gets an opaque device session, optionally linked to the Even account UID.
- **One app on screen at a time.** On `FOREGROUND_EXIT` all glasses draws, the mic and the live stream pause. On `FOREGROUND_ENTER` the current screen's data is re-fetched and drawn **once**. There are no background alerts on the glasses; while the app is away, opted-in alerts go to [Telegram](#telegram-companion) instead.
- **Paper only.** No order endpoints, signing or trading SDKs exist in the codebase. The Polymarket HTTP helper refuses `/order` paths and unknown hosts.

| Path | What |
|---|---|
| `src/shared/` | Domain types, deterministic ranking, rules brain, guardrails, firmware-measured title fitting, the 4-bit raster engine, font, icons and scenes |
| `src/client/glasses/` | Host bridge (SDK + browser fallback), Display, page builders, gesture mapping, voice recorder, controller |
| `src/client/phone/` | Phone companion (Even design tokens) and the glasses mirror |
| `src/server/` | HTTP API/SSE, SQLite, Polymarket adapters, live hub, replay, STT, brain, paper ledger, presence |
| `src/server/telegram/` | Telegram Bot API client and the OddsUp bot (pairing, away alerts, sharing, commands) |
| `fixtures/` | Real Polymarket data captured during the hackathon (see below) |
| `tests/`, `e2e/`, `scripts/check-rules.ts` | Verification |

## Run it

Requirements: Node **≥ 22.13** (built-in `node:sqlite`). No glasses needed.

```bash
npm install
```

**Deterministic demo** (real Polymarket fixtures and a replay of a real 10-minute live WebSocket session, Bucks vs Raptors Q4):

```bash
npm run demo
```

**Live Polymarket data:**

```bash
npm run dev
```

Both start the backend on `:8787` and the WebView on `:5173`. Then open the simulator:

```bash
npx evenhub-simulator http://localhost:5173
```

On real G2 glasses, scan the QR from the Even Realities app (developer mode):

```bash
npx evenhub qr --url http://<your-lan-ip>:5173
```

In a plain browser (`http://localhost:5173`) the glasses are emulated on the phone mirror: **↑/↓** swipe, **Enter** tap, **Esc** double tap, hold **Space** to talk.

### Configuration (`.env`, see `.env.example`)

| Variable | Default | |
|---|---|---|
| `DEMO_MODE` | `off` | `replay` serves fixtures with a virtual clock (`DEMO_SCENARIO=live\|nolive\|final`, `REPLAY_SPEED`, `DEMO_START_MIN`). `npm run demo`/`demo:final` keep sessions and the Telegram link in `DEMO_DB_PATH` (`data/oddsup-demo.sqlite`) across restarts; the paper ledger starts empty each time |
| `STT_PROVIDER` | `mock` | `mock` (deterministic), `openai` (`OPENAI_API_KEY`), `deepgram` (`DEEPGRAM_API_KEY`) |
| `BRAIN_MODE` | `rules` | `rules` (deterministic parser) or `llm` via OpenRouter (`OPENROUTER_API_KEY`, `OPENROUTER_MODEL`); always falls back to rules |
| `DB_PATH` | `data/oddsup.sqlite` | sessions, settings, tap history, paper ledger (never audio or transcripts) |
| `TELEGRAM_BOT_TOKEN` | *(empty)* | enables the [Telegram companion](#telegram-companion); `TELEGRAM_MODE` (auto: `polling`, or `webhook` with `TELEGRAM_WEBHOOK_SECRET`), `ALERT_COOLDOWN_SEC` (300) |
| `VITE_API_BASE` | *(same origin)* | build-time backend URL for the packaged app; also add it to `app.json` → `permissions.network.whitelist` |

### Package for Even Hub

```bash
VITE_API_BASE=https://your-backend.example npm run pack
```

This produces `oddsup.ehpk`. Set `app.json`'s network whitelist to your backend URL first.

### Your Polymarket account

Enter your Polymarket username or `0x…` proxy wallet in the phone companion. It is read-only, with no keys and no sign-in, and is only used so positions you hold open first. The backend resolves usernames through Gamma `public-search` with an exact match. **Note:** during development, `bubblydingo8336` did not resolve through Polymarket's public profile search, and `polymarket.com/@bubblydingo8336` returned "Page not found", so paste the `0x…` wallet shown on your Polymarket profile instead. The demo uses an anonymized persona in the exact Data API v2 response shape.

## Voice (F5)

- While **Listening…** is shown, the glasses mic streams raw **16 kHz mono s16le PCM** (`audioControl(true)`). Capture stops on release or tap, after ~1.3 s of trailing silence, or at **10 s**.
- The client wraps the PCM as **WAV** and sends it to `POST /v1/stt`. The backend validates it (16 kHz / mono / 16-bit, ≤ 10 s) and transcribes it with `STT_PROVIDER`. The brain (`BRAIN_MODE=rules` by default, `llm` optional) parses one of `ask · bet · live · portfolio · next · back`.
- **Bets resolve server-side** (team aliases, yes/no, the card on screen) into a **quote**, and the glasses show the prefilled PAPER confirm. Placing the bet still needs one tap.
- **Privacy:** audio lives only in memory for one request and is never written to disk. Transcripts are never logged or stored; logs carry only the intent type and latency, and a test enforces this.
- **Verified with real OpenAI transcription** (`STT_PROVIDER=openai`, `gpt-4o-mini-transcribe`): five spoken test phrases (*bet ten on the Bucks*, *put twenty five dollars on the Raptors*, *what are the odds on bitcoin*, *show my portfolio*, *what's live*) all produced the correct intent and glasses action, at 0.5–1.6 s per command. Re-run it with `npx tsx scripts/stt-smoke.ts <backend-url> file.wav …`. Commands are in English (`language=en`).
- **Simulator voice-test trigger** (the simulator has no mic): in demo mode, arm a phrase with `POST /v1/demo/voice-test {"utterance": "..."}`, tap a phrase chip on the phone, or open the WebView with `?voice=bet%20ten%20on%20the%20Bucks`. Then hold and release. The same WAV → STT → brain → action pipeline runs.

## Telegram companion

![Telegram cards rendered by the bot: an away alert for an Arsenal fan, a shared PSG paper bet, a /odds reply](docs/screenshots/telegram/gallery-telegram.png)

The glasses only draw while OddsUp is on screen. Telegram covers what happens around that:

| | |
|---|---|
| **Pair in one tap** | Phone companion → **Connect Telegram** opens `t.me/<bot>?start=<code>` (6-character code, 10-minute TTL, single use). No sign-in, and no copy-pasting chat ids. |
| **Alerts while the glasses are away** | Only when the app is off the glasses (no open live stream, or `FOREGROUND_EXIT`), and only for markets you hold (wallet position or open paper bet). You get goals, big swings (≥ 8 pts) and final results as an image card that features **your** side, plus your paper position. One alert per game per `ALERT_COOLDOWN_SEC`; **🔕 Mute this game** silences it for 2 h. |
| **Share to the watch party** | On the paper receipt, swipe ▼ (or say *"share it"*) to post a PAPER bet card to the group set with `/watchparty`, or to your DM. |
| **Commands** | `/odds <team or topic>`, `/live`, `/portfolio`, `/alerts on\|off`, `/watchparty` (in a group), `/unlink`, `/help`. They work for friends without glasses too. |

**Set it up (5 minutes):**
1. In Telegram, message **@BotFather** → `/newbot` → pick a name and a username ending in `bot`. Copy the token it gives you.
2. Put it in your backend `.env` (never in chat, the WebView or git): `TELEGRAM_BOT_TOKEN=…`. Restart `npm run demo:final` or `npm run dev`. The backend long-polls Telegram, so no public URL is needed.
3. In the phone companion, tap **Connect Telegram**, then **Start** in Telegram.
4. Optional: add the bot to your watch-party group and send `/watchparty` there.

For a deployed backend, set `TELEGRAM_WEBHOOK_SECRET` and register `https://<backend>/v1/telegram/webhook/<secret>` with the Bot API `setWebhook`.

**Privacy:** the token and every Bot API call stay on the backend (checked on the built bundle). The database stores only chat ids, usernames and preferences, never message contents. Errors never include the token, and logs carry only command names. `npm run e2e:final` checks it end to end against a fake Bot API ([captured messages](docs/screenshots/telegram/messages.md)): the wearer bets and shares from the glasses, and a friend without glasses gets the goal alert for their own Arsenal bet.

## Guardrails (paper)

| | |
|---|---|
| Explicit confirm | Only `confirmation: "tap"`, sent by the confirm-screen tap handler, places a bet. Voice never auto-places. |
| Daily cap | $100 paper per UTC day (users can only lower it) |
| Max per bet | $50 (min $1) |
| Cool-down | 20 s between bets (users can only raise it) |
| Quote TTL | 30 s; single-use |
| Price re-check | If odds moved > 5 pts since the quote, it re-quotes and asks for one more tap |
| PAPER label | Shown on every bet screen (confirm, receipt, blocked, portfolio) |

## Verification

```bash
npm run check
npm run e2e
```

`npm run check` runs lint, typecheck, 103 unit/integration tests and the 20 rule checks. `npm run e2e` runs 15 flows in `evenhub-simulator` and saves screenshots to `docs/screenshots/`.

| Suite | Result | Covers |
|---|---|---|
| ESLint + `tsc --noEmit` (strict) | ✅ clean | whole repo |
| Vitest | ✅ 103/103 | rules brain, ranking tiers and determinism, guardrails, titles that fit the firmware font, every page within G2 limits (≤12 containers, one capture container, no scrollbars, text widths), PNG encoding, live-hub throttle, meaningful change and determinism over the real replay, Display foreground gating and latest-wins, gesture mapping (protobuf zero values), voice WAV, VAD and 10 s cap, full HTTP API incl. no transcript in logs, Telegram pairing/alerts/cooldown/mute/share/commands against a fake Bot API, soccer 1X2 cards |
| `npm run check:rules` | ✅ 20/20 | no order endpoints or signing; Telegram token and Bot API server-side only, no message contents stored, no token in errors; client talks only to the backend; no keys in `dist/`; no Google sign-in; no audio on disk or transcript logs; foreground pause/refresh; explicit-tap confirm; PAPER on bet screens; no financial-advice wording; ≤1/s live updates; valid `app.json`; contextual menu |
| `npm run e2e:final` | ✅ 3/3 | UCL final: Arsenal goal → friend alerted on Telegram → voice bet on PSG → shared to the watch party → equalizer → shootout → PSG win |
| `npm run e2e` (evenhub-simulator 0.9.5 automation API) | ✅ 15/15 | launch, navigation (cards, menu, firmware menu, live, signals, topics, portfolio), live replay update + highlight, tap-to-bet with amount change, cool-down block, **voice-to-bet**, voice ask, voice portfolio, exit dialog, **no-live launch** |

The E2E harness (`e2e/sim.ts`) starts the backend in replay mode, Vite, Xvfb (if needed) and the simulator with `--automation-port`. It drives input via `/api/input` and asserts on structured `[oddsup]` console lines.

**Simulator quirk found:** after a firmware contextual-menu selection, the simulator emits `FOREGROUND_EXIT` while the app stays visible and keeps receiving input. Because input only reaches a foreground app, OddsUp treats an input received while paused as `FOREGROUND_ENTER`: one refresh, then the gesture is handled.

## Real Polymarket data & fixtures

Fixtures were captured on 2026-11-24 from the public APIs (`npm run fixtures:capture`, `npm run fixtures:record`):

- `fixtures/gamma/live-events.json`: live games from `GET /events/keyset?live=true` (NBA, NFL, NHL), trimmed to the fields OddsUp reads.
- `fixtures/gamma/top-events.json`: the top 50 events by 24h volume (signal candidates).
- `fixtures/clob/price-history.json`: `GET /prices-history` for 120 outcome tokens, ending exactly where the replay starts.
- `fixtures/replay/live-replay.json`: a **10-minute recording of the real market and sports WebSockets** (6,333 events), compacted to top-of-book mids and score changes. Bucks vs Raptors goes 52% → 38% (tied 98–98) → 86% (109–102).
- `fixtures/data-api/positions-demo.json`: demo persona in the exact Data API v2 `/v2/positions` shape. The markets and tokens are real; the wallet and sizes are synthetic.

Note: the live Sports WebSocket payload is keyed by `gameId` with `homeTeam`/`awayTeam`/`leagueAbbreviation`, not the `slug` shown in the AsyncAPI docs. OddsUp maps it via Gamma's `event.gameId`.

## Built during the hackathon / what existed before Nov 23

Everything in this repository was written during the build week (Nov 23–29, 2026). Pre-existing open-source dependencies: `@evenrealities/even_hub_sdk`, `@evenrealities/pretext` (firmware font metrics), `@evenrealities/evenhub-simulator`, `@evenrealities/evenhub-cli`, `ws`, `https-proxy-agent`, `undici`, Vite, TypeScript, Vitest, ESLint and tsx. The raster engine, font, icons, PNG encoder, ranking, brain, guardrails and live hub are original code.

## Demo video script (≤ 3 min)

1. **0:00** `npm run demo` and the simulator: OddsUp opens straight on **Bucks vs Raptors** ("in your Polymarket wallet"). The phone mirror shows the same.
2. **0:20** Swipe ▼ through live games, then ▲ back. ▲ on the first card opens the Menu.
3. **0:45** Live: the replay plays the real Q4 swing. Watch the curve breathe and the fact flip to *Tied 98–98*, then *Odds swing ▲9*.
4. **1:15** Tap → PAPER confirm ($10 on Bucks, price, payout if right) → swipe to $25 → tap → ✓ *Paper bet placed*. Tap again → **cool-down** guardrail.
5. **1:45** Hold: *"put twenty five dollars on the Raptors"* → prefilled confirm → one tap. Then *"what are the odds on bitcoin"* gives an answer card.
6. **2:20** Phone: paper P/L, ledger, read-only wallet, topics, guardrails.
7. **2:40** `DEMO_SCENARIO=nolive`: nothing live → the top signal card.

## Feature requests for the APIs we used

1. **Polymarket Sports WS:** include the Gamma `event.slug`/`id` (or token IDs) in each message. Today it's `gameId` plus team abbreviations, and the docs describe a `slug` field that isn't sent.
2. **Polymarket profiles:** an exact `username → proxyWallet` lookup. `public-search` is fuzzy, and some handles don't resolve.
3. **Polymarket CLOB:** server-side downsampling for `/prices-history` (e.g. `points=48`), for small-screen sparklines.
4. **Even Hub SDK:** text alignment (centre/right) and a second font size for text containers. We pad with measured spaces today.
5. **evenhub-simulator automation:** endpoints to emit `FOREGROUND_ENTER/EXIT` and to inject PCM audio, so voice and lifecycle flows can be tested without a mic.

## License

MIT
