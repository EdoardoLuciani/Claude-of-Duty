"""Runtime bind rig, weapon frame and skin weights. Actor metres: +X left, +Y up, +Z forward."""
import json
import sys
from pathlib import Path

import numpy as np
from player_arms.sculpt import smoothstep

OUT = Path(__file__).resolve().parents[3] / '.cache/blender/soldiers' / sys.argv[sys.argv.index('--') + 1]
RIG = json.loads((OUT / 'rig.json').read_text())
NAMES = RIG['names']
J = {name: np.array(p) for name, p in zip(NAMES, RIG['bindPos'])}


def unit(v):
    """Normalise a vector, or each row of an array."""
    v = np.asarray(v)
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


# Weapon frame at the firing hand: x left, y up, z along the bore.
_Z = unit(RIG['boreDir'])
_X = unit(np.cross([0, 1, 0], _Z))
AXES = np.stack([_X, np.cross(_Z, _X), _Z])
GRIP = np.array(RIG['gripR'])
SUPPORT = AXES @ (np.array(RIG['gripL']) - GRIP)


def to_weapon(p):
    return (np.asarray(p) - GRIP) @ AXES.T


def from_weapon(p):
    return np.asarray(p) @ AXES + GRIP


BORE = to_weapon(RIG['boreOrigin'])[1]


def chain(p, bones, widths):
    """Weights along a bone chain; each joint blends across its bisecting plane."""
    share, out = np.ones(len(p)), np.zeros((len(p), len(NAMES)))
    for i, bone in enumerate(bones):
        beyond = 0
        if i + 1 < len(bones):
            a, b = J[bone], J[bones[i + 1]]
            after = J[bones[i + 2]] if i + 2 < len(bones) else b + (b - a)
            along = unit(unit(b - a) + unit(after - b))
            beyond = smoothstep(-widths[i], widths[i], (p - b) @ along)
        out[:, NAMES.index(bone)] += share * (1 - beyond)
        share = share * beyond
    return out


def rigid(bone):
    def weights(p):
        out = np.zeros((len(p), len(NAMES)))
        out[:, NAMES.index(bone)] = 1
        return out
    return weights


def spine(p):
    """Torso weights by height, with clavicles taking the shoulders."""
    out = np.zeros((len(p), len(NAMES)))
    share = np.ones(len(p))
    for bone, top, width in (('Hips', 1.075, .055), ('Spine', 1.205, .055), ('Spine1', 1.335, .055), ('Spine2', 1.485, .022)):
        above = smoothstep(top - width, top + width, p[:, 1])
        out[:, NAMES.index(bone)] = share * (1 - above)
        share = share * above
    out[:, NAMES.index('Neck')] = share
    for side, suffix in ((-1, 'R'), (1, 'L')):
        x = p[:, 0] * side
        clavicle = smoothstep(.055, .125, x) * smoothstep(1.27, 1.37, p[:, 1])
        arm = smoothstep(.140, .215, x + .35 * (p[:, 1] - 1.425)) * smoothstep(1.27, 1.36, p[:, 1])
        out *= (1 - .75 * clavicle)[:, None]
        out[:, NAMES.index('Clavicle' + suffix)] += .75 * clavicle
        out *= (1 - .85 * arm)[:, None]
        out[:, NAMES.index('UpperArm' + suffix)] += .85 * arm
    return out


def trunk(p):
    """One surface from neck to boots: spine above the hips, a leg chain on each side below."""
    out = spine(p)
    for side, suffix in ((-1, 'R'), (1, 'L')):
        leg = chain(p, ['Hips'] + [b + suffix for b in ('UpLeg', 'Leg', 'Foot')], (.001, .055, .035))
        leg[:, NAMES.index('UpLeg' + suffix)] += leg[:, 0]
        leg[:, 0] = 0
        # The groin line climbs towards the outside of the hip.
        x = p[:, 0] * side
        level = .885 + .55 * np.clip(x, -.05, .16)
        below = smoothstep(level + .055, level - .055, p[:, 1]) * smoothstep(-.012, .012, x)
        out = out * (1 - below)[:, None] + leg * below[:, None]
    return out


def sleeve(suffix, torso):
    """An arm chain that moves exactly like the torso where it is sewn to it."""
    shoulder, elbow = J['UpperArm' + suffix], J['Forearm' + suffix]

    def weights(p):
        sewn = (smoothstep(.045, .010, torso(p)) * smoothstep(.10, .03, (p - shoulder) @ unit(elbow - shoulder)))[:, None]
        return spine(p) * sewn + chain(p, ['Clavicle' + suffix, 'UpperArm' + suffix, 'Forearm' + suffix], (.055, .050)) * (1 - sewn)
    return weights
