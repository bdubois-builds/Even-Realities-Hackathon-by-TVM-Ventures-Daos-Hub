"""Numbers shared by the 3D set (scene.py) and the 2D assembly (view.py, world.py). Metres; +y is straight ahead."""
import math

HEAD = (0.0, 0.50, 1.20)            # eyes of the seated viewer
SCREEN_C = (0.0, 1.66, 1.13)        # centre of the monitor's picture
SCREEN_W, SCREEN_H = 0.80, 0.45
SCREEN_TILT = math.radians(4)       # the monitor leans back
PANO_LON = (-64.0, 94.0)            # what the panorama covers, in degrees: right of straight ahead is positive
PANO_LAT = (-46.0, 89.0)
PANO_PPD = 24                       # panorama pixels per degree
PHONE_C = (-0.42, 1.30, 0.7665)     # the phone lying on the desk, left of the keyboard
PHONE_W, PHONE_H = 0.074, 0.152
PHONE_ROT = math.radians(14)
WALK_FPS = 24                       # the walk to the door is rendered at this rate
DOOR_FPS = 15                       # the courier at the door
DOOR_SIZE = (1920, 1080)
HAND_UP, HAND_SLIDE, HAND_FIST = 9, 13, 30      # frames (at 30 a second) of the three hand films
