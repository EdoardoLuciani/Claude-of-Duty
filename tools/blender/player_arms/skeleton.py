"""Joint layout shared with `src/weapons/arm-controls.ts`, in game coordinates (left hand)."""
import math
import numpy as np

LENGTHS = [[.045, .028, .022], [.049, .031, .023], [.046, .029, .022], [.038, .024, .020]]
ROOTS_X = [.0298, .0102, -.0104, -.0298]
ROOT_Y, ROOT_Z = -.006, -.096
THUMB_ROOT = np.array([.037, -.009, -.040])
THUMB_LENGTHS = [.050, .032]
THUMB_REST = -.95
ELBOW_Z, SHOULDER_Z = .30, .63


def finger_splay(i):
    """Resting fan of a finger about the dorsal axis."""
    return -ROOTS_X[i] * 2.2


def finger_axis(i):
    a = finger_splay(i)
    return np.array([-math.sin(a), 0, -math.cos(a)])


def finger_root(i):
    return np.array([ROOTS_X[i], ROOT_Y, ROOT_Z])


THUMB_AXIS = np.array([-math.sin(THUMB_REST), 0, -math.cos(THUMB_REST)])
