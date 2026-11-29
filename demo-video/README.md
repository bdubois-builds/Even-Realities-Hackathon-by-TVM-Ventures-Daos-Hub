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
- **The Telegram alert at the door comes from a second run.** In the story the glasses stay on. The display shown on the way to the door and at it is `take/` as recorded: the price moving at the 64th minute, the goal, the new price, the bet in profit. The Telegram message shown beside it afterwards is what the bot sends when no glasses are connected; it comes from `alert/`, the same story replayed without a glasses client. The app never sends both: the narration introduces it with "if I close the app".

## Build

```bash
python3 demo-video/build.py voice
```

```bash
python3 demo-video/build.py render demo-video/out/oddsup.mp4
```

`voice` writes a provisional narration with `pico2wave`, one WAV per sentence in `demo-video/vo/`. The timeline follows the lengths of those files. The sentences are in `cues.py`. What happens on screen during a sentence is tied to its words (`at('02c', 'the odds')` in `build.py`), so a rewritten sentence has to keep those words or the lookup has to be updated.

### Another voice

```bash
python3 demo-video/voice_split.py takes.json voice-cues
```

```bash
ODDSUP_VO=demo-video/vo-mine python3 demo-video/build.py voice-import voice-cues
```

```bash
ODDSUP_VO=demo-video/vo-mine python3 demo-video/build.py render demo-video/out/oddsup.mp4
```

A voice sounds more natural read a paragraph at a time. `voice_split.py` takes paragraph recordings (`takes.json` lists each file and the cues it contains), finds where every word is spoken by forced alignment (`pip install pocketsphinx`), cuts at the quietest point between two sentences and writes `words.json`. `voice-import` then trims and levels the files into the folder named by `ODDSUP_VO`; with `words.json` there, on-screen events are timed from the measured words instead of an estimate. One file per cue, named `<cue id>.wav`, can also be given to `voice-import` directly.

**The voice in the submitted cut is synthetic.** It is text-to-speech (the ElevenLabs engine, through Higgsfield), generated a paragraph at a time and cut with `voice_split.py`. The audio files are not in the repository.

`build.py plan` prints the timeline, `build.py stills <dir> <seconds...>` renders single frames for review. `ODDSUP_CRF` sets the x264 quality (19 by default; a higher number gives a smaller file, useful with footage).

Needs: Python 3 with Pillow and numpy, ffmpeg, the Inter and Noto Color Emoji fonts, `libttspico-utils` for the provisional voice, `pocketsphinx` for `voice_split.py`. The recordings need Xvfb (`Xvfb :99 -screen 0 1600x1000x24`).

## With first-person footage

```bash
python3 demo-video/build.py --footage demo-video/footage.json render demo-video/out/oddsup.mp4
```

The clips play behind the glasses display, which is then added on top as light, the way a see-through display adds to what you see. The label on screen says it is a simulator capture laid over the footage. The sound of the clips is never used.

`footage.example.json` is the mapping used for the submitted cut: seventeen segments from five clips. Each entry starts a clip at a timeline anchor:

```json
{ "lens": [76, 168, 800],
  "clips": [
  { "at": "title",   "offset": 0,     "file": "footage/sdr60/6645.mp4", "in": 0, "out": 7.4, "dim": 0.62 },
  { "at": "open",    "offset": -2.05, "file": "footage/sdr60/6645.mp4", "in": 7.4, "speed": 1 },
  { "at": "door",    "offset": 0,     "file": "footage/sdr60/6647.mp4", "in": 1.3, "hide_scoreboard": true }
] }
```

- `at` is an anchor: `title`, `kickoff`, `open` (the tap that opens the app), `arsenal`, `later`, `door`, `goal`, `back`, or a gesture hint (`speak`, `confirm`, `share`, `done`, `my-bet`, `bet-more`, `confirm2`, `cash-out`, `confirm3`, `share2`). Anchors follow the narration, so the mapping survives a re-recorded voice.
- `offset` is in seconds after the anchor, `in` is where the clip starts, `speed` 0.5 plays it at half speed, `dim` darkens it (0.8 by default), `loop` repeats it.
- `out` stretches the clip instead of giving a speed: `in`..`out` lasts exactly until the next clip starts, whatever the length of the narration in between. Speeds other than 1 and 0.5 blend neighbouring frames.
- `hide_scoreboard` blurs the broadcast's clock and score on a screen filmed in the shot.
- A clip runs until the next one starts and holds its last frame if it is too short.
- `lens` is the position and width of the display over the footage.

Phone footage in HDR has to be converted first, or the colours come out washed. This makes a 1080p copy at the original frame rate, which keeps half-speed playback smooth:

```bash
ffmpeg -i IMG_0001.MOV -an -vf "scale=1920:1080,zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p" -c:v libx264 -crf 16 -g 30 footage/sdr60/0001.mp4
```

What the footage cut does that a viewer should know:

- **The footage is the author watching a replay of the final on a monitor.** It was filmed in one evening, at the 5th minute (Arsenal's goal) and from the 61st to the 76th (PSG's penalty). No glasses were worn: the display is the simulator capture.
- **Calm stretches, the walk to the door and its unlocking are slowed, to about half speed,** so the pictures last as long as the narration. The taps on the temple and both goals play at normal speed.
- **Three shots are out of order, and their scoreboard is blurred.** A hand-to-temple shot filmed at the 76th minute is used in the first-bet section (5th minute in the story); another filmed at the 72nd is used for the cash-out (66th); the door shot was filmed at the 72nd and stands for the 65th. In those shots the broadcast's clock and score are blurred on the monitor (`"hide_scoreboard": true`), so the picture does not show a minute or a score that contradicts the display. Everywhere else the monitor is left as filmed.
- **The 62nd-minute shot stops before the foul.** The clip filmed from the 61st minute goes on to show the foul and the referee giving the penalty; the cut ends it before that, because in the story the second bet is placed while nothing has happened yet.
- **The return from the door shows the penalty itself.** In the story the wearer has already seen the goal on the glasses while away; the picture is what the monitor showed at that minute of the replay. (The footage cut delivered before the glasses stayed on at the door, `oddsup-v4.mp4`, has the earlier narration, where the app is closed at the doorbell.)

`demo-video/footage/` and `footage.json` are git-ignored: personal footage does not belong in this repository.

## The animated cut

The same story with no filmed footage at all: the wearer's view is a 3D room built and rendered by program, and the match on its monitor is drawn by program too.

```bash
pip install bpy opencv-python-headless
```

```bash
python3 demo-video/virtual/scene.py all demo-video/.cache/virtual
```

```bash
ODDSUP_VO=demo-video/vo-mine python3 demo-video/virtual/world.py render demo-video/footage/virtual/bg.mp4
```

```bash
ODDSUP_VO=demo-video/vo-mine python3 demo-video/build.py --footage demo-video/footage-virtual.json render demo-video/out/oddsup-virtual.mp4
```

`scene.py all` is `pano`, `walk`, `door` and `hand` one after the other; each can be run alone, and frames already rendered are kept. `scene.py preview out.png desk` (or `left`, `up`, `turn`, `hall`, `door`) renders one quick view of the set. `world.py render` takes `T0` and `T1` (seconds) to render a part, so that several parts can run at once and be joined with ffmpeg.

| File | What it does |
| --- | --- |
| `virtual/scene.py` | The set, in Blender (Cycles): a desk with a monitor, a window on a city at dusk, a hallway, a front door, a landing, a courier who holds out a parcel, the wearer's two hands. Built from boxes, cylinders, spheres and a few pictures drawn by the script; nothing is imported. |
| `virtual/match.py` | The match on the monitor: a pitch seen from a gantry, two teams of jointed figures that run, a keeper who dives, a net that moves, stands, a scoreboard, a slowed replay. |
| `virtual/view.py` | Turns the head: the seated view is rendered once in every direction, as two light passes (the room's lamps, the monitor alone) and a pass of distances, and re-projected for each frame. Light adds up, so the monitor's picture and its glow on the walls are put in afterwards. Then the look of a camera: focus, light spilling from the lamps, darker corners, grain. |
| `virtual/world.py` | Assembles the background frame by frame from the narration's anchors: where the head looks, when the hand goes up to the temple, when the phone on the desk lights up, the walk to the door, the courier. |

About two and a half hours on four CPU cores: 45 minutes for the panorama, 50 for the walk, 25 for the door and the courier, 6 for the hands, 20 to assemble, 3 for the edit. Everything rendered is kept in `demo-video/.cache/virtual/` (git-ignored), so a change to the narration or to `world.py` only costs the last two steps.

What a viewer should know about this cut:

- **Only the glasses display is a recording.** It is the same simulator capture as in the other cuts. The room, the hands, the courier and the match are computer-generated, and the label on screen says so.
- **The match is scripted, not simulated from data.** It scores when the story does: Arsenal at 5:40, Paris from the penalty spot in the 65th minute. It shows no broadcast picture, club badge or sponsor.
- **The penalty is shown as a replay** when the wearer comes back from the door, with a REPLAY tag on the monitor: by then the glasses have already shown the goal.
- **The phone on the desk is part of the set.** Its screen lights up with a blank notification when the bot posts to Telegram in the story. The bot's actual messages are the ones shown in the Telegram panel, as in the other cuts.
