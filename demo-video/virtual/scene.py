#!/usr/bin/env python3
"""The virtual room of the animated cut, built in Blender (pip install bpy) and rendered with Cycles.

  scene.py preview <out.png> [desk|up|turn|hall|door]   a quick perspective render, to look at the set
  scene.py pano <cache dir>       what the seated viewer sees in every direction: two light passes and a depth pass
  scene.py walk <cache dir>       the walk from the desk to the front door, frame by frame
  scene.py door <cache dir>       the open door: the landing once, and the courier moving in front of it
  scene.py hand <cache dir>       the wearer's hands: up to the temple, sliding along it, and a raised fist
  scene.py all <cache dir>        everything above, in that order

SAMPLES sets the samples per pixel of a step, FIRST and LAST limit the frames of `walk` and `door`, FORCE renders again
what is already there, and ONLY=hand-up-04,fist-12 renders just those frames of the hand films.

Everything is built here from boxes, cylinders, spheres and a few drawn pictures: nothing is imported, and no
photograph or broadcast picture is used.
"""
import math, os, random, sys
import bpy, bmesh
from mathutils import Vector, Matrix

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import geom
HEAD, SCREEN_C = Vector(geom.HEAD), Vector(geom.SCREEN_C)
SCREEN_W, SCREEN_H, SCREEN_TILT = geom.SCREEN_W, geom.SCREEN_H, geom.SCREEN_TILT
CACHE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), '.cache', 'virtual')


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
    _mats.clear()
    return sc


# ---------------------------------------------------------------- materials
_mats = {}

def mat(name, color, rough=0.6, emit=None, strength=1.0, metal=0.0, coat=0.0):
    if name in _mats:
        return _mats[name]
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if coat:
        b.inputs['Coat Weight'].default_value = coat
    if emit is not None:
        b.inputs['Emission Color'].default_value = (*emit, 1)
        b.inputs['Emission Strength'].default_value = strength
    _mats[name] = m
    return m

def _tree(m):
    return m.node_tree.nodes, m.node_tree.links, m.node_tree.nodes['Principled BSDF']

def _mix(N, L, a, b, fac, kind='MULTIPLY'):
    """Two colours through a Mix node; a and b are output sockets."""
    mx = N.new('ShaderNodeMix'); mx.data_type = 'RGBA'; mx.blend_type = kind
    mx.inputs[0].default_value = fac
    L.new(a, mx.inputs[6]); L.new(b, mx.inputs[7])
    return mx.outputs[2]

def _bump(N, L, B, height, strength):
    bp = N.new('ShaderNodeBump'); bp.inputs['Strength'].default_value = strength
    L.new(height, bp.inputs['Height']); L.new(bp.outputs['Normal'], B.inputs['Normal'])

def planks(name, c1, c2, width=1.3, height=0.13, rough=0.36):
    """A boarded floor: long boards of two tones with a grain."""
    m = mat(name, c1, rough); N, L, B = _tree(m)
    tc = N.new('ShaderNodeTexCoord')
    br = N.new('ShaderNodeTexBrick'); br.offset = 0.37
    br.inputs['Color1'].default_value = (*c1, 1); br.inputs['Color2'].default_value = (*c2, 1)
    br.inputs['Mortar'].default_value = (c1[0] * 0.25, c1[1] * 0.25, c1[2] * 0.25, 1)
    br.inputs['Scale'].default_value = 1.0; br.inputs['Mortar Size'].default_value = 0.003
    br.inputs['Brick Width'].default_value = width; br.inputs['Row Height'].default_value = height
    L.new(tc.outputs['Object'], br.inputs['Vector'])
    mp = N.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = (0.5, 16.0, 1.0)
    wv = N.new('ShaderNodeTexWave'); wv.inputs['Scale'].default_value = 2.0; wv.inputs['Distortion'].default_value = 7.0; wv.inputs['Detail'].default_value = 3.0
    L.new(tc.outputs['Object'], mp.inputs['Vector']); L.new(mp.outputs['Vector'], wv.inputs['Vector'])
    L.new(_mix(N, L, br.outputs[0], wv.outputs[0], 0.32), B.inputs['Base Color'])
    _bump(N, L, B, br.outputs[1], 0.25)
    return m

def grain(name, c1, c2, rough=0.42, scale=(0.7, 18.0, 1.0)):
    """Plain timber: a grain running along x."""
    m = mat(name, c1, rough); N, L, B = _tree(m)
    tc = N.new('ShaderNodeTexCoord'); mp = N.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = scale
    wv = N.new('ShaderNodeTexWave'); wv.inputs['Scale'].default_value = 2.0; wv.inputs['Distortion'].default_value = 6.0; wv.inputs['Detail'].default_value = 3.0
    rp = N.new('ShaderNodeValToRGB'); rp.color_ramp.elements[0].color = (*c1, 1); rp.color_ramp.elements[1].color = (*c2, 1)
    L.new(tc.outputs['Object'], mp.inputs['Vector']); L.new(mp.outputs['Vector'], wv.inputs['Vector'])
    L.new(wv.outputs[1], rp.inputs[0]); L.new(rp.outputs[0], B.inputs['Base Color'])
    return m

def plaster(name, color, rough=0.9, strength=0.06, scale=90.0):
    """A painted wall or a fabric: a fine unevenness that catches the light."""
    m = mat(name, color, rough); N, L, B = _tree(m)
    tc = N.new('ShaderNodeTexCoord'); ns = N.new('ShaderNodeTexNoise')
    ns.inputs['Scale'].default_value = scale; ns.inputs['Detail'].default_value = 3.0
    L.new(tc.outputs['Object'], ns.inputs['Vector'])
    _bump(N, L, B, ns.outputs[0], strength)
    return m

def bricks(name, c1, c2, mortar=(0.62, 0.58, 0.52)):
    m = mat(name, c1, 0.85); N, L, B = _tree(m)
    tc = N.new('ShaderNodeTexCoord'); sp = N.new('ShaderNodeSeparateXYZ'); mp = N.new('ShaderNodeCombineXYZ')
    L.new(tc.outputs['Object'], sp.inputs[0]); L.new(sp.outputs['Y'], mp.inputs['X']); L.new(sp.outputs['Z'], mp.inputs['Y'])
    br = N.new('ShaderNodeTexBrick')
    br.inputs['Color1'].default_value = (*c1, 1); br.inputs['Color2'].default_value = (*c2, 1); br.inputs['Mortar'].default_value = (*mortar, 1)
    br.inputs['Scale'].default_value = 1.0; br.inputs['Mortar Size'].default_value = 0.012
    br.inputs['Brick Width'].default_value = 0.22; br.inputs['Row Height'].default_value = 0.075
    L.new(mp.outputs[0], br.inputs['Vector'])
    L.new(br.outputs[0], B.inputs['Base Color'])
    _bump(N, L, B, br.outputs[1], 0.5)
    return m

def picture(name, path, emit=0.0, rough=0.5):
    """A drawn picture as a surface; with `emit` it gives off light (a window at dusk, a lit screen)."""
    m = mat(name, (0.5, 0.5, 0.5), rough); N, L, B = _tree(m)
    tx = N.new('ShaderNodeTexImage'); tx.image = bpy.data.images.load(path)
    L.new(tx.outputs['Color'], B.inputs['Base Color'])
    if emit:
        L.new(tx.outputs['Color'], B.inputs['Emission Color']); B.inputs['Emission Strength'].default_value = emit
    return m


# ---------------------------------------------------------------- pictures drawn for the set
def draw_pictures(cache):
    from PIL import Image, ImageDraw
    os.makedirs(cache, exist_ok=True)
    rng = random.Random(11)
    # the view from the window: a city at dusk
    w, h = 1000, 840
    im = Image.new('RGB', (w, h)); d = ImageDraw.Draw(im)
    for y in range(h):
        k = y / h
        top, mid, low = (10, 18, 52), (60, 52, 110), (238, 138, 86)
        c = [int(top[i] + (mid[i] - top[i]) * min(1, k / 0.55)) if k < 0.55 else int(mid[i] + (low[i] - mid[i]) * ((k - 0.55) / 0.3)) for i in range(3)]
        d.line((0, y, w, y), fill=tuple(max(0, min(255, v)) for v in c))
    for _ in range(60):
        x, y = rng.randrange(w), rng.randrange(int(h * 0.4)); d.point((x, y), fill=(230, 230, 255))
    for lo, hi, shade, lit in ((0.20, 0.46, (58, 50, 96), 0.07), (0.13, 0.34, (30, 30, 62), 0.11), (0.06, 0.22, (13, 15, 32), 0.16)):
        x = -20
        while x < w:
            bw = rng.randrange(60, 150); bh = int(h * rng.uniform(lo, hi))
            y0 = h - bh
            d.rectangle((x, y0, x + bw, h), fill=shade)
            if rng.random() < 0.3:
                d.rectangle((x + bw // 2 - 3, y0 - 34, x + bw // 2 + 3, y0), fill=shade)
            for wy in range(y0 + 12, h - 6, 18):
                for wx in range(x + 9, x + bw - 9, 15):
                    if rng.random() < lit:
                        d.rectangle((wx, wy, wx + 6, wy + 9), fill=(255, 200 + rng.randrange(40), 110 + rng.randrange(60)))
            x += bw + rng.randrange(0, 14)
    im.save(os.path.join(cache, 'tex-city.png'))
    # a print for the wall: a pitch seen from above
    im = Image.new('RGB', (600, 800), (28, 104, 62)); d = ImageDraw.Draw(im)
    for i in range(8):
        if i % 2: d.rectangle((40, 50 + i * 87, 560, 50 + (i + 1) * 87), fill=(33, 116, 70))
    wl = (236, 238, 230)
    d.rectangle((40, 50, 560, 750), outline=wl, width=5); d.line((40, 400, 560, 400), fill=wl, width=5)
    d.ellipse((230, 330, 370, 470), outline=wl, width=5)
    for y0, y1 in ((50, 170), (630, 750)):
        d.rectangle((170, y0, 430, y1), outline=wl, width=5)
    d.rectangle((240, 50, 360, 95), outline=wl, width=5); d.rectangle((240, 705, 360, 750), outline=wl, width=5)
    for x, y, c in ((300, 250, (230, 60, 60)), (190, 300, (230, 60, 60)), (410, 300, (230, 60, 60)), (300, 560, (40, 60, 150)), (200, 500, (40, 60, 150)), (400, 500, (40, 60, 150))):
        d.ellipse((x - 13, y - 13, x + 13, y + 13), fill=c, outline=wl, width=3)
    d.line((300, 560, 410, 300), fill=(250, 220, 90), width=4)
    im.save(os.path.join(cache, 'tex-pitch.png'))
    # an abstract print
    im = Image.new('RGB', (600, 440), (232, 222, 200)); d = ImageDraw.Draw(im)
    d.ellipse((60, 70, 330, 340), fill=(226, 104, 44)); d.ellipse((250, 150, 520, 420), fill=(22, 110, 116))
    d.rectangle((380, 50, 540, 130), fill=(24, 34, 74))
    im.save(os.path.join(cache, 'tex-art.png'))
    # the parcel's label
    im = Image.new('RGB', (300, 200), (244, 240, 230)); d = ImageDraw.Draw(im)
    for i, wd in enumerate((220, 180, 140)):
        d.rectangle((24, 30 + i * 30, 24 + wd, 42 + i * 30), fill=(60, 60, 70))
    for i in range(22):
        d.rectangle((24 + i * 11, 130, 24 + i * 11 + (3 if i % 3 else 6), 176), fill=(20, 20, 26))
    im.save(os.path.join(cache, 'tex-label.png'))


# ---------------------------------------------------------------- shapes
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

def cyl(name, loc, r, h, m, rot=(0, 0, 0), verts=40, r2=None):
    if r2 is None:
        bpy.ops.mesh.primitive_cylinder_add(location=loc, radius=r, depth=h, rotation=rot, vertices=verts)
    else:
        bpy.ops.mesh.primitive_cone_add(location=loc, radius1=r, radius2=r2, depth=h, rotation=rot, vertices=verts)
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

def torus(name, loc, R, r, m, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_torus_add(location=loc, rotation=rot, major_radius=R, minor_radius=r, major_segments=48, minor_segments=14)
    o = bpy.context.object; o.name = name
    for p in o.data.polygons: p.use_smooth = True
    o.data.materials.append(m)
    return o

def limb(name, a, b, r, m, r2=None):
    """A rounded limb from a to b."""
    a, b = Vector(a), Vector(b); d = b - a
    o = cyl(name, (a + b) / 2, r, d.length, m, verts=24, r2=r2)
    o.rotation_euler = d.to_track_quat('Z', 'Y').to_euler()
    return [o, ball(name, a, r * 1.03, m), ball(name, b, (r2 or r) * 1.03, m)]

def panel(name, loc, w, h, m, facing):
    """A flat picture, w wide and h high, facing along +x, -x, +y or -y."""
    rot = {'+x': (math.radians(90), 0, math.radians(90)), '-x': (math.radians(90), 0, math.radians(-90)),
           '-y': (math.radians(90), 0, 0), '+y': (math.radians(90), 0, math.radians(180)), '+z': (0, 0, 0)}[facing]
    bpy.ops.mesh.primitive_plane_add(location=loc, rotation=rot)
    o = bpy.context.object; o.name = name; o.scale = (w / 2, h / 2, 1)
    bpy.ops.object.transform_apply(scale=True)
    o.data.materials.append(m)
    return o

def curtain(name, loc, w, h, m, axis='y'):
    """A hanging cloth with folds."""
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=96, y_subdivisions=6, location=loc, rotation=(math.radians(90), 0, math.radians(90) if axis == 'y' else 0))
    o = bpy.context.object; o.name = name; o.scale = (w / 2, h / 2, 1)
    bpy.ops.object.transform_apply(scale=True)
    for v in o.data.vertices:
        v.co.z += 0.032 * math.sin(v.co.x * 62.0 + 0.6 * math.sin(v.co.x * 17.0)) * (0.55 + 0.45 * (0.5 - v.co.y / h))
    for p in o.data.polygons: p.use_smooth = True
    md = o.modifiers.new('thick', 'SOLIDIFY'); md.thickness = 0.006
    o.data.materials.append(m)
    return o

def light(name, kind, loc, energy, color=(1, 1, 1), size=0.3, rot=(0, 0, 0), size_y=None):
    bpy.ops.object.light_add(type=kind, location=loc, rotation=rot)
    o = bpy.context.object; o.name = name
    o.data.energy = energy; o.data.color = color
    if kind == 'AREA':
        o.data.size = size
        if size_y:
            o.data.shape = 'RECTANGLE'; o.data.size_y = size_y
    else:
        o.data.shadow_soft_size = size
    return o


# ---------------------------------------------------------------- the set
COURIER_NECK = 1.50
COURIER_SHOULDER = (-0.02, 1.38)      # where his arms hinge: forward of his middle (x), and how high
COURIER_ELBOW = (-0.10, 1.10)

def build(cache=CACHE):
    sc = reset()
    if not os.path.exists(os.path.join(cache, 'tex-city.png')):
        draw_pictures(cache)
    wall = plaster('wall', (0.80, 0.76, 0.70))
    wall2 = plaster('wall accent', (0.13, 0.25, 0.28))
    floor = planks('floor', (0.46, 0.29, 0.17), (0.36, 0.22, 0.12))
    white = mat('white', (0.92, 0.91, 0.88), 0.45)
    dark = mat('dark', (0.035, 0.04, 0.05), 0.35)
    wood = grain('wood', (0.60, 0.40, 0.22), (0.42, 0.26, 0.13))
    oak = grain('oak', (0.82, 0.68, 0.48), (0.70, 0.54, 0.34), 0.38)
    metal = mat('metal', (0.55, 0.57, 0.6), 0.3, metal=1.0)
    brass = mat('brass', (0.83, 0.62, 0.30), 0.3, metal=1.0)
    green = mat('leaf', (0.10, 0.42, 0.18), 0.5)
    green2 = mat('leaf light', (0.22, 0.55, 0.20), 0.5)
    terra = mat('pot', (0.72, 0.36, 0.22), 0.7)
    orange = plaster('orange', (0.90, 0.36, 0.10), 0.85, 0.12, 220.0)
    teal = mat('teal', (0.10, 0.45, 0.48), 0.55, coat=0.3)
    cream = plaster('cream', (0.86, 0.80, 0.68), 0.85, 0.10, 240.0)
    navy = plaster('navy', (0.06, 0.10, 0.22), 0.8, 0.10, 240.0)
    felt = plaster('felt', (0.10, 0.11, 0.13), 0.95, 0.10, 400.0)
    red = mat('red', (0.75, 0.06, 0.08), 0.7)
    glass = mat('glass dark', (0.02, 0.02, 0.025), 0.08, coat=1.0)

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
    # hallway: from x=2.3 to x=7.2, between y=-1.3 and y=-0.2. No two boxes share a face: shared faces render black.
    box('hall wall n', (4.8, -0.15, 1.3), (5.0, 0.1, 2.6), wall)
    box('hall wall s', (4.8, -1.35, 1.3), (5.0, 0.1, 2.6), wall)
    box('hall end a', (7.25, -1.175, 1.3), (0.1, 0.25, 2.6), wall)
    box('hall end b', (7.25, -0.25, 1.3), (0.1, 0.1, 2.6), wall)
    box('hall end top', (7.25, -0.675, 2.35), (0.1, 0.75, 0.5), wall)
    box('skirting back', (0, 1.992, 0.05), (4.38, 0.016, 0.1), white)
    box('skirting left', (-2.192, -0.25, 0.05), (0.016, 4.4, 0.1), white)
    box('skirting hall n', (4.8, -0.208, 0.05), (4.9, 0.016, 0.1), white)
    box('skirting hall s', (4.8, -1.292, 0.05), (4.9, 0.016, 0.1), white)
    box('picture rail', (0, 1.992, 2.28), (4.38, 0.016, 0.03), white)
    # a striped rug under the chair, a runner in the hallway
    box('rug', (0.2, 0.2, 0.006), (2.6, 1.9, 0.012), plaster('rug teal', (0.10, 0.40, 0.44), 0.95, 0.2, 300.0), 0.004)
    for i in range(5):
        box('rug stripe', (-0.85 + i * 0.52, 0.2, 0.0135), (0.07, 1.9, 0.003), cream)
    box('runner', (4.6, -0.75, 0.006), (4.2, 0.7, 0.012), orange, 0.004)
    for y in (-1.02, -0.48):
        box('runner edge', (4.6, y, 0.0135), (4.2, 0.04, 0.003), cream)

    # ---- the desk
    box('desk top', (0, 1.55, 0.74), (1.9, 0.85, 0.04), oak, 0.008)
    for x in (-0.88, 0.88):
        for y in (1.2, 1.92):
            box('desk leg', (x, y, 0.36), (0.05, 0.05, 0.72), white, 0.005)
    box('desk mat', (0.06, 1.33, 0.762), (0.92, 0.34, 0.004), felt, 0.002)
    # the monitor: a dark frame, a stand, the picture (lit or black depending on the pass), and a strip of light behind
    tilt = (SCREEN_TILT, 0, 0)
    box('monitor frame', SCREEN_C + Vector((0, 0.022, 0)), (SCREEN_W + 0.022, 0.03, SCREEN_H + 0.022), dark, 0.006, tilt)
    scr = box('SCREEN', SCREEN_C, (SCREEN_W, 0.004, SCREEN_H), mat('screen', (0, 0, 0), 0.2, (1, 1, 1), 0.0), 0, tilt)
    cyl('monitor neck', (0, 1.72, 0.86), 0.022, 0.24, metal)
    box('monitor foot', (0, 1.72, 0.765), (0.30, 0.22, 0.012), metal, 0.004)
    box('strip', (0, 1.705, 1.13), (0.66, 0.008, 0.36), mat('strip', (1, 0.5, 0.2), 0.5, (1.0, 0.42, 0.16), 2.0))
    light('LAMP strip', 'AREA', (0, 1.76, 1.13), 7, (1.0, 0.42, 0.16), 0.8, (math.radians(-90), 0, 0), 0.42)
    # keyboard with its keys, mouse, phone, mug, speakers, books, a pen
    box('keyboard', (0, 1.33, 0.770), (0.44, 0.15, 0.014), dark, 0.004)
    key = mat('key', (0.16, 0.17, 0.19), 0.5)
    for r in range(5):
        n = 14 if r < 4 else 9
        for c in range(n):
            wk = 0.0245 if r < 4 else (0.115 if c == 4 else 0.0245)
            x = -0.2 + 0.0143 + c * 0.0287 if r < 4 else (-0.2 + 0.0143 + (c if c < 4 else c + 3.15 if c > 4 else 5.55) * 0.0287)
            box('key', (x, 1.33 + 0.054 - r * 0.027, 0.780), (wk, 0.022, 0.007), key, 0.002)
    box('mouse', (0.36, 1.33, 0.776), (0.062, 0.105, 0.03), dark, 0.013)
    box('mouse wheel', (0.36, 1.352, 0.792), (0.008, 0.022, 0.006), metal, 0.002)
    box('phone', geom.PHONE_C, (geom.PHONE_W, geom.PHONE_H, 0.009), dark, 0.003, (0, 0, geom.PHONE_ROT))
    box('phone glass', (geom.PHONE_C[0], geom.PHONE_C[1], geom.PHONE_C[2] + 0.0047), (geom.PHONE_W - 0.006, geom.PHONE_H - 0.006, 0.0006), glass, 0, (0, 0, geom.PHONE_ROT))
    cyl('mug', (0.60, 1.52, 0.807), 0.042, 0.09, orange)
    cyl('mug inside', (0.60, 1.52, 0.850), 0.036, 0.006, mat('coffee', (0.09, 0.05, 0.03), 0.2))
    torus('mug handle', (0.648, 1.52, 0.807), 0.026, 0.007, orange, (math.radians(90), 0, 0))
    for sx in (-1, 1):
        box('speaker', (sx * 0.555, 1.80, 0.865), (0.12, 0.13, 0.21), dark, 0.012)
        cyl('speaker cone', (sx * 0.555, 1.733, 0.84), 0.042, 0.006, mat('cone', (0.10, 0.10, 0.11), 0.6), (math.radians(90), 0, 0))
        cyl('speaker tweeter', (sx * 0.555, 1.733, 0.925), 0.018, 0.006, mat('cone', (0.10, 0.10, 0.11), 0.6), (math.radians(90), 0, 0))
        ball('speaker led', (sx * 0.555, 1.734, 0.775), 0.004, mat('led', (0.2, 1, 0.4), 0.3, (0.2, 1.0, 0.4), 6.0))
    for i, (c, w, d, a) in enumerate(((navy, 0.21, 0.15, 0.12), (cream, 0.19, 0.14, -0.10), (orange, 0.17, 0.12, 0.3))):
        box('book flat', (-0.70, 1.37, 0.772 + i * 0.027), (w, d, 0.025), c, 0.003, (0, 0, a))
    cyl('pen', (0.66, 1.25, 0.7725), 0.0045, 0.14, brass, (0, math.radians(90), 1.2), 12)
    box('notebook', (0.66, 1.25, 0.7645), (0.15, 0.21, 0.009), mat('note', (0.90, 0.88, 0.80), 0.8), 0.002, (0, 0, 0.18))
    # a plant: a pot and leaves of two greens
    cyl('pot', (-0.80, 1.74, 0.84), 0.085, 0.16, terra, r2=0.10)
    cyl('pot earth', (-0.80, 1.74, 0.916), 0.092, 0.01, mat('earth', (0.10, 0.07, 0.05), 0.9))
    rng = random.Random(4)
    for i in range(14):
        a = i * 2.399; r = 0.03 + 0.05 * (i / 14); tiltx = 0.25 + 0.5 * (i / 14)
        o = ball('leaf', (-0.80 + r * math.cos(a), 1.74 + r * math.sin(a), 0.99 + 0.11 * (1 - i / 14) + 0.02 * rng.random()), 0.075, green if i % 3 else green2, (0.42, 0.14, 1.35))
        o.rotation_euler = (tiltx * math.sin(a), -tiltx * math.cos(a), a)
    # a desk lamp with a warm bulb under a shade
    cyl('lamp base', (0.74, 1.74, 0.77), 0.075, 0.02, brass)
    cyl('lamp stem', (0.74, 1.74, 1.02), 0.010, 0.50, brass)
    cyl('lamp shade', (0.74, 1.74, 1.32), 0.15, 0.18, cream, r2=0.105)
    ball('lamp bulb', (0.74, 1.74, 1.29), 0.04, mat('bulb', (1, 0.8, 0.55), 0.3, (1.0, 0.72, 0.42), 30.0))
    light('LAMP desk', 'POINT', (0.74, 1.74, 1.23), 22, (1.0, 0.74, 0.46), 0.06)

    # ---- the back wall: prints, a shelf, a supporter's scarf (navy with a red band, no badge)
    pitch = picture('print pitch', os.path.join(cache, 'tex-pitch.png'))
    art = picture('print art', os.path.join(cache, 'tex-art.png'))
    box('frame', (-1.30, 1.985, 1.72), (0.46, 0.02, 0.60), dark); panel('print', (-1.30, 1.9735, 1.72), 0.40, 0.54, pitch, '-y')
    box('frame', (-0.74, 1.985, 1.95), (0.30, 0.02, 0.30), white); box('print', (-0.74, 1.972, 1.95), (0.24, 0.006, 0.24), orange)
    box('frame', (1.38, 1.985, 1.78), (0.56, 0.02, 0.42), wood); panel('print', (1.38, 1.9735, 1.78), 0.50, 0.36, art, '-y')
    box('shelf', (1.42, 1.88, 1.25), (0.9, 0.22, 0.03), wood, 0.004)
    bx = 1.05
    for i, c in enumerate((orange, navy, cream, teal, terra, navy, cream)):
        hh = 0.19 + 0.03 * (i % 3)
        box('book', (bx, 1.88, 1.265 + hh / 2), (0.035 + 0.008 * (i % 2), 0.15, hh), c, 0.002)
        bx += 0.05
    ball('football', (1.60, 1.86, 1.340), 0.075, mat('ball white', (0.93, 0.93, 0.90), 0.45))
    for a, e in ((0, 0), (72, 40), (144, -30), (216, 35), (288, -40), (36, 80)):
        p = Vector((math.cos(math.radians(a)) * math.cos(math.radians(e)), math.sin(math.radians(a)) * math.cos(math.radians(e)), math.sin(math.radians(e))))
        o = cyl('football patch', Vector((1.60, 1.86, 1.340)) + p * 0.0735, 0.026, 0.004, dark, verts=5)
        o.rotation_euler = p.to_track_quat('Z', 'Y').to_euler()
    cyl('cup base', (1.78, 1.88, 1.275), 0.035, 0.02, wood); cyl('cup stem', (1.78, 1.88, 1.31), 0.008, 0.05, brass)
    cyl('cup bowl', (1.78, 1.88, 1.375), 0.022, 0.08, brass, r2=0.045)
    box('scarf', (1.42, 1.975, 0.98), (0.95, 0.012, 0.17), navy, 0.003)
    box('scarf band', (1.42, 1.968, 0.98), (0.95, 0.004, 0.045), red)
    for x in (0.97, 1.87):
        box('scarf end', (x, 1.966, 0.98), (0.045, 0.004, 0.17), white)

    # ---- the left wall: a window on the city at dusk, curtains, its light falling into the room
    box('window frame', (-2.19, 0.6, 1.45), (0.04, 1.34, 1.14), white)
    panel('window view', (-2.166, 0.6, 1.45), 1.24, 1.04, picture('city', os.path.join(cache, 'tex-city.png'), 1.3), '+x')
    box('window bar v', (-2.158, 0.6, 1.45), (0.02, 0.03, 1.04), white); box('window bar h', (-2.160, 0.6, 1.45), (0.014, 1.24, 0.03), white)
    box('window sill', (-2.15, 0.6, 0.86), (0.12, 1.40, 0.03), white, 0.004)
    cyl('curtain rod', (-2.11, 0.6, 2.12), 0.012, 2.3, brass, (math.radians(90), 0, 0), 16)
    drape = mat('drape', (0.80, 0.50, 0.26), 0.9); N, L, B = _tree(drape)          # darker in the hollows of the folds
    tc = N.new('ShaderNodeTexCoord'); wv = N.new('ShaderNodeTexWave'); wv.inputs['Scale'].default_value = 62.0 / (2 * math.pi) / 2
    rp = N.new('ShaderNodeValToRGB'); rp.color_ramp.elements[0].color = (0.42, 0.22, 0.10, 1); rp.color_ramp.elements[1].color = (0.86, 0.56, 0.30, 1)
    L.new(tc.outputs['Object'], wv.inputs['Vector']); L.new(wv.outputs[1], rp.inputs[0]); L.new(rp.outputs[0], B.inputs['Base Color'])
    for y in (-0.24, 1.44):
        curtain('curtain', (-2.11, y, 1.22), 0.50, 1.78, drape)
    light('LAMP window', 'AREA', (-2.05, 0.6, 1.45), 30, (0.50, 0.56, 1.0), 1.1, (0, math.radians(90), 0))
    # ---- an armchair with a cushion and a blanket on the right, a floor lamp beside it
    box('chair seat', (1.55, 0.25, 0.30), (0.8, 0.8, 0.28), orange, 0.06)
    box('chair back', (1.9, 0.25, 0.62), (0.2, 0.8, 0.7), orange, 0.07)
    box('chair arm l', (1.55, 0.66, 0.48), (0.8, 0.16, 0.24), orange, 0.06)
    box('chair arm r', (1.55, -0.16, 0.48), (0.8, 0.16, 0.24), orange, 0.06)
    box('cushion', (1.70, 0.25, 0.56), (0.12, 0.42, 0.40), navy, 0.05, (0, math.radians(-14), 0))
    box('blanket', (1.5, 0.66, 0.615), (0.5, 0.2, 0.04), cream, 0.018)
    cyl('floor lamp base', (1.95, 1.25, 0.015), 0.14, 0.03, brass)
    cyl('floor lamp pole', (1.95, 1.25, 0.80), 0.012, 1.56, brass, verts=16)
    cyl('floor lamp shade', (1.95, 1.25, 1.62), 0.20, 0.26, cream, r2=0.13)
    ball('floor lamp bulb', (1.95, 1.25, 1.58), 0.045, mat('bulb4', (1, 0.8, 0.55), 0.3, (1.0, 0.74, 0.44), 14.0))
    light('LAMP floor', 'POINT', (1.95, 1.25, 1.48), 26, (1.0, 0.76, 0.48), 0.08)
    # ---- the ceiling light: what the viewer sees when the head goes back
    cyl('pendant wire', (0.1, 1.05, 2.44), 0.006, 0.32, dark)
    cyl('pendant shade', (0.1, 1.05, 2.24), 0.26, 0.12, orange, r2=0.12)
    ball('pendant bulb', (0.1, 1.05, 2.19), 0.05, mat('bulb2', (1, 0.85, 0.6), 0.3, (1.0, 0.8, 0.55), 6.0))
    light('LAMP ceiling', 'POINT', (0.1, 1.05, 2.11), 24, (1.0, 0.82, 0.62), 0.12)
    cyl('ceiling rose', (0.1, 1.05, 2.592), 0.07, 0.016, white)

    # ---- the hallway: console, mirror, prints, shoes, coats, and the front door at the end
    box('console', (4.2, -0.33, 0.72), (0.9, 0.24, 0.035), wood, 0.004)
    for x in (3.8, 4.6):
        box('console leg', (x, -0.33, 0.35), (0.035, 0.2, 0.7), wood)
    cyl('vase', (4.4, -0.33, 0.83), 0.045, 0.18, teal, r2=0.03)
    for i in range(5):
        a = i * 1.3
        o = ball('vase leaf', (4.4 + 0.03 * math.cos(a), -0.33 + 0.03 * math.sin(a), 1.02 + 0.03 * i), 0.06, green if i % 2 else green2, (0.35, 0.12, 1.3))
        o.rotation_euler = (0.3 * math.sin(a), -0.3 * math.cos(a), a)
    box('key tray', (3.95, -0.33, 0.745), (0.16, 0.11, 0.012), brass, 0.004)
    box('mirror frame', (4.2, -0.208, 1.5), (0.56, 0.016, 0.76), brass, 0.004)
    box('mirror', (4.2, -0.216, 1.5), (0.5, 0.004, 0.7), mat('mirror', (0.9, 0.9, 0.9), 0.03, metal=1.0))
    for x, w, h, m in ((3.25, 0.28, 0.36, art), (3.62, 0.22, 0.22, pitch)):
        box('hall frame', (x, -1.292, 1.5), (w + 0.04, 0.016, h + 0.04), dark); panel('hall print', (x, -1.2835, 1.5), w, h, m, '+y')
    box('coat rail', (5.9, -1.29, 1.72), (0.6, 0.02, 0.05), wood)
    box('coat', (5.78, -1.25, 1.25), (0.30, 0.10, 0.82), navy, 0.045)
    box('coat 2', (6.06, -1.25, 1.30), (0.26, 0.09, 0.70), plaster('mustard', (0.80, 0.58, 0.14), 0.85, 0.1, 240.0), 0.04)
    box('shoe rack', (6.35, -0.36, 0.20), (0.62, 0.26, 0.02), wood, 0.003); box('shoe rack top', (6.35, -0.36, 0.40), (0.62, 0.26, 0.02), wood, 0.003)
    for x in (6.06, 6.64):
        box('shoe rack side', (x, -0.36, 0.21), (0.02, 0.26, 0.42), wood)
    for i, c in enumerate((white, red, dark)):
        for dx in (-0.05, 0.05):
            ball('shoe', (6.18 + i * 0.17 + dx, -0.36, 0.245 if i < 2 else 0.045), 0.05, c, (0.8, 2.2, 0.75))
    box('doormat', (6.72, -0.68, 0.008), (0.5, 0.66, 0.016), plaster('mat', (0.30, 0.22, 0.14), 0.95, 0.3, 500.0), 0.004)
    cyl('umbrella stand', (6.95, -1.16, 0.25), 0.07, 0.5, brass, r2=0.085)
    cyl('umbrella', (6.95, -1.16, 0.55), 0.022, 0.75, navy, (0.06, 0.05, 0), 12)
    cyl('hall light', (4.4, -0.75, 2.585), 0.16, 0.03, mat('bulb3', (1, 0.9, 0.7), 0.3, (1.0, 0.82, 0.58), 5.0))
    light('LAMP hall', 'POINT', (4.4, -0.75, 2.45), 44, (1.0, 0.80, 0.54), 0.14)
    ball('wall light', (5.4, -0.24, 1.9), 0.07, mat('bulb5', (1, 0.85, 0.6), 0.3, (1.0, 0.78, 0.5), 8.0), (1, 0.5, 1))
    light('LAMP hall 2', 'POINT', (5.4, -0.42, 1.85), 16, (1.0, 0.78, 0.5), 0.08)
    # the front door, hinged on the edge at y = -0.30, opening inwards; a white frame around it
    for y in (-1.065, -0.285):
        box('door jamb', (7.185, y, 1.05), (0.03, 0.03, 2.1), white)
    box('door head', (7.185, -0.675, 2.10), (0.03, 0.81, 0.03), white)
    hinge = bpy.data.objects.new('DOOR hinge', None); sc.collection.objects.link(hinge); hinge.location = (7.2, -0.30, 0)
    door = box('door leaf', (7.2, -0.675, 1.04), (0.045, 0.746, 2.075), teal, 0.004)
    teal2 = mat('teal2', (0.08, 0.38, 0.41), 0.5, coat=0.3)
    parts = [box('door panel a', (7.172, -0.675, 1.50), (0.012, 0.5, 0.74), teal2, 0.004), box('door panel b', (7.172, -0.675, 0.55), (0.012, 0.5, 0.62), teal2, 0.004),
             ball('door knob', (7.14, -0.97, 1.02), 0.032, brass), cyl('door knob plate', (7.172, -0.97, 1.02), 0.045, 0.008, brass, (0, math.radians(90), 0)),
             cyl('peephole', (7.172, -0.675, 1.56), 0.012, 0.012, brass, (0, math.radians(90), 0)), box('letter flap', (7.172, -0.675, 1.02), (0.012, 0.26, 0.05), brass, 0.003)]
    for o in parts:
        o.parent = door; o.matrix_parent_inverse = door.matrix_world.inverted()
    door.parent = hinge; door.matrix_parent_inverse = hinge.matrix_world.inverted()
    # outside: a landing with a brick wall, a neighbour's door and a lamp
    stone = plaster('stone', (0.46, 0.46, 0.46), 0.85, 0.15, 60.0)
    box('landing floor', (8.25, -0.75, -0.05), (2.0, 2.6, 0.1), stone)
    box('landing wall', (9.3, -0.75, 1.3), (0.1, 2.6, 2.6), bricks('brick', (0.50, 0.24, 0.17), (0.40, 0.19, 0.14)))
    box('landing side a', (8.25, 0.60, 1.3), (2.0, 0.1, 2.6), wall); box('landing side b', (8.25, -2.10, 1.3), (2.0, 0.1, 2.6), wall)
    box('landing ceiling', (8.25, -0.75, 2.65), (2.0, 2.6, 0.1), white)
    box('neighbour door', (9.24, -1.25, 1.03), (0.04, 0.78, 2.06), mat('door red', (0.52, 0.10, 0.10), 0.5, coat=0.3), 0.004)
    ball('neighbour knob', (9.21, -0.96, 1.02), 0.03, brass)
    cyl('landing lamp', (9.22, -0.15, 1.95), 0.07, 0.16, mat('bulb6', (1, 0.9, 0.7), 0.3, (1.0, 0.84, 0.6), 9.0), (0, math.radians(90), 0))
    light('LAMP outside', 'AREA', (8.3, -0.75, 2.4), 32, (1.0, 0.86, 0.66), 1.3)
    light('LAMP outside 2', 'POINT', (9.0, -0.15, 1.9), 10, (1.0, 0.84, 0.6), 0.1)
    courier = build_courier(sc, cache, (8.02, -0.70))
    return dict(sc=sc, hinge=hinge, courier=courier)


def build_courier(sc, cache, at):
    """Who rang: a courier holding out a parcel. Jointed at the feet, the neck and the shoulders, so that he can move."""
    cx, cy = at
    skin = mat('skin', (0.78, 0.55, 0.42), 0.55)
    jacket = plaster('jacket', (0.86, 0.60, 0.08), 0.7, 0.1, 260.0)
    trousers = plaster('navy', (0.06, 0.10, 0.22), 0.8, 0.10, 240.0)
    dark = mat('dark', (0.035, 0.04, 0.05), 0.35)
    white = mat('white', (0.92, 0.91, 0.88), 0.45)
    cardb = plaster('card', (0.70, 0.52, 0.33), 0.85, 0.12, 200.0)
    roots = {}
    for k, z in (('body', 0.0), ('head', COURIER_NECK), ('arms', COURIER_SHOULDER[1]), ('parcel', 1.07)):
        e = bpy.data.objects.new(f'COURIER {k}', None); sc.collection.objects.link(e); roots[k] = e
        if k == 'body':
            e.location = (cx, cy, 0)
        else:
            e.parent = roots['body']; e.location = (COURIER_SHOULDER[0] if k == 'arms' else 0, 0, z)
    bpy.context.view_layer.update()
    def add(group, objs):
        for o in (objs if isinstance(objs, list) else [objs]):
            o.parent = roots[group]; o.matrix_parent_inverse = roots[group].matrix_world.inverted()
    for dy in (-0.105, 0.105):
        add('body', limb('leg', (cx, cy + dy, 0.12), (cx, cy + dy, 0.80), 0.078, trousers))
        add('body', ball('shoe', (cx - 0.05, cy + dy, 0.05), 0.07, dark, (1.6, 0.85, 0.7)))
    add('body', ball('torso', (cx, cy, 1.14), 0.245, jacket, (0.82, 1.0, 1.40)))
    add('body', box('zip', (cx - 0.198, cy, 1.16), (0.01, 0.02, 0.44), dark))
    add('body', cyl('collar', (cx, cy, 1.46), 0.105, 0.07, jacket, r2=0.085))
    add('body', box('badge', (cx - 0.185, cy - 0.10, 1.30), (0.012, 0.07, 0.045), white, 0.004))
    for sy in (-1, 1):
        sh = (cx + COURIER_SHOULDER[0], cy + sy * 0.225, COURIER_SHOULDER[1])
        el = (cx + COURIER_ELBOW[0], cy + sy * 0.265, COURIER_ELBOW[1]); ha = (cx - 0.33, cy + sy * 0.205, 1.06)
        add('arms', limb('upper arm', sh, el, 0.066, jacket))
        add('parcel', limb('forearm', el, ha, 0.058, jacket)); add('parcel', ball('hand', ha, 0.058, skin))
    hz = 1.645
    add('head', cyl('neck', (cx, cy, 1.50), 0.05, 0.08, skin))
    add('head', ball('head', (cx, cy, hz), 0.128, skin))
    add('head', ball('cap', (cx, cy, hz + 0.065), 0.132, trousers, (1.0, 1.0, 0.56)))
    add('head', box('peak', (cx - 0.125, cy, hz + 0.062), (0.13, 0.21, 0.018), trousers, 0.008))
    def on_face(az, el, r=0.128):
        a, e = math.radians(az), math.radians(el)
        return (cx - r * math.cos(e) * math.cos(a), cy + r * math.cos(e) * math.sin(a), hz + r * math.sin(e))
    for az in (-21, 21):
        add('head', ball('eye', on_face(az, 6, 0.124), 0.017, dark, (0.6, 1.0, 1.25)))
        add('head', ball('eye light', on_face(az - 2.5, 9.5, 0.137), 0.0045, white))
        add('head', ball('cheek', on_face(az * 1.75, -14, 0.122), 0.022, mat('cheek', (0.86, 0.48, 0.40), 0.6), (0.5, 1.0, 0.8)))
    add('head', ball('nose', on_face(0, -5, 0.128), 0.017, skin))
    for k in range(13):                                             # a smile: a row of beads along the face
        az = -24 + 4 * k
        add('head', ball('smile', on_face(az, -30 + 9 * (az / 24) ** 2, 0.126), 0.0062, dark))
    add('parcel', box('parcel', (cx - 0.37, cy, 1.07), (0.30, 0.44, 0.27), cardb, 0.008))
    add('parcel', box('parcel tape', (cx - 0.37, cy, 1.2065), (0.305, 0.06, 0.003), plaster('cream', (0.86, 0.80, 0.68), 0.85, 0.10, 240.0)))
    add('parcel', panel('parcel label', (cx - 0.5215, cy + 0.08, 1.09), 0.16, 0.11, picture('label', os.path.join(cache, 'tex-label.png')), '-x'))
    return dict(roots, at=(cx, cy))


def set_pass(which):
    """'room': every lamp on, the monitor black. 'screen': only the monitor, pure white. 'all': both (previews)."""
    for o in bpy.data.objects:
        if o.type == 'LIGHT':
            o.hide_render = which == 'screen'
    for m in bpy.data.materials:
        if not m.use_nodes or m.name.startswith('screen'):
            continue
        b = m.node_tree.nodes.get('Principled BSDF')
        if b is None:
            continue
        if 'own' not in m:
            m['own'] = b.inputs['Emission Strength'].default_value
        b.inputs['Emission Strength'].default_value = 0.0 if which == 'screen' else m['own']
    _mats['screen'].node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 0.0 if which == 'room' else 1.0
    bpy.context.scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.0 if which == 'screen' else 1.0


def camera(sc, loc, look, lens=20, pano=False):
    cam = bpy.data.cameras.new('cam'); co = bpy.data.objects.new('cam', cam); sc.collection.objects.link(co); sc.camera = co
    co.location = loc
    d = (Vector(look) - Vector(loc)).normalized()
    co.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    cam.lens = lens or 20; cam.sensor_width = 36; cam.clip_start = 0.02
    if pano:
        cam.type = 'PANO'
        (cam if hasattr(cam, 'panorama_type') else cam.cycles).panorama_type = 'EQUIRECTANGULAR'
    return co


def save_linear(sc, path, alpha=False):
    """Render to float EXR (scene-linear, no view transform) and keep it as a half-float numpy array, top row first."""
    import numpy as np
    sc.render.image_settings.file_format = 'OPEN_EXR'
    sc.render.image_settings.color_depth = '32'
    sc.render.image_settings.color_mode = 'RGBA' if alpha else 'RGB'
    sc.render.filepath = path + '.exr'
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path + '.exr')
    w, h = img.size
    a = np.empty(w * h * 4, dtype=np.float32); img.pixels.foreach_get(a)
    a = a.reshape(h, w, 4)[::-1, :, :4 if alpha else 3]
    np.save(path + '.npy', a.astype(np.float16))
    bpy.data.images.remove(img); os.remove(path + '.exr')
    print('saved', path + '.npy', a.shape, flush=True)


# ---------------------------------------------------------------- the seated view, in every direction
# It is rendered once, as two separate light passes: the room's own lamps, and the monitor alone showing pure white.
# Light adds up, so any picture on the monitor can then be put in afterwards: room + monitor pass x the picture's
# colour. The head turns by re-projecting. A third pass holds the distance to every point, for the focus.
PANO_LON, PANO_LAT = geom.PANO_LON, geom.PANO_LAT

def pano(S, out):
    sc = S['sc']
    os.makedirs(out, exist_ok=True)
    ppd = float(os.environ.get('PPD', geom.PANO_PPD))
    co = camera(sc, HEAD, HEAD + Vector((0, 1, 0)), pano=True)
    co.rotation_euler = (math.radians(90), 0, 0)
    cam = co.data
    cam.longitude_min, cam.longitude_max = math.radians(PANO_LON[0]), math.radians(PANO_LON[1])
    cam.latitude_min, cam.latitude_max = math.radians(PANO_LAT[0]), math.radians(PANO_LAT[1])
    sc.render.resolution_x = int(round((PANO_LON[1] - PANO_LON[0]) * ppd))
    sc.render.resolution_y = int(round((PANO_LAT[1] - PANO_LAT[0]) * ppd))
    sc.cycles.samples = int(os.environ.get('SAMPLES', 64))
    for which in ('room', 'screen'):
        if os.path.exists(os.path.join(out, f'pano-{which}.npy')) and not os.environ.get('FORCE'):
            continue
        set_pass(which)
        save_linear(sc, os.path.join(out, f'pano-{which}'))
    # the distance pass: every surface gives off its own distance to the eye
    dm = bpy.data.materials.new('distance'); dm.use_nodes = True
    N, L = dm.node_tree.nodes, dm.node_tree.links
    N.remove(N['Principled BSDF'])
    em = N.new('ShaderNodeEmission'); cd = N.new('ShaderNodeCameraData')
    L.new(cd.outputs['View Distance'], em.inputs['Color']); L.new(em.outputs[0], N['Material Output'].inputs['Surface'])
    bpy.context.view_layer.material_override = dm
    sc.cycles.samples = 1; sc.cycles.use_denoising = False
    save_linear(sc, os.path.join(out, 'pano-depth'))
    bpy.context.view_layer.material_override = None
    sc.cycles.use_denoising = True


# ---------------------------------------------------------------- the walk to the door: real camera movement
WALK_FPS = geom.WALK_FPS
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
    pitch = -4 + 0.6 * moving * math.sin(2 * math.pi * 1.85 * u + 1) - 3.0 * s(after / 0.8)     # down to the parcel at the end
    return (x + sway * math.cos(math.radians(yaw)), y - sway * math.sin(math.radians(yaw)), 1.62 + bob), yaw, pitch

def door_angle(t):
    k = (t - WALK_UP - WALK_GO - WALK_WAIT) / WALK_OPEN
    k = min(1.0, max(0.0, k)); k = k * k * (3 - 2 * k)
    return -80.0 * k

def _eye(sc, fov):
    co = camera(sc, HEAD, HEAD + Vector((0, 1, 0)), 0)
    co.data.lens = 18 / math.tan(math.radians(fov) / 2)
    co.rotation_mode = 'XYZ'      # pitch about the camera's own x first, then the heading about the vertical
    return co

def _aim(co, pos, yaw, pitch):
    co.location = pos
    co.rotation_euler = (math.radians(90 + pitch), 0, math.radians(-yaw))

def walk(S, out):
    """Frames at WALK_FPS, 960x540, with motion blur, up to the door standing open."""
    sc, hinge = S['sc'], S['hinge']
    os.makedirs(out, exist_ok=True)
    set_pass('all')
    scr = _mats['screen'].node_tree.nodes['Principled BSDF']
    scr.inputs['Emission Color'].default_value = (0.10, 0.42, 0.16, 1); scr.inputs['Emission Strength'].default_value = 2.0
    co = _eye(sc, float(os.environ.get('FOV', 82)))
    total = WALK_UP + WALK_GO + WALK_WAIT + WALK_OPEN + 0.2
    n = int(total * WALK_FPS) + 1
    sc.render.fps = WALK_FPS
    courier_pose(S, 0.0)
    for f in range(-1, n + 2):
        pos, yaw, pitch = walk_pose(max(0.0, f / WALK_FPS))
        _aim(co, pos, yaw, pitch)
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
    sc.render.use_motion_blur = False
    print('walk frames', n, 'seconds', total, flush=True)


# ---------------------------------------------------------------- the open door
DOOR_FPS = geom.DOOR_FPS
DOOR_OFFER = 1.4       # the courier holds the parcel out
DOOR_LOOP = 2.4        # then waits, breathing

def courier_pose(S, t):
    """t seconds after the door has opened: a nod, the parcel held out, then waiting, breathing. Everything in the
    wait is back where it started after DOOR_LOOP seconds, so those frames can be played round and round."""
    def s(k):
        k = min(1.0, max(0.0, k)); return k * k * (3 - 2 * k)
    c = S['courier']; cx, cy = c['at']
    w = 2 * math.pi * max(0.0, t - DOOR_OFFER) / DOOR_LOOP
    wait = s((t - DOOR_OFFER) / 0.6)
    sw, cw = math.sin(w) * wait, (1 - math.cos(w)) * wait
    offer = s((t - 0.35) / (DOOR_OFFER - 0.35))
    c['body'].location = (cx, cy, 0.006 * sw)
    c['body'].rotation_euler = (0, -math.radians(1.6) * offer - math.radians(0.5) * sw, math.radians(0.8) * cw)
    nod = math.sin(math.pi * s(t / 0.8))
    c['head'].rotation_euler = (math.radians(3.0) * sw, -math.radians(9) * nod - math.radians(2) * offer + math.radians(1.2) * cw, math.radians(2.5) * math.sin(2 * w) * wait)
    th = math.radians(19) * offer + math.radians(1.2) * cw                           # the upper arms swing forward from the shoulders
    c['arms'].rotation_euler = (0, th, 0)
    ex, ez = COURIER_ELBOW[0] - COURIER_SHOULDER[0], COURIER_ELBOW[1] - COURIER_SHOULDER[1]
    dx = ex * math.cos(th) + ez * math.sin(th) - ex                                  # and the forearms and the parcel follow the elbows
    dz = -ex * math.sin(th) + ez * math.cos(th) - ez
    c['parcel'].location = (dx, 0, 1.07 + dz)


def door(S, out):
    """The landing through the open door, once and sharp; then the courier alone, moving, to lay over it."""
    sc, hinge = S['sc'], S['hinge']
    os.makedirs(out, exist_ok=True)
    set_pass('all')
    hinge.rotation_euler = (0, 0, math.radians(-80.0))
    co = _eye(sc, float(os.environ.get('FOV', 82)))
    pos, yaw, pitch = walk_pose(WALK_UP + WALK_GO + WALK_WAIT + WALK_OPEN + 0.2)
    _aim(co, pos, yaw, pitch)
    people = [o for o in S['courier']['body'].children_recursive if o.type == 'MESH']
    sc.render.resolution_x, sc.render.resolution_y = geom.DOOR_SIZE
    if not os.path.exists(os.path.join(out, 'door-plate.npy')) or os.environ.get('FORCE'):
        for o in people: o.hide_render = True
        sc.cycles.samples = int(os.environ.get('SAMPLES_STILL', 64))
        save_linear(sc, os.path.join(out, 'door-plate'))
        for o in people: o.hide_render = False
    # the courier alone: everything else still lights him, and keeps only the shadow he casts on it
    sc.render.film_transparent = True
    for o in bpy.data.objects:
        if o.type == 'MESH' and o not in people:
            o.is_shadow_catcher = True
    sc.render.resolution_percentage = 67
    sc.render.use_border = True; sc.render.use_crop_to_border = False
    sc.render.border_min_x, sc.render.border_max_x, sc.render.border_min_y, sc.render.border_max_y = 0.22, 0.80, 0.0, 0.92
    sc.cycles.samples = int(os.environ.get('SAMPLES', 20))
    n = int((DOOR_OFFER + DOOR_LOOP) * DOOR_FPS)
    for f in range(int(os.environ.get('FIRST', 0)), int(os.environ.get('LAST', n - 1)) + 1):
        if os.path.exists(os.path.join(out, f'courier-{f:04d}.npy')) and not os.environ.get('FORCE'):
            continue
        courier_pose(S, f / DOOR_FPS)
        bpy.context.view_layer.update()
        save_linear(sc, os.path.join(out, f'courier-{f:04d}'), alpha=True)
    sc.render.use_border = False; sc.render.resolution_percentage = 100; sc.render.film_transparent = False
    print('courier frames', n, flush=True)


# ---------------------------------------------------------------- the wearer's own hands
# A skeleton of points and bones, given flesh by Blender's skin modifier: one smooth surface, no joints showing.
FINGERS = (-0.029, -0.009, 0.012, 0.031)       # where the four fingers leave the palm (x), index first

def hand_points(curl, thumb_in=0.0):
    """The skeleton in the hand's own frame: wrist at the origin, fingers along +z, thumb towards +x, palm towards +y.
    curl: how far each of the four fingers is folded (0 straight, 1 into the palm)."""
    pts = [((0, 0, -0.035), 0.027), ((0, 0, 0.0), 0.030), ((0.0, 0.0, 0.050), 0.036)]
    edges = [(0, 1), (1, 2)]
    for x, c, ln in zip(FINGERS, curl, (0.046, 0.050, 0.046, 0.036)):
        k = len(pts)
        pts.append(((x, 0.0, 0.094), 0.0118)); edges.append((2, k))
        a1, a2 = c * 1.45, c * 2.9
        p1 = (x * 1.04, ln * math.sin(a1), 0.094 + ln * math.cos(a1))
        p2 = (x * 1.06, p1[1] + ln * 0.82 * math.sin(a2), p1[2] + ln * 0.82 * math.cos(a2))
        pts.append((p1, 0.0102)); pts.append((p2, 0.0088)); edges += [(k, k + 1), (k + 1, k + 2)]
    k = len(pts)
    t = thumb_in
    pts.append(((0.036, 0.004, 0.022), 0.0145)); edges.append((1, k))
    pts.append(((0.062 - 0.030 * t, 0.014 + 0.022 * t, 0.052 + 0.01 * t), 0.0118))
    pts.append(((0.064 - 0.060 * t, 0.026 + 0.030 * t, 0.084 - 0.004 * t), 0.0098)); edges += [(k, k + 1), (k + 1, k + 2)]
    return pts, edges

def make_hand(sc, name, skin, sleeve, cuff, mirror=False):
    pts, edges = hand_points((0, 0, 0, 0))
    me = bpy.data.meshes.new(name)
    sgn = -1 if mirror else 1
    me.from_pydata([(p[0] * sgn, p[1], p[2]) for p, _ in pts], edges, [])
    ob = bpy.data.objects.new(name, me); sc.collection.objects.link(ob)
    md = ob.modifiers.new('skin', 'SKIN'); md.use_smooth_shade = True
    sub = ob.modifiers.new('sub', 'SUBSURF'); sub.levels = 2; sub.render_levels = 2
    for i, (_, r) in enumerate(pts):
        me.skin_vertices[0].data[i].radius = (r, r * (0.56 if i == 2 else 0.78 if i < 2 else 1.0))
        me.skin_vertices[0].data[i].use_root = i == 1
    ob.data.materials.append(skin)
    arm = cyl(name + ' sleeve', (0, 0, -0.20), 0.044, 0.33, sleeve, r2=0.036, verts=32)
    cf = cyl(name + ' cuff', (0, 0, -0.045), 0.040, 0.03, cuff, verts=32)
    for o in (arm, cf):
        o.parent = ob
    return ob, sgn

def pose_hand(ob, sgn, curl, thumb_in, wrist, toward, up):
    """Folds the fingers and places the hand: the wrist at `wrist`, the fingers pointing `toward`, the thumb side `up`."""
    pts, _ = hand_points(curl, thumb_in)
    for v, (p, _) in zip(ob.data.vertices, pts):
        v.co = (p[0] * sgn, p[1], p[2])
    z = Vector(toward).normalized()
    x = (Vector(up) - z * Vector(up).dot(z)).normalized() * sgn
    y = z.cross(x)
    ob.matrix_world = Matrix(((x.x, y.x, z.x, wrist[0]), (x.y, y.y, z.y, wrist[1]), (x.z, y.z, z.z, wrist[2]), (0, 0, 0, 1)))

def hand(out):
    """Three short films with transparency, seen from the eyes (which look along +y):
    hand-up: the left hand comes up to the temple; hand-slide: the finger slides along it; fist: the right fist goes up."""
    os.makedirs(out, exist_ok=True)
    sc = reset()
    sc.render.film_transparent = True
    skin = mat('skin', (0.80, 0.56, 0.43), 0.5)
    skin.node_tree.nodes['Principled BSDF'].inputs['Subsurface Weight'].default_value = 0.25
    skin.node_tree.nodes['Principled BSDF'].inputs['Subsurface Radius'].default_value = (0.012, 0.005, 0.003)
    sleeve = plaster('sleeve', (0.07, 0.11, 0.24), 0.85, 0.12, 300.0)
    cuff = plaster('cuff', (0.16, 0.21, 0.36), 0.85, 0.2, 500.0)
    left, sl = make_hand(sc, 'left', skin, sleeve, cuff)
    right, sr = make_hand(sc, 'right', skin, sleeve, cuff, mirror=True)
    co = camera(sc, (0, 0, 0), (0, 1, 0), 0)
    co.data.lens = 18 / math.tan(math.radians(80) / 2)
    light('key', 'AREA', (0.5, 0.15, 0.45), 10, (1.0, 0.78, 0.55), 0.5, (math.radians(60), 0, math.radians(60)))      # the desk lamp
    light('fill', 'AREA', (-0.6, 0.2, 0.2), 5, (0.5, 0.65, 1.0), 0.8, (math.radians(70), 0, math.radians(-70)))      # the window
    light('screen', 'AREA', (0.1, 0.9, -0.05), 6, (0.45, 1.0, 0.55), 0.6, (math.radians(90), 0, 0))                  # the match
    sc.world.node_tree.nodes['Background'].inputs[0].default_value = (0.06, 0.06, 0.07, 1)
    sc.cycles.samples = int(os.environ.get('SAMPLES', 32))
    sc.render.resolution_x, sc.render.resolution_y = 960, 540
    sc.render.image_settings.file_format = 'PNG'; sc.render.image_settings.color_mode = 'RGBA'
    sc.view_settings.view_transform = 'Standard'

    def s(k):
        k = min(1.0, max(0.0, k)); return k * k * (3 - 2 * k)
    only = os.environ.get('ONLY')
    def shot(name, f):
        if only and f'{name}-{f:02d}' not in only.split(','):
            return
        ob = left if name != 'fist' else right
        ob.data.update()
        sc.render.filepath = os.path.join(out, f'{name}-{f:02d}.png')
        bpy.ops.render.render(write_still=True)
    temple = Vector((-0.085, 0.015, 0.02))                  # the arm of the glasses, just left of the eye
    away = Vector((-0.25, 0.31, -0.40)); near = Vector((-0.185, 0.235, -0.115))
    def show(which):
        for ob in (left, right):
            for o in [ob] + list(ob.children):
                o.hide_render = ob is not which
    show(left)
    n = geom.HAND_UP
    for f in range(n):                                       # up: the forearm swings in, the index finger goes to the temple
        k = s(f / (n - 1))
        wrist = away.lerp(near, k) + Vector((0.03 * math.sin(math.pi * k), 0, 0))
        pose_hand(left, sl, (0.0, 0.85 * k + 0.1, 0.9 * k + 0.1, 0.92 * k + 0.1), 0.6 * k, wrist, temple - wrist + Vector((0, 0.10 * (1 - k), 0.25 * (1 - k))), (0.25, 1.0, 0.1))
        shot('hand-up', f)
    n = geom.HAND_SLIDE
    for f in range(n):                                       # slide: forward along the arm of the glasses and back
        k = math.sin(math.pi * f / (n - 1))
        wrist = near + Vector((0.0, 0.05 * k, 0.004 * k))
        pose_hand(left, sl, (0.0, 0.95, 1.0, 1.02), 0.6, wrist, temple + Vector((0, 0.05 * k, 0)) - wrist, (0.25, 1.0, 0.1))
        shot('hand-slide', f)
    show(right)
    n = geom.HAND_FIST
    for f in range(n):                                       # the fist: up from below on the right, a shake at the top
        u = f / (n - 1)
        k = s(u / 0.45) * (1 - s((u - 0.75) / 0.25))
        shake = 0.018 * math.sin(u * 30) * (1 if 0.4 < u < 0.8 else 0)
        wrist = Vector((0.20, 0.38, -0.52)).lerp(Vector((0.125, 0.36, -0.095 + shake)), k)
        pose_hand(right, sr, (1.0, 1.0, 1.0, 1.0), 1.0, wrist, (0.03, -0.10, 1.0), (1.0, 0.25, 0.0))
        shot('fist', f)


def main():
    cmd = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else CACHE
    if cmd == 'hand':
        return hand(out)
    if cmd == 'preview':
        view = sys.argv[3] if len(sys.argv) > 3 else 'desk'
        S = build(); sc, hinge = S['sc'], S['hinge']
        set_pass('all')
        b = _mats['screen'].node_tree.nodes['Principled BSDF']
        b.inputs['Emission Color'].default_value = (0.15, 0.6, 0.2, 1); b.inputs['Emission Strength'].default_value = 2.5
        if view == 'desk': camera(sc, HEAD, SCREEN_C + Vector((-0.25, 0, -0.03)), 17)
        elif view == 'left': camera(sc, HEAD, HEAD + Vector((-1.0, 0.75, 0.05)), 17)
        elif view == 'up': camera(sc, HEAD, HEAD + Vector((0, 0.5, 1)), 17)
        elif view == 'turn': camera(sc, HEAD + Vector((0.1, -0.2, 0.42)), (4.0, -0.75, 1.3), 17)
        elif view == 'hall': camera(sc, (3.0, -0.75, 1.62), (7.2, -0.75, 1.3), 17)
        elif view == 'door':
            hinge.rotation_euler = (0, 0, math.radians(-80)); courier_pose(S, float(os.environ.get('T', 2.0)))
            co = _eye(sc, 82); _aim(co, *walk_pose(99))
        sc.cycles.samples = int(os.environ.get('SAMPLES', 32))
        sc.render.resolution_x, sc.render.resolution_y = 960, 540
        sc.render.filepath = out; sc.render.image_settings.file_format = 'PNG'
        bpy.ops.render.render(write_still=True)
        return
    S = build(out)
    if cmd in ('pano', 'all'):
        pano(S, out)
    if cmd in ('walk', 'all'):
        if cmd == 'all':
            S = build(out)
        walk(S, out)
    if cmd in ('door', 'all'):
        if cmd == 'all':
            S = build(out)
        door(S, out)
    if cmd == 'all':
        hand(out)


if __name__ == '__main__':
    main()
