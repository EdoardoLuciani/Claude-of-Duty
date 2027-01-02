"""Author the soldiers' animation clips on the shared skeleton.

Run: blender -b --python-exit-code 1 --python tools/blender/soldiers/motion.py
Saves motion.blend for editing and exports motion.glb: the skeleton and its clips, no mesh.
Actor metres, +X left, +Y up, +Z forward. Loops run in place; feet on the ground slide back at SPEED.

Clips of the lower body (hips, spine, legs): stand, crouch, and run and sneak, each in four directions.
Clips of the upper body (clavicles, arms, neck): aim, low, reload, throw.
Clips to add on top: pitch (aiming down to up), fire, hit."""
import json
import math
from pathlib import Path

import bpy
from mathutils import Matrix, Quaternion, Vector

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BLEND = ROOT / '.cache/blender/soldiers/motion.blend'
GLB = ROOT / 'public/models/soldiers/motion.glb'
SKELETON = json.loads((HERE / 'skeleton.json').read_text())
NAMES, FPS = SKELETON['names'], 30
SPEED = {'run': 4.4, 'sneak': 2.2}
REST = {n: Matrix([m[k::4] for k in range(4)]) for n, m in zip(NAMES, SKELETON['worldMatrices'])}
PARENT = {n: NAMES[p] if p >= 0 else None for n, p in zip(NAMES, SKELETON['parent'])}
AT = {n: m.to_translation() for n, m in REST.items()}
BLENDER = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
LEGS = [b + s for s in 'RL' for b in ('UpLeg', 'Leg', 'Foot', 'Toe')]
LOWER = ['Hips', 'Spine', 'Spine1', 'Spine2', *LEGS]
UPPER = [n for n in NAMES if n not in LOWER and n != 'HeadTop']
BORE = Vector(SKELETON['boreDir'])


def turn(pitch=0, yaw=0, roll=0):
    """Degrees: pitch nods forward, yaw turns left, roll leans right."""
    return (Matrix.Rotation(math.radians(yaw), 4, 'Y') @ Matrix.Rotation(math.radians(pitch), 4, 'X')
            @ Matrix.Rotation(math.radians(roll), 4, 'Z'))


def about(point, rotation):
    return Matrix.Translation(point) @ rotation @ Matrix.Translation(-Vector(point))


def smooth(t):
    t = max(0, min(1, t))
    return t * t * (3 - 2 * t)


def through(keys, t):
    """Ease through [(time, value)], values being numbers or Vectors."""
    for (t0, a), (t1, b) in zip(keys, keys[1:]):
        if t <= t1:
            return a + (b - a) * smooth((t - t0) / (t1 - t0))
    return keys[-1][1]


def frame(along, pole):
    y = along.normalized()
    x = y.cross(pole).normalized()
    return Matrix((x, y, x.cross(y))).transposed()


class Pose:
    """Every bone's place in actor space, set from the root outwards."""

    def __init__(self):
        self.world = {}

    def follow(self, name, rotation=None):
        """Carried by its parent, turned about its own joint by `rotation` in actor axes."""
        parent = PARENT[name]
        m = self.world[parent] @ REST[parent].inverted() @ REST[name] if parent else REST[name].copy()
        self.world[name] = about(m.to_translation(), rotation) @ m if rotation else m

    def limb(self, upper, lower, end, pole):
        """Bend two bones so that `end`, already placed, hangs off them; the joint points to `pole`."""
        self.follow(upper)
        start, goal = self.world[upper].to_translation(), self.world[end].to_translation()
        a, b = (AT[lower] - AT[upper]).length, (AT[end] - AT[lower]).length
        reach = goal - start
        d = min(max(reach.length, abs(a - b) + .01), a + b - .002)
        reach.normalize()
        side = (pole - reach * pole.dot(reach)).normalized()
        along = (a * a - b * b + d * d) / (2 * d)
        joint = start + reach * along + side * math.sqrt(max(0, a * a - along * along))
        bent = AT[lower] - (AT[upper] + AT[end]) / 2
        for name, tail, place, aim in ((upper, lower, start, joint - start), (lower, end, joint, start + reach * d - joint)):
            turned = frame(aim, side) @ frame(AT[tail] - AT[name], bent).inverted() @ REST[name].to_3x3()
            self.world[name] = Matrix.Translation(place) @ turned.to_4x4()
        self.world[end].translation = start + reach * d

    def basis(self, name):
        parent = PARENT[name]
        rest = REST[parent].inverted() @ REST[name] if parent else REST[name]
        here = self.world[parent].inverted() @ self.world[name] if parent else self.world[name]
        return rest.inverted() @ here


def pose(hips=(0, 0, 0), pelvis=None, chest=None, feet=None, rifle=None, left=None, head=None):
    """`hips` moves them; `pelvis` and `chest` turn them; `feet` are (offset, pitch) for right and left;
    `rifle` moves the gun with both hands, relative to the chest; `left` takes the support hand elsewhere."""
    p = Pose()
    p.world['Hips'] = Matrix.Translation(hips) @ about(AT['Hips'], pelvis or Matrix()) @ REST['Hips']
    share = (chest or Matrix()).to_quaternion()
    for name in ('Spine', 'Spine1', 'Spine2'):
        p.follow(name, Quaternion().slerp(share, 1 / 3).to_matrix().to_4x4())
    carried = p.world['Spine2'] @ REST['Spine2'].inverted()
    p.follow('Neck', (head or Matrix()))
    p.follow('Head')
    p.follow('HeadTop')
    gun = carried @ (rifle or Matrix())
    for s, out in (('R', -1), ('L', 1)):
        p.follow('Clavicle' + s)
        hold = carried @ left if s == 'L' and left else gun
        p.world['Hand' + s] = hold @ REST['Hand' + s]
        p.limb('UpperArm' + s, 'Forearm' + s, 'Hand' + s, carried.to_3x3() @ Vector((out * .45, -1, -.3)))
        p.follow('Fingers' + s)
    for s, (offset, pitch) in zip('RL', feet or (((0, 0, 0), 0), ((0, 0, 0), 0))):
        foot = 'Foot' + s
        # Heel up, the boot rolls over the ball of the foot; toe up, over the heel.
        pivot = Vector((AT[foot].x, 0, AT['Toe' + s].z if pitch > 0 else AT[foot].z - .06))
        p.world[foot] = Matrix.Translation(offset) @ about(pivot, turn(pitch)) @ REST[foot]
        p.limb('UpLeg' + s, 'Leg' + s, foot, Vector((-.12 if s == 'R' else .12, 0, 1)))
        p.follow('Toe' + s, turn(-max(0, pitch) * .7))
    return p


# ---- lower body --------------------------------------------------------------
BLADED = turn(yaw=-14)                                     # support foot forward, firing side back
PLANT = ((Vector((-.05, 0, -.17)), 0), (Vector((.04, 0, .15)), 0))
KNEEL = ((Vector((-.07, 0, -.36)), 42), (Vector((.06, 0, .22)), 0))


def stand(t):
    breath = math.sin(t * math.tau)
    return pose((0, -.035 + .003 * breath, 0), BLADED, turn(pitch=6 + .5 * breath, yaw=14), PLANT)


def crouch(t):
    breath = math.sin(t * math.tau)
    return pose((0, -.40 + .003 * breath, -.05), BLADED, turn(pitch=9 + .5 * breath, yaw=14), KNEEL)


def gait(kind, heading):
    """A stride of `kind` towards `heading`: each foot is down for `duty` of the cycle, then swings through."""
    run = kind == 'run'
    duty, seconds = (.32, .62) if run else (.56, .78)
    drop, lift, lean, bob = (-.075, .30, 11, .032) if run else (-.30, .13, 15, .012)
    ahead = Vector((math.sin(heading), 0, math.cos(heading)))
    half = SPEED[kind] * duty * seconds / 2
    straight = abs(ahead.z)

    def foot(phase, out):
        phase %= 1
        if phase < duty:
            u = phase / duty
            along, up, pitch = half * (1 - 2 * u), 0, (34 if run else 24) * smooth((u - .5) * 2)
            pitch -= 10 * (1 - smooth(u * 5))
        else:
            u = (phase - duty) / (1 - duty)
            # Leaves and lands at the speed of the ground.
            slope = -2 * half * (1 - duty) / duty
            along = (2 * u**3 - 3 * u**2 + 1) * -half + (u**3 - 2 * u**2 + u) * slope + (3 * u**2 - 2 * u**3) * half + (u**3 - u**2) * slope
            up = lift * math.sin(math.pi * u) ** 1.5 * (.55 + .45 * straight) * (1.25 - .5 * u)
            pitch = (34 if run else 24) * (1 - smooth(u * 1.5)) - 10 * smooth(u * 2 - 1) + (32 if run else 10) * math.sin(math.pi * u)
        # Sideways, boots pass in front of and behind each other.
        cross = (1 - straight) * .07 * out
        return ahead * along + Vector((-out * .03 * straight, up, cross)), pitch * (ahead.z if straight > .5 else .45)

    def at(t):
        swing = math.sin(t * math.tau + .9)
        twice = math.cos((t - duty / 2) * 2 * math.tau)
        weight = math.sin((t + .25 - duty / 2) * math.tau)
        hips = (-.016 * weight * (1 if run else 1.5), drop - bob * twice, 0)
        pelvis = turn(pitch=lean * .35 * ahead.z, yaw=7 * swing * ahead.z, roll=3 * weight - 4 * ahead.x * (1 if run else .5))
        # The chest stays on the target while the hips work underneath it.
        chest = turn(pitch=lean - lean * .35 * ahead.z, yaw=-6 * swing * ahead.z, roll=-2 * weight)
        return pose(hips, pelvis, chest, (foot(t, -1), foot(t + .5, 1)))
    return at, seconds


# ---- upper body --------------------------------------------------------------
GRIP, SUPPORT, SHOULDER = AT['HandR'], AT['HandL'], AT['UpperArmR']
LEVEL = BORE.rotation_difference(Vector((0, 0, 1))).to_matrix().to_4x4()


def held(move=(0, 0, 0), pitch=0, yaw=0, roll=0):
    """The rifle as shouldered, moved and turned about the firing hand. The stance leans 6 degrees forward."""
    return Matrix.Translation(Vector((.045, .060, .020)) + Vector(move)) @ about(GRIP, turn(pitch - 6, yaw, roll) @ LEVEL)


CHEEK = turn(pitch=-4, yaw=-4, roll=7)
PATROL = dict(move=(.06, -.20, .02), pitch=34, yaw=30)


def upper(rifle, left=None, head=None):
    return pose(rifle=rifle, left=left, head=head or CHEEK)


def reload(t):
    """Tilt the rifle in, drop the magazine, fetch the next one from the belt, seat it, shoulder up."""
    tilt = through([(0, 0), (.14, 1), (.80, 1), (1, 0)], t)
    gun = held((.02 * tilt, -.07 * tilt, -.01 * tilt), pitch=-16 * tilt, yaw=10 * tilt, roll=-24 * tilt)
    belt = Vector((.16, 1.02, .10)) - SUPPORT
    fore = gun @ SUPPORT - SUPPORT
    magazine = gun @ (GRIP + Vector((.01, -.12, .15))) - SUPPORT
    hand = through([(0, fore), (.16, magazine), (.26, magazine - Vector((0, .10, 0))), (.46, belt), (.52, belt),
                    (.70, magazine - Vector((0, .10, 0))), (.78, magazine), (.86, magazine), (1, fore)], t)
    return upper(gun, Matrix.Translation(hand) @ about(SUPPORT, turn(roll=-35 * tilt)), turn(pitch=14 * tilt, yaw=-4, roll=7))


def throw(t):
    """The support hand winds up behind the ear and hurls; the rifle waits in the firing hand."""
    away = through([(0, 0), (.25, 1), (.72, 1), (1, 0)], t)
    gun = held((-.03 * away, -.16 * away, -.02 * away), pitch=-28 * away, yaw=-12 * away)
    fore = gun @ SUPPORT
    hand = through([(0, fore), (.16, Vector((.12, 1.22, .24))), (.42, Vector((.34, 1.64, -.16))), (.56, Vector((.20, 1.72, .42))),
                    (.72, Vector((-.02, 1.20, .44))), (1, fore)], t)
    return upper(gun, Matrix.Translation(hand - SUPPORT) @ about(SUPPORT, turn(pitch=-60 * away)), turn(pitch=-6))


# ---- on top ------------------------------------------------------------------
def tilt(t):
    """Aim from 50 degrees down to 50 up."""
    return pose(chest=turn(pitch=50 - 100 * t))


def fire(t):
    kick = through([(0, 0), (.22, 1), (1, 0)], t)
    return pose(chest=turn(pitch=-1.2 * kick), rifle=Matrix.Translation((0, .004 * kick, -.016 * kick)) @ about(GRIP, turn(pitch=-1.6 * kick)))


def hit(t):
    jolt = through([(0, 0), (.18, 1), (.45, .35), (1, 0)], t)
    return pose(chest=turn(pitch=14 * jolt, yaw=9 * jolt, roll=5 * jolt), head=turn(pitch=10 * jolt))


CLIPS = {'stand': (stand, 3, LOWER), 'crouch': (crouch, 3, LOWER)}
for kind in SPEED:
    for name, heading in (('forward', 0), ('left', math.pi / 2), ('back', math.pi), ('right', -math.pi / 2)):
        CLIPS[f'{kind}_{name}'] = (*gait(kind, heading), LOWER)
CLIPS |= {
    'aim': (lambda t: upper(held()), 1 / FPS, UPPER),
    'low': (lambda t: upper(held(**PATROL), head=turn(pitch=-4)), 1 / FPS, UPPER),
    'reload': (reload, 2.35, UPPER), 'throw': (throw, 1, UPPER),
    'pitch': (tilt, 1, ['Spine', 'Spine1', 'Spine2']),
    'fire': (fire, .14, ['Spine', 'Spine1', 'Spine2', *UPPER]),
    'hit': (hit, .4, ['Spine', 'Spine1', 'Spine2', 'Neck']),
}


def skeleton(scene):
    data = bpy.data.armatures.new('Soldier')
    rig = bpy.data.objects.new('Soldier', data)
    scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    for name, length in zip(NAMES, SKELETON['length']):
        bone = data.edit_bones.new(name)
        bone.length, bone.matrix = length, BLENDER @ REST[name]
        bone.parent = data.edit_bones[PARENT[name]] if PARENT[name] else None
    bpy.ops.object.mode_set(mode='OBJECT')
    return rig


def animate(rig):
    """One NLA track per clip, its keys a frame apart."""
    rig.animation_data_create()
    for name, (at, seconds, bones) in CLIPS.items():
        action = rig.animation_data.action = bpy.data.actions.new(name)
        steps, previous = max(1, round(seconds * FPS)), {}
        for step in range(steps + 1):
            posed = at(step / steps)
            for bone in bones:
                place, rotation, _ = posed.basis(bone).decompose()
                if bone in previous:
                    rotation.make_compatible(previous[bone])
                previous[bone] = rotation
                target = rig.pose.bones[bone]
                target.rotation_quaternion = rotation
                target.keyframe_insert('rotation_quaternion', frame=step * seconds * FPS / steps)
                if bone == 'Hips':
                    target.location = place
                    target.keyframe_insert('location', frame=step * seconds * FPS / steps)
        track = rig.animation_data.nla_tracks.new()
        track.name = name
        track.strips.new(name, 0, action)
        rig.animation_data.action = None
        for bone in rig.pose.bones:
            bone.matrix_basis.identity()
        for other in rig.animation_data.nla_tracks:
            other.mute = True


if __name__ == '__main__':
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = FPS
    animate(skeleton(scene))
    for path in (BLEND, GLB):
        path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND))
    for track in bpy.context.object.animation_data.nla_tracks:
        track.mute = False
    bpy.ops.export_scene.gltf(filepath=str(GLB), export_format='GLB', export_animation_mode='NLA_TRACKS',
                              export_force_sampling=False, export_def_bones=False, export_optimize_animation_size=False)
