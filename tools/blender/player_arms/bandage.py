"""Add the first-person dressing and the wound it covers to the editable player-arms scene.
Run: blender -b --python-exit-code 1 --python tools/blender/player_arms/bandage.py
The wrap, pad and wound are authored in the left forearm pivot's space; the roll, closure bar and
pouch around their own centres, axle along X. Gameplay owns every motion and its timing.
"""
import bpy
import json
import math
import sys
from pathlib import Path
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(Path(__file__).resolve().parent), str(ROOT / 'tools/blender')]
from common import active, ease
from detail import normal_map
from textile import crepe, ripple
from rig import xyz
from sculpt import lerp
from texture_maps import finish_image, map_textures
import wound

ASSET = ROOT / '.cache/blender/player/arms/player-arms.blend'
GLB = ROOT / 'public/models/player/bandage.glb'
GUIDE = ROOT / 'src/weapons/bandage-path.ts'
bpy.ops.wm.open_mainfile(filepath=str(ASSET))
for obj in list(bpy.data.objects):
    if obj.name.startswith('Bandage_'):
        bpy.data.objects.remove(obj, do_unlink=True)
for datablocks in [bpy.data.meshes, bpy.data.materials, bpy.data.images]:
    for block in list(datablocks):
        if block.name.startswith('Bandage_') and block.users == 0:
            datablocks.remove(block)
exported = []

def mesh(name, vertices, faces, uvs, mat):
    data = bpy.data.meshes.new(name)
    data.from_pydata([xyz(v) for v in vertices], [], faces)
    data.update()
    for poly in data.polygons:
        poly.use_smooth = True
    layer = data.uv_layers.new(name='UVMap')
    for face in data.polygons:
        for loop in face.loop_indices:
            layer.data[loop].uv = uvs[data.loops[loop].vertex_index]
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    data.materials.append(mat)
    exported.append(obj)
    return obj

def surface(name, color, packed, normal):
    mat = bpy.data.materials.new(f'Bandage_{name}')
    base = finish_image(f'Bandage_{name}_color', color, ASSET.parent, color=True)
    map_textures(mat, base, finish_image(f'Bandage_{name}_surface', packed, ASSET.parent),
                 finish_image(f'Bandage_{name}_normal', normal, ASSET.parent))
    # Ribbon, pouch and torn cloth all show their undersides.
    mat.use_backface_culling = False
    return mat

# One atlas dresses the strip, its loose tail, the pad and the roll: crepe across the first STRIP_U
# of the width, the edges of the rolled-up layers across the rest. Both repeat along V.
TILE = .112
WIDTH = .048
color, packed, height, STRIP_U, COIL_U = crepe(TILE, WIDTH)
crepe_mat = surface('crepe', color, packed, normal_map(height, 1))

SEGMENTS = 200
TURNS = 2
START = math.pi / 2      # the wound faces up and back at the eye
Z_WOUND = -.190          # the pad covers it and the strip starts there
CLEARANCE = .0018        # gauze stands this far off the woven sleeve
THICKNESS = .0013        # each lap steps over the edge of the one beneath by this much
PUCKER = .0005           # lower than the thickness so overlapping laps don't cross
PAD = (.034, .026, .0046)  # half-length, half-width and thickness

# The sleeve is an oval that tapers hard into the cuff, so a single radius
# function either sank the gauze into the arm at the elbow end or floated it
# off the wrist end. Measure the real envelope of the exported skins once, in
# the fore bone's own frame, and ride the table instead.
rig = bpy.data.objects['Player_arm_rig']
bone = rig.data.bones['fore']
HEAD, AXIS = bone.head_local, (bone.tail_local - bone.head_local).normalized()
PROFILE_BINS, PROFILE_MIN, PROFILE_MAX = 24, .110, .310
PROFILE_STEP = .01

def build_profile():
    rows = round((PROFILE_MAX - PROFILE_MIN) / PROFILE_STEP) + 1
    table = [[0.0] * PROFILE_BINS for _ in range(rows)]
    for skin in (bpy.data.objects['Sleeve'], bpy.data.objects['Glove']):
        group, matrix = skin.vertex_groups['fore'].index, skin.matrix_world
        for vertex in skin.data.vertices:
            weight = next((g.weight for g in vertex.groups if g.group == group), 0.0)
            if weight < .5:
                continue
            rel = (matrix @ vertex.co) - HEAD
            d = rel.dot(AXIS)
            if not PROFILE_MIN <= d <= PROFILE_MAX:
                continue
            radial = rel - AXIS * d
            radius = math.hypot(radial.x, radial.z)   # ring plane is Blender X/Z
            if radius < .02:
                continue
            i = min(rows - 1, round((d - PROFILE_MIN) / PROFILE_STEP))
            j = int((math.atan2(radial.z, radial.x) % math.tau) / math.tau * PROFILE_BINS) % PROFILE_BINS
            table[i][j] = max(table[i][j], radius)
    # Fill gaps from the neighbouring cells so the ribbon never falls back to
    # a guessed radius: an unsampled sector must not leave a hole under cloth.
    for i in range(rows):
        for j in range(PROFILE_BINS):
            if table[i][j] >= .02:
                continue
            near = [table[min(rows - 1, max(0, i + di))][(j + dj) % PROFILE_BINS]
                    for di in (-1, 0, 1) for dj in (-1, 0, 1)]
            table[i][j] = max([r for r in near if r >= .02] or [.033])
    return table

SLEEVE = build_profile()

def sleeve_radius(z, a):
    """Outer sleeve radius under the gauze at axial station `z`, azimuth `a`.
    Bilinear on the measured table, so the cloth follows the taper and oval."""
    x = min(len(SLEEVE) - 1.0001, max(0.0, (-z - PROFILE_MIN) / PROFILE_STEP))
    i, fx = int(x), x - int(x)
    y = (a % math.tau) / math.tau * PROFILE_BINS
    j, fy = int(y) % PROFILE_BINS, y - int(y)
    k = (j + 1) % PROFILE_BINS
    return lerp(lerp(SLEEVE[i][j], SLEEVE[i][k], fy),
                lerp(SLEEVE[i + 1][j], SLEEVE[i + 1][k], fy), fx)

def pad_height(z, a):
    """How far the pad lifts whatever lies over it."""
    turn = (a - START + math.pi) % math.tau - math.pi
    r = (abs((z - Z_WOUND) / PAD[0]) ** 3.2 + abs(turn * .041 / PAD[1]) ** 3.2) ** (1 / 3.2)
    return PAD[2] * ease((1.12 - r) / .34)

def helix(t):
    """Azimuth and axial station along the strip: over the wound, out to the cuff, then back up the arm."""
    z = Z_WOUND + lerp(-.024 * ease(t / .26), .030, ease((t - .20) / .80) if t > .20 else 0)
    return START + t * TURNS * math.tau, z

def cloth_radius(t, side):
    """Radius of the strip `t` along its length and `side` (-1..1) across it: it hugs the sleeve
    and pad and climbs over every earlier lap that lies under this station."""
    angle, z = helix(t)
    at = z + side * WIDTH / 2
    under = 0
    for lap in range(1, TURNS + 1):
        before = t - lap / TURNS
        if before < 0:
            break
        under += ease((WIDTH / 2 + .0008 - abs(at - helix(before)[1])) / .0022) * min(1, before * 40)
    # Tension draws slanting puckers from the pulled edge; the edges themselves are pressed down.
    pucker = PUCKER * (.5 + .5 * math.sin(t * 171 + side * 2.6 + 1.7 * math.sin(t * 23))) * (.45 + .55 * math.sin(t * 61 + side) ** 2)
    pressed = .0006 * max(0, (abs(side) - .9) / .1)
    return sleeve_radius(at, angle) + pad_height(at, angle) + CLEARANCE + THICKNESS * under + pucker - pressed

# Overlapping turns; each quad is two triangles in winding order, revealed as the cloth is laid.
# Lanes are denser where the cloth steps over an edge and where its own edges turn down.
LANES = [-1, -.9, -.74, -.42, 0, .42, .74, .9, 1]
COLUMNS = len(LANES)
strip_length = TURNS * math.tau * .046
verts, uv = [], []
for i in range(SEGMENTS + 1):
    t = i / SEGMENTS
    angle, z = helix(t)
    for side in LANES:
        # Uneven hand tension wanders the edges by a third of a millimetre.
        station = z + side * WIDTH * .5 + .00035 * math.sin(t * 97 + side * 2)
        radius = cloth_radius(t, side)
        verts.append((radius * math.cos(angle), radius * math.sin(angle), station))
        uv.append(((side * .5 + .5) * STRIP_U, t * strip_length / TILE))
faces = []
for i in range(SEGMENTS):
    for j in range(COLUMNS - 1):
        v = i * COLUMNS + j
        faces.extend([(v, v+1, v+COLUMNS), (v+1, v+COLUMNS+1, v+COLUMNS)])
mesh('Bandage_wrap', verts, faces, uv, crepe_mat)

# The sterile pad: quilted cotton that follows the arm it will be pressed on.
verts, faces, uv = [], [], []
N = 26
for i in range(N + 1):
    for j in range(N + 1):
        # A square grid pulled onto a superellipse keeps the rounded corners evenly meshed.
        p, q = 2 * i / N - 1, 2 * j / N - 1
        pull = (max(abs(p), abs(q)) / ((abs(p) ** 5 + abs(q) ** 5) ** .2)) if p or q else 1
        p, q = p * pull, q * pull
        edge = max(abs(2 * i / N - 1), abs(2 * j / N - 1))
        z, a = Z_WOUND + p * PAD[0] * 1.02, START + q * PAD[1] * 1.02 / .041
        quilt = .00045 * (math.sin(p * 11) * math.sin(q * 9))
        r = sleeve_radius(z, a) + .0012 + (PAD[2] + quilt) * math.sqrt(max(0, 1 - max(0, (edge - .8) / .2) ** 2))
        verts.append((r * math.cos(a), r * math.sin(a), z))
        uv.append(((.08 + .84 * (p * .5 + .5)) * STRIP_U, q * PAD[1] / TILE))
        if i < N and j < N:
            v = i * (N + 1) + j
            faces.append((v, v + N + 1, v + N + 2, v + 1))
mesh('Bandage_pad', verts, faces, uv, crepe_mat)

# The roll winds outwards, so its loose end stands one thickness proud, and its layers have
# telescoped a little around the open core.
SIDES, ROLL = 48, .019
PROFILE = [(-1, .93), (-.94, 1), (-.4, .985), (.35, .99), (.93, 1), (1, .93)]
RINGS = [(.93, 0), (.80, .0007), (.62, .0002), (.44, .0011), (.27, .0006), (.17, .0012), (.15, -.006)]
verts, faces, uv = [], [], []
def grid(rows, flip):
    """Join `rows` of SIDES + 1 (vertex, uv) pairs into quads."""
    first = len(verts)
    for row in rows:
        for vertex, coord in row:
            verts.append(vertex)
            uv.append(coord)
    for r in range(len(rows) - 1):
        for j in range(SIDES):
            a = first + r * (SIDES + 1) + j
            quad = (a, a + 1, a + SIDES + 2, a + SIDES + 1)
            faces.append(quad[::-1] if flip else quad)
turns = [(j / SIDES, j * math.tau / SIDES) for j in range(SIDES + 1)]
wound_radius = lambda u: ROLL - THICKNESS * (1 - u)
grid([[((x * WIDTH / 2, r * wound_radius(u) * math.cos(a), r * wound_radius(u) * math.sin(a)), ((x * .5 + .5) * STRIP_U, u * math.tau * ROLL / TILE)) for u, a in turns]
      for x, r in PROFILE], True)
# The cut end itself: a sliver of cloth edge closing the step.
first = len(verts)
for x, r in PROFILE:
    for u in (0, 1):
        verts.append((x * WIDTH / 2, r * wound_radius(u), 0))
        uv.append(((x * .5 + .5) * STRIP_U, u * THICKNESS / TILE))
faces += [(first + 2 * k, first + 2 * k + 1, first + 2 * k + 3, first + 2 * k + 2) for k in range(len(PROFILE) - 1)]
for side in (-1, 1):
    # Only the rim follows the loose end; the inner rings are closed.
    grid([[((side * (WIDTH / 2 + rise), r * at * math.cos(a), r * at * math.sin(a)), (COIL_U + (1 - COIL_U) * r / .93 * .98, u))
           for u, a in turns for at in [wound_radius(u if r > .9 else 1)]] for r, rise in RINGS], side < 0)
mesh('Bandage_roll', verts, faces, uv, crepe_mat)

# Closure bar and pouch share one small atlas: printed foil, with a plain polymer patch in its corner.
KIT = 256
v, u = np.mgrid[0:KIT, 0:KIT].astype(np.float32) / KIT
crumple = .6 * ripple((KIT, KIT), (5, 5), 21) + .4 * ripple((KIT, KIT), (15, 13), 22)
foil = np.stack([.070 + .008 * crumple, .076 + .008 * crumple, .040 + .005 * crumple], -1)
ink = np.zeros((KIT, KIT))
rng = np.random.default_rng(4)
for row, (top, tall) in enumerate([(.80, .050), (.70, .030), (.645, .022), (.60, .022), (.555, .022), (.46, .030), (.405, .022), (.36, .022)]):
    # Lettering at this size reads only as its line, word and stroke rhythm.
    at = .16
    while at < (.70 if row % 3 else .84):
        word = rng.uniform(.05, .15)
        stroke = np.clip(.62 + .5 * np.sin((u - at) * (700 if tall < .04 else 330)), 0, 1)
        ink = np.maximum(ink, ((np.abs(v - top) < tall / 2) & (u > at) & (u < at + word)) * stroke)
        at += word + .022
ink = np.maximum(ink, (np.abs(v - .285) < .006) & (u > .16) & (u < .84))
foil = foil + (np.array((.34, .33, .26)) - foil) * ink[..., None]
polymer = (u > .9) & (v < .1)
foil = np.where(polymer[..., None], (.052, .055, .036), foil)
kit = surface('kit', np.clip(foil, .01, .8).astype(np.float32),
              np.stack([np.ones_like(u), np.where(polymer, .42, .36 + .05 * crumple), np.zeros_like(u)], -1).astype(np.float32),
              normal_map(np.where(polymer, 0, crumple * .8), 1).astype(np.float32))

# The bar that hooks the strip onto itself: a slim curved bow with a lip at each end.
bar = [(-.0080, 0), (-.0076, .0018), (-.0050, .0027), (.0050, .0027), (.0076, .0018), (.0080, 0), (.0050, .0006), (-.0050, .0006)]
stations = [(-1, .55), (-.985, .85), (-.95, 1), (-.86, 1), (-.82, .82), (.82, .82), (.86, 1), (.95, 1), (.985, .85), (1, .55)]
verts = [(x * .0205, y * s + (.0006 if abs(x) > .84 else 0), z * s) for x, s in stations for z, y in bar]
B = len(bar)
faces = [(k * B + j, k * B + (j + 1) % B, (k + 1) * B + (j + 1) % B, (k + 1) * B + j) for k in range(len(stations) - 1) for j in range(B)]
faces += [tuple(range(B))[::-1], tuple(range((len(stations) - 1) * B, len(stations) * B))]
mesh('Bandage_clip', verts, faces, [(.95, .05)] * len(verts), kit)

# The torn pouch: a flattened foil sleeve, crimped shut at the far end and ripped open at the hand's.
verts, faces, uv = [], [], []
AROUND, LENGTHS = 40, 18
for i in range(LENGTHS + 1):
    s = i / LENGTHS
    for j in range(AROUND + 1):
        a = j / AROUND * math.tau
        rip = .006 * math.sin(a * 5 + 1) + .004 * math.sin(a * 13) + .003 * math.sin(a * 29 + 2)
        x = lerp(-.052, .020 + rip, s)
        full = ease(s / .42)
        dent = 1 + (.10 * math.sin(a * 3 + s * 9) + .07 * math.sin(a * 7 - s * 21) + .05 * math.sin(a * 11 + s * 34)) * (.35 + .65 * full)
        wide, deep = lerp(.036, .029, full) * lerp(1, dent, .4), lerp(.0006, .0225, full) * dent
        verts.append((x, deep * math.cos(a), wide * math.sin(a)))
        uv.append((.02 + .86 * abs(2 * j / AROUND - 1), .04 + .9 * s))
        if i < LENGTHS and j < AROUND:
            k = i * (AROUND + 1) + j
            faces.append((k, k + 1, k + AROUND + 2, k + AROUND + 1))
mesh('Bandage_pouch', verts, faces, uv, kit)

# The wound lies on the measured cloth itself: the coarse profile above would float it off the folds.
sleeve = bpy.data.objects['Sleeve']
cloth = BVHTree.FromPolygons([sleeve.matrix_world @ p.co for p in sleeve.data.vertices], [p.vertices for p in sleeve.data.polygons])
color, packed, height = wound.paint()
texel = (wound.AROUND[1] - wound.AROUND[0]) / wound.SIZE[0]
# finish_image encodes every channel of a color tile, so alpha goes in decoded.
color[..., 3] = np.where(color[..., 3] <= .04045, color[..., 3] / 12.92, ((color[..., 3] + .055) / 1.055) ** 2.4)
wound_mat = surface('wound', color.astype(np.float32), packed.astype(np.float32), normal_map(height, .5 / texel).astype(np.float32))
shader = wound_mat.node_tree.nodes['Principled BSDF']
image = shader.inputs['Base Color'].links[0].from_node
wound_mat.node_tree.links.new(image.outputs['Alpha'], shader.inputs['Alpha'])
wound_mat.surface_render_method = 'BLENDED'
verts, faces, uv = [], [], []
COLS, ROWS = 88, 64
girth = sleeve_radius(Z_WOUND, START)
for i in range(ROWS + 1):
    z = Z_WOUND + lerp(*wound.ALONG, i / ROWS)
    for j in range(COLS + 1):
        a = START + lerp(*wound.AROUND, j / COLS) / girth
        out = Vector((math.cos(a), 0, math.sin(a)))
        hit = cloth.ray_cast(HEAD + AXIS * -z + out * .12, -out)[0]
        r = (hit - HEAD - AXIS * -z).length if hit else sleeve_radius(z, a)
        lift = height[min(wound.SIZE[1] - 1, i * wound.SIZE[1] // ROWS), min(wound.SIZE[0] - 1, j * wound.SIZE[0] // COLS)]
        r += .0010 + max(0, lift)
        verts.append((r * math.cos(a), r * math.sin(a), z))
        uv.append((j / COLS, i / ROWS))
        if i < ROWS and j < COLS:
            k = i * (COLS + 1) + j
            faces.append((k, k + 1, k + COLS + 2, k + COLS + 1))
mesh('Bandage_wound', verts, faces, uv, wound_mat)

GUIDE.write_text('// Generated by tools/blender/player_arms/bandage.py; forearm-pivot local.\n'
                 '/** Rows of quads along the strip, vertices across it, and its full width. */\n'
                 f'export const BANDAGE_SEGMENTS = {SEGMENTS};\n'
                 f'export const BANDAGE_COLUMNS = {COLUMNS};\n'
                 f'export const BANDAGE_WIDTH = {WIDTH};\n'
                 f'export const BANDAGE_TURNS = {TURNS};\n'
                 f'export const BANDAGE_ROLL_RADIUS = {ROLL};\n'
                 '/** Length of cloth one repeat of the weave covers. */\n'
                 f'export const BANDAGE_TILE = {TILE};\n'
                 '/** Middle of the wound: azimuth, radius of the sleeve there, and station along the arm. */\n'
                 'export const BANDAGE_WOUND = ' + json.dumps([round(START, 6), round(girth, 6), Z_WOUND]) + ';\n')
# Don't touch the existing arms GLB: this prop is loaded beside it. The blend
# remains the single editable scene for the arm skin and cloth.
active(exported[0])
for obj in exported:
    obj.select_set(True)
bpy.ops.export_scene.gltf(filepath=str(GLB), export_format='GLB', use_selection=True,
                          export_animations=False, export_image_format='WEBP', export_image_quality=88)
bpy.ops.wm.save_as_mainfile(filepath=str(ASSET))
print(f'Bandage: {GLB}; {SEGMENTS} strip sections; wound radius {girth:.4f}')
