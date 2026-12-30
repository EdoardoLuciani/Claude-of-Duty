"""Armature and skin weights. Joint positions are the runtime contact solver's."""
import bpy
import numpy as np
from mathutils import Matrix, Vector

from common import active
from skeleton import (ELBOW_Z, LENGTHS, SHOULDER_Z, THUMB_AXIS, THUMB_LENGTHS, THUMB_NAIL, THUMB_ROOT, finger_axis,
                      finger_root)
from sculpt import smoothstep

# Game axes to Blender axes, for rotations.
TO_BLENDER = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))


def xyz(p):
    return (p[0], -p[2], p[1])


def build_rig():
    data = bpy.data.armatures.new('Player_arm_deformation')
    rig = bpy.data.objects.new('Player_arm_rig', data)
    bpy.context.scene.collection.objects.link(rig)
    active(rig)
    bpy.ops.object.mode_set(mode='EDIT')
    bones = {}

    def bone(name, head, tail, parent=None):
        b = data.edit_bones.new(name)
        b.head, b.tail = xyz(head), xyz(tail)
        if parent:
            b.parent = bones[parent]
        bones[name] = b
    bone('upper', (0, 0, SHOULDER_Z), (0, 0, ELBOW_Z))
    bone('elbow_flex', (0, 0, ELBOW_Z), (0, 0, ELBOW_Z - .04), 'upper')
    bone('fore', (0, 0, ELBOW_Z), (0, 0, 0), 'upper')
    bone('wrist_flex', (0, 0, 0), (0, 0, -.03), 'fore')
    bone('hand', (0, 0, 0), (0, 0, -.096), 'fore')
    # Every joint has a half-angle twin that carries the skin across the bend.
    for i in range(4):
        start, parent = finger_root(i), 'hand'
        for j, length in enumerate(LENGTHS[i]):
            end = start + finger_axis(i) * length
            name = f'finger_{i}_{j}'
            bone(name, start, end, parent)
            bone(name + '_flex', start, end, parent)
            parent, start = name, end
    tip = THUMB_ROOT + THUMB_AXIS * .015
    middle = THUMB_ROOT + THUMB_AXIS * THUMB_LENGTHS[0]
    end = middle + THUMB_AXIS * THUMB_LENGTHS[1]
    bone('thumb_base', THUMB_ROOT, tip, 'hand')
    bone('thumb_web', THUMB_ROOT, tip, 'hand')
    bone('thumb_0', THUMB_ROOT, middle, 'thumb_base')
    bone('thumb_1', middle, end, 'thumb_0')
    bone('thumb_1_flex', middle, end, 'thumb_0')
    for name, b in bones.items():
        if name.startswith('thumb'):
            b.align_roll(Vector(xyz(THUMB_NAIL)))
    names = list(bones)
    bpy.ops.object.mode_set(mode='OBJECT')
    return rig, names


def skin_weights(p, names, topology=None):
    """Per-vertex weights, smoothed over `topology`. A joint hands over parent -> half-angle twin -> child."""
    column = {name: i for i, name in enumerate(names)}
    out = np.zeros((len(p), len(names)), np.float32)
    z = p[:, 2]

    def joint(amount, parent, flex, share):
        """Split `share` at a joint and return what passes on to the child."""
        out[:, column[parent]] += share * np.clip(1 - 2 * amount, 0, 1)
        out[:, column[flex]] += share * (1 - np.abs(2 * amount - 1))
        return share * np.clip(2 * amount - 1, 0, 1)
    # Digit ownership: softest across the webs, exact past them.
    reach = np.full((len(p), 5), 9e9, np.float32)
    along = np.zeros((len(p), 5), np.float32)
    for i, (root, axis) in enumerate([*((finger_root(i), finger_axis(i)) for i in range(4)), (THUMB_ROOT, THUMB_AXIS)]):
        rel = p - root
        along[:, i] = rel @ axis
        reach[:, i] = np.linalg.norm(rel - np.outer(along[:, i], axis), axis=1)
    fingers = np.exp(-(reach[:, :4] - reach[:, :4].min(1)[:, None]) / .0022)
    fingers /= fingers.sum(1)[:, None]

    thumb = smoothstep(-.004, .034, along[:, 4]) * smoothstep(.034, .016, reach[:, 4]) * smoothstep(-.108, -.090, z)
    thumb = np.where((reach[:, 4] < .0165) & (along[:, 4] > .034), 1, thumb)
    arm = z > -.02
    # The saddle's half-angle twin fills the web between palm and thumb.
    hand = np.where(arm, 0, np.clip(1 - 2 * thumb, 0, 1)).astype(np.float32)
    # Fingers.
    for i in range(4):
        t, share = along[:, i], fingers[:, i] * hand
        a, b, _ = LENGTHS[i]
        steps = [(0, .0135), (a, .0095), (a + b, .0080)]
        parent = 'hand'
        for j, (at, half) in enumerate(steps):
            share = joint(smoothstep(at - half, at + half, t), parent, f'finger_{i}_{j}_flex', share)
            parent = f'finger_{i}_{j}'
        out[:, column[parent]] += share
    out[:, column['thumb_web']] += (1 - np.abs(2 * thumb - 1)) * ~arm
    digit = np.clip(2 * thumb - 1, 0, 1) * ~arm
    out[:, column['thumb_1']] += joint(smoothstep(THUMB_LENGTHS[0] - .0105, THUMB_LENGTHS[0] + .0105, along[:, 4]),
                                       'thumb_0', 'thumb_1_flex', digit)
    # Arm chain.
    share = out[:, column['hand']] + arm
    out[:, column['hand']] = 0
    share = joint(smoothstep(-.036, .032, z), 'hand', 'wrist_flex', share)
    out[:, column['upper']] += joint(smoothstep(ELBOW_Z - .062, ELBOW_Z + .062, z), 'fore', 'elbow_flex', share)
    out /= out.sum(1)[:, None]
    if topology:
        out = topology.smooth(out, 4, .5)
    # glTF carries four influences.
    keep = np.argsort(-out, 1)[:, 4:]
    np.put_along_axis(out, keep, 0, 1)
    out[out < .004] = 0
    return out / out.sum(1)[:, None]
