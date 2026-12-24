"""Position-based cloth on any quad surface: too much fabric over a body buckles into real folds.

Works coarse to fine, so broad folds form before small ones. Fabric is longer along a limb than
the limb itself, which stacks folds where joints bend and where straps or boots stop it."""
import numpy as np
from player_arms.sculpt import noise

THICK, GRAVITY = .0012, 1.2e-5


def _links(faces):
    a = np.concatenate([faces[:, i] for i in range(4)])
    b = np.concatenate([faces[:, (i + 1) % 4] for i in range(4)])
    n = int(faces.max()) + 1
    key = np.unique(np.minimum(a, b).astype(np.int64) * n + np.maximum(a, b))
    return (np.concatenate([key // n, faces[:, 0], faces[:, 1]]), np.concatenate([key % n, faces[:, 2], faces[:, 3]]),
            np.concatenate([np.ones(len(key)), np.full(2 * len(faces), .35)]).astype(np.float32))


def _scatter(index, values, n):
    return np.stack([np.bincount(index, values[:, k], n) for k in range(3)], 1).astype(np.float32)


def _relax(surface, body, rest, axis, slack, room, pinned, rounds, bend):
    x, n = surface.v.copy(), len(surface.v)
    a, b, weight = _links(surface.f)
    d0 = rest[b] - rest[a]
    length0 = np.linalg.norm(d0, axis=1)
    middle = (rest[a] + rest[b]) / 2
    along = np.sum(d0 * axis(middle), 1) ** 2 / np.maximum(length0 ** 2, 1e-12)
    extra_long, extra_round = slack(middle)
    target = (length0 * (1 + extra_long * along + extra_round * (1 - along))).astype(np.float32)
    degree = np.maximum(np.bincount(a, weight, n) + np.bincount(b, weight, n), 1).astype(np.float32)[:, None]
    hold = (1 - pinned(rest)).astype(np.float32)[:, None]
    limit = room(rest).astype(np.float32)
    before = x.copy()
    ends = np.concatenate([a, b])
    for turn in range(rounds):
        velocity = (x - before) * .90 * hold
        before = x.copy()
        x += velocity
        x[:, 1] -= GRAVITY * hold[:, 0]
        for _ in range(2):
            d = x[b] - x[a]
            length = np.linalg.norm(d, axis=1)
            error = (length - target) / np.maximum(length, 1e-9)
            pull = d * (np.where(error < 0, error * .75, error) * weight * .5)[:, None]
            x += _scatter(ends, np.concatenate([pull, -pull]), n) / degree * 1.7 * hold
            curl = surface.smooth(x, 1, 1.) - x
            x -= (surface.smooth(curl, 1, 1.) - curl) * bend * hold
            gap, out = body.contact(x)
            shift = np.where(gap < THICK, THICK - gap, np.where(gap > limit, (limit - gap) * .5, 0))
            x += out * shift[:, None] * hold
        # Cloth that touches the body sticks instead of sliding into one roll.
        touching = (gap < THICK * 1.6)[:, None] * .45
        x += (before - x) * touching * hold
    return x


def settle(surface, body, axis, slack, room, pinned, levels, seed):
    """`levels` lists (rounds, bend, seed amplitude) per refinement; each later level halves the grid."""
    rest = surface.v.copy()
    size = .045
    for level, (rounds, bend, amount) in enumerate(levels):
        if level:
            surface, (rest,) = surface.subdivide(rest)
        bumps = noise(rest, (size, size * .7, size), seed + level) * amount
        surface.v = surface.v + surface.normals() * (bumps * (1 - pinned(rest)))[:, None].astype(np.float32)
        surface.v = _relax(surface, body, rest, axis, slack, room, pinned, rounds, bend)
        size /= 1.8
    return surface, rest
