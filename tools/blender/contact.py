"""How deep a gun's posed gloves and sleeves and its parts sink into each other, through every clip.

blender -b -t 2 <weapon>.blend --python-exit-code 1 --python tools/blender/contact.py -- --side right --out report.json

Measures the deformed skins against the real part surfaces, allowing 1 mm for soft contact.
"""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from attachment_source import geometry, outside_by, tree

ALLOWED, WORLD = .001, Matrix.Identity(4)

parser = argparse.ArgumentParser()
parser.add_argument('--out', type=Path, required=True)
parser.add_argument('--side', choices=('left', 'right'), default='left')
parser.add_argument('--clip', action='append')
parser.add_argument('--time', type=float)
parser.add_argument('--part', action='append', help='only parts whose names start with this')
args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:])

scene = bpy.context.scene
clips = json.loads(scene['clips'])
arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE' and o.name.endswith('_arm_' + args.side))
arms = [o for o in arm.parent.children if '_arm_' in o.name]
skins = [o for o in arm.children if o.type == 'MESH']
parts = [o for o in arm.parent.children_recursive if o.type == 'MESH' and o.parent not in arms
         and (not args.part or o.name.startswith(tuple(args.part)))]
assert skins and parts, (arm.name, 'no gloves or no parts to measure')


def moved(matrix, vertices):
    matrix = np.array(matrix)
    return vertices @ matrix[:3, :3].T + matrix[:3, 3]


def deepest(vertices, faces, touching, other):
    """How far the touching faces' corners and centres go into `other`, and where."""
    touching = list(touching)
    probes = [Vector(p) for p in (*vertices[np.unique(faces[touching])], *vertices[faces[touching]].mean(1))]
    return max(((-outside_by(other, p), p) for p in probes), key=lambda d: d[0])


def times(info):
    """120 Hz, as the clips are authored, plus the exact events: a finger crosses a thin part in one frame."""
    return sorted({i / 120 for i in range(int(info['duration'] * 120) + 1)}
                  | {info['duration']} | {e['time'] for e in info['events']})


groups = defaultdict(list)
for part in parts:
    groups[part.parent].append(part)


def solid(parent, space):
    """The parts under `parent` with their search trees, and the box they fill, in its `space`."""
    solids, reach = [], []
    for part in groups[parent]:
        if any(m.type == 'ARMATURE' for m in part.modifiers):
            solids.append((part, None, None))    # it can be anywhere
            reach += [(-np.inf,) * 3, (np.inf,) * 3]
        else:
            vertices, faces = geometry([part], space)
            solids.append((part, (vertices, faces), tree(vertices, faces)))
            reach += [vertices.min(0), vertices.max(0)]
    return solids, np.min(reach, 0), np.max(reach, 0)


# Rigid parts keep one search tree in their parent's space; only the skins move against them. It is
# built where they first show: a spare magazine rests scaled to nothing, with no surface to measure.
built = {}
samples, maximum, violations = 0, 0, []
for clip, info in clips.items():
    if args.clip and clip not in args.clip:
        continue
    for obj in bpy.data.objects:
        if obj.animation_data:
            obj.animation_data.action = None
            for track in obj.animation_data.nla_tracks:
                track.mute = track.name != clip
    for time in [args.time] if args.time is not None else times(info):
        frame = time * scene.render.fps
        scene.frame_set(int(frame), subframe=frame - int(frame))
        bpy.context.view_layer.update()
        samples += 1
        posed = []
        for skin in skins:
            vertices, faces = geometry([skin], WORLD)
            # The right arm is a mirrored left; flip its faces so they look outwards again.
            posed.append((skin, (vertices, faces[:, ::-1] if skin.matrix_world.determinant() < 0 else faces)))
        for parent in groups:
            # A part scaled away is hidden at this moment.
            if min(abs(v) for v in parent.matrix_world.to_scale()) <= .5:
                continue
            space = parent.matrix_world.inverted()
            if parent not in built:
                built[parent] = solid(parent, space)
            solids, low, high = built[parent]
            for skin, (vertices, faces) in posed:
                vertices = moved(space, vertices)
                if (vertices.max(0) < low).any() or (vertices.min(0) > high).any():
                    continue
                glove = tree(vertices, faces)
                for part, shape, target in solids:
                    if target is None:
                        shape = geometry([part], space)
                        target = tree(*shape)
                    pairs = glove.overlap(target)
                    if not pairs:
                        continue
                    # Both ways: a thin edge can enter the glove between the glove's own points.
                    depth, at = max(deepest(vertices, faces, {i for i, _ in pairs}, target),
                                    deepest(*shape, {j for _, j in pairs}, glove), key=lambda d: d[0])
                    maximum = max(maximum, depth)
                    if depth > ALLOWED:
                        violations.append({'clip': clip, 'time': round(time, 4), 'skin': skin.name, 'part': part.name,
                                           'depth_mm': round(depth * 1000, 2), 'at': [round(v, 4) for v in at]})

report = {'samples': samples, 'maximum_depth_mm': round(maximum * 1000, 2), 'violations': violations}
args.out.parent.mkdir(parents=True, exist_ok=True)
args.out.write_text(json.dumps(report, indent=2) + '\n')
worst = {}
for v in violations:
    depth, first, _, count = worst.get((v['clip'], v['part']), (0, v['time'], 0, 0))
    worst[v['clip'], v['part']] = max(depth, v['depth_mm']), first, v['time'], count + 1
print(f'{arm.name}: {samples} poses, deepest {maximum * 1000:.2f} mm')
for (clip, part), (depth, first, last, count) in sorted(worst.items(), key=lambda item: -item[1][0]):
    print(f'  {depth:5.2f} mm  {clip}  {part}  {first:.2f}-{last:.2f} s ({count} poses)')
assert not violations, (arm.name, 'sinks more than 1 mm into the gun')
