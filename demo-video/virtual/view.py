"""Turns the rendered panorama into what the viewer sees for a given head direction, with the monitor showing a picture."""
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


class Pano:
    def __init__(self, folder, lon=geom.PANO_LON, lat=geom.PANO_LAT):
        self.room = np.load(os.path.join(folder, 'pano-room.npy')).astype(np.float32)
        self.screen = np.load(os.path.join(folder, 'pano-screen.npy')).astype(np.float32)
        self.lon, self.lat = lon, lat
        self.h, self.w = self.room.shape[:2]
        j, i = np.mgrid[0:H, 0:W].astype(np.float32)
        self.gx, self.gy = i - (W - 1) / 2, (H - 1) / 2 - j

    def look(self, yaw, pitch, roll=0.0, fov=82.0):
        """The two light passes as seen with the head turned (scene-linear float images)."""
        f = (W / 2) / math.tan(math.radians(fov) / 2)
        right, up, fwd = rot(yaw, pitch, roll)
        d = self.gx[..., None] * right + self.gy[..., None] * up + f * fwd
        lon = np.degrees(np.arctan2(d[..., 0], d[..., 1]))
        lat = np.degrees(np.arctan2(d[..., 2], np.hypot(d[..., 0], d[..., 1])))
        mx = ((lon - self.lon[0]) / (self.lon[1] - self.lon[0]) * self.w - 0.5).astype(np.float32)
        my = ((self.lat[1] - lat) / (self.lat[1] - self.lat[0]) * self.h - 0.5).astype(np.float32)
        a = cv2.remap(self.room, mx, my, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        b = cv2.remap(self.screen, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        return a, b, (right, up, fwd, f)

    @staticmethod
    def screen_quad(cam):
        """Pixel positions of the monitor picture's corners: top-left, top-right, bottom-right, bottom-left."""
        right, up, fwd, f = cam
        ct, st = math.cos(SCREEN_TILT), math.sin(SCREEN_TILT)
        ux, uz = np.array([1.0, 0, 0]), np.array([0.0, st, ct])           # the picture's own right and up
        face = SCREEN_C + np.array([0.0, -0.002 * ct, 0.002 * st])
        pts = []
        for sx, sz in ((-1, 1), (1, 1), (1, -1), (-1, -1)):
            p = face + ux * sx * SCREEN_W / 2 + uz * sz * SCREEN_H / 2 - HEAD
            x, y, z = p @ right, p @ up, p @ fwd
            pts.append(((W - 1) / 2 + f * x / z, (H - 1) / 2 - f * y / z) if z > 0.05 else None)
        return pts


def tonemap(lin, exposure=1.0):
    """Scene-linear to display: a filmic curve (Narkowicz' ACES fit) and the sRGB transfer."""
    x = np.maximum(lin * exposure, 0)
    x = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def to_linear(srgb8):
    x = srgb8.astype(np.float32) / 255
    return np.where(x <= 0.04045, x / 12.92, np.power((x + 0.055) / 1.055, 2.4))


def compose(pano, picture, yaw, pitch, roll=0.0, fov=82.0, exposure=1.0, glow=1.0, bright=1.7):
    """One frame: the room, lit by its lamps and by the monitor showing `picture` (RGB uint8, any size)."""
    room, scr, cam = pano.look(yaw, pitch, roll, fov)
    lin_pic = to_linear(picture)
    tint = lin_pic.reshape(-1, 3).mean(0) * bright
    img = room + scr * tint * glow
    quad = pano.screen_quad(cam)
    if all(q is not None for q in quad):
        ph, pw = picture.shape[:2]
        src = np.float32([[0, 0], [pw, 0], [pw, ph], [0, ph]])
        M = cv2.getPerspectiveTransform(src, np.float32(quad))
        warped = cv2.warpPerspective(lin_pic * bright, M, (W, H), flags=cv2.INTER_AREA)
        mask = cv2.warpPerspective(np.ones((ph, pw), np.float32), M, (W, H), flags=cv2.INTER_LINEAR)
        img = img * (1 - mask[..., None]) + (warped + 0.004) * mask[..., None]     # + a little of the panel's own glare
    return (tonemap(img, exposure) * 255 + 0.5).astype(np.uint8)


if __name__ == '__main__':
    import sys
    from PIL import Image
    folder, out = sys.argv[1], sys.argv[2]
    p = Pano(folder)
    pic = np.zeros((540, 960, 3), np.uint8); pic[:] = (30, 150, 60); pic[:200] = (90, 90, 140); pic[20:60, 30:330] = (240, 240, 240)
    views = [(0, -6, 0), (0, 62, 4), (38, -4, 0), (-14, -10, -2)]
    sheet = Image.new('RGB', (W, H))
    for k, (yaw, pitch, roll) in enumerate(views):
        im = Image.fromarray(compose(p, pic, yaw, pitch, roll)).resize((960, 540), Image.LANCZOS)
        sheet.paste(im, ((k % 2) * 960, (k // 2) * 540))
    sheet.save(out)
