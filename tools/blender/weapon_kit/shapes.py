"""Outlines that recipes loft into parts, in their own units."""
import numpy as np
from mathutils import Vector

from world_props.kit import spline


def chamfered(points, width, chamfer):
    """Rows of (across, outline) for a side-view outline whose whole rim is machined back at 45 degrees."""
    ahead = points[1:] + points[:1]
    turn = 1 if sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, ahead)) > 0 else -1
    inner = []
    for a, b, c in zip(points[-1:] + points[:-1], points, ahead):
        u, v = (Vector(b) - Vector(a)).normalized(), (Vector(c) - Vector(b)).normalized()
        out = (Vector((u.y, -u.x)) + Vector((v.y, -v.x))) * turn
        inner.append(tuple(Vector(b) - out * chamfer / max(.5, 1 + u.dot(v))))
    return [(-width / 2, inner), (chamfer - width / 2, points), (width / 2 - chamfer, points), (width / 2, inner)]


def skin(count, rows, loop=False):
    """Faces joining `rows` rings of `count` vertices, capped at both ends or closed into a `loop`."""
    caps = [] if loop else [tuple(range(count - 1, -1, -1)), tuple(range((rows - 1) * count, rows * count))]
    return caps + [
        (j * count + i, j * count + (i + 1) % count, (j + 1) % rows * count + (i + 1) % count, (j + 1) % rows * count + i)
        for j in range(rows if loop else rows - 1) for i in range(count)]


def slab(points, width, chamfer, x=0):
    """A `chamfered` (z, y) side outline as the vertices and faces of a plate standing at `x`."""
    rows = chamfered(points, width, chamfer)
    return [(x + dx, y, z) for dx, outline in rows for z, y in outline], skin(len(points), len(rows))


def oval(rx, ry, power, count):
    """Points around a superellipse; a `power` below 1 squares it off."""
    turn = np.linspace(0, np.pi * 2, count, endpoint=False)
    return np.stack([np.copysign(np.abs(v) ** power, v) * r for v, r in ((np.cos(turn), rx), (np.sin(turn), ry))], 1)


def mirrored(half):
    """A closed (x, y) section from its right half, listed from the bottom up."""
    return half + [(-x, y) for x, y in reversed(half)]


def squircle(degrees):
    """The point of a unit square with soft corners at an angle; a pistol grip's section."""
    c, s = np.cos(np.radians(degrees)), np.sin(np.radians(degrees))
    reach = (abs(c) ** 3.6 + abs(s) ** 3.6) ** (1 / 3.6)
    return c / reach, s / reach


def palm(station, degrees, out, lean, start, run):
    """A point `out` from a moulded grip's (z, back, front, half width) section, in metres.
    The heel leans, easing in over `run` below `start` so the last sections never cross."""
    z, back, front, half = station
    c, s = squircle(degrees)
    along = ((front - back) / 2 + out) * c
    return (back + front) / 2 + along, (half + out) * s, z - lean * min(1, max(0, (start - z) / run)) * along


def eased(points, steps=3, closed=False):
    """An outline with its corners turned into a smooth curve through the same points."""
    spans = len(points) - (not closed)
    return [tuple(p) for p in spline([np.array(p, float) for p in points], [0] * len(points), steps * spans, closed)[0]]
