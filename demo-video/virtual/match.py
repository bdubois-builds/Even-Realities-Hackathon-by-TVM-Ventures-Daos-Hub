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

W, H = 960, 540
LX, LY = 105.0, 68.0
PSG, ARS = 0, 1
KIT = {PSG: ((34, 44, 96), (200, 40, 50)), ARS: ((210, 38, 44), (245, 245, 245))}     # shirt, trim  (RGB)
KEEPER = {PSG: (240, 200, 40), ARS: (60, 200, 120)}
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
        tch3 = self._open_play(rp + 11.0, end + 6, ARS, (35, 70), right2, start=(52.5, 34))
        self.touch1 = tch
        self.touch2 = tch2
        self.touch3 = tch3
        self.celebrate_a = (g + 0.5, g + 7.5, (99.0, 7.0))
        self.restart_a = g + 9.5
        self.celebrate_p = (rp + 4.0, rp + 9.0, (98.0, 8.0))
        self.restart_p = rp + 11.0
        # step the 22 players forward from before the start, so that every frame is a moment of one continuous match
        n = int((end + 8) * self.fps) + 1
        self.pos = np.zeros((n, 22, 2), np.float32)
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
            cur = cur + step / dist * speed / self.fps
            if i >= 0:
                self.pos[i] = cur

    def _touches(self, t):
        if t < self.t_half - 3.0:
            return self.touch1
        return self.touch2 if t < self.t_replay + 10.0 else self.touch3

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
        if g - 0.7 <= t <= g + 1.0:                                   # the keeper goes the right way, too late
            tgt[PSG * 11 + 0] = (104.0, 35.2)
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
        tgt[ARS * 11 + 0] = (104.6, 34.0 + 2.6 * ease((k - 0.75) / 0.25))          # the keeper goes the wrong way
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
        rng = np.random.default_rng(3)
        h, w = 96, 1400
        img = np.zeros((h, w, 3), np.uint8)
        base = rng.integers(40, 110, (h, w, 1), dtype=np.uint8)
        img[:] = base
        for x0, x1, col in ((0, 520, (40, 60, 150)), (520, 880, (120, 120, 130)), (880, 1400, (190, 50, 55))):
            m = rng.random((h, x1 - x0)) < 0.55
            block = img[:, x0:x1]
            block[m] = (block[m] * 0.35 + np.array(col) * 0.65).astype(np.uint8)
        dots = rng.random((h, w)) < 0.07
        img[dots] = (235, 225, 210)
        img[::12] = (img[::12] * 0.55).astype(np.uint8)              # the rows of seats
        return img

    def _scoreboard(self, img, clock, score, tag=None, strap=None):
        im = Image.fromarray(img)
        d = ImageDraw.Draw(im, 'RGBA')
        x, y = 26, 22
        d.rounded_rectangle((x, y, x + 86, y + 34), 6, fill=(245, 245, 245, 235))
        d.text((x + 43, y + 17), clock, font=font(20), fill=(20, 24, 40), anchor='mm')
        d.rounded_rectangle((x + 92, y, x + 300, y + 34), 6, fill=(24, 30, 70, 235))
        d.text((x + 128, y + 17), 'PSG', font=font(19), fill=(255, 255, 255), anchor='mm')
        d.text((x + 196, y + 17), f'{score[0]}  {score[1]}', font=font(21), fill=(255, 255, 255), anchor='mm')
        d.text((x + 264, y + 17), 'ARS', font=font(19), fill=(255, 255, 255), anchor='mm')
        d.text((x + 2, y + 44), 'FINAL', font=font(13, 'Inter-SemiBold'), fill=(255, 255, 255, 200))
        if tag:
            tw = d.textlength(tag, font=font(20))
            d.rounded_rectangle((W - 40 - tw - 24, 22, W - 28, 58), 6, fill=(220, 40, 50, 240))
            d.text((W - 28 - 12 - tw / 2, 40), tag, font=font(20), fill=(255, 255, 255), anchor='mm')
        if strap:
            k, text, col = strap
            wbar = int(520 * ease(k / 0.25))
            d.rectangle((W / 2 - wbar / 2, H - 96, W / 2 + wbar / 2, H - 44), fill=(*col, 235))
            if k > 0.2:
                d.text((W / 2, H - 70), text, font=font(28), fill=(255, 255, 255), anchor='mm')
        return np.asarray(im)

    def _figure(self, img, cam, x, y, shirt, trim, lean=0.0, arms_up=False):
        foot = cam.pt((x, y, 0)); s = cam.px((x, y, 0.9))
        hgt = 1.82 * s; wid = max(2.0, 0.52 * s)
        cx = foot[0] + lean * hgt
        cv2.ellipse(img, (int(foot[0] + 0.25 * hgt), int(foot[1])), (int(max(2, 0.42 * hgt)), int(max(1, 0.10 * hgt))), 0, 0, 360, (26, 86, 40), -1, cv2.LINE_AA)
        top = foot[1] - hgt
        cv2.line(img, (int(foot[0]), int(foot[1])), (int(cx), int(foot[1] - 0.45 * hgt)), (245, 245, 245), max(1, int(wid * 0.55)), cv2.LINE_AA)   # socks and shorts
        cv2.line(img, (int(cx), int(foot[1] - 0.42 * hgt)), (int(cx), int(top + 0.24 * hgt)), shirt, max(2, int(wid)), cv2.LINE_AA)
        if wid > 3:
            cv2.line(img, (int(cx), int(foot[1] - 0.60 * hgt)), (int(cx), int(top + 0.42 * hgt)), trim, max(1, int(wid * 0.28)), cv2.LINE_AA)
        if arms_up and wid > 2.5:
            for sgn in (-1, 1):
                cv2.line(img, (int(cx), int(top + 0.30 * hgt)), (int(cx + sgn * 0.26 * hgt), int(top + 0.02 * hgt)), shirt, max(1, int(wid * 0.4)), cv2.LINE_AA)
        cv2.circle(img, (int(cx), int(top + 0.12 * hgt)), max(1, int(0.115 * hgt)), (214, 168, 132), -1, cv2.LINE_AA)

    def _draw(self, cam, players, ball, t, arms=()):
        img = np.zeros((H, W, 3), np.uint8)
        img[:] = (22, 26, 40)
        # the far stand: two tiers of crowd, and a row of boards along the touchline
        for z0, z1, y in ((1.2, 13.0, LY + 9.0), (14.5, 30.0, LY + 13.0)):
            q = cam.poly([(-12, y, z1), (LX + 12, y, z1), (LX + 12, y, z0), (-12, y, z0)])
            M = cv2.getPerspectiveTransform(np.float32([[0, 0], [1400, 0], [1400, 96], [0, 96]]), q)
            cv2.warpPerspective(self.crowd, M, (W, H), dst=img, flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_TRANSPARENT)
        for x in (LX + 11.0, -11.0):                                  # the stands behind the goals
            if (x - cam.pos[0]) * (1 if x > 0 else -1) > 6:
                for z0, z1, dx in ((1.2, 12.0, 0.0), (13.5, 28.0, 4.0)):
                    xx = x + dx * (1 if x > 0 else -1)
                    q = cam.poly([(xx, LY + 14, z1), (xx, -14, z1), (xx, -14, z0), (xx, LY + 14, z0)])
                    M = cv2.getPerspectiveTransform(np.float32([[0, 0], [700, 0], [700, 96], [0, 96]]), q)
                    cv2.warpPerspective(self.crowd[:, 700:] if x > 0 else self.crowd[:, :700], M, (W, H), dst=img, flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_TRANSPARENT)
        cv2.fillPoly(img, [cam.poly([(-11, LY + 9, 0), (LX + 11, LY + 9, 0), (LX + 11, -12, 0), (-11, -12, 0)]).astype(np.int32)], (38, 112, 52), cv2.LINE_AA)
        for i in range(21):                                           # boards: blocks of colour, no names
            x0 = -3 + i * 5.3
            col = ((30, 60, 160), (235, 235, 235), (200, 50, 60), (240, 190, 40))[i % 4]
            cv2.fillPoly(img, [cam.poly([(x0, LY + 5, 0.95), (x0 + 5.1, LY + 5, 0.95), (x0 + 5.1, LY + 5, 0), (x0, LY + 5, 0)]).astype(np.int32)], col, cv2.LINE_AA)
        for i in range(20):                                           # mown stripes
            x0 = i * LX / 20
            cv2.fillPoly(img, [cam.poly([(x0, LY, 0), (x0 + LX / 20, LY, 0), (x0 + LX / 20, 0, 0), (x0, 0, 0)]).astype(np.int32)], GRASS[i % 2], cv2.LINE_AA)
        white = (236, 240, 236)
        def line(a, b, w=0.14):
            pa, pb = cam.pt((*a, 0)), cam.pt((*b, 0))
            th = max(1, int(round(w * cam.px(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0)) * 1.3)))
            cv2.line(img, (int(pa[0]), int(pa[1])), (int(pb[0]), int(pb[1])), white, th, cv2.LINE_AA)
        for a, b in (((0, 0), (LX, 0)), ((LX, 0), (LX, LY)), ((LX, LY), (0, LY)), ((0, LY), (0, 0)), ((52.5, 0), (52.5, LY))):
            line(a, b)
        for gx, sgn in ((0, 1), (LX, -1)):
            for depth, half in ((16.5, 20.16), (5.5, 9.16)):
                x1 = gx + sgn * depth
                line((gx, 34 - half), (x1, 34 - half)); line((x1, 34 - half), (x1, 34 + half)); line((x1, 34 + half), (gx, 34 + half))
            spot = cam.pt((gx + sgn * 11, 34, 0)); cv2.circle(img, (int(spot[0]), int(spot[1])), 2, white, -1, cv2.LINE_AA)
            arc = [(gx + sgn * 11 + 9.15 * math.cos(a) * sgn, 34 + 9.15 * math.sin(a)) for a in np.linspace(-0.93, 0.93, 16)]
            for a, b in zip(arc, arc[1:]):
                line(a, b)
        circ = [(52.5 + 9.15 * math.cos(a), 34 + 9.15 * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 40)]
        for a, b in zip(circ, circ[1:]):
            line(a, b)
        # the goals: posts, bar, and a net of thin lines
        for gx, sgn in ((0, -1), (LX, 1)):
            y0, y1, hh, dep = 34 - 3.66, 34 + 3.66, 2.44, 2.2
            net = (200, 205, 205)
            for yy in np.linspace(y0, y1, 9):
                for a, b in (((gx, yy, hh), (gx + sgn * dep, yy, hh * 0.55)), ((gx + sgn * dep, yy, hh * 0.55), (gx + sgn * dep, yy, 0))):
                    pa, pb = cam.pt(a), cam.pt(b); cv2.line(img, (int(pa[0]), int(pa[1])), (int(pb[0]), int(pb[1])), net, 1, cv2.LINE_AA)
            for zz in np.linspace(0, hh * 0.55, 4):
                pa, pb = cam.pt((gx + sgn * dep, y0, zz)), cam.pt((gx + sgn * dep, y1, zz)); cv2.line(img, (int(pa[0]), int(pa[1])), (int(pb[0]), int(pb[1])), net, 1, cv2.LINE_AA)
            th = max(2, int(0.14 * cam.px((gx, 34, 1)) * 1.8))
            for a, b in (((gx, y0, 0), (gx, y0, hh)), ((gx, y1, 0), (gx, y1, hh)), ((gx, y0, hh), (gx, y1, hh))):
                pa, pb = cam.pt(a), cam.pt(b); cv2.line(img, (int(pa[0]), int(pa[1])), (int(pb[0]), int(pb[1])), (250, 250, 250), th, cv2.LINE_AA)
        order = sorted(range(22), key=lambda i: -players[i][1])       # far side first
        for i in order:
            team, k = divmod(i, 11)
            shirt, trim = KIT[team]
            if k == 0:
                shirt, trim = KEEPER[team], KEEPER[team]
            self._figure(img, cam, players[i][0], players[i][1], shirt, trim, arms_up=(team in arms and k != 0))
        b = cam.pt(ball); g = cam.pt((ball[0], ball[1], 0)); r = max(2, int(round(0.20 * cam.px(ball) * 1.5)))
        cv2.ellipse(img, (int(g[0] + r), int(g[1])), (r + 1, max(1, r // 2)), 0, 0, 360, (26, 86, 40), -1, cv2.LINE_AA)
        cv2.circle(img, (int(b[0]), int(b[1])), r, (250, 250, 250), -1, cv2.LINE_AA)
        cv2.circle(img, (int(b[0]), int(b[1])), r, (40, 40, 40), 1, cv2.LINE_AA)
        return img

    def _camera(self, focus, fov=27.0, tight=0.0):
        """The gantry camera on the near side. tight=1 aims straight at `focus` (close shots)."""
        cx = min(88.0, max(17.0, focus[0]))
        wide_target = (cx, 30.0 + (focus[1] - 34) * 0.35, 0.0)
        tx = wide_target[0] + (focus[0] - wide_target[0]) * tight
        ty = wide_target[1] + (focus[1] - wide_target[1]) * tight
        return Camera((cx * 0.8 + 52.5 * 0.2, -58.0, 34.0), (tx, ty, 0.0), fov)

    def frame(self, t):
        """The broadcast picture at story time t (seconds): RGB uint8, 960x540."""
        g, hf, rp = self.t_goal, self.t_half, self.t_replay
        i = min(len(self.pos) - 1, max(0, int(round(t * self.fps))))
        players = self.pos[i]
        ball = self.ball(t)
        # a camera that follows the ball a little late
        back = [self.ball(t - d)[0] for d in (0.0, 0.3, 0.6, 0.9, 1.2)]
        focus = (sum(back) / len(back), self.ball(t - 0.5)[1])
        fov, tag, strap, arms, tight, cam = 27.0, None, None, (), 0.0, None
        if t < hf - 3.0:
            score = (0, 1) if t >= g + 1.6 else (0, 0)
            clock = 340 - g + t                                        # the goal falls at 5:40
            c0, c1, spot = self.celebrate_a
            if g + 1.2 <= t <= c1:
                k = ease((t - g - 1.2) / 1.2) * (1 - ease((t - c1 + 1.0) / 1.0))
                focus = (focus[0] + (spot[0] - focus[0]) * k, focus[1] + (spot[1] - focus[1]) * k); fov = 27.0 - 17.0 * k; tight = k
                arms = (ARS,)
            if g + 0.3 <= t <= g + 5.0:
                strap = ((t - g - 0.3) / 4.7, 'GOAL   ARSENAL   0 - 1', (190, 34, 44))
        elif t < rp or t >= rp + 5.4:
            score = (0, 1) if t < rp else (1, 1)
            clock = 61 * 60 + 5 + (t - hf) if t < rp else 65 * 60 + 20 + (t - rp - 5.4)
            c0, c1, spot = self.celebrate_p
            if t >= rp and t <= c1:
                k = 1 - ease((t - c1 + 1.0) / 1.0)
                focus = (focus[0] + (spot[0] - focus[0]) * k, focus[1] + (spot[1] - focus[1]) * k); fov = 27.0 - 17.0 * k; tight = k
                arms = (PSG,)
            if rp + 5.4 <= t <= rp + 9.0:
                strap = ((t - rp - 5.4) / 3.6, 'GOAL   PARIS   1 - 1', (24, 36, 110))
        else:
            # the replay: the penalty again, slowed, from a closer camera
            k = (t - rp) / 5.4
            run = ease(k / 0.52)
            tgt = np.array(players)
            self._penalty(run, tgt)
            tgt[PSG * 11 + 9] = (94.0 - 4.5 + 3.9 * ease(k / 0.42), 34.0 - 1.2 + 1.0 * ease(k / 0.42))
            players = tgt
            kick = 0.44
            if k < kick:
                ball = (94.0, 34.0, 0.0)
            else:
                f = min(1.0, (k - kick) / 0.16)
                ball = (94.0 + 11.9 * f, 34.0 - 3.0 * f, 0.2 + 0.9 * math.sin(math.pi * f * 0.8))
                if k > 0.66:
                    arms = (PSG,)
            tag = 'REPLAY'
            cam = Camera((74.0 - 2.0 * k, 28.5, 7.5), (104.0, 34.2, 1.0), 30.0 - 4.0 * k)     # behind the taker, a little to one side
            score, clock = (1, 1), 65 * 60 + 20
        if cam is None:
            cam = self._camera(focus, fov, tight)
        img = self._draw(cam, players, ball, t, arms)
        mm, ss = divmod(int(clock), 60)
        return self._scoreboard(img, f'{mm}:{ss:02d}', score, tag, strap)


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
