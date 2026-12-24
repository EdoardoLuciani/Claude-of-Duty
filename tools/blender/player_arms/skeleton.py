"""Joint layout shared with `src/weapons/arm-controls.ts`, in game coordinates (left hand)."""
import math
import numpy as np

LENGTHS = [[.045, .028, .022], [.049, .031, .023], [.046, .029, .022], [.038, .024, .020]]
ROOTS_X = [.0298, .0102, -.0104, -.0298]
ROOT_Y, ROOT_Z = -.006, -.096
THUMB_ROOT = np.array([.037, -.009, -.040])
THUMB_LENGTHS = [.050, .032]
# Relaxed thumb: it hangs forward of the palm with the nail turned outwards, midway between an
# open hand and a grip, so neither wrings the skin. three.js XYZ Euler angles.
THUMB_REST = (-.6202, -.5265, -1.5664)
ELBOW_Z, SHOULDER_Z = .30, .63


def finger_splay(i):
    """Resting fan of a finger about the dorsal axis."""
    return -ROOTS_X[i] * 2.2


def finger_axis(i):
    a = finger_splay(i)
    return np.array([-math.sin(a), 0, -math.cos(a)])


def finger_root(i):
    return np.array([ROOTS_X[i], ROOT_Y, ROOT_Z])


def euler_matrix(angles):
    """three.js XYZ Euler order (Rx Ry Rz), the reverse of mathutils."""
    (cx, cy, cz), (sx, sy, sz) = np.cos(angles), np.sin(angles)
    return (np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]]) @ np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
            @ np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]]))


THUMB_REST_MATRIX = euler_matrix(THUMB_REST)
THUMB_AXIS, THUMB_NAIL = -THUMB_REST_MATRIX[:, 2], THUMB_REST_MATRIX[:, 1]
