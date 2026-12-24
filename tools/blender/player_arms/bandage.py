"""Add the first-person dressing to the editable player-arms scene.
Run: blender -b --python-exit-code 1 --python tools/blender/player_arms/bandage.py
The strip is authored in the left forearm pivot's local space; the roll is
in the right hand's local space. Gameplay samples the guide and controls time.
"""
import bpy
import json
import math
import sys
from pathlib import Path
from mathutils import Vector, Matrix

ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(Path(__file__).resolve().parent), str(ROOT / 'tools/blender')]
from poses import key_pose, timing_curves
from common import active, ease
from detail import normal_map
from textile import crepe
from rig import TO_BLENDER, xyz
from sculpt import lerp
from texture_maps import finish_image, map_textures

ASSET = ROOT / '.cache/blender/player/arms/player-arms.blend'
GLB = ROOT / 'public/models/player/bandage.glb'
GUIDE = ROOT / 'src/weapons/bandage-path.ts'
bpy.ops.wm.open_mainfile(filepath=str(ASSET))
for obj in list(bpy.data.objects):
    if obj.name.startswith('Bandage_'):
        bpy.data.objects.remove(obj, do_unlink=True)
for datablocks in [bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.actions]:
    for block in list(datablocks):
        if block.name.startswith('Bandage_') and (block.users == 0 or
           (datablocks is bpy.data.actions and block.use_fake_user and block.users == 1)):
            datablocks.remove(block)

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
    return obj

# One atlas dresses the strip, its loose tail and the roll: crepe across the first STRIP_U of
# the width, the edges of the rolled-up layers across the rest. Both repeat along V.
TILE = .112
color, surface, height, STRIP_U, COIL_U = crepe(TILE)
mat = bpy.data.materials.new('Bandage_crepe')
mat.use_nodes = True
map_textures(mat, finish_image('Bandage_color', color, ASSET.parent, color=True), finish_image('Bandage_surface', surface, ASSET.parent),
             finish_image('Bandage_normal', normal_map(height, 1), ASSET.parent))
# Exported ribbon has a deliberately exposed underside during the wind.
mat.use_backface_culling = False

# Three overlapping helical turns advance from the cuff along the forearm.
# Wrist radius changes on the fixed elbow's reach sphere as the roll advances.
# Each quad is two triangles in progression order, revealed continuously.
SEGMENTS = 180
TURNS = 3
WIDTH = .044
Z_CUFF, Z_FORE = -.232, -.172  # over the sleeve cuff; 20 mm advance per turn; 24 mm overlap
ELBOW_R = (0.0, 0.0, -.515)  # fixed right elbow in left-forearm space
FORE_LENGTH = .30
CLEARANCE = .0018       # gauze stands this far off the woven sleeve
THICKNESS = .0012       # each lap steps over the edge of the one beneath by this much
PUCKER = .0004          # lower than the thickness so overlapping laps don't cross

# The sleeve is an oval that tapers hard into the cuff, so a single radius
# function either sank the gauze into the arm at the elbow end or floated it
# off the wrist end. Measure the real envelope of the exported skins once, in
# the fore bone's own frame, and ride the table instead.
rig = bpy.data.objects['Player_arm_rig']
PROFILE_BINS, PROFILE_MIN, PROFILE_MAX = 24, .110, .310
PROFILE_STEP = .01

def build_profile():
    bone = rig.data.bones['fore']
    head, axis = bone.head_local, (bone.tail_local - bone.head_local).normalized()
    rows = round((PROFILE_MAX - PROFILE_MIN) / PROFILE_STEP) + 1
    table = [[0.0] * PROFILE_BINS for _ in range(rows)]
    for skin in (bpy.data.objects['Sleeve'], bpy.data.objects['Glove']):
        group, matrix = skin.vertex_groups['fore'].index, skin.matrix_world
        for vertex in skin.data.vertices:
            weight = next((g.weight for g in vertex.groups if g.group == group), 0.0)
            if weight < .5:
                continue
            rel = (matrix @ vertex.co) - head
            d = rel.dot(axis)
            if not PROFILE_MIN <= d <= PROFILE_MAX:
                continue
            radial = rel - axis * d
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

def helix(t):
    """Shared parameterisation: azimuth and axial station along the strip."""
    return math.pi - t * TURNS * math.tau, Z_CUFF + (Z_FORE - Z_CUFF) * t

def cloth_radius(t, side):
    """Radius of the strip `t` along its length and `side` (-1..1) across it: it hugs the sleeve
    and climbs over every earlier lap that lies under this station."""
    angle, z = helix(t)
    offset = side * WIDTH / 2
    step = (Z_FORE - Z_CUFF) / TURNS
    under = sum(ease((WIDTH / 2 - k * step + .0008 - offset) / .0022) * min(1, max(0, (t * TURNS - k) * 24))
                for k in range(1, TURNS + 1))
    # Tension draws slanting puckers from the pulled edge; the edges themselves are pressed down.
    pucker = PUCKER * (.5 + .5 * math.sin(t * 171 + side * 2.6 + 1.7 * math.sin(t * 23))) * (.45 + .55 * math.sin(t * 61 + side) ** 2)
    pressed = .0006 * max(0, (abs(side) - .9) / .1)
    return sleeve_radius(z + offset, angle) + CLEARANCE + THICKNESS * under + pucker - pressed

def point(t):
    """Middle of the strip where it meets the arm."""
    angle, z = helix(t)
    r = cloth_radius(t, 0)
    return (r * math.cos(angle), r * math.sin(angle), z)

verts, uv = [], []
# Denser where the cloth steps over an edge and where its own edges turn down.
LANES = [-1, -.9, -.78, -.42, 0, .2, .56, .9, 1]
COLUMNS = len(LANES)
strip_length = TURNS * math.tau * .046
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
    k = i * COLUMNS
    for j in range(COLUMNS - 1):
        v = k + j
        faces.extend([(v, v+1, v+COLUMNS), (v+1, v+COLUMNS+1, v+COLUMNS)])
wrap = mesh('Bandage_wrap', verts, faces, uv, mat)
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
wound = lambda u: ROLL - THICKNESS * (1 - u)
grid([[((x * WIDTH / 2, r * wound(u) * math.cos(a), r * wound(u) * math.sin(a)), ((x * .5 + .5) * STRIP_U, u * math.tau * ROLL / TILE)) for u, a in turns]
      for x, r in PROFILE], True)
# The cut end itself: a sliver of cloth edge closing the step.
first = len(verts)
for x, r in PROFILE:
    for u in (0, 1):
        verts.append((x * WIDTH / 2, r * wound(u), 0))
        uv.append(((x * .5 + .5) * STRIP_U, u * THICKNESS / TILE))
faces += [(first + 2 * k, first + 2 * k + 1, first + 2 * k + 3, first + 2 * k + 2) for k in range(len(PROFILE) - 1)]
for side in (-1, 1):
    # Only the rim follows the loose end; the inner rings are closed.
    grid([[((side * (WIDTH / 2 + rise), r * at * math.cos(a), r * at * math.sin(a)), (COIL_U + (1 - COIL_U) * r / .93 * .98, u))
           for u, a in turns for at in [wound(u if r > .9 else 1)]] for r, rise in RINGS], side < 0)
roll = mesh('Bandage_roll', verts, faces, uv, mat)
# The roll sits in the palm; the same offset determines the straight wrist's
# reach from the fixed elbow to the advancing roll station.
PALM_DEPTH = .032
PALM_LENGTH = .066
roll.location = xyz((0, -PALM_DEPTH, -PALM_LENGTH))
REACH = FORE_LENGTH + PALM_LENGTH

# Unequal lap durations and short tension slowdowns, not three identical
# stop/start motor strokes. Hermite tangents keep velocity continuous.
FEED_KEYS = [(0, 0, 0), (.16, .13, 1.55), (.37, 1/3, .26),
             (.51, .54, 1.8), (.65, 2/3, .30), (.81, .90, 1.25), (1, 1, 0)]
GRIP_KEYS = [(0, .4), (.16, .78), (.37, 1), (.46, .60),
             (.65, .96), (.80, .76), (1, .95)]

def feed_at(t):
    for a, b in zip(FEED_KEYS, FEED_KEYS[1:]):
        if t <= b[0]:
            dt = b[0] - a[0]
            u = (t - a[0]) / dt
            return ((2*u**3 - 3*u*u + 1) * a[1] + (u**3 - 2*u*u + u) * dt * a[2]
                    + (-2*u**3 + 3*u*u) * b[1] + (u**3 - u*u) * dt * b[2])
    return 1.0

def grip_at(t):
    for a, b in zip(GRIP_KEYS, GRIP_KEYS[1:]):
        if t <= b[0]:
            return lerp(a[1], b[1], ease((t - a[0]) / (b[0] - a[0])))
    return GRIP_KEYS[-1][1]

def guide_state(t):
    """Straight wrist, fixed elbow, advancing roll, and a little forearm roll."""
    feed = feed_at(t)
    ang, z = helix(feed)
    # Turn the palm partly into the task rather than presenting a stiff
    # knuckle-up grip. A small lead/relax beat changes pronation on each pull.
    # Equal endpoint lead preserves all three wrist turns as well as roll turns.
    roll_radius = math.sqrt(REACH**2 + PALM_DEPTH**2 - (z - ELBOW_R[2])**2)
    lead = .10 + .012 * math.sin(feed * TURNS * math.tau) * math.sin(math.pi * feed)
    pronation = math.asin(roll_radius * math.sin(lead) / PALM_DEPTH)
    depth = PALM_DEPTH * math.cos(pronation)
    reach = math.hypot(REACH, depth)
    theta = math.acos((z - ELBOW_R[2]) / reach) + math.atan2(depth, REACH)
    ang += lead
    radial = Vector((math.cos(ang), math.sin(ang), 0.0))
    axis = Vector((0.0, 0.0, 1.0))
    finger = radial * math.sin(theta) + axis * math.cos(theta)
    back = ((radial * math.cos(theta) - axis * math.sin(theta)) * math.cos(pronation)
            + axis.cross(radial) * math.sin(pronation))
    pos = Vector(ELBOW_R) + finger * FORE_LENGTH
    return tuple(pos), tuple(finger), tuple(back), feed, grip_at(t)

guide = bpy.data.objects.new('Bandage_hand_guide', None)
bpy.context.collection.objects.link(guide)
guide.rotation_mode = 'QUATERNION'
guide['feed'] = 0.0
guide['grip'] = 0.0
for frame in range(1, SEGMENTS + 2):
    pos, finger, back, feed, grip = guide_state((frame - 1) / SEGMENTS)
    guide.location = xyz(pos)
    # Hand frame: local -Z points along the fingers, +Y out of the back of the
    # hand, matching the runtime's handBasis() convention for weapon sockets.
    z = -Vector(finger).normalized()
    y = Vector(back)
    y = (y - z * y.dot(z)).normalized()
    x = y.cross(z)
    logical = Matrix(((x.x, y.x, z.x), (x.y, y.y, z.y), (x.z, y.z, z.z)))
    guide.rotation_quaternion = (TO_BLENDER @ logical @ TO_BLENDER.transposed()).to_quaternion()
    guide['feed'] = float(feed)
    guide['grip'] = float(grip)
    guide.keyframe_insert(data_path='["grip"]', frame=frame)
    guide.keyframe_insert(data_path='location', frame=frame)
    guide.keyframe_insert(data_path='rotation_quaternion', frame=frame)
    guide.keyframe_insert(data_path='["feed"]', frame=frame)
scene = bpy.context.scene
samples = []
for i in range(0, SEGMENTS + 1, 2):
    scene.frame_set(i + 1)
    p = guide.location
    q = guide.rotation_quaternion
    def direction(v):
        # The guide's local -Z is the finger axis and +Y the back of the hand,
        # so the exported basis is read straight off the keyed object.
        b = q @ Vector(xyz(v))
        return [round(b.x, 6), round(b.z, 6), round(-b.y, 6)]
    samples.append([round(p.x, 6), round(p.z, 6), round(-p.y, 6),
                    *direction((0, 0, -1)), *direction((0, 1, 0)),
                    round(guide['feed'], 6), round(guide['grip'], 6)])
# The same Blender rig owns a roll-grip and a looser regrip action. Gameplay
# rebinds these values to the live skin, as it does for the other arm poses.
POSES = {
    # Closed roll grip, softer presentation grip, and a dedicated support fist.
    # The generic weapon 'wrap' pose is too open for a clenched support hand.
    'bandage': {
        'fingers': [[.85, 1.35, .75], [.90, 1.40, .80], [.95, 1.45, .85], [1.0, 1.45, .85]],
        'thumb': [.85, .65], 'thumbBase': [.2, -.90, -.55],
    },
    'bandageLoose': {
        'fingers': [[.65, 1.05, .65], [.75, 1.20, .70], [.85, 1.30, .75], [.90, 1.35, .80]],
        'thumb': [.75, .55], 'thumbBase': [.2, -.92, -.50],
    },
    'bandageFist': {
        'fingers': [[1.35, 1.55, .95], [1.4, 1.6, 1.0], [1.4, 1.6, 1.0], [1.45, 1.6, 1.0]],
        'thumb': [.90, .75], 'thumbBase': [.2, -1.15, -.65],
    },
}
timing = timing_curves(rig)
for name, pose in POSES.items():
    key_pose(rig, 'Bandage_' + name, pose, timing, fake_user=True)
GUIDE.write_text('// Generated by tools/blender/player_arms/bandage.py; forearm-pivot local.\n'
                 'export const BANDAGE_PATH = ' + json.dumps(samples, separators=(',', ':')) + ';\n'
                 f'export const BANDAGE_SEGMENTS = {SEGMENTS};\n'
                 f'export const BANDAGE_SEGMENT_INDICES = {(COLUMNS - 1) * 6};\n'
                 f'export const BANDAGE_WIDTH = {WIDTH};\n'
                 '/** Atlas share of the strip, and the length of cloth one repeat covers. */\n'
                 f'export const BANDAGE_STRIP_U = {STRIP_U};\n'
                 f'export const BANDAGE_TILE = {TILE};\n'
                 'export const BANDAGE_ELBOW_R = ' + json.dumps(ELBOW_R) + ';\n'
                 'export const BANDAGE_CONTACT = ' + json.dumps([[round(v, 6) for v in point(i/SEGMENTS)] for i in range(SEGMENTS+1)], separators=(',', ':')) + ';\n'
                 'export const BANDAGE_POSES = ' + json.dumps(POSES, separators=(',', ':')) + ';\n')
# Don't touch the existing arms GLB: this prop is loaded beside it. The blend
# remains the single editable scene for the arm skin, cloth and guide action.
active(wrap)
roll.select_set(True)
bpy.ops.export_scene.gltf(filepath=str(GLB), export_format='GLB', use_selection=True,
                          export_animations=False, export_yup=True, export_image_format='WEBP', export_image_quality=88)
# The export uses pivot-local coordinates. Move the editable review objects
# onto the arm's neutral fore bone in the saved .blend (after exporting), so
# opening the scene actually shows the dressing around the sleeve.
display = bpy.data.objects.new('Bandage_fore_display', None)
bpy.context.collection.objects.link(display)
display.location = xyz((0, 0, .3))
wrap.parent = display
guide.parent = display
bpy.ops.wm.save_as_mainfile(filepath=str(ASSET))
print(f'Bandage: {GLB}; {len(samples)} guide samples; {SEGMENTS} mesh sections')
