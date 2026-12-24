"""Joint layout shared with `src/weapons/arm-controls.ts`, in game coordinates (left hand)."""
import math
import numpy as np
from mathutils import Quaternion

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


def eq(e):
    """three.js XYZ Euler order (Rx Ry Rz), the reverse of mathutils."""
    return Quaternion((1, 0, 0), e[0]) @ Quaternion((0, 1, 0), e[1]) @ Quaternion((0, 0, 1), e[2])


_, THUMB_NAIL, THUMB_BACK = np.array(eq(THUMB_REST).to_matrix()).T
THUMB_AXIS = -THUMB_BACK
