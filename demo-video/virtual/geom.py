"""Numbers shared by the 3D set (scene.py) and the 2D assembly (view.py, world.py). Metres; +y is straight ahead."""
import math

HEAD = (0.0, 0.50, 1.20)            # eyes of the seated viewer
SCREEN_C = (0.0, 1.66, 1.13)        # centre of the monitor's picture
SCREEN_W, SCREEN_H = 0.80, 0.45
SCREEN_TILT = math.radians(4)       # the monitor leans back
PANO_LON = (-64.0, 94.0)            # what the panorama covers, in degrees: right of straight ahead is positive
PANO_LAT = (-46.0, 89.0)
