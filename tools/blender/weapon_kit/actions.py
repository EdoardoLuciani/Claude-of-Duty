"""Keys a gun's parts and both hands into named clips, one NLA track each."""
import copy
import math

import bpy
from mathutils import Matrix, Vector

from common import fcurves
from review_hands import author_review_hands, eq, turn

# Game space to Blender space, for a gun modelled muzzle along +Y.
C = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))


def xyz(v, basis=C):
    return basis@Vector(v)


def quat(q, basis=C):
    return (basis@q.to_matrix()@basis.inverted()).to_quaternion()


def hand_controls(asset, rig):
    """Empties that carry both hands' wrist, finger and thumb keys: all of them, and by side."""
    controls, hands = [], {}

    def control(name):
        o = bpy.data.objects.new(name, None)
        asset.objects.link(o)
        o.parent = rig
        o.rotation_mode = 'QUATERNION'
        o.empty_display_size = .004
        controls.append(o)
        return o

    for side, prefix in (('left', 'L'), ('right', 'R')):
        joints = [f'finger_{i}_{j}' for i in range(4) for j in ('root', 0, 1, 2)]
        hands[side] = {'wrist': control('hand_'+prefix)}
        for name in (*joints, 'thumb_base', 'thumb_0', 'thumb_1'):
            hands[side][name] = control(f'{prefix}_{name}')
    return controls, hands


def hand_rotations(pose, basis=C):
    """The rotation of every finger and thumb control a hand reference's pose covers."""
    out = {}
    for i, (spread, curls) in enumerate(zip(pose['fingerSpread'], pose['fingers'], strict=True)):
        out[f'finger_{i}_root'] = quat(eq((0, spread, 0)), basis)
        for j, curl in enumerate(curls):
            out[f'finger_{i}_{j}'] = quat(eq((-curl, 0, 0)), basis)
    if 'thumb' in pose:
        base = pose['thumbQuaternion'] if 'thumbQuaternion' in pose else eq(pose['thumbBase'])
        out['thumb_base'] = quat(base, basis)
        for j, curl in enumerate(pose['thumb']):
            out[f'thumb_{j}'] = quat(eq((-curl, 0, 0)), basis)
    return out


def set_hand_pose(controls, position, rotation, pose, *, basis=C):
    controls['wrist'].location = xyz(position, basis)
    controls['wrist'].rotation_quaternion = quat(rotation, basis)
    for name, q in hand_rotations(pose, basis).items():
        controls[name].rotation_quaternion = q


class Actions:
    """`ref` is the gun's hand reference. Parts in `hidden` start and end every clip at scale 0;
    `extra` objects are animated by the caller. Times are in seconds, `fps` frames each."""
    fps = 120

    def __init__(self, asset, rig, parts, ref, *, hidden=(), extra=(), basis=C):
        self.rig, self.parts, self.ref, self.hidden, self.basis = rig, parts, ref, hidden, basis
        self.clips = {}
        self.controls, self.hands = hand_controls(asset, rig)
        self.all_parts = [*parts, *self.controls, *extra]
        self.rest = {o.name: self.rest_pose(o) for o in parts}

    def rest_pose(self, part):
        part.rotation_mode = 'QUATERNION'
        return part.location.copy(), part.rotation_quaternion.copy()

    def key(self, o, time, loc=(0, 0, 0), rot=(0, 0, 0), scale=1):
        """Key a part `loc` metres and `rot` degrees from rest, in game space."""
        location, rotation = self.rest[o.name]
        o.location = location+xyz(loc, self.basis)
        o.rotation_quaternion = rotation@quat(eq([math.radians(a) for a in rot]), self.basis)
        o.scale = (scale,)*3
        for prop in ('location', 'rotation_quaternion', 'scale'):
            o.keyframe_insert(prop, frame=time*self.fps, group=o.name)

    def pose(self, side, time, pos=None, q=None, p=None, *, digits=None):
        """Key a hand, by default in its own grip. `digits` keys only the controls whose names
        start so, and leaves the wrist alone."""
        data, hand, frame = self.ref['sides'][side], self.hands[side], time*self.fps
        rotations = hand_rotations(p if p is not None else data['grip'], self.basis)
        if 'thumb_base' in rotations:
            rotations['thumb_base'].make_compatible(quat(eq(data['grip']['thumbBase']), self.basis))
        if digits is None:
            hand['wrist'].location = xyz(pos if pos is not None else self.ref['grips'][side]['pos'], self.basis)
            hand['wrist'].keyframe_insert('location', frame=frame)
            rotations['wrist'] = quat(q if q is not None else turn(data), self.basis)
        for name, rotation in rotations.items():
            if digits is None or name.startswith(digits):
                hand[name].rotation_quaternion = rotation
                hand[name].keyframe_insert('rotation_quaternion', frame=frame)

    def relaxed(self, side):
        p = copy.deepcopy(self.ref['sides'][side]['grip'])
        p['fingers'] = [[.15, .25, .18], [.20, .30, .20], [.25, .32, .24], [.32, .36, .27]]
        p['thumb'] = [.12, .20]
        return p

    def begin(self, name, duration):
        self.clips[name] = {'frames': [0, duration*self.fps], 'duration': duration, 'events': []}
        for o in self.all_parts:
            o.animation_data_create()
            for track in o.animation_data.nla_tracks:
                track.mute = True
            o.animation_data.action = bpy.data.actions.new(name+' | '+o.name)
        for time in (0, duration):
            for o in self.parts:
                self.key(o, time, scale=0 if o in self.hidden else 1)
            for side in self.hands:
                self.pose(side, time)

    def finish(self, name, interpolation=lambda o, frame: 'BEZIER'):
        # Keys blend by component: opposite signs would turn a wrist the long way round.
        for hand in self.hands.values():
            turns = [c for c in fcurves(hand['wrist'].animation_data.action) if c.data_path == 'rotation_quaternion']
            keys = list(zip(*(c.keyframe_points for c in turns)))
            for before, after in zip(keys, keys[1:]):
                if sum(a.co.y*b.co.y for a, b in zip(before, after)) < 0:
                    for point in after:
                        point.co.y *= -1
            for c in turns:
                c.update()
        for o in self.all_parts:
            data = o.animation_data
            for curve in fcurves(data.action):
                scale = curve.data_path.endswith('scale')
                for point in curve.keyframe_points:
                    point.interpolation = 'CONSTANT' if scale else interpolation(o, point.co.x)
                    point.handle_left_type = point.handle_right_type = 'AUTO_CLAMPED'
            track = data.nla_tracks.new()
            track.name = name
            strip = track.strips.new(name, 0, data.action)
            strip.action_frame_start, strip.action_frame_end = 0, math.ceil(self.clips[name]['frames'][1])
            strip.extrapolation, strip.blend_type = 'HOLD', 'REPLACE'
            data.action = None
            track.mute = True

    def review(self, root, label):
        """Bake the shared review skins from the controls. They are never exported."""
        return author_review_hands(root, self.rig, self.hands, self.all_parts, self.clips, basis=self.basis, label=label)
