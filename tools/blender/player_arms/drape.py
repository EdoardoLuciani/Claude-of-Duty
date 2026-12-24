"""Position-based cloth on a sleeve grid: too much fabric on an arm buckles into real folds.

Blender's own solver handled this tube in minutes and hid the fold size; this one is
deterministic, takes seconds and refines coarse to fine, so big folds form before small ones."""
import numpy as np
from sculpt import curve, noise, smoothstep

# Rounds, bending and seed amplitude per refinement level.
LEVELS = [(25, .010, .0060, -.05), (45, .012, .0030, -.03), (40, .020, .0014, .0), (14, .030, .0003, .02)]
GIRTH, FRICTION, GRAVITY = .985, .5, .5e-5
CUFF, CUFF_TOP, TOP = .034, .080, .640


def arm_radii(z):
    """Half-width and half-height of the arm under the cloth."""
    r = curve([(.02, .0292), (.05, .0300), (.09, .0312), (.14, .0350), (.20, .0378), (.27, .0366), (.31, .0372),
               (.36, .0385), (.46, .0430), (.66, .0470)], z)
    return r, r * curve([(.02, .86), (.12, .90), (.25, .97), (.66, 1.0)], z)


def slack(z, angle):
    """Extra fabric length: stacked behind the cuff and around the elbow, calmer in between."""
    s = curve([(.075, 1.03), (.095, 1.115), (.130, 1.070), (.175, 1.012), (.225, 1.025), (.270, 1.105), (.33, 1.125),
               (.385, 1.040), (.45, 1.010), (.55, 1.045), (.64, 1.03)], z)
    p = np.stack([np.sin(angle) * .05, np.cos(angle) * .05, z], -1).reshape(-1, 3)
    patchy = .075 * noise(p, (.050, .050, .080), 9) + .035 * noise(p, (.030, .030, .040), 12)
    return s + patchy.reshape(np.shape(z))


def _spline(n, at):
    """Matrix that evaluates the periodic interpolating cubic B-spline of `n` samples at `at`."""
    def basis(where):
        i, u = np.floor(where).astype(int), where % 1
        out = np.zeros((len(where), n))
        for k, w in enumerate([(1 - u) ** 3, 3 * u ** 3 - 6 * u ** 2 + 4, -3 * u ** 3 + 3 * u ** 2 + 3 * u + 1, u ** 3]):
            np.add.at(out, (np.arange(len(where)), (i + k - 1) % n), w / 6)
        return out
    return basis(at) @ np.linalg.inv(basis(np.arange(n)))


def resample(x, rows, columns):
    """Cubic upsample of a grid that is periodic in its second axis."""
    m, n = x.shape[:2]
    # Reflected through its ends, the open axis is periodic too and keeps its slope there.
    ends = np.concatenate([x, 2 * x[-1:] - x[-2::-1]])
    ramp = np.linspace(0, 1, len(ends))[:, None, None] * (ends[-1] - ends[0])
    loop = (ends - ramp)[:-1]
    at = np.linspace(0, m - 1, rows)
    tall = np.einsum('ij,jkc->ikc', _spline(len(loop), at), loop) + (at / (len(ends) - 1))[:, None, None] * (ends[-1] - ends[0])
    return np.einsum('ij,kjc->kic', _spline(n, np.arange(columns) * n / columns), tall)


def _link(x, a, b, rest, stiffness, hold, push=1.0):
    """Project distance constraints between disjoint slices `a` and `b`."""
    pa, pb = x[a], x[b]
    d = pb - pa
    length = np.linalg.norm(d, axis=-1, keepdims=True)
    error = (length - rest[..., None]) / np.maximum(length, 1e-9)
    error = np.where(error < 0, error * push, error) * stiffness
    wa, wb = hold[a], hold[b]
    total = np.maximum(wa + wb, 1e-6)
    x[a] = pa + d * error * wa / total
    x[b] = pb - d * error * wb / total


def _curvature(x, axis):
    """Second difference; the sleeve is periodic around and free at both ends."""
    out = np.roll(x, 1, axis) + np.roll(x, -1, axis) - 2 * x
    if axis == 0:
        out[0] = out[-1] = 0
    return out


def _solve(x, seeds, rounds, gravity, bend, extra, ease):
    rows, columns = x.shape[:2]
    z0 = np.linspace(CUFF, TOP, rows)[:, None] * np.ones((1, columns))
    angle = np.arange(columns) / columns * 2 * np.pi * np.ones((rows, 1))
    step = (TOP - CUFF) / (rows - 1)
    long = step * (slack(z0, angle) + extra)
    rx, ry = arm_radii(z0)
    room = ease(z0)
    girth = 2 * np.pi * (np.sqrt((rx ** 2 + ry ** 2) / 2) + room) / columns
    girth *= GIRTH
    hold = np.minimum(smoothstep(CUFF_TOP - .004, CUFF_TOP + .010, z0), smoothstep(TOP, TOP - .02, z0))[..., None].astype(np.float32)
    x = x + seeds * hold
    before = x.copy()
    diagonal = np.sqrt(long ** 2 + girth ** 2)
    slices = lambda first, gap: (slice(first, rows - gap, 2 * gap), slice(first + gap, rows, 2 * gap))
    for n in range(rounds):
        velocity = (x - before) * .92
        before = x.copy()
        x = x + velocity * hold
        x[..., 1] -= gravity * hold[..., 0]
        for _ in range(4):
            for first in range(2):
                a, b = slices(first, 1)
                m = x[b].shape[0]
                a = slice(a.start, a.start + 2 * m, 2)
                _link(x, a, b, long[a], .9, hold, .9)
            # Around the arm: roll the ring so every link stays a plain slice.
            for first in range(2):
                y = np.roll(x, -first, 1)
                h, g = np.roll(hold, -first, 1), np.roll(girth, -first, 1)
                a, b = (slice(None), slice(0, None, 2)), (slice(None), slice(1, None, 2))
                _link(y, a, b, g[a], .9, h, .55)
                x = np.roll(y, first, 1)
            for turn in (1, -1):
                for first in range(2):
                    y, h = x.copy(), hold
                    a = slice(first, rows - 1, 2)
                    b = slice(first + 1, first + 1 + len(range(first, rows - 1, 2)) * 2, 2)
                    pa, pb = y[a], np.roll(y[b], -turn, 1)
                    d = pb - pa
                    length = np.linalg.norm(d, axis=-1, keepdims=True)
                    e = d * (length - diagonal[a][..., None]) / np.maximum(length, 1e-9) * .16
                    x[a] = pa + e * h[a]
                    x[b] = np.roll(pb - e * np.roll(h[b], -turn, 1), turn, 1)
            # Bending: a biharmonic filter that stops short ripples but lets broad folds grow.
            for axis, amount in ((0, bend), (1, bend * .5)):
                curl = _curvature(_curvature(x, axis), axis)
                x = x - curl * amount * hold
            # Arm collision and an outer limit; folds never tuck under themselves.
            z = np.clip(x[..., 2], CUFF, TOP)
            ax, ay = arm_radii(z)
            ax, ay = ax + .0006, ay + .0006
            ratio = np.sqrt((x[..., 0] / ax) ** 2 + (x[..., 1] / ay) ** 2)
            limit = 1 + (ease(z) * 2.0 + .0030) / ax
            fix = np.where(ratio < 1, 1 / ratio, np.where(ratio > limit, 1 + (limit / ratio - 1) * .5, 1))
            x[..., :2] *= 1 + (fix[..., None] - 1) * hold
            # Skin friction keeps fabric where it touches, so folds stay spread out.
            grip = (FRICTION * smoothstep(1.05, 1.0, ratio))[..., None] * hold
            x[..., 2:] += (before[..., 2:] - x[..., 2:]) * grip
            floor = np.maximum.accumulate(x[..., 2] - .22 * step * np.arange(rows)[:, None], 0) + .22 * step * np.arange(rows)[:, None]
            x[..., 2] += (floor - x[..., 2]) * hold[..., 0]
    return x


def drape(twist=.25):
    """Settled sleeve grid in game coordinates, cuff first, `angle` 0 on the dorsal ridge."""
    ease = lambda z: curve([(.03, .0028), (.08, .0030), (.12, .0052), (.20, .0054), (.30, .0062), (.45, .0056), (.64, .0050)], z)
    rows, columns = 76, 32
    z = np.linspace(CUFF, TOP, rows)[:, None] * np.ones((1, columns))
    # The cuff is worn turned against the shoulder, which slants every fold.
    turn = twist * (1 - (z - CUFF) / (TOP - CUFF))
    angle = np.arange(columns) / columns * 2 * np.pi + turn
    rx, ry = arm_radii(z)
    x = np.stack([(rx + ease(z)) * np.sin(angle), (ry + ease(z)) * np.cos(angle), z], -1).astype(np.float32)
    for level, (rounds, bend, seed, extra) in enumerate(LEVELS):
        if level:
            rows, columns = rows * 2 - 1, columns * 2
            x = resample(x, rows, columns).astype(np.float32)
        flat = x.reshape(-1, 3)
        out = flat * [1, 1, 0] / np.linalg.norm(flat[:, :2], axis=1)[:, None]
        size = .034 / 1.7 ** level
        bumps = noise(np.stack([flat[:, 0], flat[:, 1], flat[:, 2]], 1), (size * 1.6, size * 1.6, size), 70 + level)
        x = _solve(x, (out * bumps[:, None] * seed).reshape(x.shape).astype(np.float32), rounds, GRAVITY, bend, extra, ease)
    return x


def tube_faces(rows, columns):
    i, j = np.meshgrid(np.arange(rows - 1), np.arange(columns), indexing='ij')
    k = (j + 1) % columns
    return np.stack([i * columns + j, (i + 1) * columns + j, (i + 1) * columns + k, i * columns + k], -1).reshape(-1, 4)
