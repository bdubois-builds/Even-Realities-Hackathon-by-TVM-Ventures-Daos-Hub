"""A football match drawn by program, for the monitor of the virtual room: a pitch seen from a TV gantry, two teams of
simple figures, a ball, a scoreboard. Nothing is taken from a broadcast. The story's moments are scripted:

  first half   open play at 0-0, then Arsenal score at `t_goal`
  second half  Paris keep the ball around the box at 0-1, and nothing happens
  after        a slowed replay of Paris' penalty from `t_replay`, then the celebration and the restart at 1-1

  match.py <out.png> <t1> <t2> ...     a sheet of frames at those seconds, with the test timings below
"""
import math, random, sys
import numpy as np
import cv2
from PIL import Image, ImageDraw, ImageFont

W, H = 1280, 720
K = W / 960.0                       # sizes below were chosen for a picture 960 wide
LX, LY = 105.0, 68.0
PSG, ARS = 0, 1
# shirt, trim, sleeves, shorts, socks (RGB). Colours only: no badge, no sponsor, no name.
KIT = {PSG: ((30, 40, 92), (200, 40, 50), (30, 40, 92), (30, 40, 92), (240, 240, 240)),
       ARS: ((208, 36, 42), (245, 245, 245), (245, 245, 245), (245, 245, 245), (208, 36, 42))}
KEEPER = {PSG: (240, 200, 40), ARS: (60, 200, 120)}
SKIN = ((224, 178, 140), (198, 146, 108), (150, 104, 74), (236, 196, 160), (120, 82, 58))
HAIR = ((30, 24, 20), (70, 46, 28), (20, 20, 22), (150, 110, 60), (40, 30, 26))
SUB = 4                              # drawing with sub-pixel positions: nothing jumps from one pixel to the next
GRASS = ((46, 140, 62), (40, 126, 55))
FONT = '/usr/share/fonts/opentype/inter/Inter-Bold.otf'


def font(size, name='Inter-Bold'):
    try:
        return ImageFont.truetype(f'/usr/share/fonts/opentype/inter/{name}.otf', size)
    except OSError:
        return ImageFont.load_default()


def formation(team, attacks_right):
    base = [(6, 34), (22, 10), (20, 26), (20, 42), (22, 58), (40, 18), (36, 34), (40, 50), (60, 12), (64, 34), (60, 56)]
    return [(x, y) if attacks_right else (LX - x, LY - y) for x, y in base]


def ease(k):
    k = min(1.0, max(0.0, k))
    return k * k * (3 - 2 * k)


class Camera:
    def __init__(self, pos, target, fov):
        self.pos = np.array(pos, float)
        f = np.array(target, float) - self.pos
        self.f = f / np.linalg.norm(f)
        r = np.cross(self.f, (0, 0, 1.0)); self.r = r / np.linalg.norm(r)
        self.u = np.cross(self.r, self.f)
        self.F = (W / 2) / math.tan(math.radians(fov) / 2)

    def pt(self, p):
        v = np.asarray(p, float) - self.pos
        z = v @ self.f
        if z < 0.5:
            z = 0.5
        return (W / 2 + self.F * (v @ self.r) / z, H / 2 - self.F * (v @ self.u) / z)

    def px(self, p):
        """Pixels per metre at a point."""
        return self.F / max(0.5, (np.asarray(p, float) - self.pos) @ self.f)

    def poly(self, pts):
        return np.array([self.pt(p) for p in pts], np.float32)


class Match:
    def __init__(self, t_goal, t_second_half, t_away, t_replay, t_end, seed=7):
        self.t_goal, self.t_half, self.t_away, self.t_replay, self.t_end = t_goal, t_second_half, t_away, t_replay, t_end
        self.rng = random.Random(seed)
        self.crowd = self._crowd()
        self.fps = 30
        self._simulate()

    # ---------------------------------------------------------------- the script
    def _open_play(self, t0, t1, team, zone, attacks_right, start=None):
        """Touches of open play between t0 and t1: (time, team, player, x, y). `zone` = (x0, x1) the ball stays in."""
        rng = self.rng
        touches = []
        t = t0
        x, y = start or ((zone[0] + zone[1]) / 2, 34.0)
        p = 6
        while t < t1:
            touches.append((t, team, p, x, y))
            # the next receiver: a team-mate a pass away
            for _ in range(20):
                q = rng.choice([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
                nx = min(zone[1], max(zone[0], x + rng.uniform(-16, 18) * (1 if attacks_right[team] else -1)))
                ny = min(62, max(6, y + rng.uniform(-22, 22)))
                if q != p and 7 < math.hypot(nx - x, ny - y) < 28:
                    break
            hold = rng.uniform(0.9, 2.0)
            fly = math.hypot(nx - x, ny - y) / 17.0
            t += hold + fly
            if rng.random() < 0.16 and t < t1 - 3:          # lost: the other side picks it up
                team = 1 - team
            p, x, y = q, nx, ny
        return touches

    def _simulate(self):
        g, hf, aw, rp, end = self.t_goal, self.t_half, self.t_away, self.t_replay, self.t_end
        right1 = {ARS: True, PSG: False}       # first half: Arsenal attack the right-hand goal
        right2 = {PSG: True, ARS: False}       # second half: Paris do
        tch = self._open_play(-4.0, g - 7.5, PSG, (30, 72), right1)
        # the goal: out wide, a ball in behind, a low cross, a first-time finish
        tch += [(g - 7.2, ARS, 6, 58, 30), (g - 5.6, ARS, 8, 76, 13), (g - 3.6, ARS, 8, 90, 11), (g - 2.2, ARS, 9, 95, 30.5)]
        self.shot_a = (g - 0.42, (96.5, 31.5, 0.2), (106.2, 36.2, 1.1))      # struck, from, into the net
        # second half, Paris camped around the box; then, out of sight, the penalty; then the restart
        tch2 = self._open_play(hf - 2.0, rp + 5.5, PSG, (66, 88), right2, start=(72, 40))
        tch2 = [(t, PSG, p, x, y) for t, _, p, x, y in tch2]           # Paris do not lose it here: nothing must happen
        tch3 = self._open_play(rp + self.REPLAY + 6.2, end + 8, ARS, (35, 70), right2, start=(52.5, 34))
        self.touch1 = tch
        self.touch2 = tch2
        self.touch3 = tch3
        self.celebrate_a = (g + 0.5, g + 7.5, (99.0, 7.0))
        self.restart_a = g + 9.5
        self.celebrate_p = (rp + 4.0, rp + self.REPLAY + 4.2, (98.0, 8.0))
        self.restart_p = rp + self.REPLAY + 6.2
        # step the 22 players forward from before the start, so that every frame is a moment of one continuous match
        n = int((end + 8) * self.fps) + 1
        self.pos = np.zeros((n, 22, 2), np.float32)
        self.vel = np.zeros((n, 22, 2), np.float32)
        self.run = np.zeros((n, 22), np.float32)                     # metres run so far: where each one is in his stride
        ran = np.zeros(22, np.float32)
        homes = {}
        cur = None
        for i in range(-120, n):
            t = i / self.fps
            half2 = t >= hf - 3.0
            right = right2 if half2 else right1
            ball = self.ball(max(t, -3.9))
            tgt = np.zeros((22, 2), np.float32)
            for team in (PSG, ARS):
                key = (team, right[team])
                if key not in homes:
                    homes[key] = formation(team, right[team])
                for k, (hx, hy) in enumerate(homes[key]):
                    if k == 0:
                        x, y = hx + (ball[0] - 52.5) * 0.04, 34 + (ball[1] - 34) * 0.12
                    else:
                        x = hx + (ball[0] - 52.5) * 0.55 + 2.0 * math.sin(t * 0.35 + k * 1.7 + team)
                        y = hy + (ball[1] - 34) * 0.22 + 1.6 * math.sin(t * 0.29 + k * 2.3 + team * 2)
                    tgt[team * 11 + k] = (min(LX - 1, max(1, x)), min(LY - 1, max(1, y)))
            self._special(t, tgt, ball)
            if cur is None:
                cur = tgt.copy()
            step = tgt - cur
            dist = np.linalg.norm(step, axis=1, keepdims=True) + 1e-6
            speed = np.minimum(dist * 2.4, 7.5)                       # run when far, settle when near
            new = cur + step / dist * speed / self.fps
            ran += np.linalg.norm(new - cur, axis=1)
            if i >= 0:
                self.pos[i] = new; self.vel[i] = (new - cur) * self.fps; self.run[i] = ran
            cur = new

    def _touches(self, t):
        if t < self.t_half - 3.0:
            return self.touch1
        return self.touch2 if t < self.restart_p - 1.0 else self.touch3

    def _special(self, t, tgt, ball):
        """Scripted places: whoever plays the ball is on it; scorers celebrate; everyone lines up for the restarts."""
        tch = self._touches(t)
        for k, (tt, team, p, x, y) in enumerate(tch):
            nxt = tch[k + 1][0] if k + 1 < len(tch) else tt + 3
            if tt - 2.2 <= t <= nxt:
                tgt[team * 11 + p] = (x, y) if t <= tt + 0.4 else ball[:2]
                if t >= tt - 0.6:                                     # a marker closes him down, never quite arriving
                    other = (1 - team) * 11 + 1 + (p % 10)
                    side = 2.2 if team == ARS else -2.2
                    tgt[other] = (x + side, y + 1.5)
        g = self.t_goal
        if g - 0.7 <= t <= g + 2.6:                                   # the keeper goes the right way, too late (he dives: see frame)
            tgt[PSG * 11 + 0] = (104.0, 34.4)
        for (c0, c1, spot), team in ((self.celebrate_a, ARS), (self.celebrate_p, PSG)):
            if c0 <= t <= c1:
                for k in range(1, 11):
                    a = k * 0.63
                    tgt[team * 11 + k] = (spot[0] + 2.4 * math.cos(a) * (0.4 + 0.06 * k), spot[1] + 2.0 * math.sin(a) * (0.4 + 0.06 * k))
                for k in range(1, 11):
                    tgt[(1 - team) * 11 + k][0] -= 6
        for r0, kicker in ((self.restart_a, PSG), (self.restart_p, ARS)):
            if self.celebrate_a[1] < t < self.restart_a + 0.2 or self.celebrate_p[1] < t < self.restart_p + 0.2:
                half2 = t >= self.t_half - 3.0
                for team in (PSG, ARS):
                    right = (team == PSG) if half2 else (team == ARS)
                    for k, (hx, hy) in enumerate(formation(team, right)):
                        x = min(hx, 51.0) if right else max(hx, 54.0)
                        tgt[team * 11 + k] = (x, hy)
                tgt[kicker * 11 + 9] = (52.0 if kicker == (PSG if half2 else ARS) else 53.0, 34.0)
        rp = self.t_replay
        if self.t_away <= t <= rp + 4.0:                              # out of the viewer's sight: the penalty is taken
            self._penalty(1.0, tgt)

    def _penalty(self, k, tgt):
        """Everyone where they stand for a penalty to Paris at the right-hand goal; k in 0..1 is the taker's run-up."""
        spot = (94.0, 34.0)
        tgt[ARS * 11 + 0] = (104.6, 34.0)                                          # the keeper: he dives the wrong way (see frame)
        tgt[PSG * 11 + 9] = (spot[0] - 4.5 + 3.9 * ease(k / 0.8), spot[1] - 1.2 + 1.0 * ease(k / 0.8))
        ring = [(87.5, 22), (87.0, 27), (86.0, 31), (85.6, 35.5), (86.2, 40), (87.2, 44), (88.2, 48), (84.0, 29), (83.6, 38), (88.6, 18)]
        j = 0
        for team in (PSG, ARS):
            for p in range(1, 11):
                if team == PSG and p == 9:
                    continue
                x, y = ring[j % len(ring)]
                tgt[team * 11 + p] = (x - (j // len(ring)) * 2.5, y + (1.2 if team == ARS else -1.2))
                j += 1
        tgt[PSG * 11 + 0] = (9.0, 34.0)

    # ---------------------------------------------------------------- the ball
    def ball(self, t):
        g = self.t_goal
        s0, a, b = self.shot_a
        if s0 <= t < g + 9.0:
            if t < g:
                k = (t - s0) / (g - s0)
                return (a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k + 0.6 * math.sin(math.pi * k))
            if t < self.restart_a - 1.5:
                k = ease((t - g) / 0.5)
                return (b[0] + 0.5 * k, b[1], b[2] * (1 - k))
            return (52.5, 34.0, 0.0)
        if self.restart_a - 1.5 <= t < self.t_half - 3.0 and t >= g:
            k = ease((t - self.restart_a) / 1.5)
            return (52.5 - 9 * k, 34.0 + 5 * k, 0.0)                 # Paris kick off, back to a midfielder
        rp = self.t_replay
        if self.t_away <= t < self.restart_p:
            return (94.0, 34.0, 0.0) if t < rp + 4.0 else ((105.9, 31.0, 0.0) if t < self.restart_p - 1.5 else (52.5, 34.0, 0.0))
        tch = self._touches(t)
        k = 0
        for idx, c in enumerate(tch):
            if c[0] > t:
                break
            k = idx
        prev = tch[k]
        nxt = tch[k + 1] if k + 1 < len(tch) else None
        if nxt is None:
            return (prev[3], prev[4], 0.0)
        fly = math.hypot(nxt[3] - prev[3], nxt[4] - prev[4]) / 17.0
        start = nxt[0] - fly
        if t < start:                                               # carried a few metres before the pass
            k = max(0.0, (t - prev[0]) / max(0.2, start - prev[0]))
            d = 3.0 * k
            ang = math.atan2(nxt[4] - prev[4], nxt[3] - prev[3])
            return (prev[3] + d * math.cos(ang) * 0.4, prev[4] + d * math.sin(ang) * 0.4, 0.0)
        k = (t - start) / max(0.05, fly)
        x0 = prev[3] + 1.2 * math.cos(math.atan2(nxt[4] - prev[4], nxt[3] - prev[3]))
        y0 = prev[4] + 1.2 * math.sin(math.atan2(nxt[4] - prev[4], nxt[3] - prev[3]))
        lift = 1.6 if fly > 1.1 else 0.0
        return (x0 + (nxt[3] - x0) * k, y0 + (nxt[4] - y0) * k, lift * math.sin(math.pi * k))

    # ---------------------------------------------------------------- drawing
    def _crowd(self):
        """The far stand as a flat picture: rows of people, a head above a pair of shoulders, in blocks of the two
        clubs' colours with neutrals between them."""
        rng = np.random.default_rng(3)
        rows, cols, ph, pw = 16, 320, 16, 10
        shirt = rng.integers(40, 150, (rows, cols, 1)).repeat(3, 2).astype(np.float32)
        x = np.arange(cols)[None, :]
        for x0, x1, col in ((0, 120, (40, 60, 150)), (120, 200, (150, 150, 160)), (200, 320, (196, 44, 50))):
            m = (x >= x0) & (x < x1) & (rng.random((rows, cols)) < 0.72)
            shirt[m] = shirt[m] * 0.25 + np.array(col, np.float32) * 0.75
        head = np.array(SKIN, np.float32)[rng.integers(0, len(SKIN), (rows, cols))]
        empty = rng.random((rows, cols)) < 0.06
        img = np.zeros((rows * ph, cols * pw, 3), np.float32)
        img[:] = (20, 22, 30)
        yy, xx = np.mgrid[0:ph, 0:pw]
        body = ((yy >= 8) & (xx >= 1) & (xx <= 8)) | ((yy >= 6) & (yy < 8) & (xx >= 2) & (xx <= 7))
        face = ((yy - 4.0) ** 2 + (xx - 4.5) ** 2) <= 7.5
        big = lambda a: a.repeat(ph, 0).repeat(pw, 1)
        keep = big(~empty)[..., None]
        img = np.where(np.tile(body, (rows, cols))[..., None] & keep, big(shirt), img)
        img = np.where(np.tile(face, (rows, cols))[..., None] & keep, big(head), img)
        img[::ph] *= 0.5                                              # the edge of each row of seats
        for x0 in range(0, cols * pw, 400):                           # the stairways
            img[:, x0:x0 + 8] *= 0.35
        return img.astype(np.uint8)

    def _crowd_now(self, t, excited):
        """The stand at one moment: camera flashes come and go, and it brightens when a goal goes in."""
        c = self.crowd
        if excited > 0.01:
            c = np.clip(c.astype(np.float32) * (1.0 + 0.5 * excited), 0, 255).astype(np.uint8)
        else:
            c = c.copy()
        rng = np.random.default_rng(int(t * 12))
        n = int(5 + 70 * excited)
        ys = rng.integers(0, c.shape[0] - 4, n); xs = rng.integers(0, c.shape[1] - 4, n)
        for y, x in zip(ys, xs):
            c[y:y + 4, x:x + 4] = (255, 252, 240)
        return c

    def _scoreboard(self, img, clock, score, tag=None, strap=None):
        im = Image.fromarray(img)
        d = ImageDraw.Draw(im, 'RGBA')
        k = K
        x, y, hh = 30 * k, 24 * k, 34 * k
        d.rounded_rectangle((x, y, x + 300 * k, y + hh), 7 * k, fill=(16, 20, 44, 238))
        d.rounded_rectangle((x, y, x + 78 * k, y + hh), 7 * k, fill=(246, 246, 246, 245))
        d.text((x + 39 * k, y + hh / 2), clock, font=font(int(19 * k)), fill=(16, 20, 44), anchor='mm')
        for cx, name, col in ((x + 122 * k, 'PSG', KIT[PSG]), (x + 256 * k, 'ARS', KIT[ARS])):
            d.text((cx, y + hh / 2), name, font=font(int(18 * k)), fill=(255, 255, 255), anchor='mm')
            d.rectangle((cx - 22 * k, y + hh - 5 * k, cx, y + hh - 2 * k), fill=(*col[0], 255))
            d.rectangle((cx, y + hh - 5 * k, cx + 22 * k, y + hh - 2 * k), fill=(*col[1], 255))
        d.rounded_rectangle((x + 158 * k, y + 4 * k, x + 220 * k, y + hh - 4 * k), 5 * k, fill=(255, 255, 255, 30))
        d.text((x + 189 * k, y + hh / 2), f'{score[0]} - {score[1]}', font=font(int(20 * k)), fill=(255, 255, 255), anchor='mm')
        d.text((x + 4 * k, y + hh + 11 * k), 'FINAL', font=font(int(12 * k), 'Inter-SemiBold'), fill=(255, 255, 255, 210), anchor='lm')
        if tag:
            tw = d.textlength(tag, font=font(int(19 * k)))
            d.rounded_rectangle((W - 30 * k - tw - 44 * k, y, W - 30 * k, y + hh), 7 * k, fill=(214, 36, 48, 242))
            d.ellipse((W - 30 * k - tw - 32 * k, y + hh / 2 - 5 * k, W - 30 * k - tw - 22 * k, y + hh / 2 + 5 * k), fill=(255, 255, 255, 255))
            d.text((W - 30 * k - 12 * k - tw / 2, y + hh / 2), tag, font=font(int(19 * k)), fill=(255, 255, 255), anchor='mm')
        if strap:
            q, text, col = strap
            a = ease(q / 0.12) * (1 - ease((q - 0.9) / 0.1))
            if a > 0.01:
                wbar = 560 * k; x0 = W / 2 - wbar / 2; y0 = H - 104 * k + (1 - a) * 80 * k
                al = int(240 * a)
                d.rounded_rectangle((x0, y0, x0 + wbar, y0 + 54 * k), 8 * k, fill=(*col, al))
                d.rounded_rectangle((x0, y0, x0 + 132 * k, y0 + 54 * k), 8 * k, fill=(250, 250, 250, al))
                d.text((x0 + 66 * k, y0 + 27 * k), 'GOAL', font=font(int(28 * k)), fill=(*col, al), anchor='mm')
                d.text((x0 + 132 * k + (wbar - 132 * k) / 2, y0 + 27 * k), text, font=font(int(26 * k)), fill=(255, 255, 255, al), anchor='mm')
        return np.asarray(im)

    @staticmethod
    def _seg(img, a, b, col, th):
        cv2.line(img, (int(round(a[0] * 16)), int(round(a[1] * 16))), (int(round(b[0] * 16)), int(round(b[1] * 16))), col, max(1, int(round(th))), cv2.LINE_AA, SUB)

    @staticmethod
    def _dot(img, c, r, col):
        cv2.circle(img, (int(round(c[0] * 16)), int(round(c[1] * 16))), max(8, int(round(r * 16))), col, -1, cv2.LINE_AA, SUB)

    def _figure(self, img, cam, idx, x, y, v, ran, t, arms_up=False, pose=None):
        """One player: a body leaning into its run, two legs in stride, two arms, a head. Sizes in metres, placed with
        three screen directions at his feet: one metre up, one metre the way he runs, one metre across the picture."""
        team, k = divmod(idx, 11)
        shirt, trim, sleeve, shorts, socks = KIT[team]
        if k == 0:
            shirt = trim = sleeve = KEEPER[team]; shorts = (30, 30, 34); socks = KEEPER[team]
        skin, hair = SKIN[(idx * 7) % len(SKIN)], HAIR[(idx * 5) % len(HAIR)]
        o = np.array(cam.pt((x, y, 0)))
        s = cam.px((x, y, 0.9))
        up = np.array(cam.pt((x, y, 1.0))) - o
        if arms_up:
            o = o + up * 0.22 * abs(math.sin(5.5 * t + idx * 1.9))        # those celebrating jump
        side = np.array([s, 0.0])
        leg_w, arm_w = max(1.6, 0.15 * s), max(1.3, 0.11 * s)
        seg, dot = self._seg, self._dot
        if pose and pose[0] == 'dive':                                 # a keeper at full stretch: (how far into it, which way along y)
            d, way = pose[1], pose[2]
            dv = np.array(cam.pt((x, y + way, 0))) - o
            fl = min(1.0, d)
            ang = math.radians(80) * ease(fl / 0.7)
            base = o + dv * (2.2 * ease(fl)) + up * (0.50 * math.sin(math.pi * fl) + 0.12 * ease(fl))
            ax = dv * math.sin(ang) + up * math.cos(ang)
            seg(img, base, base + ax * 0.50, socks, leg_w * 1.5); seg(img, base + ax * 0.5, base + ax * 0.88, skin, leg_w * 1.5)
            seg(img, base + ax * 0.82, base + ax * 0.98, shorts, 0.34 * s)
            seg(img, base + ax * 1.0, base + ax * 1.46, shirt, 0.36 * s)
            seg(img, base + ax * 1.44, base + ax * 2.12 + up * 0.06, shirt, arm_w * 1.3)
            dot(img, base + ax * 2.16 + up * 0.06, 0.09 * s, (250, 250, 250))                       # gloves
            dot(img, base + ax * 1.68, 0.125 * s, skin); dot(img, base + ax * 1.72 - dv * 0.02, 0.10 * s, hair)
            return
        speed = float(math.hypot(v[0], v[1]))
        run = min(1.0, speed / 6.0)
        if speed > 0.25:
            fw = np.array(cam.pt((x + v[0] / speed, y + v[1] / speed, 0))) - o
        else:
            fw = np.zeros(2)
        ph = ran * 2 * math.pi / 2.3 + idx
        lean = 0.18 * run
        B = lambda f, u, sd=0.0: o + fw * f + up * u + side * sd
        hip = B(0.0, 0.90)
        sh = B(0.56 * math.sin(lean), 0.90 + 0.56 * math.cos(lean))
        head = B(0.80 * math.sin(lean) + 0.02 * run, 0.90 + 0.80 * math.cos(lean))
        stride = 0.46 * run
        parts = []
        for leg in (0, 1):
            a = ph + math.pi * leg
            f = stride * math.sin(a)
            lift = 0.22 * run * max(0.0, math.cos(a))                 # the leg coming forward is off the ground
            sd = (0.085 if leg == 0 else -0.085) * (1 - 0.6 * run)
            if pose and pose[0] == 'kick' and leg == 0:                # the striking leg: back, then through the ball
                q = pose[1]
                f = -0.50 + 1.25 * ease(q); lift = 0.16 + 0.26 * ease(q) * (1 - 0.4 * ease((q - 0.7) / 0.3)); sd = 0.0
            foot = B(f, lift, sd)
            knee = B(f * 0.5 + 0.08 * run + 0.16 * run * max(0.0, math.cos(a)), 0.47 + lift * 0.6, sd * 0.8)
            parts.append((knee, foot))
        for knee, foot in parts:
            seg(img, hip, knee, skin, leg_w); seg(img, knee, foot, socks, leg_w)
            seg(img, foot, foot + fw * 0.10 + side * 0.03, (20, 20, 22), leg_w)
        seg(img, B(0.0, 0.80), B(0.01, 0.95), shorts, 0.33 * s)
        for arm in (0, 1):
            sgn = 1 if arm == 0 else -1
            a = ph + math.pi * (1 - arm)
            s0 = sh + side * (0.17 * sgn) * (1 - 0.5 * run) - up * 0.04
            if arms_up:
                hand = s0 + side * (0.20 * sgn) + up * (0.52 + 0.09 * math.sin(9 * t + idx * 1.3 + arm * 2))
                elbow = s0 + side * (0.22 * sgn) + up * 0.20
            else:
                swing = 0.30 * run * math.sin(a)
                hand = s0 + fw * swing + up * (-0.50 + 0.14 * run) + side * (0.05 * sgn)
                elbow = s0 + fw * (swing * 0.4 - 0.08 * run) + up * (-0.27) + side * (0.06 * sgn)
            seg(img, s0, elbow, sleeve, arm_w); seg(img, elbow, hand, skin, arm_w)
        seg(img, B(0.01, 0.98), sh - up * 0.06, shirt, 0.36 * s)
        if s > 14:
            seg(img, B(0.01, 1.0), sh - up * 0.10, trim, max(1.0, 0.09 * s))
        dot(img, head + up * 0.035 - fw * 0.03, 0.125 * s, hair)
        dot(img, head - up * 0.012 + fw * 0.03, 0.108 * s, skin)

    def _tier(self, img, cam, crowd, a, b, z0, z1, u0=0.0, u1=1.0, colour=None):
        """A wall standing on the ground line a-b from height z0 to z1, showing the crowd's columns u0..u1 or one
        colour. Whatever of it is behind the camera is cut off first: projected, it would land anywhere."""
        da = (np.array([a[0], a[1], z0]) - cam.pos) @ cam.f; db = (np.array([b[0], b[1], z0]) - cam.pos) @ cam.f
        near = 4.0
        if da < near and db < near:
            return
        ka = (near - da) / (db - da) if da < near else 0.0
        kb = (near - da) / (db - da) if db < near else 1.0
        pa, pb = a + (b - a) * ka, a + (b - a) * kb
        q = cam.poly([(pa[0], pa[1], z1), (pb[0], pb[1], z1), (pb[0], pb[1], z0), (pa[0], pa[1], z0)])
        if colour is not None:
            cv2.fillPoly(img, [q.astype(np.int32)], colour, cv2.LINE_AA)
            return
        ch, cw = crowd.shape[:2]
        x0, x1 = (u0 + (u1 - u0) * ka) * cw, (u0 + (u1 - u0) * kb) * cw
        src = crowd[:, int(min(x0, x1)):max(int(min(x0, x1)) + 2, int(max(x0, x1)))]
        if x1 < x0:
            src = src[:, ::-1]
        w = src.shape[1]
        M = cv2.getPerspectiveTransform(np.float32([[0, 0], [w, 0], [w, ch], [0, ch]]), q)
        cv2.warpPerspective(np.ascontiguousarray(src), M, (W, H), dst=img, flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_TRANSPARENT)

    def _net(self, img, cam, gx, sgn, hit):
        """A goal: posts, bar and a net of thin lines; `hit` = (y, z, how far it bulges) where a ball has just gone in."""
        y0, y1, hh, dep = 34 - 3.66, 34 + 3.66, 2.44, 2.2
        net = (205, 210, 210)
        def back(yy, zz):
            d = dep
            if hit:
                d += hit[2] * math.exp(-((yy - hit[0]) ** 2 + (zz - hit[1]) ** 2) / 1.6)
            return (gx + sgn * d, yy, zz)
        top = hh * 0.62
        ys = np.linspace(y0, y1, 13); zs = np.linspace(0, top, 5)
        for yy in ys:
            pts = [cam.pt((gx, yy, hh))] + [cam.pt(back(yy, zz)) for zz in zs[::-1]]
            for a, b in zip(pts, pts[1:]):
                self._seg(img, a, b, net, 1)
        for zz in zs:
            pts = [cam.pt(back(yy, zz)) for yy in ys]
            for a, b in zip(pts, pts[1:]):
                self._seg(img, a, b, net, 1)
        for yy in (y0, y1):                                           # the side nets
            for zz in zs[1:]:
                self._seg(img, cam.pt((gx, yy, zz * hh / top)), cam.pt((gx + sgn * dep, yy, zz)), net, 1)
        th = max(2, 0.13 * cam.px((gx, 34, 1)) * 1.6)
        for a, b in (((gx, y0, 0), (gx, y0, hh)), ((gx, y1, 0), (gx, y1, hh)), ((gx, y0, hh), (gx, y1, hh))):
            self._seg(img, cam.pt(a), cam.pt(b), (250, 250, 250), th)

    def _draw(self, cam, players, vel, ran, ball, t, arms=(), poses=None, excited=0.0, hit=None, trail=()):
        poses = poses or {}
        img = np.zeros((H, W, 3), np.uint8)
        img[:] = (14, 16, 26)
        crowd = self._crowd_now(t, excited)
        ch, cw = crowd.shape[:2]
        # the stands on the far side and behind the goals: two tiers of crowd, a roof above them with its lights
        glow = np.zeros((H // 4, W // 4), np.uint8)
        far = ((-14.0, LY + 9.0), (LX + 14.0, LY + 9.0), 0.0, 1.0, 4.0)
        ends = [((x, LY + 14.0), (x, -14.0), u0, u1, 4.0) for x, u0, u1 in ((LX + 11.0, 0.5, 1.0), (-11.0, 0.5, 0.0))
                if (x - cam.pos[0]) * (1 if x > 52 else -1) > 6]
        for a, b, u0, u1, step in [far] + ends:
            a, b = np.array(a), np.array(b)
            out = np.array([b[1] - a[1], a[0] - b[0]]); out = out / np.linalg.norm(out)
            if (a + out - np.array([52.5, 34.0])) @ out < 0:
                out = -out                                              # away from the pitch
            for z0, z1, back in ((1.2, 13.0, 0.0), (14.5, 30.0, step)):
                self._tier(img, cam, crowd, a + out * back, b + out * back, z0, z1, u0, u1)
            self._tier(img, cam, None, a + out * step, b + out * step, 30.0, 31.2, 0, 1, (40, 44, 56))
            n = int(np.linalg.norm(b - a) / 10.5)
            for i in range(n + 1):
                p3 = np.array([*(a + out * (step - 0.2) + (b - a) * (i + 0.5) / (n + 1)), 30.5])
                if (p3 - cam.pos) @ cam.f < 4:
                    continue
                p = cam.pt(p3)
                if -40 < p[0] < W + 40 and -40 < p[1] < H + 40:
                    r = max(2, int(0.5 * cam.px(p3)))
                    cv2.circle(img, (int(p[0]), int(p[1])), r, (255, 252, 236), -1, cv2.LINE_AA)
                    cv2.circle(glow, (int(p[0] / 4), int(p[1] / 4)), max(2, r), 255, -1, cv2.LINE_AA)
        cv2.fillPoly(img, [cam.poly([(-11, LY + 9, 0), (LX + 11, LY + 9, 0), (LX + 11, -12, 0), (-11, -12, 0)]).astype(np.int32)], (36, 108, 50), cv2.LINE_AA)
        for i in range(21):                                           # boards: blocks of colour, no names
            x0 = -3 + i * 5.3
            col = ((30, 60, 160), (235, 235, 235), (200, 50, 60), (240, 190, 40))[(i + int(t / 6)) % 4]
            cv2.fillPoly(img, [cam.poly([(x0, LY + 5, 0.95), (x0 + 5.1, LY + 5, 0.95), (x0 + 5.1, LY + 5, 0), (x0, LY + 5, 0)]).astype(np.int32)], col, cv2.LINE_AA)
        for i in range(20):                                           # mown stripes
            x0 = i * LX / 20
            cv2.fillPoly(img, [cam.poly([(x0, LY, 0), (x0 + LX / 20, LY, 0), (x0 + LX / 20, 0, 0), (x0, 0, 0)]).astype(np.int32)], GRASS[i % 2], cv2.LINE_AA)
        white = (236, 240, 236)
        def line(a, b, w=0.14):
            th = max(1.0, w * cam.px(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0)) * 1.3)
            self._seg(img, cam.pt((*a, 0)), cam.pt((*b, 0)), white, th)
        for a, b in (((0, 0), (LX, 0)), ((LX, 0), (LX, LY)), ((LX, LY), (0, LY)), ((0, LY), (0, 0)), ((52.5, 0), (52.5, LY))):
            line(a, b)
        for gx, sgn in ((0, 1), (LX, -1)):
            for depth, half in ((16.5, 20.16), (5.5, 9.16)):
                x1 = gx + sgn * depth
                line((gx, 34 - half), (x1, 34 - half)); line((x1, 34 - half), (x1, 34 + half)); line((x1, 34 + half), (gx, 34 + half))
            self._dot(img, cam.pt((gx + sgn * 11, 34, 0)), max(1.5, 0.12 * cam.px((gx + sgn * 11, 34, 0))), white)
            arc = [(gx + sgn * 11 + 9.15 * math.cos(a) * sgn, 34 + 9.15 * math.sin(a)) for a in np.linspace(-0.93, 0.93, 20)]
            for a, b in zip(arc, arc[1:]):
                line(a, b)
        circ = [(52.5 + 9.15 * math.cos(a), 34 + 9.15 * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 48)]
        for a, b in zip(circ, circ[1:]):
            line(a, b)
        # shadows: four floodlights, four faint shadows from every pair of feet and from the ball
        sh = np.zeros((H, W), np.uint8)
        for i in range(22):
            x, y = players[i]
            th = max(1.5, 0.30 * cam.px((x, y, 0)))
            for dx, dy in ((1.25, 0.55), (-1.25, 0.55), (0.9, -0.5), (-0.9, -0.5)):
                self._seg(sh, cam.pt((x, y, 0)), cam.pt((x + dx, y + dy, 0)), 150, th)
        bg = cam.pt((ball[0], ball[1], 0)); br = max(2.0, 0.21 * cam.px(ball) * 1.5)
        cv2.ellipse(sh, (int(bg[0] + br * 0.6), int(bg[1])), (int(br + 2), max(1, int(br * 0.5))), 0, 0, 360, 255, -1, cv2.LINE_AA)
        sh = cv2.GaussianBlur(sh, (0, 0), 1.2 * K)
        img = (img.astype(np.float32) * (1 - 0.34 * sh[..., None] / 255.0)).astype(np.uint8)
        for gx, sgn in ((0, -1), (LX, 1)):
            self._net(img, cam, gx, sgn, hit if hit and (hit[3] > 52) == (gx > 52) else None)
        order = sorted(range(22), key=lambda i: -players[i][1] if abs(cam.f[1]) > abs(cam.f[0]) else -(players[i][0] - cam.pos[0]) * cam.f[0])      # far first
        for i in order:
            team, k = divmod(i, 11)
            self._figure(img, cam, i, players[i][0], players[i][1], vel[i], ran[i], t, arms_up=(team in arms and k != 0), pose=poses.get(i))
        for j, tb in enumerate(trail):                                # a struck ball leaves a streak
            p = cam.pt(tb); a = 0.5 * (1 - j / max(1, len(trail)))
            ov = img.copy(); self._dot(ov, p, br * 0.9, (255, 255, 255)); img = cv2.addWeighted(ov, a, img, 1 - a, 0)
        b = cam.pt(ball)
        self._dot(img, b, br, (250, 250, 250))
        spin = (ball[0] + ball[1]) * 2.2
        if br > 3:
            for a in (0.0, 2.1, 4.2):
                self._dot(img, (b[0] + 0.55 * br * math.cos(spin + a), b[1] + 0.55 * br * math.sin(spin + a)), br * 0.26, (30, 30, 34))
        cv2.circle(img, (int(round(b[0] * 16)), int(round(b[1] * 16))), int(round(br * 16)), (40, 40, 40), 1, cv2.LINE_AA, SUB)
        # the picture as a camera gives it: light spilling from the floodlights, darker towards the corners
        g = cv2.resize(cv2.GaussianBlur(glow, (0, 0), 7), (W, H), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255
        out = img.astype(np.float32) * self._vig + g[..., None] * np.array([150, 150, 140], np.float32)
        return np.clip(out, 0, 255).astype(np.uint8)

    def _camera(self, focus, fov=23.0, tight=0.0):
        """The gantry camera on the near side. tight=1 aims straight at `focus` (close shots)."""
        cx = min(88.0, max(17.0, focus[0]))
        wide_target = (cx, 38.0 + (focus[1] - 34) * 0.35, 0.0)
        tx = wide_target[0] + (focus[0] - wide_target[0]) * tight
        ty = wide_target[1] + (focus[1] - wide_target[1]) * tight
        return Camera((cx * 0.8 + 52.5 * 0.2, -58.0, 25.0), (tx, ty, 0.0), fov)

    def _live(self, t):
        """The live picture at story time t."""
        g, hf, rp = self.t_goal, self.t_half, self.t_replay
        i = min(len(self.pos) - 1, max(0, int(round(t * self.fps))))
        players, vel, ran = self.pos[i], self.vel[i], self.run[i]
        ball = self.ball(t)
        back = [self.ball(t - d)[0] for d in (0.0, 0.3, 0.6, 0.9, 1.2)]      # the camera follows the ball a little late
        focus = (sum(back) / len(back), self.ball(t - 0.5)[1])
        fov, strap, arms, tight, poses, excited, hit, trail, shake = 23.0, None, (), 0.0, {}, 0.0, None, (), 0.0
        if t < hf - 3.0:
            score = (0, 1) if t >= g + 1.6 else (0, 0)
            clock = 340 - g + t                                        # the goal falls at 5:40
            c0, c1, spot = self.celebrate_a
            if g + 1.2 <= t <= c1:
                k = ease((t - g - 1.2) / 1.2) * (1 - ease((t - c1 + 1.0) / 1.0))
                focus = (focus[0] + (spot[0] - focus[0]) * k, focus[1] + (spot[1] - focus[1]) * k); fov = 23.0 - 13.5 * k; tight = k
                arms = (ARS,)
            if g + 0.3 <= t <= g + 5.0:
                strap = ((t - g - 0.3) / 4.7, 'ARSENAL   0 - 1', (190, 34, 44))
            if g - 0.38 <= t <= g + 2.4:                                # the keeper at full stretch, then back on his feet
                poses[PSG * 11 + 0] = ('dive', min(1.0, (t - g + 0.38) / 0.5) * (1 - ease((t - g - 1.6) / 0.8)), 1.0)
            if self.shot_a[0] <= t < g + 0.25:
                trail = [self.ball(t - d) for d in (0.03, 0.06, 0.09, 0.12) if t - d >= self.shot_a[0]]
            if t >= g:
                excited = math.exp(-(t - g) / 3.0) if t < g + 9 else 0.0
                hit = (self.shot_a[2][1], self.shot_a[2][2], 1.1 * math.exp(-3.2 * (t - g)) * math.cos(13 * (t - g)), LX)
                shake = math.exp(-3.5 * (t - g))
        else:
            score = (0, 1) if t < rp else (1, 1)
            clock = 61 * 60 + 5 + (t - hf) if t < rp else 65 * 60 + 20 + (t - rp - self.REPLAY)
            c0, c1, spot = self.celebrate_p
            if rp <= t <= c1:
                k = 1 - ease((t - c1 + 1.0) / 1.0)
                focus = (focus[0] + (spot[0] - focus[0]) * k, focus[1] + (spot[1] - focus[1]) * k); fov = 23.0 - 13.5 * k; tight = k
                arms = (PSG,)
                excited = 0.8 * (1 - ease((t - c1 + 2.0) / 2.0))
            if rp + self.REPLAY <= t <= rp + self.REPLAY + 3.8:
                strap = ((t - rp - self.REPLAY) / 3.8, 'PARIS   1 - 1', (24, 36, 110))
        cam = self._camera(focus, fov, tight)
        img = self._draw(cam, players, vel, ran, ball, t, arms, poses, excited, hit, trail)
        if shake > 0.02:
            M = np.float32([[1, 0, 7 * K * shake * math.sin(41 * t)], [0, 1, 5 * K * shake * math.cos(33 * t)]])
            img = cv2.warpAffine(img, M, (W, H), borderMode=cv2.BORDER_REPLICATE)
        mm, ss = divmod(int(clock), 60)
        return self._scoreboard(img, f'{mm}:{ss:02d}', score, None, strap)

    REPLAY = 5.6           # how long the slowed replay of the penalty lasts
    WIPE = 0.32            # half the length of the change of picture when it ends

    def _replay(self, t):
        """The penalty again, slowed, from a camera behind the taker."""
        rp = self.t_replay
        k = min(1.0, max(0.0, (t - rp) / self.REPLAY))
        i = min(len(self.pos) - 1, max(0, int(round(rp * self.fps))))
        players = np.array(self.pos[i]); vel = np.zeros((22, 2), np.float32); ran = np.array(self.run[i])
        self._penalty(1.0, players)
        taker, keeper = PSG * 11 + 9, ARS * 11 + 0
        kick, into = 0.44, 0.60
        r = ease(k / 0.42)
        players[taker] = (94.0 - 4.5 + 3.9 * r, 34.0 - 1.2 + 1.0 * r)
        ran[taker] = 4.05 * r
        poses, arms, hit, trail = {}, (), None, ()
        if 0.02 < k < 0.42:
            vel[taker] = (5.2, 1.3)
        if 0.36 <= k <= 0.60:
            poses[taker] = ('kick', (k - 0.36) / 0.14)
        if k < kick:
            ball = (94.0, 34.0, 0.0)
        else:
            f = min(1.0, (k - kick) / (into - kick))
            pos = lambda f: (94.0 + 11.9 * f, 34.0 - 3.0 * f, 0.2 + 0.9 * math.sin(math.pi * f * 0.8))
            ball = pos(f)
            if f < 1.0:
                trail = [pos(max(0.0, f - d)) for d in (0.05, 0.10, 0.15)]
            else:
                tau = (k - into) * self.REPLAY * 0.5                    # slowed by half
                hit = (31.0, 0.75, 1.2 * math.exp(-3.0 * tau) * math.cos(12 * tau), LX)
                ball = (105.9 + 0.35 * math.exp(-3.0 * tau), 31.0, max(0.11, 0.75 * math.exp(-2.5 * tau)))
            poses[keeper] = ('dive', (k - kick) / 0.20, 1.0)            # the keeper goes the wrong way
        if k > 0.66:
            arms = (PSG,)
        cam = Camera((74.0 - 2.2 * k, 28.3, 7.2 - 0.8 * k), (104.0, 34.0, 1.2), 30.0 - 5.0 * k)     # behind the taker, a little to one side
        img = self._draw(cam, players, vel, ran, ball, t, arms, poses, 0.9 * ease((k - into) / 0.08), hit, trail)
        return self._scoreboard(img, '65:20', (1, 1), 'REPLAY')

    def frame(self, t):
        """The broadcast picture at story time t (seconds): RGB uint8."""
        rp, end = self.t_replay, self.t_replay + self.REPLAY
        if t < rp:
            return self._live(t)
        if t < end - self.WIPE:
            return self._replay(t)
        if t > end + self.WIPE:
            return self._live(t)
        # back to the live picture: a slanted band crosses the screen and takes the replay away with it
        w = (t - (end - self.WIPE)) / (2 * self.WIPE)
        a, b = self._replay(t), self._live(max(t, end))
        edge = (-0.35 + 1.75 * ease(w)) * W
        v = self._slant
        out = np.where((v < edge - 70 * K)[..., None], b, a)
        out[(v >= edge - 70 * K) & (v < edge)] = (214, 36, 48)
        out[(v >= edge - 82 * K) & (v < edge - 70 * K)] = (250, 250, 250)
        return out


def _lens():
    j, i = np.mgrid[0:H, 0:W].astype(np.float32)
    r2 = ((i - W / 2) / (W / 2)) ** 2 + ((j - H / 2) / (H / 2)) ** 2
    return (1.04 - 0.16 * r2)[..., None].astype(np.float32), (i - 0.35 * j).astype(np.float32)

Match._vig, Match._slant = _lens()


if __name__ == '__main__':
    out = sys.argv[1]
    ts = [float(x) for x in sys.argv[2:]]
    m = Match(t_goal=54.5, t_second_half=71.1, t_away=86.0, t_replay=104.3, t_end=126.2)
    cols = 3; rows = (len(ts) + cols - 1) // cols
    sheet = Image.new('RGB', (cols * 640, rows * 360))
    for k, t in enumerate(ts):
        im = Image.fromarray(m.frame(t)).resize((640, 360), Image.LANCZOS)
        ImageDraw.Draw(im).text((8, 336), f't = {t:.1f} s', fill=(255, 255, 0))
        sheet.paste(im, ((k % cols) * 640, (k // cols) * 360))
    sheet.save(out)
