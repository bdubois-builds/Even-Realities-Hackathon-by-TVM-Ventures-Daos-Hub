#!/usr/bin/env python3
"""OddsUp demo video, cut from material recorded for real:
  - glasses display frames captured in evenhub-simulator (take/frames + timeline.json),
  - the Telegram messages the bot sent during the takes (photos + captions),
  - a screen recording of the simulator window, the test and rule-check output,
  - the real Polymarket 1-minute odds of the match (outro chart).
Nothing on the glasses display is drawn here: every frame is a simulator capture, shown at its real speed.
Usage:
  build.py voice                      synthesize the provisional narration (pico2wave) into vo/
  build.py voice-import <dir>         use recorded or generated narration: one audio file per cue id in <dir>
  build.py plan                       print the timeline
  build.py stills <dir> t1 t2 ...     PNG stills at the given seconds (review)
  build.py render <out.mp4>           full video with sound
Options:
  --footage <file.json>               first-person clips played behind the glasses display (see README.md)
Narration: one WAV per cue id in vo/ (or $ODDSUP_VO). Record your own voice over the same file names to replace it.
"""
import json, math, os, subprocess, sys, wave
import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from cues import CUES  # noqa: E402

TAKE = os.path.join(HERE, 'take')
ALERT = os.path.join(HERE, 'alert')
REPO = os.path.dirname(HERE)
ASSETS = os.path.join(HERE, 'assets')
CACHE = os.path.join(HERE, '.cache')
VO = os.environ.get('ODDSUP_VO') or os.path.join(HERE, 'vo')   # one WAV per cue id (see cues.py)

W, H, FPS = 1920, 1080, 30
BG = (7, 10, 8)
GREEN = (0, 255, 70)
GREEN_DIM = (0, 150, 45)
YEL = (255, 242, 122)
INK = (234, 241, 236)
DIM = (128, 142, 132)
FAINT = (58, 70, 62)
TG_BG = (23, 33, 43)
TG_BUBBLE = (33, 46, 60)
TG_BTN = (43, 58, 75)
TG_BLUE = (106, 179, 243)
RED = (255, 105, 97)

FD = '/usr/share/fonts/opentype/inter/'
_fonts = {}


def font(weight, size):
    k = (weight, size)
    if k not in _fonts:
        path = {'mono': '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', 'monob': '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf',
                'sym': '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'}.get(weight) or f'{FD}{weight}.otf'
        _fonts[k] = ImageFont.truetype(path, size)
    return _fonts[k]


EMOJI = ImageFont.truetype('/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf', 109)
_emoji = {}


def is_emoji(ch):
    o = ord(ch)
    return o >= 0x1F000 or o in (0x26BD, 0x2705, 0x2B50)


def emoji_tile(ch, size):
    k = (ch, size)
    if k not in _emoji:
        tile = Image.new('RGBA', (136, 128), (0, 0, 0, 0))
        ImageDraw.Draw(tile).text((0, 0), ch, font=EMOJI, embedded_color=True)
        box = tile.getbbox() or (0, 0, 136, 128)
        tile = tile.crop(box)
        s = size / max(tile.size)
        _emoji[k] = tile.resize((max(1, round(tile.width * s)), max(1, round(tile.height * s))), Image.LANCZOS)
    return _emoji[k]


def text_w(s, f):
    w = 0.0
    run = ''
    for ch in s:
        if ch == '️':
            continue
        if is_emoji(ch):
            w += f.getlength(run) + f.size * 1.18
            run = ''
        else:
            run += ch
    return w + f.getlength(run)


def draw_text(img, xy, s, f, fill, anchor='l'):
    """Single line with colour emoji. anchor: l / m / r (horizontal)."""
    x, y = xy
    tw = text_w(s, f)
    if anchor == 'm':
        x -= tw / 2
    elif anchor == 'r':
        x -= tw
    d = ImageDraw.Draw(img)
    run = ''

    def flush():
        nonlocal x, run
        if run:
            d.text((x, y), run, font=f, fill=fill)
            x += f.getlength(run)
            run = ''

    for ch in s:
        if ch == '️':
            continue
        if is_emoji(ch):
            flush()
            t = emoji_tile(ch, round(f.size * 1.02))
            img.paste(t, (round(x + f.size * 0.05), round(y + f.size * 0.16)), t)
            x += f.size * 1.18
        else:
            run += ch
    flush()
    return tw


def wrap(s, f, maxw):
    lines = []
    for para in s.split('\n'):
        cur = ''
        for word in para.split(' '):
            trial = (cur + ' ' + word).strip()
            if text_w(trial, f) <= maxw or not cur:
                cur = trial
            else:
                lines.append(cur)
                cur = word
        lines.append(cur)
    return lines


def ease(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def lerp(a, b, k):
    return a + (b - a) * k


def mix(c1, c2, k):
    return tuple(round(lerp(a, b, k)) for a, b in zip(c1, c2))


def on_black(path):
    im = Image.open(path).convert('RGBA')
    bg = Image.new('RGBA', im.size, (0, 0, 0, 255))
    bg.alpha_composite(im)
    return bg.convert('RGB')


# ---------------------------------------------------------------- recorded material
TL = json.load(open(TAKE + '/timeline.json'))
FT = [f['t'] / 1000 for f in TL['frames']]
_hud = {}


def hud_frame(i, w):
    k = (i, w)
    if k not in _hud:
        im = on_black(f"{TAKE}/frames/{TL['frames'][i]['f']}")
        _hud[k] = im if w == im.width else im.resize((w, w // 2), Image.LANCZOS)
        if len(_hud) > 400:
            for kk in list(_hud)[:100]:
                del _hud[kk]
    return _hud[k]


def durations():
    d = {}
    for cid, say_, _ in CUES:
        try:
            with wave.open(f'{VO}/{cid}.wav') as w:
                d[cid] = w.getnframes() / w.getframerate()
        except FileNotFoundError:
            d[cid] = 0.4 + len(say_) / 15.5   # estimate until the narration exists
    return d


DUR = durations()
SUB = {cid: sub for cid, _, sub in CUES}
SAY = {cid: say_ for cid, say_, _ in CUES}
try:
    WORDS = json.load(open(os.path.join(VO, 'words.json')))    # cue id -> [[word, start, end], ...] in seconds from the file start
except FileNotFoundError:
    WORDS = {}

# ---------------------------------------------------------------- timeline
audio = []      # (t, cue id)
subs = []       # (t0, t1, text)
mark = {}       # cue id -> (t0, t1)
hud_ev = []     # (t, frame index)   -1 = display off
hints = []      # (t0, t1, kind, label)
panel_ev = []   # (t, name | None)
layout_ev = []  # (t, 'center' | 'side')
chapter_ev = [] # (t, minute, label)
scene_ev = []   # (t, name)
high_ev = []    # (t0, t1, key)  highlights / callouts
anchor = {}     # name -> t, where a first-person clip can start (see Footage)
cur = 0.0


def say(cid, gap=0.32):
    global cur
    t0 = cur
    audio.append((t0, cid))
    subs.append((t0, t0 + DUR[cid], SUB[cid]))
    mark[cid] = (t0, t0 + DUR[cid])
    cur = t0 + DUR[cid] + gap
    return t0


def _plain(text):
    return ''.join(ch if ch.isalnum() or ch in "' " else ' ' for ch in text.lower()).split()


def at(cid, word, shift=0.0):
    """When a word of a cue is spoken. Uses the measured word times of the narration when the voice folder has a
    words.json (see voice-import); otherwise estimates from the word's place in the sentence."""
    t0, t1 = mark[cid]
    want = _plain(word)
    have = WORDS.get(cid) or []
    names = [w[0] for w in have]
    for i in range(len(names) - len(want) + 1):
        if names[i:i + len(want)] == want:
            return t0 + have[i][1] + shift
    text = SAY[cid].lower()
    i = text.find(word.lower())
    assert i >= 0, (cid, word)
    return t0 + (t1 - t0) * i / len(text) + shift


def show(t, i):
    hud_ev.append((t, i))


def play(t, a, b):
    """Play recorded frames a..b from time t with their real spacing. Returns when b appears."""
    for i in range(a, b + 1):
        hud_ev.append((t + FT[i] - FT[a], i))
    return t + FT[b] - FT[a]


def hint(t, kind, label, dur=1.25):
    hints.append((t, t + dur, kind, label))
    key, n = label.replace(' ', '-'), 1          # each gesture is also a footage anchor: speak, confirm, confirm2, share…
    while (key if n == 1 else f'{key}{n}') in anchor:
        n += 1
    anchor[key if n == 1 else f'{key}{n}'] = t


def high(t0, t1, key):
    high_ev.append((t0, t1, key))


def build_timeline():
    global cur
    # ---- 1. the problem
    scene_ev.append((0, 'title'))
    anchor['title'] = 0.0
    cur = 0.8
    say('01a'); say('01b', 0.4); say('01c', 0.35); say('01d', 0.9)

    # ---- 2. kick-off: read, then bet by voice
    t = cur - 0.35
    scene_ev.append((t, 'hud'))
    anchor['kickoff'] = t
    layout_ev.append((t, 'center'))
    chapter_ev.append((t, "5′", 'First bet'))
    show(t, -1)                                   # the display is dark until the tap
    t = say('02a')
    card = at('02a', 'I just tap', 0.5)
    anchor['open'] = card - (FT[1] - FT[0])       # the tap; the app takes as long to open as it did in the recording
    show(anchor['open'], 0)
    play(card, 1, 5)
    say('02b')
    t = say('02c', 0.3)
    high(at('02c', 'the odds'), mark['02c'][1] + 0.2, 'odds')
    high(at('02c', 'the score'), mark['02c'][1] + 0.2, 'score')
    high(at('02c', 'the trend'), mark['02c'][1] + 0.2, 'trend')
    say('02d', 0.6)

    t = say('03a', 1.05)
    hint(t - 0.25, 'hold', 'speak', 1.9)
    play(t - 0.05, 6, 11)
    say('04a')
    t = say('04b', 1.15)
    te = mark['04b'][1]
    hint(te - 0.1, 'tap', 'confirm')
    play(te + 0.25, 12, 14)
    t = say('04c', 0.45)
    high(at('04c', 'paper trading'), mark['04c'][1] + 0.3, 'paper')
    high(at('04c', 'a daily cap'), mark['04c'][1] + 0.3, 'cap')
    high(at('04c', 'a cool-down'), mark['04c'][1] + 0.3, 'cool')

    t = say('05a', 2.6)
    hint(t + 0.15, 'swipe', 'share')
    play(t + 0.55, 15, 16)
    layout_ev.append((t + 0.9, 'side'))
    panel_ev.append((t + 1.15, 'tg-bet'))
    te = mark['05a'][1]
    hint(te + 1.2, 'tap', 'done')
    play(te + 1.55, 17, 20)

    # ---- 3. Arsenal score
    t = cur - 0.25
    chapter_ev.append((t, "6′", 'Arsenal score'))
    anchor['arsenal'] = t
    panel_ev.append((t - 0.1, None))
    layout_ev.append((t, 'center'))
    show(t, 22)
    t = say('06a')
    play(at('06a', 'Arsenal', -0.1), 23, 26)
    say('06b', 0.5)
    t = say('07a', 0.5)
    layout_ev.append((t - 0.3, 'side'))
    panel_ev.append((t + 0.1, 'tg-friend'))
    show(at('07a', 'backs Arsenal'), 27)
    high(at('07a', 'backs Arsenal'), mark['07a'][1] + 0.4, 'friend')
    t = say('08a', 0.9)
    panel_ev.append((t - 0.25, None))
    layout_ev.append((t - 0.2, 'center'))
    show(t - 0.2, 28)
    play(t + 0.35, 29, 31)
    show(at('08a', 'my bet is down', 0.4), 33)
    high(at('08a', 'my bet is down'), mark['08a'][1] + 0.5, 'pnl')

    # ---- 4. 62': bet more
    t = cur - 0.55
    chapter_ev.append((t, "62′", 'Still believe'))
    anchor['later'] = t
    high(t, t + 1.5, 'skip')
    show(t + 0.25, 39)
    show(t + 1.2, 40)
    cur = t + 0.75
    say('09a')
    t = say('09b', 0.75)
    hint(t - 0.15, 'tap', 'my bet')
    play(t + 0.2, 41, 42)
    t = say('09c', 2.3)
    hint(t - 0.1, 'swipe', 'bet more')
    play(t + 0.3, 43, 44)
    te = mark['09c'][1]
    hint(te - 0.25, 'tap', 'confirm')
    play(te + 0.1, 45, 47)

    # ---- 5. the door: the display comes along, and shows the equaliser as it was recorded
    t = cur - 0.3
    chapter_ev.append((t, "65′", 'At the door'))
    anchor['door'] = t
    play(t - 0.1, 48, 49)
    t = say('10a')
    anchor['up'] = at('10a', 'I get up')          # out of the chair
    t = say('10b', 0.45)
    play(at('10b', 'I can still'), 50, 51)        # 64': the price still moves on the way
    t = say('11a')
    anchor['goal'] = t
    play(t - 0.1, 52, 61)                         # GOAL PSG 1-1, then the new price and the bet in profit
    t = say('11b', 0.6)
    t = say('11c', 0.9)                           # what the bot sends instead when no glasses are connected (the second run)
    layout_ev.append((t - 0.2, 'side'))
    panel_ev.append((t - 0.1, 'tg-alert'))
    high(at('11c', 'the same alert'), mark['11c'][1] + 0.8, 'alert-bets')

    # ---- 6. back: cash out, share
    t = cur - 0.4
    chapter_ev.append((t, "66′", 'Cash out'))
    anchor['back'] = t
    panel_ev.append((t - 0.15, None))
    layout_ev.append((t, 'center'))
    t = say('12a')
    play(at('12a', 'nothing'), 62, 64)
    t = say('12b', 0.45)
    high(t + 0.6, mark['12b'][1] + 0.2, 'up')
    t = say('12c', 0.7)
    hint(t - 0.1, 'tap', 'cash out')
    play(t + 0.25, 65, 66)
    t = say('12d', 0.5)
    hint(t - 0.1, 'tap', 'confirm')
    play(t + 0.25, 67, 68)
    t = say('12e', 3.0)
    hint(t - 0.1, 'swipe', 'share')
    play(t + 0.3, 69, 70)
    layout_ev.append((t + 0.55, 'side'))
    panel_ev.append((t + 0.8, 'tg-cashout'))

    # ---- 7. proof
    t = cur - 0.4
    scene_ev.append((t, 'proof-sim'))
    anchor['proof'] = t
    panel_ev.append((t, None))
    say('13a', 0.5)
    scene_ev.append((cur - 0.25, 'proof-voice'))
    say('13b', 0.5)
    scene_ev.append((cur - 0.25, 'proof-tests'))
    say('13c', 0.45)
    scene_ev.append((cur - 0.2, 'proof-rules'))
    say('13d', 0.7)

    # ---- 8. how it ended
    scene_ev.append((cur - 0.3, 'outro-chart'))
    say('14a', 0.4); say('14b', 0.45); say('14c', 0.7)
    scene_ev.append((cur - 0.3, 'end'))
    say('14d', 2.2)
    for lst in (hud_ev, panel_ev, layout_ev, chapter_ev, scene_ev):
        lst.sort(key=lambda e: e[0])
    return cur


TOTAL = build_timeline()


def latest(evs, t):
    r = None
    for e in evs:
        if e[0] <= t:
            r = e
        else:
            break
    return r


def prev_and_latest(evs, t):
    p, r = None, None
    for e in evs:
        if e[0] <= t:
            p, r = r, e
        else:
            break
    return p, r


# ---------------------------------------------------------------- drawing helpers
def base():
    yy, xx = np.mgrid[0:H, 0:W]
    r = np.sqrt(((xx - W / 2) / (W / 2)) ** 2 + ((yy - H * 0.45) / (H / 2)) ** 2)
    k = np.clip(1 - r * 0.75, 0, 1)[..., None]
    arr = np.array([5, 7, 6])[None, None, :] + k * np.array([11, 17, 13])[None, None, :]
    rng = np.random.default_rng(7)
    arr = arr + rng.uniform(-0.5, 0.5, arr.shape[:2] + (1,))   # dither: no banding in the dark gradient
    return Image.fromarray(np.clip(np.rint(arr), 0, 255).astype('uint8'), 'RGB')


BASE = None
LENS = {'center': (384, 200, 1152), 'side': (84, 262, 920)}
POV_LENS = (76, 168, 800)      # with footage behind: the display sits top-left, the match stays visible
POV = False                    # set per frame by render()
POV_LABEL = 'Glasses display: Even Hub simulator capture, overlaid on my own footage'


def hide_scoreboard(img):
    """Blurs the broadcast's clock-and-score strip on a screen filmed in the shot (in place). Used for shots that are
    placed at another minute of the match than the one they were filmed at. The screen is found by its pitch: the
    largest block of green; the strip sits above the pitch, on the left."""
    small = np.asarray(img.resize((W // 4, H // 4), Image.BILINEAR), dtype=np.int16)
    r, g, b = small[..., 0], small[..., 1], small[..., 2]
    green = (g > r + 30) & (g > b + 30) & (g > 70)

    def run(v, floor):
        on = v > max(floor, 0.4 * v.max())
        best, start = (0, 0), None
        for i, x in enumerate(list(on) + [False]):
            if x and start is None:
                start = i
            elif not x and start is not None:
                if i - start > best[1] - best[0]:
                    best = (start, i)
                start = None
        return best

    x0, x1 = run(green.sum(0), 6)
    if x1 - x0 < 50:
        return
    y0, y1 = run(green[:, x0:x1].sum(1), 0.3 * (x1 - x0))
    pw, ph = (x1 - x0) * 4, (y1 - y0) * 4
    if ph < 60:
        return
    px, py = x0 * 4, y0 * 4
    box = (max(0, int(px - 0.03 * pw)), max(0, int(py - 0.85 * ph)), min(W, int(px + 0.45 * pw)), max(0, int(py - 0.22 * ph)))
    if box[3] - box[1] < 12 or box[2] - box[0] < 40:
        return
    patch = img.crop(box).filter(ImageFilter.GaussianBlur(14))
    mask = Image.new('L', patch.size, 0)
    ImageDraw.Draw(mask).rectangle((10, 8, patch.size[0] - 10, patch.size[1] - 8), fill=255)
    img.paste(patch, box[:2], mask.filter(ImageFilter.GaussianBlur(6)))


class Footage:
    """First-person clips played behind the glasses display, up to the simulator section.
    JSON: {"clips": [{"at": "kickoff", "offset": 0, "file": "footage/kickoff.mov", "in": 2.5, "speed": 1, "dim": 0.8}]}
    `at` is a timeline anchor (title, kickoff, arsenal, later, door, goal, back, or a gesture: speak, confirm, share,
    done, my-bet, bet-more, confirm2, cash-out, confirm3, share2); a clip runs until the next one starts and holds its
    last frame if it is too short. Sound is never used. Optional top-level "lens": [x, y, width] places the display.
    "hide_scoreboard": true blurs the broadcast clock on a filmed screen, for a shot used at another minute.
    "out": <seconds> stretches the clip so that in..out lasts exactly until the next clip starts."""

    def __init__(self, path):
        global POV_LENS
        spec = json.load(open(path))
        if 'lens' in spec:
            POV_LENS = tuple(spec['lens'])
        if 'label' in spec:              # what the display is laid over, said on screen
            global POV_LABEL
            POV_LABEL = spec['label']
        root = os.path.dirname(os.path.abspath(path))
        self.clips = []
        for c in spec['clips']:
            f = c['file'] if os.path.isabs(c['file']) else os.path.join(root, c['file'])
            dur = float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).decode().strip())
            self.clips.append(dict(t=anchor[c['at']] + c.get('offset', 0), file=f, start=c.get('in', 0.0), speed=c.get('speed', 1.0), dim=c.get('dim', 0.8), dur=dur, loop=c.get('loop', False),
                                   hide=c.get('hide_scoreboard', False)))
        self.clips.sort(key=lambda c: c['t'])
        for c, raw, nxt in zip(self.clips, sorted(spec['clips'], key=lambda r: anchor[r['at']] + r.get('offset', 0)), self.clips[1:] + [dict(t=anchor['proof'])]):
            if 'out' in raw:          # play in..out over exactly the time until the next clip
                c['speed'] = max(0.2, min(1.5, (raw['out'] - c['start']) / max(0.1, nxt['t'] - c['t'])))
        self.end = anchor['proof']
        self.proc, self.key, self.next, self.last = None, None, 0, None

    def _open(self, clip, src_t):
        if self.proc:
            self.proc.kill()
        even = abs(clip['speed'] - 1) < 1e-3 or abs(clip['speed'] - 0.5) < 1e-3
        pace = f'fps={FPS}' if even else f'framerate=fps={FPS}'     # other speeds: blend neighbouring frames, no stutter
        vf = f"setpts=PTS/{clip['speed']:.5f},{pace},scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}"
        self.proc = subprocess.Popen(['ffmpeg', '-v', 'error', '-ss', f'{src_t:.3f}', '-i', clip['file'], '-an', '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def frame(self, t):
        clip = None
        for c in self.clips:
            if c['t'] <= t < self.end:
                clip = c
        if clip is None:
            return None
        src = clip['start'] + (t - clip['t']) * clip['speed']
        key = id(clip)
        if clip['loop']:
            span = max(0.1, clip['dur'] - clip['start'] - 0.1)
            key = (id(clip), int((src - clip['start']) // span))  # a new decode only when the loop wraps
            src = clip['start'] + (src - clip['start']) % span
        n = int(round((t - clip['t']) * FPS))
        if self.key != key or n != self.next:
            if src >= clip['dur'] - 0.05 and self.key == key and self.last is not None:
                return self._dim(self.last, clip)
            self._open(clip, min(src, max(0.0, clip['dur'] - 0.1)))
            self.key = key
        raw = self.proc.stdout.read(W * H * 3)
        self.next = n + 1
        if len(raw) == W * H * 3:
            self.last = Image.frombytes('RGB', (W, H), raw)
            if clip['hide']:
                hide_scoreboard(self.last)
        if self.last is None:
            return None
        return self._dim(self.last, clip)

    @staticmethod
    def _dim(img, clip):
        return ImageEnhance.Brightness(img).enhance(clip['dim']) if clip['dim'] < 1 else img.copy()


FOOTAGE = None
_scrim = {}


def scrim(w, h, alpha=120, blur=28):
    """A soft dark patch: keeps overlaid text readable on bright footage."""
    k = (w, h, alpha)
    if k not in _scrim:
        m = Image.new('L', (w + 4 * blur, h + 4 * blur), 0)
        ImageDraw.Draw(m).rounded_rectangle((2 * blur, 2 * blur, w + 2 * blur, h + 2 * blur), radius=blur, fill=alpha)
        layer = Image.new('RGBA', m.size, (0, 0, 0, 0))
        layer.putalpha(m.filter(ImageFilter.GaussianBlur(blur)))
        _scrim[k] = (layer, 2 * blur)
    return _scrim[k]


def put_scrim(img, box, alpha=120):
    x0, y0, x1, y1 = (int(v) for v in box)
    layer, off = scrim(x1 - x0, y1 - y0, alpha)
    img.paste(layer, (x0 - off, y0 - off), layer)
PANEL = (1094, 104, 742, 804)   # x, y, w, h


def lens_at(t):
    if POV:
        return POV_LENS
    p, r = prev_and_latest(layout_ev, t)
    if r is None:
        return LENS['center']
    a = LENS[r[1]]
    if p is None or p[1] == r[1]:
        return a
    k = ease((t - r[0]) / 0.5)
    b = LENS[p[1]]
    x, y, w = (lerp(b[i], a[i], k) for i in range(3))
    w = int(round(w / 2)) * 2
    return (int(round(x)), int(round(y)), w)


def rounded(d, box, r, fill=None, outline=None, width=1):
    d.rounded_rectangle(box, radius=r, fill=fill, outline=outline, width=width)


def draw_chapter(img, t):
    c = latest(chapter_ev, t)
    if not c:
        return
    d = ImageDraw.Draw(img)
    k = ease((t - c[0]) / 0.35)
    fm, fl = font('InterDisplay-Bold', 54), font('Inter-SemiBold', 26)
    mw = fm.getlength(c[1])
    x, y = 64, 44
    if POV:
        put_scrim(img, (x - 10, y - 6, x + mw + 80 + fl.getlength(c[2].upper()), y + 82), 110)
    rounded(d, (x, y, x + mw + 44, y + 76), 16, fill=mix(BG, GREEN, k))
    d.text((x + 22, y + 6), c[1], font=fm, fill=(0, 0, 0))
    d.text((x + mw + 62, y + 22), c[2].upper(), font=fl, fill=mix(BG, INK, k))
    if POV:
        put_scrim(img, (W - 560, 52, W - 54, 96), 110)
    draw_text(img, (W - 64, 62), 'GLASSES VIEW SIMULATED  ·  PAPER TRADING' if POV else 'EVEN HUB SIMULATOR  ·  PAPER TRADING', font('Inter-SemiBold', 22), INK if POV else DIM, 'r')


def icon(d, kind, cx, cy, s, fill):
    if kind == 'tap':
        d.ellipse((cx - s, cy - s, cx + s, cy + s), fill=fill)
    elif kind == 'swipe':
        d.polygon([(cx - s, cy - s * 0.8), (cx + s, cy - s * 0.8), (cx, cy + s)], fill=fill)
    elif kind == 'hold':
        d.ellipse((cx - s, cy - s, cx + s, cy + s), outline=fill, width=4)
        d.ellipse((cx - s * 0.45, cy - s * 0.45, cx + s * 0.45, cy + s * 0.45), fill=fill)
    elif kind == 'ff':
        for dx in (-s * 0.9, s * 0.3):
            d.polygon([(cx + dx, cy - s), (cx + dx + s, cy), (cx + dx, cy + s)], fill=fill)


def draw_hint(img, t, lens):
    for t0, t1, kind, label in hints:
        if t0 <= t < t1:
            k = min(ease((t - t0) / 0.12), ease((t1 - t) / 0.25))
            x, y, w = lens
            cx, cy = x + w // 2, y + w // 2 + round(w * 0.035) + 46
            fk, fl = font('Inter-Bold', 28), font('Inter-Medium', 28)
            word = {'tap': 'TAP', 'swipe': 'SWIPE', 'hold': 'HOLD'}[kind]
            ww, lw = fk.getlength(word), fl.getlength(label)
            total = 30 + 16 + ww + 18 + lw
            layer = Image.new('RGBA', (int(total + 60), 64), (0, 0, 0, 0))
            d = ImageDraw.Draw(layer)
            rounded(d, (0, 0, layer.width - 1, 63), 32, fill=GREEN + (255,))
            icon(d, kind, 38, 32, 13, (0, 0, 0, 255))
            d.text((64, 13), word, font=fk, fill=(0, 0, 0, 255))
            d.text((64 + ww + 16, 13), label, font=fl, fill=(0, 40, 10, 255))
            if k < 1:
                layer.putalpha(layer.getchannel('A').point(lambda a: int(a * k)))
            img.paste(layer, (cx - layer.width // 2, cy - 32), layer)
            return


def draw_subs(img, t):
    for t0, t1, text in subs:
        if t0 - 0.05 <= t < t1 + 0.18:
            f = font('Inter-SemiBold', 40)
            lines = wrap(text, f, 1380)
            lh = 54
            bw = max(text_w(l, f) for l in lines) + 56
            bh = lh * len(lines) + 26
            x0, y0 = (W - bw) / 2, 1046 - bh
            layer = Image.new('RGBA', (int(bw), int(bh)), (0, 0, 0, 0))
            rounded(ImageDraw.Draw(layer), (0, 0, layer.width - 1, layer.height - 1), 18, fill=(0, 0, 0, 205))
            img.paste(layer, (int(x0), int(y0)), layer)
            for i, l in enumerate(lines):
                draw_text(img, (W / 2, y0 + 12 + i * lh), l, f, (255, 255, 255), 'm')
            return


def highlights(t):
    return {k: ease((t - t0) / 0.2) for t0, t1, k in high_ev if t0 <= t < t1}


def tag(img, x, y, text, anchor='l', col=YEL):
    f = font('Inter-Bold', 24)
    tw = f.getlength(text)
    if anchor == 'r':
        x -= tw + 24
    elif anchor == 'm':
        x -= (tw + 24) / 2
    d = ImageDraw.Draw(img)
    rounded(d, (x, y, x + tw + 24, y + 40), 8, fill=col)
    d.text((x + 12, y + 5), text, font=f, fill=(0, 0, 0))


def draw_lens(img, t, lens):
    x, y, w = lens
    h = w // 2
    pad = round(w * 0.035)
    d = ImageDraw.Draw(img)
    e = latest(hud_ev, t)
    idx = e[1] if e else 0
    off = idx == -1
    if POV:
        fc = font('Inter-Medium', 20)
        if off:
            cap = 'Glasses app closed: nothing on the display'
            put_scrim(img, (x - 8, y - 8, x + fc.getlength(cap) + 12, y + 30), 140)
            d.text((x, y - 2), cap, font=fc, fill=INK)
            return
        put_scrim(img, (x - pad, y - pad - 30, x + w + pad, y + h + pad), 150)
        region = np.asarray(img.crop((x, y, x + w, y + h)), dtype=np.int16)
        glow = np.asarray(hud_frame(idx, w), dtype=np.int16)
        img.paste(Image.fromarray(np.clip(region + glow, 0, 255).astype('uint8'), 'RGB'), (x, y))   # a see-through display adds light
        d.text((x, y - pad - 26), POV_LABEL, font=fc, fill=(214, 224, 217))
    else:
        rounded(d, (x - pad, y - pad, x + w + pad, y + h + pad), round(w * 0.045), fill=(0, 0, 0), outline=(22, 34, 26) if off else (34, 66, 44), width=3)
        if not off:
            img.paste(hud_frame(idx, w), (x, y))
        else:
            draw_text(img, (x + w / 2, y + h / 2 - 18), 'display off', font('Inter-Medium', 30), (46, 56, 50), 'm')
        cap = 'App closed: the glasses show nothing' if off else 'Glasses display, recorded in the Even Hub simulator'
        d.text((x - pad + 6, y - pad - 38), cap, font=font('Inter-Medium', 22), fill=DIM)
        draw_text(img, (x + w + pad - 6, y - pad - 38), '576 × 288', font('Inter-Medium', 22), FAINT, 'r')
    s = w / 576
    hl = highlights(t)

    def box(key, r, label, pos='right'):
        if key in hl:
            a, b, c, e2 = (x + r[0] * s, y + r[1] * s, x + r[2] * s, y + r[3] * s)
            rounded(d, (a, b, c, e2), 12, outline=YEL, width=4)
            if pos == 'right':
                tag(img, c + 10, (b + e2) / 2 - 20, label)
            elif pos == 'above-r':
                tag(img, c, b - 46, label, 'r')
            elif pos == 'below-l':
                tag(img, a, e2 + 6, label)
            elif pos == 'below-r':
                tag(img, c, e2 + 6, label, 'r')

    box('odds', (2, 42, 284, 192), 'the odds', 'above-r')
    box('score', (0, 198, 80, 230), 'the score')
    box('trend', (288, 42, 576, 182), 'the trend', 'below-l')
    box('paper', (478, 0, 576, 40), 'no real money', 'below-r')
    box('friend', (0, 198, 222, 232), 'a friend, from Telegram')
    box('pnl', (0, 198, 200, 230), 'my bet, live')
    box('up', (0, 198, 200, 230), '$20 in  →  $27.91 now')
    chips = [(k, l) for k, l in (('cap', 'daily cap $100'), ('cool', 'cool-down 20 s between bets')) if k in hl]
    if chips:
        f = font('Inter-SemiBold', 26)
        widths = [f.getlength(l) + 40 for _, l in chips]
        cx = x + w / 2 - (sum(widths) + 16 * (len(chips) - 1)) / 2
        cy = y + h + pad + 24
        for (k, l), cw in zip(chips, widths):
            rounded(d, (cx, cy, cx + cw, cy + 50), 25, outline=YEL, width=3)
            d.text((cx + 20, cy + 9), l, font=f, fill=YEL)
            cx += cw + 16
    if 'skip' in hl:
        k = hl['skip']
        f = font('Inter-Bold', 34)
        label = "later in the match: replay skipped to 62′"
        tw = f.getlength(label) + 120
        layer = Image.new('RGBA', (int(tw), 84), (0, 0, 0, 0))
        dl = ImageDraw.Draw(layer)
        rounded(dl, (0, 0, layer.width - 1, 83), 42, fill=YEL + (255,))
        icon(dl, 'ff', 50, 42, 14, (0, 0, 0, 255))
        dl.text((92, 20), label, font=f, fill=(0, 0, 0, 255))
        img.paste(layer, (int(x + w / 2 - tw / 2), int(y + h + pad + 14)), layer)


# ---------------------------------------------------------------- Telegram panels (the bot's real output, neutral frame)
def tg(name):
    bet_cap = "🟢 @ben placed a PAPER bet from their Even G2 glasses:\n$10 on PSG at 39.5¢ — pays $25.31 if right\nPSG vs Arsenal · 5' · 0–0\n(Paper trading — not real money)"
    party = ['PSG · $10', 'Draw · $10', 'Arsenal · $10']
    if name == 'tg-bet':
        return dict(chat='Final watch party', sub='group', photo=TAKE + '/telegram/01-photo.png', cap=bet_cap, rows=[party, ['View on Polymarket ↗']], msgs=[])
    if name == 'tg-friend':
        return dict(chat='Final watch party', sub='group', photo=TAKE + '/telegram/01-photo.png', cap=bet_cap, rows=[party, ['View on Polymarket ↗']], pick='Arsenal · $10',
                    msgs=['🎯 @gooner: PAPER $10 on Arsenal at 31.5¢ · against @ben'])
    if name == 'tg-alert':
        return dict(chat='OddsUp bot', sub='private chat', photo=ALERT + '/02-photo.png',
                    cap="⚽ Goal PSG 1–1\n⚽ PSG vs Arsenal — PSG 12% · 65' · 1–1\nYour paper: $10 on PSG at 12.5¢, $10 on PSG at 39.5¢\n(Your glasses app is off — open OddsUp to follow live.)",
                    rows=[['🔕 Mute this game', 'View on Polymarket ↗']], msgs=[])
    if name == 'tg-cashout':
        return dict(chat='Final watch party', sub='group', photo=TAKE + '/telegram/02-photo.png',
                    cap="🟢 @ben cashed out a PAPER bet from their Even G2 glasses:\n$20 on PSG at 19¢ → $27.91 (+$7.91)\nPSG vs Arsenal · 66' · 1–1\n(Paper trading — not real money)",
                    rows=[], msgs=['🏆 Watch party · paper P/L\n🥇 @ben  +$7.91\n🥈 @gooner  -$0.95 · 1 open\n(Paper trading — not real money)'])
    raise KeyError(name)


_panels = {}


def panel_image(name, hl_bets=False):
    k = (name, hl_bets)
    if k in _panels:
        return _panels[k]
    p = tg(name)
    px, py, pw, ph = PANEL
    HEAD = 98
    iw = pw - 56
    f = font('Inter-Regular', 23)
    fb = font('Inter-SemiBold', 21)
    LH = 31
    body = Image.new('RGBA', (pw, 1400), TG_BG + (255,))
    d = ImageDraw.Draw(body)
    y = 14
    ph_img = on_black(p['photo']).resize((iw, iw // 2), Image.LANCZOS)
    mask = Image.new('L', ph_img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, iw - 1, iw // 2 - 1), radius=16, fill=255)
    body.paste(ph_img, (28, y), mask)
    y += iw // 2 + 14
    for line in p['cap'].split('\n'):
        for l in wrap(line, f, iw - 8):
            if hl_bets and line.startswith('Your paper'):
                d.rectangle((24, y - 2, 28 + iw, y + LH), fill=(74, 66, 16))
            draw_text(body, (32, y), l, f, (236, 240, 244) if not line.startswith('(') else (140, 156, 172))
            y += LH
    y += 10
    for row in p['rows']:
        bw = (iw - 10 * (len(row) - 1)) / len(row)
        for i, label in enumerate(row):
            bx = 28 + i * (bw + 10)
            picked = p.get('pick') == label
            rounded(d, (bx, y, bx + bw, y + 42), 10, fill=(YEL if picked else TG_BTN) + (255,))
            draw_text(body, (bx + bw / 2, y + 8), label, fb, (0, 0, 0) if picked else (226, 234, 242), 'm')
        y += 49
    for m in p['msgs']:
        lines = [l for part in m.split('\n') for l in wrap(part, f, iw - 40)]
        bh = LH * len(lines) + 22
        y += 6
        rounded(d, (28, y, 28 + iw, y + bh), 14, fill=TG_BUBBLE + (255,))
        for i, l in enumerate(lines):
            draw_text(body, (46, y + 11 + i * LH), l, f, (236, 240, 244) if not l.startswith('(') else (140, 156, 172))
        y += bh + 8
    y += 8
    room = ph - HEAD
    top = max(0, y - room)                      # a chat scrolls up when a new message arrives
    hgt = HEAD + min(room, y)
    img = Image.new('RGBA', (pw, hgt), (0, 0, 0, 0))
    card = Image.new('RGBA', (pw, hgt), TG_BG + (255,))
    card.paste(body.crop((0, top, pw, top + hgt - HEAD)), (0, HEAD))
    dc = ImageDraw.Draw(card)
    dc.rectangle((0, 0, pw, HEAD), fill=TG_BG)
    dc.text((28, 20), 'TELEGRAM', font=font('Inter-Bold', 20), fill=TG_BLUE)
    dc.text((28, 46), p['chat'], font=font('Inter-Bold', 30), fill=(255, 255, 255))
    dc.text((28 + font('Inter-Bold', 30).getlength(p['chat']) + 14, 54), p['sub'], font=font('Inter-Medium', 22), fill=(126, 145, 164))
    draw_text(card, (pw - 26, 24), "the bot's messages from the recorded run", font('Inter-Medium', 18), (98, 116, 134), 'r')
    dc.line((0, HEAD, pw, HEAD), fill=(44, 60, 74), width=2)
    m2 = Image.new('L', (pw, hgt), 0)
    ImageDraw.Draw(m2).rounded_rectangle((0, 0, pw - 1, hgt - 1), radius=26, fill=255)
    img.paste(card, (0, 0), m2)
    ImageDraw.Draw(img).rounded_rectangle((0, 0, pw - 1, hgt - 1), radius=26, outline=(44, 60, 74, 255), width=2)
    _panels[k] = img
    return img


def draw_panel(img, t):
    p, r = prev_and_latest(panel_ev, t)
    px, py, pw, ph = PANEL
    hl = 'alert-bets' in highlights(t)
    if r and r[1]:
        k = ease((t - r[0]) / 0.35)
        layer = panel_image(r[1], hl)
        if k < 1:
            layer = layer.copy()
            layer.putalpha(layer.getchannel('A').point(lambda a: int(a * k)))
        img.paste(layer, (px + round((1 - k) * 50), py), layer)
    elif r and p and p[1] and t - r[0] < 0.22:
        k = 1 - ease((t - r[0]) / 0.22)
        layer = panel_image(p[1]).copy()
        layer.putalpha(layer.getchannel('A').point(lambda a: int(a * k)))
        img.paste(layer, (px, py), layer)


# ---------------------------------------------------------------- scenes
def scene_title(img, t):
    if POV:
        put_scrim(img, (60, 110, 1500, 860), 170)
    d = ImageDraw.Draw(img)
    a = mark['01a'][0]
    k = ease((t - a + 0.3) / 0.5)
    d.text((140, 150), 'CHAMPIONS LEAGUE FINAL  ·  30 MAY 2026', font=font('Inter-SemiBold', 30), fill=mix(BG, GREEN, k))
    d.text((136, 200), 'PSG vs Arsenal', font=font('InterDisplay-Bold', 124), fill=mix(BG, INK, k))
    b = mark['01b'][0]
    if t >= b:
        d.text((140, 366), 'I follow it on Polymarket.', font=font('Inter-Medium', 46), fill=mix(BG, DIM, ease((t - b) / 0.3)))
    c0, c1 = mark['01c']
    steps = [('pick up the phone', 0.45), ('open the app', 0.63), ('find the market', 0.80)]
    if t >= c0:
        x = 140
        fs = font('Inter-SemiBold', 38)
        for i, (label, frac) in enumerate(steps):
            ts = c0 + (c1 - c0) * frac - 0.55
            if t >= ts:
                kk = ease((t - ts) / 0.25)
                tw = fs.getlength(label)
                rounded(d, (x, 520, x + tw + 56, 600), 40, outline=mix(BG, INK, kk), width=3)
                d.text((x + 28, 536), label, font=fs, fill=mix(BG, INK, kk))
                x += tw + 56
                if i < 2:
                    d.line((x + 14, 560, x + 50, 560), fill=mix(BG, DIM, kk), width=4)
                    d.polygon([(x + 50, 550), (x + 64, 560), (x + 50, 570)], fill=mix(BG, DIM, kk))
                x += 78
        sec = min(20.0, 20.0 * (t - c0) / (mark['01d'][0] - c0))
        fc = font('InterDisplay-Bold', 150)
        txt = f'{int(sec):02d} s'
        col = YEL if t >= mark['01d'][0] else INK
        d.text((140, 668), txt, font=fc, fill=col)
        d.text((140 + fc.getlength('00 s') + 40, 742), 'with my eyes off the game', font=font('Inter-SemiBold', 50), fill=col if t >= mark['01d'][0] else FAINT)


def scene_hud(img, t):
    draw_chapter(img, t)
    lens = lens_at(t)
    draw_lens(img, t, lens)
    draw_panel(img, t)
    draw_hint(img, t, lens)


_sim = {}


def sim_frame(i):
    i = max(0, min(i, SIM_N - 1))
    if i not in _sim:
        if len(_sim) > 40:
            _sim.clear()
        _sim[i] = Image.open(f'{CACHE}/sim/{i + 1:04d}.png').convert('RGB')
    return _sim[i]


def heading(img, t, t0, small, big):
    d = ImageDraw.Draw(img)
    k = ease((t - t0) / 0.3)
    d.text((84, 66), small, font=font('Inter-SemiBold', 28), fill=mix(BG, GREEN, k))
    d.text((82, 106), big, font=font('InterDisplay-Bold', 66), fill=mix(BG, INK, k))


def scene_proof_sim(img, t, t0):
    heading(img, t, t0, 'WHAT YOU JUST SAW', 'Recorded in the Even Hub simulator')
    d = ImageDraw.Draw(img)
    fr = sim_frame(int((t - t0) * FPS) + 45)
    x, y = 1836 - fr.width, 262
    rounded(d, (x - 6, y - 6, x + fr.width + 6, y + fr.height + 6), 14, fill=(0, 0, 0), outline=(40, 58, 46), width=2)
    img.paste(fr, (x, y))
    f = font('Inter-Medium', 30)
    yy = 262
    for i, (a, b) in enumerate([('Simulator', 'evenhub-simulator 0.9.5, the\nG2 display and its inputs'), ('Odds', "Polymarket's own 1-minute\nprice history of that night"),
                                 ('Score, clock', 'from the match reports'), ('Speed', 'replayed in real time;\nthe video cuts between moments')]):
        if t - t0 > 0.5 + i * 1.3:
            d.text((84, yy), a.upper(), font=font('Inter-Bold', 22), fill=GREEN)
            for j, l in enumerate(b.split('\n')):
                d.text((84, yy + 32 + j * 40), l, font=f, fill=INK)
        yy += 32 + 40 * len(b.split('\n')) + 34


def scene_proof_voice(img, t, t0):
    heading(img, t, t0, 'BEYOND THE MATCH', 'One voice command away')
    d = ImageDraw.Draw(img)
    shots = [('04-menu-live', '“What’s live?”', 'every live game, by swipe'), ('27-portfolio', '“My portfolio”', 'open bets and paper P/L'), ('23-voice-ask-answer', '“Bitcoin fifty K?”', 'any market, by name')]
    for i, (file, say_, note) in enumerate(shots):
        ts = t0 + 0.5 + i * 1.25
        if t < ts:
            continue
        x, y = 66 + i * 606, 420
        rounded(d, (x - 14, y - 14, x + 576 + 14, y + 288 + 14), 22, fill=(0, 0, 0), outline=(34, 66, 44), width=3)
        img.paste(on_black(f'{REPO}/docs/screenshots/{file}.png'), (x, y))
        d.text((x - 8, y - 96), say_, font=font('Inter-Bold', 40), fill=YEL)
        d.text((x - 8, y + 322), note, font=font('Inter-Medium', 28), fill=DIM)


def terminal(img, box, title, lines, t, t0, per=0.0):
    d = ImageDraw.Draw(img)
    x0, y0, x1, y1 = box
    rounded(d, box, 16, fill=(13, 17, 15), outline=(40, 52, 44), width=2)
    for i, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        d.ellipse((x0 + 20 + i * 26, y0 + 18, x0 + 36 + i * 26, y0 + 34), fill=c)
    d.text((x0 + 110, y0 + 14), title, font=font('mono', 20), fill=DIM)
    fm, fs = font('mono', 19), font('sym', 19)
    y = y0 + 56
    for i, l in enumerate(lines):
        if per and t - t0 < i * per:
            break
        col = INK
        if l.startswith('$'):
            col = YEL
        elif 'passed' in l:
            col = GREEN
        if l.startswith('✔') or l.startswith('✓'):
            d.text((x0 + 22, y), '✔', font=fs, fill=GREEN)
            d.text((x0 + 22 + 26, y), l[1:].strip(), font=fm, fill=col)
        else:
            d.text((x0 + 22, y), l, font=fm, fill=col)
        y += 25


def scene_proof_tests(img, t, t0):
    heading(img, t, t0, 'SAFETY', 'Rules enforced by the build')
    tests = ['$ npm test', '', ' Test Files  14 passed (14)', '      Tests  151 passed (151)', '   Duration  8.46s']
    rules = ['$ npm run check:rules'] + [l.rstrip() for l in open(f'{ASSETS}/rules.txt').read().split('\n') if l.strip()]
    terminal(img, (84, 232, 84 + 500, 232 + 230), 'oddsup — tests', tests, t, t0 + 0.3, 0.12)
    terminal(img, (620, 232, 1836, 232 + 668), 'oddsup — rule checks', rules, t, t0 + 0.9, 0.16)
    d = ImageDraw.Draw(img)
    if t - t0 > 1.0:
        d.text((84, 520), '151', font=font('InterDisplay-Bold', 150), fill=GREEN)
        d.text((88, 690), 'tests', font=font('Inter-SemiBold', 40), fill=INK)
    if t - t0 > 4.2:
        d.text((330, 520), '22', font=font('InterDisplay-Bold', 150), fill=GREEN)
        d.text((334, 690), 'rule checks', font=font('Inter-SemiBold', 40), fill=INK)


def scene_proof_rules(img, t, t0):
    heading(img, t, t0, 'SAFETY', 'What the app can never do')
    d = ImageDraw.Draw(img)
    cards = [('Paper only', 'No order endpoints, no funds,\nno signing. A PAPER label on\nevery bet screen.'), ('A tap for every bet', 'Voice only fills in the screen.\nBets and cash-outs need a tap\non a screen that was drawn.'),
             ('No keys in the app', 'Every outside call goes through\nthe backend. Nothing secret\nin the glasses app.')]
    for i, (a, b) in enumerate(cards):
        ts = t0 + 0.15 + i * 1.05
        if t < ts:
            continue
        k = ease((t - ts) / 0.25)
        x, y = 84 + i * 592, 300
        rounded(d, (x, y, x + 560, y + 420), 28, fill=(12, 18, 14), outline=mix(BG, GREEN, k), width=3)
        d.ellipse((x + 40, y + 44, x + 104, y + 108), fill=mix(BG, GREEN, k))
        d.line((x + 56, y + 78, x + 68, y + 90), fill=(0, 0, 0), width=7)
        d.line((x + 68, y + 90, x + 90, y + 62), fill=(0, 0, 0), width=7)
        d.text((x + 40, y + 140), a, font=font('InterDisplay-Bold', 50), fill=mix(BG, INK, k))
        for j, l in enumerate(b.split('\n')):
            d.text((x + 40, y + 226 + j * 44), l, font=font('Inter-Medium', 30), fill=mix(BG, DIM, k))


def load_series():
    meta = json.load(open(f'{REPO}/fixtures/final/meta.json'))
    hist = json.load(open(f'{REPO}/fixtures/final/price-history.json'))
    t0 = meta['t0'] / 1000
    series = next(v for v in hist.values() if abs(v[0][1] - 0.395) < 1e-9)
    return [((ts - t0) / 60, p) for ts, p in series if -1 <= (ts - t0) / 60 <= 128]


SERIES = load_series()


def scene_outro_chart(img, t, t0):
    heading(img, t, t0, 'HOW IT ENDED', 'PSG to win in 90 minutes: the real odds')
    d = ImageDraw.Draw(img)
    x0, x1, y0, y1 = 150, 1770, 290, 850
    X = lambda m: x0 + (x1 - x0) * m / 128
    Y = lambda p: y1 - (y1 - y0) * p / 0.5
    fa = font('Inter-Medium', 24)
    for p in (0, 0.1, 0.2, 0.3, 0.4, 0.5):
        d.line((x0, Y(p), x1, Y(p)), fill=(26, 34, 29), width=2)
        draw_text(img, (x0 - 16, Y(p) - 15), f'{round(p * 100)}¢', fa, DIM, 'r')
    for m, label, anc in ((5.67, "Arsenal 0–1 · 6′", 'l'), (87, "PSG 1–1 · 65′", 'm'), (120.5, 'full time: draw', 'm')):
        d.line((X(m), y0, X(m), y1), fill=(40, 52, 44), width=2)
        draw_text(img, (X(m) - (8 if anc == 'l' else 0), y1 + 14), label, fa, DIM, anc)
    d.rectangle((X(48), y0, X(67.5), y1), fill=(11, 15, 13))
    draw_text(img, (X(57.75), y1 + 14), 'half-time', fa, FAINT, 'm')
    prog = ease((t - t0 - 0.2) / 2.6)
    mmax = prog * 128
    pts = [(X(m), Y(p)) for m, p in SERIES if 0 <= m <= mmax]
    if len(pts) > 1:
        d.line(pts, fill=GREEN, width=5, joint='curve')
    fl = font('Inter-Bold', 26)

    def dot(m, p, label, col, dy=-58, anchor='m'):
        if mmax >= m:
            cx, cy = X(m), Y(p)
            d.ellipse((cx - 11, cy - 11, cx + 11, cy + 11), fill=col, outline=(0, 0, 0), width=3)
            tw = fl.getlength(label) + 24
            bx = cx - tw / 2 if anchor == 'm' else (cx - tw + 14 if anchor == 'r' else cx - 14)
            rounded(d, (bx, cy + dy, bx + tw, cy + dy + 40), 8, fill=col)
            d.text((bx + 12, cy + dy + 5), label, font=fl, fill=(0, 0, 0))

    dot(4.3, 0.395, '$10 at 39.5¢', YEL, anchor='l')
    dot(84.4, 0.125, '$10 more at 12.5¢', YEL, dy=24, anchor='r')
    dot(88.3, 0.265, 'cashed out at 26.5¢: +$7.91', GREEN, dy=-62, anchor='r')
    b = mark['14b'][0]
    if t >= b:
        cx, cy = X(124), Y(0.0)
        label = 'held to the end: −$20.00'
        tw = fl.getlength(label) + 24
        d.ellipse((cx - 11, cy - 11, cx + 11, cy + 11), fill=RED, outline=(0, 0, 0), width=3)
        rounded(d, (cx - tw + 14, cy - 64, cx + 14, cy - 24), 8, fill=RED)
        d.text((cx - tw + 26, cy - 59), label, font=fl, fill=(0, 0, 0))
    c = mark['14c'][0]
    if t >= c:
        draw_text(img, (W - 150, 232), 'PSG then won the trophy on penalties, 4–3', font('Inter-SemiBold', 28), INK, 'r')


def scene_end(img, t, t0):
    d = ImageDraw.Draw(img)
    k = ease((t - t0) / 0.4)
    fb = font('InterDisplay-Bold', 170)
    ow, uw = fb.getlength('Odds'), fb.getlength('Up')
    x = (W - (ow + 36 + uw + 40)) / 2
    y = 250
    d.text((x, y), 'Odds', font=fb, fill=mix(BG, INK, k))
    rounded(d, (x + ow + 26, y + 18, x + ow + 26 + uw + 44, y + 210), 30, fill=mix(BG, YEL, k))
    d.text((x + ow + 48, y), 'Up', font=fb, fill=(0, 0, 0))
    draw_text(img, (W / 2, 500), 'Polymarket at a glance, on Even G2', font('Inter-SemiBold', 54), mix(BG, INK, k), 'm')
    words = ['Read it.', 'Act on it.', 'Share it.']
    f = font('InterDisplay-Bold', 64)
    widths = [f.getlength(w_) for w_ in words]
    xx = (W - (sum(widths) + 2 * 60)) / 2
    start = at('14d', 'read it')
    for i, w_ in enumerate(words):
        if t >= start + i * 0.62:
            d.text((xx, 640), w_, font=f, fill=GREEN)
        xx += widths[i] + 60
    draw_text(img, (W / 2, 850), 'Heads Up Hackathon  ·  Track 02 Crypto & DeFi  ·  Telegram both ways', font('Inter-Medium', 28), mix(BG, DIM, k), 'm')
    draw_text(img, (W / 2, 896), 'Paper trading only. Not financial advice.', font('Inter-Medium', 24), mix(BG, FAINT, k), 'm')


def sim_dir():
    d = f'{CACHE}/sim'
    if not os.path.isdir(d):
        os.makedirs(d)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f'{ASSETS}/simwin.mp4', '-vf', 'crop=1192:520:204:100,scale=1130:-2:flags=lanczos', f'{d}/%04d.png'], check=True)
    return d


SIM_N = len(os.listdir(sim_dir()))


def render(t):
    global BASE
    if BASE is None:
        BASE = base()
    global POV
    s = latest(scene_ev, t)
    name, t0 = s[1], s[0]
    shot = FOOTAGE.frame(t) if FOOTAGE and name in ('title', 'hud') else None
    POV = shot is not None
    img = shot if POV else BASE.copy()
    if name == 'title':
        scene_title(img, t)
    elif name == 'hud':
        scene_hud(img, t)
    elif name == 'proof-sim':
        scene_proof_sim(img, t, t0)
    elif name == 'proof-voice':
        scene_proof_voice(img, t, t0)
    elif name == 'proof-tests':
        scene_proof_tests(img, t, t0)
    elif name == 'proof-rules':
        scene_proof_rules(img, t, t0)
    elif name == 'outro-chart':
        scene_outro_chart(img, t, t0)
    elif name == 'end':
        scene_end(img, t, t0)
    draw_subs(img, t)
    # scene transitions: a quick dip to the background
    dt = t - t0
    nxt = next((e[0] for e in scene_ev if e[0] > t), None)
    k = 1.0
    if t0 > 0 and dt < 0.2 and not (FOOTAGE and name == 'hud'):         # with footage the title runs straight into the story
        k = dt / 0.2
    if nxt is not None and nxt - t < 0.15 and not (FOOTAGE and name == 'title'):
        k = min(k, (nxt - t) / 0.15)
    if t < 0.4:
        k = min(k, t / 0.4)
    if TOTAL - t < 0.6:
        k = min(k, max(0.0, (TOTAL - t) / 0.6))
    if k < 1:
        img = Image.blend(Image.new('RGB', (W, H), (0, 0, 0)), img, max(0.0, k))
    return img


def build_audio(path):
    sr = 48000
    buf = np.zeros(int((TOTAL + 0.5) * sr), dtype=np.float32)
    for t, cid in audio:
        raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', f'{VO}/{cid}.wav', '-ac', '1', '-ar', str(sr), '-f', 's16le', '-'])
        a = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768
        i = int(t * sr)
        buf[i:i + len(a)] += a[: len(buf) - i]
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes((np.clip(buf, -1, 1) * 32767).astype(np.int16).tobytes())


def voice():
    """Provisional narration: one WAV per cue, silence trimmed. Replace the files with a recorded voice at any time."""
    os.makedirs(VO, exist_ok=True)
    for cid, say_, _ in CUES:
        raw = f'{VO}/{cid}.raw.wav'
        subprocess.run(['pico2wave', '-l', 'en-GB', '-w', raw, say_], check=True)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', raw, '-af',
                        'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.05,areverse,aresample=48000',
                        '-ac', '1', f'{VO}/{cid}.wav'], check=True)
        os.remove(raw)
    print(f'{len(CUES)} cues -> {VO}')


def voice_import(src):
    """Takes one audio file per cue (any format, named <cue id>.*) from `src` and writes the narration files:
    mono, silence trimmed at both ends, and the same loudness from one sentence to the next."""
    os.makedirs(VO, exist_ok=True)
    missing = []
    for cid, _, _ in CUES:
        found = [f for f in sorted(os.listdir(src)) if os.path.splitext(f)[0] == cid]
        if not found:
            missing.append(cid)
            continue
        raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', os.path.join(src, found[0]), '-af',
                                       'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.05,areverse',
                                       '-ac', '1', '-ar', '48000', '-f', 's16le', '-'])
        a = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768
        loud = a[np.abs(a) > 0.01]
        rms = float(np.sqrt((loud ** 2).mean())) if len(loud) else 0.0
        if rms > 0:
            a = a * min(0.1 / rms, 0.89 / float(np.abs(a).max()))      # speech at about -20 dBFS, peaks under -1 dBFS
        fade = np.linspace(0, 1, 240, dtype=np.float32)                 # 5 ms in and out: no click at the cut
        a[:240] *= fade; a[-240:] *= fade[::-1]
        with wave.open(f'{VO}/{cid}.wav', 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(48000)
            w.writeframes((np.clip(a, -1, 1) * 32767).astype(np.int16).tobytes())
    if os.path.exists(os.path.join(src, 'words.json')):          # optional word timings from a forced alignment
        with open(os.path.join(src, 'words.json')) as f, open(os.path.join(VO, 'words.json'), 'w') as o:
            o.write(f.read())
    print(f'{len(CUES) - len(missing)} of {len(CUES)} cues -> {VO}' + (f'; missing: {" ".join(missing)}' if missing else ''))


def main():
    global FOOTAGE
    if '--footage' in sys.argv:
        i = sys.argv.index('--footage')
        FOOTAGE = Footage(sys.argv[i + 1])
        del sys.argv[i:i + 2]
    cmd = sys.argv[1]
    if cmd == 'voice':
        return voice()
    if cmd == 'voice-import':
        return voice_import(sys.argv[2])
    if cmd == 'plan':
        print(f'total {TOTAL:.1f}s = {int(TOTAL // 60)}:{TOTAL % 60:04.1f}')
        for e in scene_ev: print(f'scene   {e[0]:6.1f}  {e[1]}')
        for e in chapter_ev: print(f'chapter {e[0]:6.1f}  {e[1]} {e[2]}')
        for cid, (a, b) in mark.items(): print(f'cue {cid}  {a:6.1f}–{b:6.1f}  {SUB[cid][:70]}')
        return
    if cmd == 'stills':
        out = sys.argv[2]
        os.makedirs(out, exist_ok=True)
        for ts in sys.argv[3:]:
            render(float(ts)).save(f'{out}/s{float(ts):07.2f}.png')
        return
    if cmd == 'render':
        out = sys.argv[2]
        os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
        wav = out + '.wav'
        build_audio(wav)
        n = int(TOTAL * FPS)
        ff = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-', '-i', wav,
                               '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-c:v', 'libx264', '-preset', 'medium', '-crf', os.environ.get('ODDSUP_CRF', '19'), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k',
                               '-movflags', '+faststart', '-shortest', out], stdin=subprocess.PIPE)
        for i in range(n):
            ff.stdin.write(render(i / FPS).tobytes())
            if i % 300 == 0:
                print(f'{i}/{n}', flush=True)
        ff.stdin.close()
        ff.wait()
        os.remove(wav)
        print('done', out)


if __name__ == '__main__':
    main()
