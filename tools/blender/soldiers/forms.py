"""Distance-field shapes and field operations for bodies, soft gear and hard parts."""
import numpy as np
from player_arms.sculpt import Field, Surface, surface_nets


class Shape:
    """Any distance function with a bounding box."""

    def __init__(self, low, high, distance):
        self.low, self.high, self.distance = np.asarray(low, float), np.asarray(high, float), distance


def _norm(terms, power):
    if power == 2:
        return np.sqrt(sum(t * t for t in terms))
    return sum(np.abs(t) ** power for t in terms) ** (1 / power)


def tube(points, width, depth=None, side=(1, 0, 0), power=2, steps=1, near=None):
    """Swept ellipse along a polyline. `side` is the width direction; `steps` rounds the bends.
    Thin straps pass `near`: each segment then only fills its own block, `near` metres around it."""
    points = np.asarray(points, float)
    n = len(points)
    width = np.broadcast_to(np.asarray(width, float), n)
    depth = width if depth is None else np.broadcast_to(np.asarray(depth, float), n)
    side = np.broadcast_to(np.asarray(side, float), (n, 3))
    if steps > 1 and n > 2:
        points, width, depth, side = (spline(v, steps) for v in (points, width, depth, side))
        n = len(points)
    reach = max(width.max(), depth.max())

    def distance(x, y, z):
        best = np.full(np.broadcast_shapes(x.shape, y.shape, z.shape), 1, np.float32)
        everywhere, axes = (slice(None),) * 3, (x, y, z)
        for i in range(n - 1):
            a, d = points[i], points[i + 1] - points[i]
            where = everywhere
            if near is not None:
                low, high = np.minimum(a, a + d) - reach - near, np.maximum(a, a + d) + reach + near
                where = tuple(slice(*np.searchsorted(axes[k].ravel(), (low[k], high[k]))) for k in range(3))
                x, y, z = axes[0][where[0]], axes[1][:, where[1]], axes[2][:, :, where[2]]
            length = max(np.linalg.norm(d), 1e-9)
            t = np.clip(((x - a[0]) * d[0] + (y - a[1]) * d[1] + (z - a[2]) * d[2]) / length ** 2, 0, 1).astype(np.float32)
            v = [x - a[0] - d[0] * t, y - a[1] - d[1] * t, z - a[2] - d[2] * t]
            axis = d / length
            s = side[i] - axis * (side[i] @ axis)
            if np.linalg.norm(s) < 1e-3:
                s = np.cross(axis, np.roll(axis, 1) + [0, 0, .5])
            s /= np.linalg.norm(s)
            f = np.cross(axis, s)
            w, h = width[i] + (width[i + 1] - width[i]) * t, depth[i] + (depth[i + 1] - depth[i]) * t
            along, across, out = (sum(v[k] * e[k] for k in range(3)) for e in (axis, s, f))
            end = np.minimum(w, h)
            q = _norm((across / w, out / h, along / end), power)
            r = np.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2)
            e = (q - 1) * np.maximum(r, 1e-5) / np.maximum(q, 1e-4)
            best[where] = np.minimum(best[where], e)
        return best
    return Shape(points.min(0) - reach, points.max(0) + reach, distance)


def yaw(angle=0., pitch=0.):
    """Axes rows of a frame facing `angle` around the body, tilted by `pitch`."""
    out = np.array([np.sin(angle) * np.cos(pitch), np.sin(pitch), np.cos(angle) * np.cos(pitch)])
    side = np.array([np.cos(angle), 0, -np.sin(angle)])
    return np.stack([side, np.cross(out, side), out])


def spline(v, steps):
    """Catmull-Rom resampling."""
    v = np.asarray(v, float)
    flat = v.ndim == 1
    v = v[:, None] if flat else v
    padded = np.concatenate([2 * v[:1] - v[1:2], v, 2 * v[-1:] - v[-2:-1]])
    out = []
    for i in range(1, len(v)):
        a, b, c, d = padded[i - 1:i + 3]
        for t in np.arange(steps) / steps:
            out.append(.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    out = np.array(out + [v[-1]])
    return out[:, 0] if flat else out


def ellipsoid(centre, radii, axes=np.eye(3)):
    centre, radii, axes = np.asarray(centre, float), np.asarray(radii, float), np.asarray(axes, float)
    reach = np.sqrt(((axes * radii[:, None]) ** 2).sum(0))

    def distance(x, y, z):
        d = (x - centre[0], y - centre[1], z - centre[2])
        local = [sum(axes[i, j] * d[j] for j in range(3)) for i in range(3)]
        q = np.sqrt(sum((local[i] / radii[i]) ** 2 for i in range(3)))
        r = np.sqrt(sum(v ** 2 for v in local))
        return ((q - 1) * np.maximum(r, 1e-5) / np.maximum(q, 1e-4)).astype(np.float32)
    return Shape(centre - reach, centre + reach, distance)


def box(centre, half, radius=.003, axes=np.eye(3), bow=0):
    """Rounded box. `bow` bends the slab around a vertical axis (1/m)."""
    centre, half, axes = np.asarray(centre, float), np.asarray(half, float), np.asarray(axes, float)
    grown = half + [0, 0, abs(bow) * half[0] ** 2]
    reach = np.abs(axes.T) @ grown

    def distance(x, y, z):
        d = (x - centre[0], y - centre[1], z - centre[2])
        u, v, w = (sum(axes[i, j] * d[j] for j in range(3)) for i in range(3))
        w = w + bow * u * u
        q = [np.abs(u) - half[0] + radius, np.abs(v) - half[1] + radius, np.abs(w) - half[2] + radius]
        outside = np.sqrt(sum(np.maximum(e, 0) ** 2 for e in q))
        return (outside + np.minimum(np.maximum(np.maximum(q[0], q[1]), q[2]), 0) - radius).astype(np.float32)
    return Shape(centre - reach, centre + reach, distance)


def cylinder(a, b, radius, end=None, round_=.001):
    """Capped cone from `a` to `b`."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    end = radius if end is None else end
    length = np.linalg.norm(b - a)
    axis = (b - a) / length
    reach = max(radius, end) + .001

    def distance(x, y, z):
        d = (x - a[0], y - a[1], z - a[2])
        t = sum(d[k] * axis[k] for k in range(3))
        r = np.sqrt(np.maximum(sum(v ** 2 for v in d) - t * t, 0))
        q = r - (radius + (end - radius) * np.clip(t / length, 0, 1)) + round_, np.abs(t - length / 2) - length / 2 + round_
        outside = np.sqrt(np.maximum(q[0], 0) ** 2 + np.maximum(q[1], 0) ** 2)
        return (outside + np.minimum(np.maximum(q[0], q[1]), 0) - round_).astype(np.float32)
    return Shape(np.minimum(a, b) - reach, np.maximum(a, b) + reach, distance)


class Sculpt(Field):
    """Dense field with carving, sampling and surface extraction."""

    @classmethod
    def around(cls, shapes, step, pad=.01):
        return cls(np.min([s.low for s in shapes], 0) - pad, np.max([s.high for s in shapes], 0) + pad, step)

    @classmethod
    def of(cls, shapes, step, blend=.004, pad=.01):
        field = cls.around(shapes, step, pad)
        for shape in shapes:
            field.add(shape, blend)
        return field

    def cut(self, shape, blend=.001):
        where, (x, y, z) = self.block(shape.low - blend - 2 * self.step, shape.high + blend + 2 * self.step)
        d, old = -shape.distance(x, y, z), self.data[where]
        h = np.maximum(blend - np.abs(old - d), 0) / blend
        self.data[where] = np.maximum(old, d) + h * h * blend * .25

    def sample(self, p):
        return self.contact(p)[0]

    def contact(self, p):
        """Trilinear distance and unit gradient; points outside the grid read its border."""
        q = np.clip((p - self.low) / self.step, 0, self.size - 1.001).astype(np.float32)
        i = q.astype(np.int64)
        fx, fy, fz = (q - i).T
        sy, sx = int(self.size[2]), int(self.size[1] * self.size[2])
        at, flat = i[:, 0] * sx + i[:, 1] * sy + i[:, 2], self.data.reshape(-1)
        a, b, c, d = (flat[at + o] for o in (0, sx, sy, sx + sy))
        e, f, g, h = (flat[at + o + 1] for o in (0, sx, sy, sx + sy))
        x00, x10, x01, x11 = a + (b - a) * fx, c + (d - c) * fx, e + (f - e) * fx, g + (h - g) * fx
        y0, y1 = x00 + (x10 - x00) * fy, x01 + (x11 - x01) * fy
        dx0, dx1 = (b - a) + ((d - c) - (b - a)) * fy, (f - e) + ((h - g) - (f - e)) * fy
        n = np.stack([dx0 + (dx1 - dx0) * fz, (x10 - x00) + ((x11 - x01) - (x10 - x00)) * fz, y1 - y0], 1)
        return y0 + (y1 - y0) * fz, n / np.maximum(np.sqrt((n * n).sum(1)), 1e-6)[:, None]

    def seat(self, points, offset=0., rounds=4):
        """Move points onto the surface, `offset` metres above it."""
        p = np.asarray(points, np.float32)
        for _ in range(rounds):
            distance, out = self.contact(p)
            p = p - out * (distance - offset)[:, None]
        return p

    def mesh(self, relax=2, keep=None):
        v, f = surface_nets(self)
        surface = Surface(v, f)
        surface.relax(relax)
        return trim(surface, keep) if keep else surface


def shell(field, offset, half, region, low, high, rounded=.002):
    """A layer that follows `field` at `offset`, bounded by the `region` distance."""
    def distance(x, y, z):
        x, y, z = np.broadcast_arrays(x, y, z)
        r = region(x, y, z)
        out = np.full(x.shape, .05, np.float32)
        near = r < .02
        if near.any():
            d = np.abs(field.sample(np.stack([x[near], y[near], z[near]], 1)) - offset) - half
            q = np.stack([d, r[near]]) + rounded
            out[near] = np.linalg.norm(np.maximum(q, 0), axis=0) + np.minimum(q.max(0), 0) - rounded
        return out
    return Shape(low, high, distance)


def refine_with(surface, values):
    """Subdivide once, with a value per vertex, and remember the coarse faces, whose vertices keep their index."""
    fine, (grown,) = surface.subdivide(values)
    fine.coarse = surface.f
    return fine, grown


def refine(surface):
    return refine_with(surface, surface.v)[0]


def compact(v, f):
    """Drop vertices no face uses. Also returns the indices of those kept."""
    used, index = np.unique(f, return_inverse=True)
    return v[used], index.reshape(f.shape), used


def trim(surface, keep):
    """Drop quads whose vertices all fail `keep`, and the vertices they leave behind."""
    good = keep(surface.v)
    return Surface(*compact(surface.v, surface.f[good[surface.f].any(1)])[:2])
