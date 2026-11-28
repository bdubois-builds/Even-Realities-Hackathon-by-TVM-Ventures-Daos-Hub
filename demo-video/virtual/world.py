#!/usr/bin/env python3
"""Assembles the animated background of the virtual cut: what the wearer sees, frame by frame, without the glasses display.

  world.py render <out.mp4>          the whole background, from the title to the end of the story
  world.py stills <out.png> t1 t2…   a sheet of frames at those seconds

The timing comes from the narration (build.py's anchors), so the picture follows a rewritten or re-recorded voice:
the match on the monitor scores when the story says so, the head goes back on Arsenal's goal, the walk to the door
starts when the app is closed. Run with the same ODDSUP_VO as the final render.
"""
import math, os, subprocess, sys
import numpy as np
import cv2

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE); sys.path.insert(0, os.path.dirname(HERE))
import build                     # the edit: anchors and display events
import geom, view
from match import Match

CACHE = os.environ.get('ODDSUP_VIRTUAL') or os.path.join(os.path.dirname(HERE), '.cache', 'virtual')
FPS, W, H = 30, 1920, 1080
WALK_FPS, DOOR_FPS = geom.WALK_FPS, geom.DOOR_FPS
WALK_SKIP = 0.33                 # the first rendered frames of the walk still show the monitor, without its picture
DOOR_OFFER, DOOR_LOOP = 1.4, 2.4 # as in scene.py: the courier holds the parcel out, then waits in a loop
HAND_FPS = 30
BACK = 0.4                       # seconds of dissolve from the door back to the desk
TO_LINEAR = np.where(np.arange(256) / 255 <= 0.04045, np.arange(256) / 255 / 12.92, ((np.arange(256) / 255 + 0.055) / 1.055) ** 2.4).astype(np.float32)


def ease(k):
    k = min(1.0, max(0.0, k))
    return k * k * (3 - 2 * k)


def bump(t, t0, rise, hold, fall):
    """0 -> 1 -> 0: up over `rise` from t0, held, down over `fall`."""
    if t < t0:
        return 0.0
    if t < t0 + rise:
        return ease((t - t0) / rise)
    if t < t0 + rise + hold:
        return 1.0
    return 1.0 - ease((t - t0 - rise - hold) / fall)


class Films:
    """The wearer's hands, rendered by scene.py as short films with transparency: up to the temple of the glasses,
    sliding along it, and a raised fist. They are close to the eyes, so they are shown out of focus."""
    def __init__(self, folder):
        self.f = {}
        for name, n in (('hand-up', geom.HAND_UP), ('hand-slide', geom.HAND_SLIDE), ('fist', geom.HAND_FIST)):
            paths = [os.path.join(folder, f'{name}-{i:02d}.png') for i in range(n)]
            if all(os.path.exists(p) for p in paths):
                self.f[name] = [cv2.imread(p, cv2.IMREAD_UNCHANGED) for p in paths]      # BGRA, 8 bits

    def _one(self, name, i):
        im = self.f[name][min(len(self.f[name]) - 1, max(0, i))]
        a = im[..., 3:4].astype(np.float32) / 255
        return np.concatenate([TO_LINEAR[im[..., 2::-1]] * a, a], axis=2)

    def layer(self, name, frames, gain=0.55, soft=2.2):
        """Light and coverage of the film at the given (fractional) frames, averaged: a moving hand smears."""
        if name not in self.f:
            return None
        acc = 0
        for f in frames:
            i = int(math.floor(f)); k = f - i
            acc = acc + self._one(name, i) * (1 - k) + (self._one(name, i + 1) * k if k > 0.001 else 0)
        acc = acc / len(frames)
        if acc[..., 3].max() < 0.004:
            return None
        acc = cv2.GaussianBlur(acc, (0, 0), soft)
        acc[..., :3] *= gain
        return cv2.resize(acc, (W, H), interpolation=cv2.INTER_LINEAR)


def phone_picture():
    """What the phone on the desk shows when a message comes in: a lit screen with one notification, no words."""
    from PIL import Image, ImageDraw
    im = Image.new('RGB', (300, 616), (10, 14, 26)); d = ImageDraw.Draw(im)
    for y in range(616):
        d.line((0, y, 300, y), fill=(14 + y // 22, 22 + y // 16, 52 + y // 9))
    d.rounded_rectangle((120, 14, 180, 30), 8, fill=(4, 4, 8))
    d.rounded_rectangle((16, 150, 284, 262), 22, fill=(238, 240, 246))
    d.ellipse((30, 168, 78, 216), fill=(52, 152, 230))
    d.polygon([(42, 192), (66, 180), (58, 204), (53, 196)], fill=(255, 255, 255))
    d.rounded_rectangle((92, 172, 210, 186), 6, fill=(60, 66, 80))
    d.rounded_rectangle((92, 198, 262, 210), 6, fill=(150, 156, 170))
    d.rounded_rectangle((92, 222, 232, 234), 6, fill=(150, 156, 170))
    return np.asarray(im)


class World:
    def __init__(self):
        a = build.anchor
        hud = dict((i, t) for t, i in reversed(build.hud_ev))           # first time each display frame shows
        self.t_burst = hud[23]                                          # the glasses say GOAL
        self.t_goal = self.t_burst - 0.9                                # the television shows it a moment earlier
        self.t_door = a['door']
        self.t_off = [t for t, i in build.hud_ev if i == -1 and t > a['later']][0]     # the app is closed
        self.t_back = a['back'] - 0.3
        self.t_end = a['proof'] + 0.3
        self.t_up = self.t_off + 0.25                                    # getting up
        self.match = Match(self.t_goal, a['later'], self.t_up, self.t_back, self.t_end)
        self.pano = view.Pano(CACHE)
        have = lambda prefix: sorted(f for f in os.listdir(CACHE) if f.startswith(prefix) and f.endswith('.npy'))
        self.walk_n = len(have('walk-'))
        self.walk_len = self.walk_n / WALK_FPS
        self.courier_n = len(have('courier-'))
        dp = os.path.join(CACHE, 'door-plate.npy')
        self.plate = np.load(dp).astype(np.float32) if os.path.exists(dp) else None
        self._cache = {}
        self.anchor = a
        self.films = Films(CACHE)
        self.phone = phone_picture()
        self.messages = [t for t, name in build.panel_ev if name and name != 'tg-alert']       # the phone lights up when Telegram speaks
        self.t_fist = a['goal'] + 0.2                                    # the news of the equaliser, in front of the door
        # every touch of the temple: (when the finger lands, how long it stays, what it does there)
        self.touches = [(a['open'] - 0.12, 0.14, 'tap'), (self.t_off - 0.3, 0.14, 'tap'), (hud[63] - (build.FT[1] - build.FT[0]) - 0.1, 0.14, 'tap')]
        for t0, t1, kind, label in build.hints:
            self.touches.append((t0 + 0.22, (t1 - t0 - 0.35) if kind == 'hold' else (0.42 if kind == 'swipe' else 0.14), kind))
        self.touches = [c for c in self.touches if not (self.t_up - 1.0 <= c[0] < self.t_back + 0.4)]

    # ---------------------------------------------------------------- the head, seated
    def head(self, t):
        """Where the seated viewer looks: yaw, pitch, roll, field of view (degrees), and the distance in focus."""
        a = self.anchor
        yaw = -12.0 + 0.9 * math.sin(0.31 * t) + 0.5 * math.sin(0.83 * t + 1.0) + 0.12 * math.sin(2.9 * t)     # a little left of the monitor: the display sits beside the match
        pitch = -6.5 + 0.5 * math.sin(0.27 * t + 2.0) + 0.3 * math.sin(0.71 * t) + 0.10 * math.sin(1.57 * t)   # and breathing
        roll = 0.5 * math.sin(0.19 * t + 0.5)
        fov, focus = 80.0, 1.25
        k = 1 - ease(t / 5.0)                                           # the opening: the eyes come from the window to the match
        yaw += -6 * k; pitch += 10 * k; fov += 2 * k; focus += 1.2 * k
        k = bump(t, self.t_goal + 0.35, 0.40, 1.15, 0.75)               # Arsenal score: the head goes back
        pitch += 62 * k; roll += 5 * k * math.sin(2.2 * (t - self.t_goal)); yaw += 5 * k; focus += 0.6 * k
        k = bump(t, a['my-bet'] - 0.6, 1.2, 4.5, 1.5)                   # leaning in for the second bet
        fov -= 7 * k; pitch += 1.5 * k
        for tm in self.messages:                                        # a message: the phone lights up, the eyes drop to it
            k = bump(t, tm + 0.45, 0.32, 0.65, 0.55)
            yaw -= 5 * k; pitch -= 5.5 * k; focus -= 0.3 * k
        for land, stay, kind in self.touches:                           # the finger on the glasses nudges them
            d = t - land
            if 0 <= d < 0.5:
                pitch -= 0.5 * math.exp(-d * 9) * math.cos(d * 30); roll += 0.35 * math.exp(-d * 9) * math.cos(d * 30)
        k = bump(t, self.t_door + 0.7, 0.55, 0.5, 0.6)                  # the doorbell: a look towards the hallway
        yaw += 34 * k; focus += 0.9 * k
        k = ease((t - self.t_off + 0.5) / 0.75) if t < self.t_up else 0  # and round to it as the app closes
        yaw += 52 * k; focus += 1.4 * k
        if t >= self.t_back - BACK:                                     # back in the chair, eyes on the replay
            k = 1 - ease((t - self.t_back) / 1.2)
            yaw += 22 * k; pitch -= 5 * k; fov += 3 * k
            fov -= 5 * bump(t, self.t_back + 0.8, 1.0, 4.0, 2.0)
        return yaw, pitch, roll, fov, focus

    def lit(self, t):
        """How bright the phone's screen is."""
        return max([bump(t, tm + 0.15, 0.18, 4.2, 0.9) for tm in self.messages] + [0.0])

    # ---------------------------------------------------------------- the hands
    def hand(self, t):
        """The left hand's film and frames at time t, or None when it is down."""
        up, down, last = geom.HAND_UP / HAND_FPS, 0.42, geom.HAND_UP - 1
        for land, stay, kind in self.touches:
            if land - up <= t < land:
                f = (t - land + up) * HAND_FPS
                return 'hand-up', [min(last, max(0.0, f + d)) for d in (-0.45, 0.0, 0.45)]
            if land <= t < land + stay:
                if kind == 'swipe':
                    return 'hand-slide', [(t - land) / stay * (geom.HAND_SLIDE - 1)]
                return 'hand-up', [last]
            if land + stay <= t < land + stay + down:
                f = last * (1 - ease((t - land - stay) / down))
                return 'hand-up', [min(last, max(0.0, f + d)) for d in (-0.35, 0.0, 0.35)]
        return None

    # ---------------------------------------------------------------- the walk and the door
    def _load(self, name, i, size=True):
        key = (name, i)
        if key not in self._cache:
            if len(self._cache) > 8:
                self._cache.pop(next(iter(self._cache)))
            a = np.load(os.path.join(CACHE, f'{name}-{i:04d}.npy')).astype(np.float32)
            self._cache[key] = cv2.resize(a, (W, H), interpolation=cv2.INTER_CUBIC if name == 'walk' else cv2.INTER_LINEAR)
        return self._cache[key]

    def _walk(self, f):
        f = min(self.walk_n - 1.0, max(0.0, f))
        i = int(f); k = f - i
        return self._load('walk', i) * (1 - k) + (self._load('walk', min(self.walk_n - 1, i + 1)) * k if k > 0.001 else 0)

    def _courier(self, v):
        """The courier v seconds after the door has opened: light and coverage, to lay over the landing."""
        first = int(round(DOOR_OFFER * DOOR_FPS)); loop = self.courier_n - first
        f = v * DOOR_FPS
        wrap = lambda i: i if i < self.courier_n else first + (i - first) % loop
        i = int(f); k = f - i
        return self._load('courier', wrap(i)) * (1 - k) + self._load('courier', wrap(i + 1)) * k

    def away(self, t, frame=0):
        """Out of the chair: the rendered walk, then the open door, the courier holding out a parcel."""
        u = t - self.t_up + WALK_SKIP
        v = u - self.walk_len
        if v < 0 or self.plate is None:
            lin = self._walk(u * WALK_FPS)
        else:
            lin = self.plate
            if self.courier_n:
                c = self._courier(v)
                lin = lin * (1 - c[..., 3:4]) + c[..., :3]
            dx = 22 * math.sin(0.5 * v + 0.3) + 8 * math.sin(1.3 * v)       # standing there: never quite still
            dy = 10 * math.sin(0.4 * v + 1.0) + 26 * ease((v - 0.5) / 1.4)  # and the eyes go down to the parcel
            s = 1.03 + 0.03 * ease(v / 6.0)                                 # a slow step closer
            M = np.float32([[s, 0, (W - W * s) / 2 + dx], [0, s, (H - H * s) / 2 - dy]])
            lin = cv2.warpAffine(lin, M, (W, H), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
            k = ease(v * WALK_FPS / 5.0)                                    # ease out of the last rendered frame
            if k < 1:
                lin = self._walk(self.walk_n - 1) * (1 - k) + lin * k
        over = []
        f = (t - self.t_fist) * HAND_FPS
        if 0 <= f <= geom.HAND_FIST - 1:                                    # Paris have equalised: a fist goes up
            fist = self.films.layer('fist', [round(f)], gain=1.5, soft=1.6)       # frame for frame: blended, a shaking fist doubles
            if fist is not None:
                fist = np.ascontiguousarray(fist[:, ::-1])                  # on the left: the Telegram panel is on the right
                fist[..., :3] *= np.float32([1.12, 1.0, 0.86])              # the hallway's light is warmer than the desk's
            over.append(fist)
        exposure = 1.0 - 0.43 * ease((u - 0.6) / 2.2)                       # the hallway is brighter than the room: the eye closes down
        return view.finish(lin, None, exposure=exposure, frame=frame, over=over)

    def seated(self, t, n=0):
        yaw, pitch, roll, fov, focus = self.head(t)
        on_tv = self.match.frame(t if not self.t_up <= t < self.t_back else self.t_back)
        lin, depth = view.compose(self.pano, on_tv, yaw, pitch, roll, fov, phone=(self.phone, self.lit(t)))
        h = self.hand(t)
        return view.finish(lin, depth, focus, frame=n, over=[self.films.layer(*h)] if h else ())

    def frame(self, t, n=0):
        if self.t_up <= t < self.t_back:
            img = self.away(t, n)
            k = ease((t - self.t_back + BACK) / BACK)                   # back at the desk: the door dissolves into it
            return cv2.addWeighted(img, 1 - k, self.seated(t, n), k, 0) if k > 0 else img
        return self.seated(t, n)


def main():
    cmd, out = sys.argv[1], sys.argv[2]
    w = World()
    print('goal on tv %.1f  display off %.1f  up %.1f  back %.1f  end %.1f  walk %.1f s  fist %.1f' % (w.t_goal, w.t_off, w.t_up, w.t_back, w.t_end, w.walk_len, w.t_fist))
    if cmd == 'stills':
        from PIL import Image
        ts = [float(x) for x in sys.argv[3:]]
        cols = 3; rows = (len(ts) + cols - 1) // cols
        sheet = Image.new('RGB', (cols * 640, rows * 360))
        for k, t in enumerate(ts):
            sheet.paste(Image.fromarray(w.frame(t, k)).resize((640, 360), Image.LANCZOS), ((k % cols) * 640, (k // cols) * 360))
        sheet.save(out)
        return
    first = float(os.environ.get('T0', 0)); last = float(os.environ.get('T1', w.t_end))
    n0, n1 = int(round(first * FPS)), int(round(last * FPS))
    ff = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
                           '-c:v', 'libx264', '-preset', 'fast', '-crf', '14', '-pix_fmt', 'yuv420p', out], stdin=subprocess.PIPE)
    for i in range(n0, n1):
        ff.stdin.write(w.frame(i / FPS, i).tobytes())
        if (i - n0) % 300 == 0:
            print(f'{i - n0}/{n1 - n0}', flush=True)
    ff.stdin.close(); ff.wait()
    print('done', out)


if __name__ == '__main__':
    main()
