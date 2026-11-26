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
import view
from match import Match

CACHE = os.environ.get('ODDSUP_VIRTUAL') or os.path.join(os.path.dirname(HERE), '.cache', 'virtual')
FPS, W, H = 30, 1920, 1080
WALK_FPS = 15
WALK_SKIP = 0.33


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


class Hand:
    """The wearer's hand going up to the temple of the glasses: one rendered picture, moved and blurred in 2D."""
    REST, AWAY = (-330.0, 150.0), (-470.0, 820.0)            # where the picture sits when touching, and out of sight

    def __init__(self, path):
        rgba = cv2.imread(path, cv2.IMREAD_UNCHANGED).astype(np.float32) / 255
        rgba = cv2.GaussianBlur(rgba, (0, 0), 3.0)                # close to the eyes: out of focus
        a = rgba[..., 3:4]
        self.pre = np.concatenate([rgba[..., 2::-1] * a * 0.92, a], axis=2)     # premultiplied RGB + alpha
        self.h, self.w = self.pre.shape[:2]

    def over(self, img, ks):
        """Lays the hand over an RGB uint8 frame; `ks` are its positions (0 away .. 1 touching) across the exposure."""
        if max(ks) <= 0.002:
            return img
        acc = np.zeros((H, W, 4), np.float32)
        for k in ks:
            e = ease(k)
            dx = self.AWAY[0] + (self.REST[0] - self.AWAY[0]) * e
            dy = self.AWAY[1] + (self.REST[1] - self.AWAY[1]) * e
            M = cv2.getRotationMatrix2D((self.w * 0.2, self.h * 0.9), 16.0 * (1 - e), 1.0)
            M[0, 2] += dx; M[1, 2] += dy
            acc += cv2.warpAffine(self.pre, M, (W, H), flags=cv2.INTER_LINEAR)
        acc /= len(ks)
        out = img.astype(np.float32) / 255 * (1 - acc[..., 3:4]) + acc[..., :3]
        return (np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8)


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
        self.walk_n = len([f for f in os.listdir(CACHE) if f.startswith('walk-') and f.endswith('.npy')])
        self.walk_len = self.walk_n / WALK_FPS
        self.door = np.load(os.path.join(CACHE, 'door-open.npy')).astype(np.float32) if os.path.exists(os.path.join(CACHE, 'door-open.npy')) else None
        self._walk_cache = {}
        self.anchor = a
        hp = os.path.join(CACHE, 'hand.png')
        self.hand = Hand(hp) if os.path.exists(hp) else None
        # every touch of the temple: (when the finger lands, how long it stays)
        self.touches = [(a['open'] - 0.12, 0.12), (self.t_off - 0.3, 0.12), (hud[63] - (build.FT[1] - build.FT[0]) - 0.1, 0.12)]
        for t0, t1, kind, label in build.hints:
            self.touches.append((t0 + 0.22, (t1 - t0 - 0.35) if kind == 'hold' else (0.34 if kind == 'swipe' else 0.12)))
        self.touches = [(t, d) for t, d in self.touches if not (self.t_up - 1.0 <= t < self.t_back + 0.4)]

    # ---------------------------------------------------------------- the head, seated
    def head(self, t):
        a = self.anchor
        yaw = -12.0 + 0.9 * math.sin(0.31 * t) + 0.5 * math.sin(0.83 * t + 1.0)     # a little left of the monitor: the display sits beside the match
        pitch = -6.5 + 0.5 * math.sin(0.27 * t + 2.0) + 0.3 * math.sin(0.71 * t)
        roll = 0.5 * math.sin(0.19 * t + 0.5)
        fov = 80.0
        k = 1 - ease(t / 5.0)                                           # the opening: the eyes come from the window to the match
        yaw += -6 * k; pitch += 10 * k; fov += 2 * k
        k = bump(t, self.t_goal + 0.35, 0.40, 1.15, 0.75)               # Arsenal score: the head goes back
        pitch += 62 * k; roll += 5 * k * math.sin(2.2 * (t - self.t_goal)); yaw += 5 * k
        k = bump(t, a['my-bet'] - 0.6, 1.2, 4.5, 1.5)                   # leaning in for the second bet
        fov -= 7 * k; pitch += 1.5 * k
        k = bump(t, self.t_door + 0.7, 0.55, 0.5, 0.6)                  # the doorbell: a look towards the hallway
        yaw += 34 * k
        k = ease((t - self.t_off + 0.5) / 0.75) if t < self.t_up else 0  # and round to it as the app closes
        yaw += 52 * k
        if t >= self.t_back:                                            # back in the chair, eyes on the replay
            k = 1 - ease((t - self.t_back) / 1.2)
            yaw += 22 * k; pitch -= 5 * k; fov += 3 * k
            fov -= 5 * bump(t, self.t_back + 0.8, 1.0, 4.0, 2.0)
        return yaw, pitch, roll, fov

    # ---------------------------------------------------------------- the walk
    def _walk_frame(self, i):
        i = min(self.walk_n - 1, max(0, i))
        if i not in self._walk_cache:
            if len(self._walk_cache) > 6:
                self._walk_cache.pop(next(iter(self._walk_cache)))
            a = np.load(os.path.join(CACHE, f'walk-{i:04d}.npy')).astype(np.float32)
            self._walk_cache[i] = cv2.resize(a, (W, H), interpolation=cv2.INTER_CUBIC)
        return self._walk_cache[i]

    def away(self, t):
        """Out of the chair: the rendered walk, then the open door held with a little life in it."""
        u = t - self.t_up + WALK_SKIP          # the first rendered frames still show the monitor, without its picture
        if u < self.walk_len - 1 / WALK_FPS or self.door is None:
            f = u * WALK_FPS
            i = int(f); k = f - i
            lin = self._walk_frame(i) * (1 - k) + self._walk_frame(i + 1) * k
        else:
            v = u - self.walk_len
            dx = 26 * math.sin(0.5 * v + 0.3) + 10 * math.sin(1.3 * v)
            dy = 12 * math.sin(0.4 * v + 1.0)
            s = 1.0 + 0.025 * ease(v / 6.0)                              # a slow step closer
            dh, dw = self.door.shape[:2]
            M = np.float32([[s, 0, (W - dw * s) / 2 + dx], [0, s, (H - dh * s) / 2 + dy]])
            lin = cv2.warpAffine(self.door, M, (W, H), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
            k = ease(v * WALK_FPS / 3.0)                                 # ease out of the last rendered frame
            if k < 1:
                lin = self._walk_frame(self.walk_n - 1) * (1 - k) + lin * k
        return (view.tonemap(lin, 1.0) * 255 + 0.5).astype(np.uint8)

    def frame(self, t):
        if self.t_up <= t < self.t_back:
            return self.away(t)
        yaw, pitch, roll, fov = self.head(t)
        img = view.compose(self.pano, self.match.frame(t), yaw, pitch, roll, fov)
        if self.hand is not None:
            img = self.hand.over(img, [self.reach(t + d) for d in np.linspace(-0.011, 0.011, 9)])     # the shutter is open a moment: the hand smears
        return img

    def reach(self, t):
        """How far the hand is up at time t: 0 out of sight, 1 on the temple."""
        return max(bump(t, land - 0.26, 0.26, stay, 0.30) for land, stay in self.touches)


def main():
    cmd, out = sys.argv[1], sys.argv[2]
    w = World()
    print('goal on tv %.1f  display off %.1f  up %.1f  back %.1f  end %.1f  walk %.1f s' % (w.t_goal, w.t_off, w.t_up, w.t_back, w.t_end, w.walk_len))
    if cmd == 'stills':
        from PIL import Image
        ts = [float(x) for x in sys.argv[3:]]
        cols = 3; rows = (len(ts) + cols - 1) // cols
        sheet = Image.new('RGB', (cols * 640, rows * 360))
        for k, t in enumerate(ts):
            sheet.paste(Image.fromarray(w.frame(t)).resize((640, 360), Image.LANCZOS), ((k % cols) * 640, (k // cols) * 360))
        sheet.save(out)
        return
    first = float(os.environ.get('T0', 0)); last = float(os.environ.get('T1', w.t_end))
    n0, n1 = int(first * FPS), int(last * FPS)
    ff = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
                           '-c:v', 'libx264', '-preset', 'fast', '-crf', '14', '-pix_fmt', 'yuv420p', out], stdin=subprocess.PIPE)
    for i in range(n0, n1):
        ff.stdin.write(w.frame(i / FPS).tobytes())
        if (i - n0) % 300 == 0:
            print(f'{i - n0}/{n1 - n0}', flush=True)
    ff.stdin.close(); ff.wait()
    print('done', out)


if __name__ == '__main__':
    main()
