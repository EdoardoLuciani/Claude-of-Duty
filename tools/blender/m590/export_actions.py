"""Exact hull visibility on top of the shared 120 Hz motion, and read-only output checks."""
import struct

from common import fcurves

FPS = 120


def float32(value):
    return struct.unpack('<f', struct.pack('<f', value))[0]


def shell_beats(name, duration):
    """Reload start, hull shown, hull hidden and reload end, in the float32 seconds glTF stores."""
    appear, hide = (.44, .70) if name == 'Reload_Empty' else (.34, .84)
    return tuple(float32(t) for t in (0, appear * duration, hide * duration, duration))


def key_shell_visibility(shell, clips):
    """Step the baked hull scale on its exact beats instead of the 120 Hz lattice."""
    for track in shell.animation_data.nla_tracks:
        if not track.name.startswith('Reload'):
            continue
        beats = shell_beats(track.name, clips[track.name]['duration'])
        for curve in fcurves(track.strips[0].action):
            if curve.data_path != 'scale':
                continue
            curve.keyframe_points.clear()
            for time, value in zip(beats, (0, 1, 0, 0)):
                curve.keyframe_points.insert(time * FPS, value, options={'FAST'}).interpolation = 'CONSTANT'
            curve.update()


def validate_export(doc, binary, clips):
    """Read-only output assertions; never rewrite GLB JSON or binary buffers."""
    assert {a['name'] for a in doc['animations']} == set(clips)
    for animation in doc['animations']:
        duration = clips[animation['name']]['duration']
        for sampler in animation['samplers']:
            assert abs(doc['accessors'][sampler['input']]['max'][0] - duration) < 1e-7
        for channel in animation['channels']:
            sampler = animation['samplers'][channel['sampler']]
            # One-key curves are always baked with our LINEAR fallback; one key cannot interpolate.
            if channel['target']['path'] == 'scale' and doc['accessors'][sampler['input']]['count'] > 1:
                assert sampler['interpolation'] == 'STEP'
                if doc['nodes'][channel['target']['node']]['name'] == 'shell_insert' and animation['name'].startswith('Reload'):
                    acc = doc['accessors'][sampler['input']]
                    view = doc['bufferViews'][acc['bufferView']]
                    times = struct.unpack_from('<4f', binary, view.get('byteOffset', 0) + acc.get('byteOffset', 0))
                    assert times == shell_beats(animation['name'], duration), times
