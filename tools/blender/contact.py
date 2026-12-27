"""How deep a gun's posed gloves and sleeves sink into its parts, through every clip.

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

FPS, ALLOWED, WORLD = 120, .001, Matrix.Identity(4)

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


def skinned(obj):
    return any(m.type == 'ARMATURE' for m in obj.modifiers)


def times(info):
    """30 Hz, plus the exact events."""
    return sorted({i / 30 for i in range(int(info['duration'] * 30) + 1)}
                  | {info['duration']} | {e['time'] for e in info['events']})


# Rigid parts keep one search tree in their parent's space; only the skins move against them.
bpy.context.view_layer.update()
groups, reach = defaultdict(list), defaultdict(list)
for part in parts:
    vertices, faces = geometry([part], part.parent.matrix_world.inverted_safe())
    groups[part.parent].append((part, None if skinned(part) else tree(vertices, faces)))
    # A skinned part can be anywhere.
    reach[part.parent] += [(np.inf,) * 3, (-np.inf,) * 3] if skinned(part) else [vertices.min(0), vertices.max(0)]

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
        frame = time * FPS
        scene.frame_set(int(frame), subframe=frame - int(frame))
        bpy.context.view_layer.update()
        samples += 1
        posed = [(skin, geometry([skin], WORLD)) for skin in skins]
        for parent, solids in groups.items():
            # A part scaled away is hidden at this moment.
            if min(abs(v) for v in parent.matrix_world.to_scale()) <= .5:
                continue
            space = parent.matrix_world.inverted()
            low, high = np.min(reach[parent], 0), np.max(reach[parent], 0)
            for skin, (vertices, faces) in posed:
                vertices = moved(space, vertices)
                if (vertices.max(0) < low).any() or (vertices.min(0) > high).any():
                    continue
                glove = tree(vertices, faces)
                for part, target in solids:
                    if target is None:
                        target = tree(*geometry([part], space))
                    touching = list({i for i, _ in glove.overlap(target)})
                    if not touching:
                        continue
                    # The entering faces' corners and centres.
                    probes = [Vector(p) for p in (*vertices[np.unique(faces[touching])], *vertices[faces[touching]].mean(1))]
                    depth, deepest = max(((-outside_by(target, p), p) for p in probes), key=lambda d: d[0])
                    maximum = max(maximum, depth)
                    if depth > ALLOWED:
                        violations.append({'clip': clip, 'time': round(time, 4), 'skin': skin.name, 'part': part.name,
                                           'depth_mm': round(depth * 1000, 2), 'at': [round(v, 4) for v in deepest]})

report = {'samples': samples, 'maximum_depth_mm': round(maximum * 1000, 2), 'violations': violations}
args.out.parent.mkdir(parents=True, exist_ok=True)
args.out.write_text(json.dumps(report, indent=2) + '\n')
worst = {}
for v in violations:
    seen = worst.setdefault((v['clip'], v['part']), [0, v['time'], v['time'], 0])
    worst[v['clip'], v['part']] = [max(seen[0], v['depth_mm']), seen[1], v['time'], seen[3] + 1]
print(f'{arm.name}: {samples} poses, deepest {maximum * 1000:.2f} mm')
for (clip, part), (depth, first, last, count) in sorted(worst.items(), key=lambda item: -item[1][0]):
    print(f'  {depth:5.2f} mm  {clip}  {part}  {first:.2f}-{last:.2f} s ({count} poses)')
assert not violations, (arm.name, 'sinks more than 1 mm into the gun')
