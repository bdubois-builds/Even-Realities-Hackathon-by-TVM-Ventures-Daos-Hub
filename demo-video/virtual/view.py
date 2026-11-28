"""Turns the rendered panorama into what the viewer sees for a given head direction, with the monitor showing a picture,
and gives every frame the look of a camera: focus, light spilling from the lamps, darker corners, a little grain."""
import math, os
import numpy as np
import cv2

import geom

W, H = 1920, 1080
HEAD, SCREEN_C = np.array(geom.HEAD), np.array(geom.SCREEN_C)
SCREEN_W, SCREEN_H, SCREEN_TILT = geom.SCREEN_W, geom.SCREEN_H, geom.SCREEN_TILT


def rot(yaw, pitch, roll):
    """World direction of the camera's right, up and forward axes. Angles in degrees: yaw to the right, pitch up."""
    y, p, r = math.radians(yaw), math.radians(pitch), math.radians(roll)
    fwd = np.array([math.sin(y) * math.cos(p), math.cos(y) * math.cos(p), math.sin(p)])
    right0 = np.array([math.cos(y), -math.sin(y), 0.0])
    up0 = np.cross(right0, fwd)
    right = right0 * math.cos(r) + up0 * math.sin(r)
    up = np.cross(right, fwd)
    return right, up, fwd


def _monitor():
    ct, st = math.cos(SCREEN_TILT), math.sin(SCREEN_TILT)
    ux, uz = np.array([1.0, 0, 0]), np.array([0.0, st, ct])               # the picture's own right and up
    face = SCREEN_C + np.array([0.0, -0.002 * ct, 0.002 * st])
    return [face + ux * sx * SCREEN_W / 2 + uz * sz * SCREEN_H / 2 for sx, sz in ((-1, 1), (1, 1), (1, -1), (-1, -1))]


def _phone():
    c, a = np.array(geom.PHONE_C) + np.array([0, 0, 0.0055]), geom.PHONE_ROT
    ux, uy = np.array([math.cos(a), math.sin(a), 0]), np.array([-math.sin(a), math.cos(a), 0])
    w, h = geom.PHONE_W - 0.008, geom.PHONE_H - 0.008
    return [c + ux * sx * w / 2 + uy * sy * h / 2 for sx, sy in ((-1, 1), (1, 1), (1, -1), (-1, -1))]


MONITOR, PHONE = _monitor(), _phone()          # corners in the room: top-left, top-right, bottom-right, bottom-left


class Pano:
    def __init__(self, folder, lon=geom.PANO_LON, lat=geom.PANO_LAT):
        self.room = np.load(os.path.join(folder, 'pano-room.npy')).astype(np.float32)
        self.screen = np.load(os.path.join(folder, 'pano-screen.npy')).astype(np.float32)
        dp = os.path.join(folder, 'pano-depth.npy')
        self.depth = np.ascontiguousarray(np.load(dp)[..., 0].astype(np.float32)) if os.path.exists(dp) else None
        self.lon, self.lat = lon, lat
        self.h, self.w = self.room.shape[:2]
        j, i = np.mgrid[0:H, 0:W].astype(np.float32)
        self.gx, self.gy = i - (W - 1) / 2, (H - 1) / 2 - j

    def look(self, yaw, pitch, roll=0.0, fov=82.0):
        """The two light passes and the distances as seen with the head turned (scene-linear float images)."""
        f = (W / 2) / math.tan(math.radians(fov) / 2)
        right, up, fwd = rot(yaw, pitch, roll)
        d = self.gx[..., None] * right + self.gy[..., None] * up + f * fwd
        lon = np.degrees(np.arctan2(d[..., 0], d[..., 1]))
        lat = np.degrees(np.arctan2(d[..., 2], np.hypot(d[..., 0], d[..., 1])))
        mx = ((lon - self.lon[0]) / (self.lon[1] - self.lon[0]) * self.w - 0.5).astype(np.float32)
        my = ((self.lat[1] - lat) / (self.lat[1] - self.lat[0]) * self.h - 0.5).astype(np.float32)
        a = cv2.remap(self.room, mx, my, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        b = cv2.remap(self.screen, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        z = cv2.remap(self.depth, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) if self.depth is not None else None
        return a, b, z, (right, up, fwd, f)

    @staticmethod
    def quad(cam, corners):
        """Pixel positions of four points of the room, or None if one of them is behind the viewer."""
        right, up, fwd, f = cam
        pts = []
        for c in corners:
            p = c - HEAD
            x, y, z = p @ right, p @ up, p @ fwd
            if z <= 0.05:
                return None
            pts.append(((W - 1) / 2 + f * x / z, (H - 1) / 2 - f * y / z))
        return np.float32(pts)


def tonemap(lin, exposure=1.0):
    """Scene-linear to display: a filmic curve (Narkowicz' ACES fit) and the sRGB transfer."""
    x = np.maximum(lin * exposure, 0)
    x = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def to_linear(srgb8):
    x = srgb8.astype(np.float32) / 255
    return np.where(x <= 0.04045, x / 12.92, np.power((x + 0.055) / 1.055, 2.4))


def _put(img, picture_lin, quad, soft=False):
    """Lays a picture over the frame, its corners on `quad`."""
    ph, pw = picture_lin.shape[:2]
    M = cv2.getPerspectiveTransform(np.float32([[0, 0], [pw, 0], [pw, ph], [0, ph]]), quad)
    warped = cv2.warpPerspective(picture_lin, M, (W, H), flags=cv2.INTER_AREA if not soft else cv2.INTER_LINEAR)
    mask = cv2.warpPerspective(np.ones((ph, pw), np.float32), M, (W, H), flags=cv2.INTER_LINEAR)[..., None]
    return img * (1 - mask) + warped * mask, mask


def compose(pano, picture, yaw, pitch, roll=0.0, fov=82.0, glow=1.0, bright=1.7, phone=None):
    """One frame, scene-linear: the room lit by its lamps and by the monitor showing `picture` (RGB uint8, any size).
    `phone` = (picture, level 0..1) lights the screen of the phone lying on the desk. Also returns the distances."""
    room, scr, depth, cam = pano.look(yaw, pitch, roll, fov)
    lin_pic = to_linear(picture)
    tint = lin_pic.reshape(-1, 3).mean(0) * bright
    img = room + scr * tint * glow
    q = pano.quad(cam, MONITOR)
    if q is not None:
        img, _ = _put(img, lin_pic * bright + 0.004, q)                 # + a little of the panel's own glare
    if phone is not None and phone[1] > 0.01:
        q = pano.quad(cam, PHONE)
        if q is not None and (q.min() > -200) and q[:, 0].max() < W + 200 and q[:, 1].max() < H + 200:
            lit = to_linear(phone[0]) * (1.5 * phone[1])
            img, mask = _put(img, lit, q, soft=True)
            halo = cv2.GaussianBlur(mask, (0, 0), 26)                    # its light on the desk around it
            img += halo[..., None] * lit.reshape(-1, 3).mean(0) * 0.8
    return img, depth


_J, _I = np.mgrid[0:H, 0:W].astype(np.float32)
_R2 = (((_I - W / 2) / (W / 2)) ** 2 + ((_J - H / 2) / (H / 2)) ** 2) / 2
VIGNETTE = (1.0 - 0.30 * _R2 ** 1.3)[..., None].astype(np.float32)
_rng = np.random.default_rng(5)
GRAIN = [cv2.GaussianBlur(_rng.normal(0, 1, (H, W)).astype(np.float32), (0, 0), 0.7)[..., None] for _ in range(6)]


def finish(lin, depth=None, focus=1.25, exposure=1.0, frame=0, blur=7.0, over=()):
    """From scene-linear light to the finished frame (RGB uint8): what is nearer or further than `focus` (metres) goes
    soft, the layers in `over` (light and coverage, already soft) are laid on, bright lamps spill light around them,
    the corners darken, and a fine grain covers everything."""
    if depth is not None:
        coc = np.clip(np.abs(1.0 / np.maximum(depth, 0.2) - 1.0 / focus) * blur, 0, 5.0)[..., None]
        b1 = cv2.GaussianBlur(lin, (0, 0), 2.2)
        small = cv2.resize(lin, (W // 2, H // 2), interpolation=cv2.INTER_AREA)
        b2 = cv2.resize(cv2.GaussianBlur(small, (0, 0), 2.6), (W, H), interpolation=cv2.INTER_LINEAR)
        k1 = np.clip(coc / 2.2, 0, 1); k2 = np.clip((coc - 2.2) / 2.8, 0, 1)
        lin = (lin * (1 - k1) + b1 * k1) * (1 - k2) + b2 * k2
    for layer in over:
        if layer is not None:
            lin = lin * (1 - layer[..., 3:4]) + layer[..., :3]
    hot = cv2.resize(np.clip(lin - 1.0, 0, 6.0), (W // 4, H // 4), interpolation=cv2.INTER_AREA)
    halo = cv2.GaussianBlur(hot, (0, 0), 5) * 0.07 + cv2.GaussianBlur(hot, (0, 0), 22) * 0.04
    lin = (lin + cv2.resize(halo, (W, H), interpolation=cv2.INTER_LINEAR)) * VIGNETTE
    x = tonemap(lin, exposure)
    lum = x.mean(2, keepdims=True)
    x = x + (x - 0.5) * 0.06 * (1 - np.abs(2 * x - 1))                   # a touch more contrast in the middle tones
    x = x * (1 + np.array([0.020, 0.0, -0.030], np.float32) * lum) + np.array([-0.004, 0.003, 0.010], np.float32) * (1 - lum) ** 2
    x = x + GRAIN[frame % len(GRAIN)] * (0.011 * (1.15 - lum))
    return (np.clip(x, 0, 1) * 255 + 0.5).astype(np.uint8)


if __name__ == '__main__':
    import sys
    from PIL import Image
    folder, out = sys.argv[1], sys.argv[2]
    p = Pano(folder)
    pic = np.zeros((540, 960, 3), np.uint8); pic[:] = (30, 150, 60); pic[:200] = (90, 90, 140); pic[20:60, 30:330] = (240, 240, 240)
    ph = np.zeros((620, 300, 3), np.uint8); ph[:] = (40, 60, 110); ph[80:200, 20:280] = (235, 235, 240)
    views = [(-12, -6.5, 0), (0, 62, 4), (38, -4, 0), (-22, -16, -2)]
    sheet = Image.new('RGB', (W, H))
    for k, (yaw, pitch, roll) in enumerate(views):
        lin, depth = compose(p, pic, yaw, pitch, roll, 80, phone=(ph, 1.0))
        im = Image.fromarray(finish(lin, depth, frame=k)).resize((960, 540), Image.LANCZOS)
        sheet.paste(im, ((k % 2) * 960, (k // 2) * 540))
    sheet.save(out)
