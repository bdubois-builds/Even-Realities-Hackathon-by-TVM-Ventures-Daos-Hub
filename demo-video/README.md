# Demo video

How the demo video is made, so that anyone can check what is on screen.

**Nothing on the glasses display is drawn for the video.** Every glasses frame is a capture from `evenhub-simulator`, shown at the speed it was recorded. The edit only chooses which moments to show.

## What is recorded, and how

| On screen | Where it comes from | Script |
| --- | --- | --- |
| Glasses display | The story played in the simulator at replay speed 1: voice bet at 5', Arsenal goal, a friend's bet from Telegram, skip to 62', second bet, equalizer, cash-out, share. Every distinct frame is saved with its timestamp. | `record-story.mts` → `take/` |
| Telegram messages | What the bot sent during the takes, text and card images, to a local test Telegram server (`e2e/fake-telegram.ts`). The panel around them is drawn by the video; it is not a phone screenshot. | `record-story.mts`, `record-alert.mts` → `take/telegram*`, `alert/` |
| Goal alert while away | A second run with no glasses client connected, so the alert is really routed to Telegram. | `record-alert.mts` → `alert/` |
| Simulator window | Screen recording of the simulator: the phone companion and the G2 display side by side. | `record-simulator-window.mts` → `assets/simwin.mp4` |
| Tests and rule checks | The output of `npm test` and `npm run check:rules`. | `assets/tests.txt`, `assets/rules.txt` |
| Odds chart at the end | Polymarket's 1-minute price history of the match. | `fixtures/final/price-history.json` |

Two things the edit does that a viewer should know:

- **Time is cut.** The story covers 62 minutes of the match in about 90 seconds. Inside a shot nothing is sped up; between shots the replay is skipped forward (`POST /v1/demo/skip`, which keeps the paper ledger).
- **The "door" moment combines two runs.** In `take/` the glasses app stays open, because the display is being captured. The Telegram alert shown at that moment comes from `alert/`, where no glasses client is connected. The card shown on return is the capture from `take/` at the same replay minute, with the same two bets.

## Build

```bash
python3 demo-video/build.py voice
```

```bash
python3 demo-video/build.py render demo-video/out/oddsup.mp4
```

`voice` writes a provisional narration with `pico2wave`, one WAV per sentence in `demo-video/vo/`. To use a recorded voice, replace those files (same names, any sample rate); the timeline follows their lengths. The sentences are in `cues.py`.

`build.py plan` prints the timeline, `build.py stills <dir> <seconds...>` renders single frames for review. `ODDSUP_CRF` sets the x264 quality (19 by default; a higher number gives a smaller file, useful with footage).

Needs: Python 3 with Pillow and numpy, ffmpeg, the Inter and Noto Color Emoji fonts, `libttspico-utils` for the provisional voice. The recordings need Xvfb (`Xvfb :99 -screen 0 1600x1000x24`).

## With first-person footage

```bash
python3 demo-video/build.py --footage demo-video/footage.json render demo-video/out/oddsup.mp4
```

The clips play behind the glasses display, which is then added on top as light, the way a see-through display adds to what you see. The label on screen says it is a simulator capture laid over the footage. The sound of the clips is never used.

```json
{ "clips": [
  { "at": "title",   "file": "footage/kickoff.mov", "in": 0 },
  { "at": "arsenal", "file": "footage/arsenal-goal.mov", "in": 3.5 },
  { "at": "door",    "file": "footage/door.mov" },
  { "at": "back",    "file": "footage/psg-goal.mov", "in": 12 }
] }
```

`at` is one of `title`, `kickoff`, `arsenal`, `later`, `door`, `goal`, `back`. A clip runs until the next one starts and holds its last frame if it is too short. Optional keys per clip: `offset` (seconds after the anchor), `speed`, `dim` (brightness, 0.8 by default) and `loop`. `demo-video/footage/` and `footage.json` are git-ignored: personal footage does not belong in this repository.
