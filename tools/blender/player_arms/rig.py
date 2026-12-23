"""Armature, skin weights and hand poses. Joint positions are the runtime contact solver's."""
import json
import math

import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion

from skeleton import (ELBOW_Z, LENGTHS, ROOTS_X, SHOULDER_Z, THUMB_AXIS, THUMB_LENGTHS, THUMB_REST, THUMB_ROOT,
                      finger_axis, finger_root)
from sculpt import smoothstep

# Game axes to Blender axes, for rotations.
TO_BLENDER = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))
REST = Euler((0, THUMB_REST, 0), 'XYZ').to_matrix()


def xyz(p):
    return (p[0], -p[2], p[1])


def build_rig():
    data = bpy.data.armatures.new('Player_arm_deformation')
    rig = bpy.data.objects.new('Player_arm_rig', data)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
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
    names = list(bones)
    bpy.ops.object.mode_set(mode='OBJECT')
    return rig, names


def skin_weights(p, names, relax=None):
    """Smooth per-vertex weights. A joint hands over parent -> half-angle twin -> child."""
    column = {name: i for i, name in enumerate(names)}
    out = np.zeros((len(p), len(names)), np.float32)
    x, y, z = p.T

    def joint(amount, parent, flex, child, share=1.0):
        out[:, column[parent]] += share * np.clip(1 - 2 * amount, 0, 1)
        out[:, column[flex]] += share * (1 - np.abs(2 * amount - 1))
        return share * np.clip(2 * amount - 1, 0, 1), child
    # Digit ownership: softest across the webs, exact past them.
    reach = np.full((len(p), 5), 9e9, np.float32)
    along = np.zeros((len(p), 5), np.float32)
    for i in range(4):
        rel = p - finger_root(i)
        along[:, i] = rel @ finger_axis(i)
        reach[:, i] = np.linalg.norm(rel - np.outer(along[:, i], finger_axis(i)), axis=1)
    rel = p - THUMB_ROOT
    along[:, 4] = rel @ THUMB_AXIS
    reach[:, 4] = np.linalg.norm(rel - np.outer(along[:, 4], THUMB_AXIS), axis=1)
    fingers = np.exp(-((reach[:, :4] - reach[:, :4].min(1)[:, None]) / .0022) ** 1.0)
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
            share, parent = joint(smoothstep(at - half, at + half, t), parent, f'finger_{i}_{j}_flex', f'finger_{i}_{j}', share)
        out[:, column[parent]] += share
    out[:, column['thumb_web']] += (1 - np.abs(2 * thumb - 1)) * ~arm
    digit = np.clip(2 * thumb - 1, 0, 1) * ~arm
    digit, parent = joint(smoothstep(THUMB_LENGTHS[0] - .0105, THUMB_LENGTHS[0] + .0105, along[:, 4]),
                          'thumb_0', 'thumb_1_flex', 'thumb_1', digit)
    out[:, column['thumb_1']] += digit
    # Arm chain.
    share = out[:, column['hand']] + arm
    out[:, column['hand']] = 0
    share, _ = joint(smoothstep(-.036, .032, z), 'hand', 'wrist_flex', 'fore', share)
    share, _ = joint(smoothstep(ELBOW_Z - .062, ELBOW_Z + .062, z), 'fore', 'elbow_flex', 'upper', share)
    out[:, column['upper']] += share
    out /= out.sum(1)[:, None]
    if relax is not None:
        out = relax(out)
    # glTF carries four influences.
    keep = np.argsort(-out, 1)[:, 4:]
    np.put_along_axis(out, keep, 0, 1)
    out[out < .004] = 0
    return out / out.sum(1)[:, None]


def pose_rig(rig, pose, amounts=None):
    """Apply a game-space hand pose. `amounts` holds one blend per digit, thumb last."""
    amounts = [1] * 5 if amounts is None else amounts
    for pb in rig.pose.bones:
        pb.rotation_mode = 'XYZ'
        pb.rotation_euler = (0, 0, 0)
    bones = rig.pose.bones
    rest = [-x * 2.2 for x in ROOTS_X]
    spread = np.subtract(pose.get('fingerSpread', rest), rest)
    for i in range(4):
        for j in range(3):
            curl = -pose['fingers'][i][j] * amounts[i]
            bones[f'finger_{i}_{j}'].rotation_euler.x = curl
            bones[f'finger_{i}_{j}_flex'].rotation_euler.x = curl * .5
        # The runtime turns the finger root about the dorsal axis.
        for name, part in ((f'finger_{i}_0', 1), (f'finger_{i}_0_flex', .5)):
            b = bones[name]
            local = b.bone.matrix_local.to_3x3()
            fan = Matrix.Rotation(spread[i] * amounts[i] * part, 3, 'Z')
            b.rotation_euler = (local.inverted() @ fan @ local @ b.rotation_euler.to_matrix()).to_euler('XYZ')
    target = Euler(tuple(pose['thumbBase']), 'XYZ').to_matrix()
    local = (TO_BLENDER @ REST.inverted() @ target @ TO_BLENDER.inverted()).to_quaternion()
    k = amounts[4]
    # Axis-angle, because timing overshoots past 1 and slerp clamps.
    axis, angle = local.to_axis_angle()
    bones['thumb_base'].rotation_euler = Quaternion(axis, angle * k).to_euler('XYZ')
    bones['thumb_web'].rotation_euler = Quaternion(axis, angle * k * .5).to_euler('XYZ')
    for j in range(2):
        bones[f'thumb_{j}'].rotation_euler.x = -pose['thumb'][j] * k
    bones['thumb_1_flex'].rotation_euler.x = -pose['thumb'][1] * k * .5
