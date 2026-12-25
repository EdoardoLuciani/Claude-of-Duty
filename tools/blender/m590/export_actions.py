"""Exact hull visibility on top of the shared 120 Hz motion, and read-only output checks."""
import numpy as np

import glb
from common import fcurves

FPS = 120


def shell_beats(name, duration):
    """Reload start, hull shown, hull hidden and reload end, in the float32 seconds glTF stores."""
    appear, hide = (.44, .70) if name == 'Reload_Empty' else (.34, .84)
    return np.float32((0, appear * duration, hide * duration, duration)).tolist()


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


def check_shell_beats(doc, binary, clips):
    """The exported hull must keep those beats."""
    for animation in doc['animations']:
        name = animation['name']
        for channel in animation['channels']:
            target = channel['target']
            if name.startswith('Reload') and target['path'] == 'scale' and doc['nodes'][target['node']]['name'] == 'shell_insert':
                times = glb.floats(doc, binary, animation['samplers'][channel['sampler']]['input'])[:, 0].tolist()
                assert times == shell_beats(name, clips[name]['duration']), (name, times)
