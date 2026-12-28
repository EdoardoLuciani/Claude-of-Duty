"""Read-only checks of exported GLBs; never repair or rewrite one."""
import json
import struct

import numpy as np
from mathutils import Matrix, Quaternion


def read(path):
    """The JSON document and binary chunk of a self-contained GLB."""
    raw = path.read_bytes()
    magic, version, size, length, kind = struct.unpack_from('<4sIII4s', raw)
    assert (magic, version, size, kind) == (b'glTF', 2, len(raw), b'JSON'), path
    return json.loads(raw[20:20 + length]), raw[28 + length:]


def floats(doc, binary, index):
    """A float accessor's rows."""
    accessor = doc['accessors'][index]
    view = doc['bufferViews'][accessor['bufferView']]
    width = {'SCALAR': 1, 'VEC3': 3, 'VEC4': 4}[accessor['type']]
    assert accessor['componentType'] == 5126 and 'byteStride' not in view, accessor
    offset = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
    return np.frombuffer(binary, '<f4', accessor['count'] * width, offset).reshape(-1, width)


def summary(path, doc):
    """Manifest counts; triangles and primitives count every drawn instance of a shared mesh."""
    drawn = [p for node in doc['nodes'] if 'mesh' in node for p in doc['meshes'][node['mesh']]['primitives']]
    return {'triangles': sum(doc['accessors'][p['indices']]['count'] // 3 for p in drawn),
            'primitives': len(drawn), 'materials': len(doc['materials']), 'images': len(doc['images']),
            'bytes': path.stat().st_size}


def measure(path):
    """The gun dimensions its handling is derived from, off its resting pose: the bore's height above
    the middle of the butt, and how far behind `SOCKET_muzzle` each hand and mount sits."""
    doc, binary = read(path)
    at, points = {}, []

    def place(index, parent):
        node = doc['nodes'][index]
        x, y, z, w = node.get('rotation', (0, 0, 0, 1))
        world = parent @ Matrix.LocRotScale(node.get('translation'), Quaternion((w, x, y, z)), node.get('scale'))
        at[node['name']] = np.array(world.translation)
        if 'mesh' in node:
            turn = np.array(world)
            points.extend(floats(doc, binary, p['attributes']['POSITION']) @ turn[:3, :3].T + turn[:3, 3]
                          for p in doc['meshes'][node['mesh']]['primitives'])
        for child in node.get('children', ()):
            place(child, world)
    for root in doc['scenes'][0]['nodes']:
        place(root, Matrix())
    muzzle = at['SOCKET_muzzle']
    # Recipes point their guns along different axes, but the sights always look down the barrel.
    back = (at['SOCKET_sight'] - muzzle) * (1, 0, 1)
    back /= np.linalg.norm(back)
    points = np.concatenate(points)
    along = points @ back
    butt = points[along > along.max() - .015, 1]    # deep enough to span a raked pad
    names = {'handR': 'hand_R', 'handL': 'hand_L', 'optic': 'MOUNT_optic', 'rail': 'MOUNT_rail', 'foregrip': 'MOUNT_foregrip'}
    return {'boreHeight': round(float(muzzle[1] - (butt.min() + butt.max()) / 2), 4),
            'behindMuzzle': {key: round(float((at[name] - muzzle) @ back), 4) for key, name in names.items() if name in at}}


def check_clips(doc, binary, clips):
    """Exactly the authored clips, each running from 0 to its duration. Scale steps, so hidden
    parts never shrink into view; anything else is linear unless it holds still."""
    assert {animation['name'] for animation in doc['animations']} == set(clips)
    for animation in doc['animations']:
        name, samplers = animation['name'], animation['samplers']
        end = np.float32(clips[name]['duration'])
        for sampler in samplers:
            times = floats(doc, binary, sampler['input'])[:, 0]
            assert times[0] == 0 and times[-1] == end and np.all(np.diff(times) > 0), (name, times[0], times[-1], end)
        for channel in animation['channels']:
            sampler = samplers[channel['sampler']]
            values = floats(doc, binary, sampler['output'])
            # One-key curves always get the exporter's LINEAR fallback; one key cannot interpolate.
            if len(values) == 1:
                continue
            still = np.ptp(values, axis=0).max() < 1e-4    # the exporter's own threshold
            step = channel['target']['path'] == 'scale' or (still and sampler['interpolation'] == 'STEP')
            assert sampler['interpolation'] == ('STEP' if step else 'LINEAR'), (name, channel)
