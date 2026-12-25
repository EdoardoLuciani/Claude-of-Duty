"""Outlines that recipes loft into parts, in their own units."""
from mathutils import Vector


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


def skin(count, rows):
    """Faces joining `rows` rings of `count` vertices, capped at both ends."""
    return [tuple(range(count - 1, -1, -1)), tuple(range((rows - 1) * count, rows * count))] + [
        (j * count + i, j * count + (i + 1) % count, (j + 1) * count + (i + 1) % count, (j + 1) * count + i)
        for j in range(rows - 1) for i in range(count)]


def eased(points, steps=3):
    """An open outline with its corners turned into a smooth curve through the same points."""
    result = []
    for i, (b, c) in enumerate(zip(points, points[1:])):
        a, d = points[max(0, i - 1)], points[min(len(points) - 1, i + 2)]
        for u in (k / steps for k in range(steps)):
            result.append(tuple(.5 * (2 * q + (r - p) * u + (2 * p - 5 * q + 4 * r - s) * u * u + (3 * q - p - 3 * r + s) * u ** 3)
                                for p, q, r, s in zip(a, b, c, d)))
    return result + [points[-1]]
