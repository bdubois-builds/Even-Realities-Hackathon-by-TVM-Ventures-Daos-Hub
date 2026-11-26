#!/usr/bin/env python3
"""The virtual room of the animated cut, built in Blender (pip install bpy) and rendered with Cycles.

  scene.py preview <out.png> [desk|door|hall]     a quick perspective render, to look at the set
  scene.py pano <out dir>                         what the seated viewer sees in every direction, as two light passes
  scene.py walk <out dir> <frames>                the walk from the desk to the front door, frame by frame

Everything is a box, a cylinder or a sphere: nothing is imported, and no photograph or broadcast picture is used.
"""
import math, os, sys
import bpy
from mathutils import Vector, Euler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import geom
HEAD, SCREEN_C = Vector(geom.HEAD), Vector(geom.SCREEN_C)
SCREEN_W, SCREEN_H, SCREEN_TILT = geom.SCREEN_W, geom.SCREEN_H, geom.SCREEN_TILT

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.use_denoising = True
    sc.cycles.max_bounces = 6
    sc.cycles.diffuse_bounces = 3
    sc.cycles.glossy_bounces = 3
    sc.cycles.caustics_reflective = False
    sc.cycles.caustics_refractive = False
    sc.render.use_persistent_data = True
    w = bpy.data.worlds.new('world'); sc.world = w; w.use_nodes = True
    w.node_tree.nodes['Background'].inputs[0].default_value = (0.01, 0.012, 0.02, 1)
    return sc

_mats = {}
def mat(name, color, rough=0.6, emit=None, strength=1.0, metal=0.0):
    if name in _mats:
        return _mats[name]
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if emit is not None:
        b.inputs['Emission Color'].default_value = (*emit, 1)
        b.inputs['Emission Strength'].default_value = strength
    _mats[name] = m
    return m

def box(name, loc, size, m, bevel=0.0, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(location=loc, rotation=rot)
    o = bpy.context.object; o.name = name
    o.scale = (size[0] / 2, size[1] / 2, size[2] / 2)
    bpy.ops.object.transform_apply(scale=True)
    if bevel:
        md = o.modifiers.new('bevel', 'BEVEL'); md.width = bevel; md.segments = 3
        for p in o.data.polygons: p.use_smooth = True
    o.data.materials.append(m)
    return o

def cyl(name, loc, r, h, m, rot=(0, 0, 0), verts=40):
    bpy.ops.mesh.primitive_cylinder_add(location=loc, radius=r, depth=h, rotation=rot, vertices=verts)
    o = bpy.context.object; o.name = name
    for p in o.data.polygons: p.use_smooth = True
    o.data.materials.append(m)
    return o

def ball(name, loc, r, m, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(location=loc, radius=r, segments=32, ring_count=16)
    o = bpy.context.object; o.name = name; o.scale = scale
    for p in o.data.polygons: p.use_smooth = True
    o.data.materials.append(m)
    return o

def light(name, kind, loc, energy, color=(1, 1, 1), size=0.3, rot=(0, 0, 0)):
    bpy.ops.object.light_add(type=kind, location=loc, rotation=rot)
    o = bpy.context.object; o.name = name
    o.data.energy = energy; o.data.color = color
    if kind == 'AREA': o.data.size = size
    else: o.data.shadow_soft_size = size
    return o

def build():
    sc = reset()
    wall = mat('wall', (0.80, 0.76, 0.70), 0.9)
    wall2 = mat('wall accent', (0.16, 0.27, 0.30), 0.9)
    floor = mat('floor', (0.42, 0.27, 0.16), 0.5)
    white = mat('white', (0.92, 0.91, 0.88), 0.45)
    dark = mat('dark', (0.035, 0.04, 0.05), 0.35)
    wood = mat('wood', (0.55, 0.36, 0.20), 0.5)
    metal = mat('metal', (0.55, 0.57, 0.6), 0.3, metal=1.0)
    green = mat('leaf', (0.10, 0.42, 0.18), 0.6)
    terra = mat('pot', (0.72, 0.36, 0.22), 0.7)
    orange = mat('orange', (0.92, 0.36, 0.10), 0.7)
    teal = mat('teal', (0.10, 0.45, 0.48), 0.7)
    cream = mat('cream', (0.86, 0.80, 0.68), 0.8)
    navy = mat('navy', (0.06, 0.10, 0.22), 0.7)

    # ---- the room: 4.4 m wide (x), 5 m deep (y), 2.6 m high; the desk is against the back wall (+y)
    box('floor', (1.5, 0, -0.05), (11.4, 5.0, 0.1), floor)
    box('ceiling', (1.5, 0, 2.65), (11.4, 5.0, 0.1), white)
    box('wall back', (0, 2.05, 1.3), (4.4, 0.1, 2.6), wall2)
    box('wall left', (-2.25, 0, 1.3), (0.1, 5.0, 2.6), wall)
    box('wall front', (1.5, -2.55, 1.3), (11.4, 0.1, 2.6), wall)
    # right wall with the opening to the hallway (from y=-1.3 to y=-0.2)
    box('wall right a', (2.25, 0.95, 1.3), (0.1, 2.3, 2.6), wall)
    box('wall right b', (2.25, -1.925, 1.3), (0.1, 1.25, 2.6), wall)
    box('wall right top', (2.25, -0.75, 2.35), (0.1, 1.1, 0.5), wall)
    # hallway: from x=2.3 to x=6.9, between y=-1.3 and y=-0.2
    box('hall wall n', (4.8, -0.15, 1.3), (5.0, 0.1, 2.6), wall)          # no two boxes share a face: shared faces render black
    box('hall wall s', (4.8, -1.35, 1.3), (5.0, 0.1, 2.6), wall)
    box('hall end a', (7.25, -1.175, 1.3), (0.1, 0.25, 2.6), wall)
    box('hall end b', (7.25, -0.25, 1.3), (0.1, 0.1, 2.6), wall)
    box('hall end top', (7.25, -0.675, 2.35), (0.1, 0.75, 0.5), wall)
    box('skirting back', (0, 1.99, 0.05), (4.4, 0.02, 0.1), white)
    box('rug', (0.2, 0.2, 0.006), (2.6, 1.9, 0.012), teal, 0.004)
    box('runner', (4.6, -0.75, 0.006), (4.2, 0.7, 0.012), orange, 0.004)

    # ---- the desk
    box('desk top', (0, 1.55, 0.74), (1.9, 0.85, 0.04), white, 0.008)
    for x in (-0.88, 0.88):
        for y in (1.2, 1.92):
            box('desk leg', (x, y, 0.36), (0.05, 0.05, 0.72), wood, 0.005)
    # the monitor: a dark frame, a stand, and the picture (its own material, lit or black depending on the pass)
    tilt = (SCREEN_TILT, 0, 0)
    box('monitor frame', SCREEN_C + Vector((0, 0.022, 0)), (SCREEN_W + 0.03, 0.03, SCREEN_H + 0.03), dark, 0.006, tilt)
    scr = box('SCREEN', SCREEN_C, (SCREEN_W, 0.004, SCREEN_H), mat('screen', (0, 0, 0), 0.2, (1, 1, 1), 0.0), 0, tilt)
    cyl('monitor neck', (0, 1.72, 0.86), 0.022, 0.24, metal)
    box('monitor foot', (0, 1.72, 0.765), (0.30, 0.22, 0.012), metal, 0.004)
    box('keyboard', (0, 1.33, 0.768), (0.44, 0.14, 0.016), dark, 0.004)
    box('mouse', (0.36, 1.33, 0.772), (0.062, 0.105, 0.03), dark, 0.012)
    box('phone', (-0.42, 1.30, 0.765), (0.075, 0.155, 0.009), dark, 0.003, (0, 0, 0.3))
    cyl('mug', (0.62, 1.42, 0.805), 0.042, 0.09, orange)
    cyl('mug inside', (0.62, 1.42, 0.848), 0.036, 0.006, dark)
    # a plant
    cyl('pot', (-0.72, 1.74, 0.84), 0.085, 0.16, terra)
    for i in range(9):
        a = i * 2.4; r = 0.05 + 0.012 * (i % 4)
        ball('leaf', (-0.72 + r * math.cos(a), 1.74 + r * math.sin(a), 1.02 + 0.045 * (i % 3)), 0.085, green, (0.55, 0.55, 1.5))
    # a desk lamp with a warm bulb under a shade
    cyl('lamp base', (0.74, 1.74, 0.77), 0.075, 0.02, dark)
    cyl('lamp stem', (0.74, 1.74, 1.02), 0.012, 0.50, dark)
    cyl('lamp shade', (0.74, 1.74, 1.32), 0.13, 0.17, cream)
    ball('lamp bulb', (0.74, 1.74, 1.29), 0.04, mat('bulb', (1, 0.8, 0.55), 0.3, (1.0, 0.72, 0.42), 30.0))
    light('LAMP desk', 'POINT', (0.74, 1.74, 1.23), 22, (1.0, 0.74, 0.46), 0.06)

    # ---- the back wall: three frames and a shelf with books
    for i, (x, z, w, h, c) in enumerate(((-1.25, 1.75, 0.42, 0.56, orange), (-0.72, 1.92, 0.3, 0.3, cream), (1.35, 1.70, 0.5, 0.36, teal))):
        box('frame', (x, 1.985, z), (w + 0.04, 0.02, h + 0.04), white)
        box('print', (x, 1.972, z), (w, 0.006, h), c)
    box('shelf', (1.42, 1.88, 1.25), (0.9, 0.22, 0.03), wood, 0.004)
    bx = 1.05
    for i, c in enumerate((orange, navy, cream, teal, terra, navy, cream)):
        h = 0.19 + 0.03 * (i % 3)
        box('book', (bx, 1.88, 1.265 + h / 2), (0.035 + 0.008 * (i % 2), 0.15, h), c, 0.002)
        bx += 0.05
    ball('globe', (1.72, 1.88, 1.345), 0.08, teal)
    # a supporter's scarf pinned under the shelf: navy with a red band, no badge
    box('scarf', (1.42, 1.975, 0.98), (0.95, 0.012, 0.17), navy, 0.003)
    box('scarf band', (1.42, 1.968, 0.98), (0.95, 0.004, 0.045), mat('red', (0.75, 0.06, 0.08), 0.7))
    for x in (0.97, 1.87):
        box('scarf end', (x, 1.966, 0.98), (0.045, 0.004, 0.17), white)

    # ---- the left wall: a window on the evening sky, its light falling into the room
    box('window frame', (-2.19, 0.6, 1.45), (0.04, 1.34, 1.14), white)
    box('window glass', (-2.185, 0.6, 1.45), (0.03, 1.24, 1.04), mat('sky', (0, 0, 0), 0.5, (0.10, 0.20, 0.55), 2.2))
    box('window bar', (-2.17, 0.6, 1.45), (0.03, 0.03, 1.04), white)
    light('LAMP window', 'AREA', (-2.05, 0.6, 1.45), 26, (0.42, 0.58, 1.0), 1.1, (0, math.radians(90), 0))
    # ---- an armchair with a blanket on the right, a floor lamp behind
    box('chair seat', (1.55, 0.25, 0.30), (0.8, 0.8, 0.28), orange, 0.06)
    box('chair back', (1.9, 0.25, 0.62), (0.2, 0.8, 0.7), orange, 0.07)
    box('chair arm l', (1.55, 0.66, 0.48), (0.8, 0.16, 0.24), orange, 0.06)
    box('chair arm r', (1.55, -0.16, 0.48), (0.8, 0.16, 0.24), orange, 0.06)
    box('blanket', (1.5, 0.66, 0.615), (0.5, 0.2, 0.04), cream, 0.018)
    # ---- the ceiling light: what the viewer sees when the head goes back
    cyl('pendant wire', (0.1, 1.05, 2.44), 0.006, 0.32, dark)
    cyl('pendant shade', (0.1, 1.05, 2.24), 0.24, 0.10, orange)
    ball('pendant bulb', (0.1, 1.05, 2.20), 0.05, mat('bulb2', (1, 0.85, 0.6), 0.3, (1.0, 0.8, 0.55), 6.0))
    light('LAMP ceiling', 'POINT', (0.1, 1.05, 2.12), 26, (1.0, 0.82, 0.62), 0.12)

    # ---- the hallway: a console, a mirror, a wall light, and the front door at the end
    box('console', (4.2, -0.33, 0.72), (0.9, 0.24, 0.035), wood, 0.004)
    for x in (3.8, 4.6):
        box('console leg', (x, -0.33, 0.35), (0.035, 0.2, 0.7), wood)
    cyl('vase', (4.4, -0.33, 0.83), 0.045, 0.18, teal)
    box('mirror', (4.2, -0.205, 1.5), (0.5, 0.012, 0.7), mat('mirror', (0.9, 0.9, 0.9), 0.03, metal=1.0))
    box('coat', (5.9, -1.26, 1.25), (0.34, 0.1, 0.8), navy, 0.04)
    box('coat rail', (5.9, -1.29, 1.72), (0.6, 0.02, 0.05), wood)
    ball('wall light', (5.4, -0.24, 1.9), 0.07, mat('bulb3', (1, 0.85, 0.6), 0.3, (1.0, 0.78, 0.5), 12.0), (1, 0.5, 1))
    light('LAMP hall', 'POINT', (5.4, -0.42, 1.85), 34, (1.0, 0.78, 0.5), 0.08)
    # the front door, hinged on its left edge (y = -0.3), opening inwards
    hinge = bpy.data.objects.new('DOOR hinge', None); sc.collection.objects.link(hinge); hinge.location = (7.2, -0.30, 0)
    door = box('door leaf', (7.2, -0.675, 1.04), (0.045, 0.748, 2.075), teal, 0.004)
    box('door panel a', (7.172, -0.675, 1.45), (0.012, 0.5, 0.8), mat('teal2', (0.08, 0.38, 0.41), 0.6), 0.004).parent = door
    box('door panel b', (7.172, -0.675, 0.55), (0.012, 0.5, 0.62), mat('teal2', (0.08, 0.38, 0.41), 0.6), 0.004).parent = door
    ball('door knob', (7.14, -0.97, 1.02), 0.032, metal).parent = door
    for o in list(door.children):
        o.matrix_parent_inverse = door.matrix_world.inverted()
    door.parent = hinge; door.matrix_parent_inverse = hinge.matrix_world.inverted()
    # outside: a lit landing
    box('landing floor', (8.2, -0.75, -0.05), (2.0, 2.4, 0.1), mat('stone', (0.5, 0.5, 0.5), 0.8))
    box('landing wall', (9.2, -0.75, 1.3), (0.1, 2.4, 2.6), mat('brick', (0.55, 0.3, 0.22), 0.9))
    light('LAMP outside', 'AREA', (8.3, -0.75, 2.3), 70, (1.0, 0.86, 0.66), 1.2, (0, 0, 0))
    # who rang: a courier with a parcel, made of a few rounded shapes
    skin = mat('skin', (0.78, 0.55, 0.42), 0.6)
    jacket = mat('jacket', (0.93, 0.74, 0.12), 0.6)
    cx, cy = 8.05, -0.70
    for dy in (-0.11, 0.11):
        cyl('courier leg', (cx, cy + dy, 0.42), 0.075, 0.84, navy)
    ball('courier body', (cx, cy, 1.15), 0.26, jacket, (0.8, 1.0, 1.45))
    ball('courier head', (cx, cy, 1.66), 0.125, skin)
    ball('courier cap', (cx, cy, 1.73), 0.13, navy, (1.0, 1.0, 0.55))
    box('courier peak', (cx - 0.12, cy, 1.72), (0.12, 0.2, 0.02), navy, 0.006)
    for dy in (-0.27, 0.27):
        cyl('courier arm', (cx - 0.16, cy + dy * 0.85, 1.14), 0.06, 0.42, jacket, (0, math.radians(62), 0))
    box('parcel', (cx - 0.36, cy, 1.08), (0.30, 0.42, 0.26), mat('card', (0.72, 0.53, 0.33), 0.8), 0.008)
    box('parcel tape', (cx - 0.36, cy, 1.212), (0.305, 0.06, 0.004), cream)
    return sc, scr, hinge

def set_pass(which):
    """'room': every lamp on, the monitor black. 'screen': only the monitor, pure white. 'all': both (previews)."""
    for o in bpy.data.objects:
        if o.type == 'LIGHT':
            o.hide_render = which == 'screen'
    for name, s in (('bulb', 30.0), ('bulb2', 6.0), ('bulb3', 12.0), ('sky', 2.2)):
        _mats[name].node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 0.0 if which == 'screen' else s
    _mats['screen'].node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 0.0 if which == 'room' else 1.0
    bpy.context.scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.0 if which == 'screen' else 1.0

def camera(sc, loc, look, lens=20, pano=False):
    cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); sc.collection.objects.link(co); sc.camera = co
    co.location = loc
    d = (Vector(look) - Vector(loc)).normalized()
    co.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    cam.lens = lens; cam.sensor_width = 36; cam.clip_start = 0.02
    if pano:
        cam.type = 'PANO'
        (cam if hasattr(cam, 'panorama_type') else cam.cycles).panorama_type = 'EQUIRECTANGULAR'
    return co

def main():
    cmd = sys.argv[1]
    if cmd == 'hand':
        return hand(sys.argv[2])
    sc, scr, hinge = build()
    if cmd == 'preview':
        out, view = sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else 'desk')
        set_pass('all')
        _mats['screen'].node_tree.nodes['Principled BSDF'].inputs['Emission Color'].default_value = (0.15, 0.6, 0.2, 1)
        _mats['screen'].node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 3.0
        if view == 'desk': camera(sc, HEAD, SCREEN_C + Vector((0, 0, -0.03)), 17)
        elif view == 'up': camera(sc, HEAD, HEAD + Vector((0, 0.5, 1)), 17)
        elif view == 'turn': camera(sc, HEAD + Vector((0.1, -0.2, 0.42)), (4.0, -0.75, 1.3), 17)
        elif view == 'hall': camera(sc, (3.0, -0.75, 1.62), (7.2, -0.75, 1.3), 17)
        elif view == 'door':
            hinge.rotation_euler = (0, 0, math.radians(-75)); camera(sc, (6.2, -0.75, 1.62), (7.4, -0.75, 1.35), 17)
        sc.cycles.samples = int(os.environ.get('SAMPLES', 48))
        sc.render.resolution_x, sc.render.resolution_y = 960, 540
        sc.render.filepath = out; sc.render.image_settings.file_format = 'PNG'
        bpy.ops.render.render(write_still=True)
    elif cmd == 'pano':
        pano(sc, sys.argv[2])
    elif cmd == 'walk':
        walk(sc, hinge, sys.argv[2])
    elif cmd == 'hand':
        hand(sys.argv[2])

# The seated view is rendered once, in every direction the head can turn, and as two separate light passes:
# the room's own lamps, and the monitor alone showing pure white. Light adds up, so any picture on the monitor
# can then be put in afterwards: room + monitor pass x the picture's colour. The head turns by re-projecting.
PANO_LON, PANO_LAT = geom.PANO_LON, geom.PANO_LAT
PANO_PPD = float(os.environ.get('PPD', 20))     # pixels per degree

def save_linear(sc, path):
    """Render to float EXR (scene-linear, no view transform) and keep it as a half-float numpy array, top row first."""
    import numpy as np
    sc.render.image_settings.file_format = 'OPEN_EXR'
    sc.render.image_settings.color_depth = '32'
    sc.render.filepath = path + '.exr'
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path + '.exr')
    w, h = img.size
    a = np.empty(w * h * 4, dtype=np.float32); img.pixels.foreach_get(a)
    a = a.reshape(h, w, 4)[::-1, :, :3]
    np.save(path + '.npy', a.astype(np.float16))
    bpy.data.images.remove(img); os.remove(path + '.exr')
    print('saved', path + '.npy', a.shape, 'mean', float(a.mean()))

def pano(sc, out):
    os.makedirs(out, exist_ok=True)
    co = camera(sc, HEAD, HEAD + Vector((0, 1, 0)), pano=True)
    co.rotation_euler = (math.radians(90), 0, 0)
    cam = co.data
    cam.longitude_min, cam.longitude_max = math.radians(PANO_LON[0]), math.radians(PANO_LON[1])
    cam.latitude_min, cam.latitude_max = math.radians(PANO_LAT[0]), math.radians(PANO_LAT[1])
    sc.render.resolution_x = int(round((PANO_LON[1] - PANO_LON[0]) * PANO_PPD))
    sc.render.resolution_y = int(round((PANO_LAT[1] - PANO_LAT[0]) * PANO_PPD))
    sc.cycles.samples = int(os.environ.get('SAMPLES', 64))
    for which in ('room', 'screen'):
        set_pass(which)
        save_linear(sc, os.path.join(out, f'pano-{which}'))


# ---- the walk to the door: real camera movement, rendered frame by frame
WALK_FPS = 15
WALK_UP = 1.2          # seconds to stand up and turn
WALK_GO = 5.6          # to reach the door
WALK_WAIT = 0.9        # in front of it
WALK_OPEN = 1.3        # the door swings
DOOR_AT = (6.30, -0.72, 1.62)

def walk_pose(t):
    """Where the eyes are and where they look, t seconds after getting up: (x, y, z), yaw (deg, right of +y), pitch."""
    def s(k):
        k = min(1.0, max(0.0, k)); return k * k * (3 - 2 * k)
    hx, hy, hz = HEAD
    if t < WALK_UP:                                   # up from the chair, turning towards the hallway
        k = s(t / WALK_UP)
        return (hx + 0.30 * k, hy - 0.45 * k, hz + 0.42 * k), 30 + 78 * k, -5 + 1 * k
    u = t - WALK_UP
    path = [(0.30, 0.05), (0.95, -0.62), (2.30, -0.75), (DOOR_AT[0], DOOR_AT[1])]
    seg = [math.dist(a, b) for a, b in zip(path, path[1:])]
    total = sum(seg)
    k = s(min(1.0, u / WALK_GO))
    d = k * total
    for (a, b), L in zip(zip(path, path[1:]), seg):
        if d <= L or (a, b) == (path[-2], path[-1]):
            f = min(1.0, d / L)
            x, y = a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f
            break
        d -= L
    look = k * total + 1.6                            # the eyes lead the feet along the path
    lx, ly = path[-1][0] + 1.0, path[-1][1]
    acc = 0.0
    for (a, b), L in zip(zip(path, path[1:]), seg):
        if look <= acc + L:
            f = (look - acc) / L
            lx, ly = a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f
            break
        acc += L
    yaw = math.degrees(math.atan2(lx - x, ly - y))
    moving = math.sin(math.pi * min(1.0, u / WALK_GO)) if u < WALK_GO else 0.0
    bob = 0.022 * math.sin(2 * math.pi * 1.85 * u) * moving
    sway = 0.014 * math.sin(2 * math.pi * 0.925 * u) * moving
    after = max(0.0, u - WALK_GO)
    pitch = -4 + 2.0 * moving * math.sin(2 * math.pi * 1.85 * u + 1) * 0.3 - 3.0 * s(after / 0.8)     # down to the parcel at the end
    return (x + sway * math.cos(math.radians(yaw)), y - sway * math.sin(math.radians(yaw)), 1.62 + bob), yaw, pitch

def door_angle(t):
    k = (t - WALK_UP - WALK_GO - WALK_WAIT) / WALK_OPEN
    k = min(1.0, max(0.0, k)); k = k * k * (3 - 2 * k)
    return -80.0 * k

def walk(sc, hinge, out):
    """Frames at WALK_FPS, 960x540, with motion blur; then the open door once more, large, for the long hold."""
    os.makedirs(out, exist_ok=True)
    set_pass('all')
    scr = _mats['screen'].node_tree.nodes['Principled BSDF']
    scr.inputs['Emission Color'].default_value = (0.10, 0.42, 0.16, 1); scr.inputs['Emission Strength'].default_value = 2.0
    co = camera(sc, HEAD, HEAD + Vector((0, 1, 0)), 0)
    cam = co.data; cam.sensor_width = 36; cam.lens = 18 / math.tan(math.radians(float(os.environ.get('FOV', 82))) / 2)
    co.rotation_mode = 'XYZ'      # pitch about the camera's own x first, then the heading about the vertical
    total = WALK_UP + WALK_GO + WALK_WAIT + WALK_OPEN + 0.2
    n = int(total * WALK_FPS) + 1
    sc.render.fps = WALK_FPS
    for f in range(-1, n + 2):
        (x, y, z), yaw, pitch = walk_pose(max(0.0, f / WALK_FPS))
        co.location = (x, y, z)
        co.rotation_euler = (math.radians(90 + pitch), 0, math.radians(-yaw))
        co.keyframe_insert('location', frame=f); co.keyframe_insert('rotation_euler', frame=f)
        hinge.rotation_euler = (0, 0, math.radians(door_angle(f / WALK_FPS)))
        hinge.keyframe_insert('rotation_euler', frame=f)
    sc.render.use_motion_blur = True
    sc.render.motion_blur_shutter = 0.6
    sc.cycles.samples = int(os.environ.get('SAMPLES', 10))
    sc.render.resolution_x, sc.render.resolution_y = 960, 540
    first, last = int(os.environ.get('FIRST', 0)), int(os.environ.get('LAST', n - 1))
    for f in range(first, last + 1):
        if os.path.exists(os.path.join(out, f'walk-{f:04d}.npy')):
            continue
        sc.frame_set(f)
        save_linear(sc, os.path.join(out, f'walk-{f:04d}'))
    if last >= n - 1:
        sc.render.use_motion_blur = False
        sc.frame_set(n + 1)
        sc.cycles.samples = int(os.environ.get('SAMPLES_STILL', 64))
        sc.render.resolution_x, sc.render.resolution_y = 2112, 1188          # a margin around 1920x1080, for the sway
        save_linear(sc, os.path.join(out, 'door-open'))
    print('walk frames', n, 'seconds', total)


# ---- the wearer's own hand, coming up to the temple of the glasses: one picture with transparency, moved in 2D afterwards
def hand(out):
    os.makedirs(out, exist_ok=True)
    sc = reset()
    _mats.clear()
    sc.render.film_transparent = True
    skin = mat('skin', (0.80, 0.56, 0.43), 0.55)
    sleeve = mat('sleeve', (0.07, 0.11, 0.24), 0.8)
    cuff = mat('cuff', (0.86, 0.80, 0.68), 0.8)
    root = bpy.data.objects.new('HAND', None); sc.collection.objects.link(root)
    parts = []
    def seg(a, b, r, m):
        """A rounded limb from a to b."""
        a, b = Vector(a), Vector(b); d = b - a
        o = cyl('seg', (a + b) / 2, r, d.length, m, verts=24)
        o.rotation_euler = d.to_track_quat('Z', 'Y').to_euler()
        parts.extend([o, ball('joint', a, r * 1.05, m), ball('joint', b, r * 1.05, m)])      # a little wider: the seams disappear
    # in the hand's own frame: fingers point up (+z), the back of the hand faces the viewer (-y), thumb to the right (+x)
    parts.append(box('palm', (0, 0, 0.045), (0.082, 0.030, 0.092), skin, 0.013))
    seg((-0.030, 0, 0.092), (-0.031, -0.002, 0.140), 0.0105, skin); seg((-0.031, -0.002, 0.140), (-0.032, -0.004, 0.178), 0.0098, skin)   # index, out straight
    for x, l in ((-0.009, 0.036), (0.012, 0.034), (0.031, 0.028)):       # the others, folded into the palm
        seg((x, 0, 0.092), (x, 0.016, 0.092 + l), 0.0102, skin); seg((x, 0.016, 0.092 + l), (x, 0.036, 0.075 + l * 0.4), 0.0096, skin)
    seg((0.040, 0.004, 0.030), (0.064, 0.012, 0.060), 0.0122, skin); seg((0.064, 0.012, 0.060), (0.058, 0.026, 0.088), 0.0108, skin)       # thumb
    seg((0, 0, -0.006), (0.004, 0.004, -0.050), 0.027, skin)                                                                              # wrist
    seg((0.004, 0.004, -0.052), (0.020, 0.030, -0.330), 0.040, sleeve)                                                                    # forearm in a sleeve
    parts.append(cyl('cuff', (0.0045, 0.0045, -0.058), 0.043, 0.026, cuff))
    for o in parts:
        o.parent = root
    # seen from the eyes: low on the left, a forearm's length away, the finger leaning towards the temple
    root.location = (-0.115, 0.30, -0.075)
    root.rotation_euler = (math.radians(-18), math.radians(-24), math.radians(12))
    co = camera(sc, (0, 0, 0), (0, 1, 0), 0)
    co.data.lens = 18 / math.tan(math.radians(80) / 2)
    light('key', 'AREA', (0.5, 0.15, 0.45), 9, (1.0, 0.78, 0.55), 0.5, (math.radians(60), 0, math.radians(60)))      # the desk lamp
    light('fill', 'AREA', (-0.6, 0.2, 0.2), 4, (0.5, 0.65, 1.0), 0.8, (math.radians(70), 0, math.radians(-70)))      # the window
    light('screen', 'AREA', (0.1, 0.9, -0.05), 5, (0.45, 1.0, 0.55), 0.6, (math.radians(90), 0, 0))                  # the match
    sc.world.node_tree.nodes['Background'].inputs[0].default_value = (0.05, 0.05, 0.06, 1)
    sc.cycles.samples = int(os.environ.get('SAMPLES', 64))
    sc.render.resolution_x, sc.render.resolution_y = 1920, 1080
    sc.render.image_settings.file_format = 'PNG'; sc.render.image_settings.color_mode = 'RGBA'
    sc.view_settings.view_transform = 'Standard'
    sc.render.filepath = os.path.join(out, 'hand.png')
    bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    main()
