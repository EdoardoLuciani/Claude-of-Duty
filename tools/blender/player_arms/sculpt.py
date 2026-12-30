"""Numpy sculpting kit: distance-field forms, surface extraction, seams and noise.
Everything works in game coordinates and metres (+Y dorsal, -Z fingers, +X thumb).
Blender ships NumPy but not SciPy, so the kit carries its own splines and lookups."""
import numpy as np
from mathutils.kdtree import KDTree

MM = .001


def smoothstep(a, b, x):
    u = np.clip((x - a) / (b - a), 0, 1)
    return u * u * (3 - 2 * u)


def lerp(a, b, t):
    return a + (b - a) * t


def unit(v):
    """Normalise a vector, or each row of an array."""
    v = np.asarray(v)
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def _end_slope(h, d):
    """One-sided three-point slope, limited so the first span stays monotone."""
    if len(d) == 1:
        return d[0]
    e = ((2 * h[0] + h[1]) * d[0] - h[0] * d[1]) / (h[0] + h[1])
    if e * d[0] <= 0:
        return 0
    return 3 * d[0] if d[0] * d[1] < 0 and abs(e) > 3 * abs(d[0]) else e


def curve(keys, t):
    """Monotone C1 spline through (t, value) keys; clamps at both ends."""
    x, y = np.asarray(keys, np.float64).T
    h = np.diff(x)
    d = np.diff(y) / h
    slope = np.empty(len(x))
    slope[0], slope[-1] = _end_slope(h, d), _end_slope(h[::-1], d[::-1])
    # Weighted harmonic mean (PCHIP): flat at every extremum, so keys never overshoot.
    w0, w1 = 2 * h[1:] + h[:-1], h[1:] + 2 * h[:-1]
    same = d[1:] * d[:-1] > 0
    a, b = np.where(same, d[:-1], 1), np.where(same, d[1:], 1)
    slope[1:-1] = np.where(same, (w0 + w1) / (w0 / a + w1 / b), 0)
    t = np.clip(t, x[0], x[-1])
    i = np.clip(np.searchsorted(x, t, 'right') - 1, 0, len(h) - 1)
    u = (t - x[i]) / h[i]
    v = 1 - u
    return ((1 + 2 * u) * v * v * y[i] + u * u * (3 - 2 * u) * y[i + 1]
            + h[i] * u * v * (v * slope[i] - u * slope[i + 1])).astype(np.float32)


class Nearest:
    """Closest-point lookup within a limit; misses return an infinite distance."""

    def __init__(self, points):
        points = np.asarray(points, np.float64)
        self.points = np.pad(points, ((0, 0), (0, 3 - points.shape[1])))
        self.tree = KDTree(len(points))
        for i, point in enumerate(self.points.tolist()):
            self.tree.insert(point, i)
        self.tree.balance()

    def query(self, p, limit):
        p = np.pad(np.asarray(p, np.float64), ((0, 0), (0, 3 - p.shape[1])))
        # Only cells that touch the points are worth a tree walk.
        low = self.points.min(0) - 2 * limit
        size = np.ceil((self.points.max(0) + 2 * limit - low) / limit).astype(int) + 1
        near = np.zeros(size, bool)
        cell = ((self.points - low) / limit).astype(int)
        for step in np.ndindex(3, 3, 3):
            near[tuple((cell + step - 1).T)] = True
        at = np.floor((p - low) / limit).astype(int)
        inside = np.all((at >= 0) & (at < size), 1)
        inside[inside] = near[tuple(at[inside].T)]
        d, index = np.full(len(p), np.inf), np.zeros(len(p), int)
        found = [self.tree.find(q)[1:] for q in p[inside].tolist()]
        if found:
            index[inside], d[inside] = np.array(found).T
        d[d > limit] = np.inf
        return d, index


class Field:
    """A dense distance grid. Primitives only touch their own bounding block."""

    def __init__(self, low, high, step):
        self.low = np.asarray(low, np.float32)
        self.step = step
        self.size = np.ceil((np.asarray(high) - low) / step).astype(int) + 1
        self.data = np.full(self.size, 1.0, np.float32)

    def block(self, low, high):
        a = np.clip(np.floor((np.asarray(low) - self.low) / self.step).astype(int), 0, self.size - 2)
        b = np.clip(np.ceil((np.asarray(high) - self.low) / self.step).astype(int) + 1, a + 1, self.size)
        axes = [self.low[i] + self.step * np.arange(a[i], b[i], dtype=np.float32) for i in range(3)]
        return tuple(slice(a[i], b[i]) for i in range(3)), np.meshgrid(*axes, indexing='ij', sparse=True)

    def add(self, shape, k, base=None):
        """Smooth union of `shape` with blend radius `k` into this field (or onto `base`)."""
        where, (x, y, z) = self.block(shape.low - k - 4 * self.step, shape.high + k + 4 * self.step)
        d = shape.distance(x, y, z)
        old = (self.data if base is None else base)[where]
        h = np.maximum(k - np.abs(old - d), 0) / k
        joined = np.minimum(old, d) - h * h * k * .25
        self.data[where] = np.minimum(self.data[where], joined)


class Limb:
    """An axis with free half-width, dorsal and palmar profiles and a domed tip."""

    def __init__(self, start, axis, length, width, dorsal, palmar, cap, tail, power=2.25, up=(0, 1, 0)):
        self.start, self.length, self.cap, self.power, self.tail = np.asarray(start, float), length, cap, power, tail
        self.axis = np.asarray(axis, float) / np.linalg.norm(axis)
        self.up = up - self.axis * np.dot(up, self.axis)
        self.up /= np.linalg.norm(self.up)
        self.side = np.cross(self.up, -self.axis)
        self.width, self.dorsal, self.palmar = width, dorsal, palmar
        reach = max(np.max(np.asarray(p)[:, 1]) for p in (width, dorsal, palmar)) + .002
        ends = np.stack([self.start - self.axis * tail, self.start + self.axis * length])
        self.low, self.high = ends.min(0) - reach, ends.max(0) + reach

    def local(self, x, y, z):
        x, y, z = x - self.start[0], y - self.start[1], z - self.start[2]
        t = x * self.axis[0] + y * self.axis[1] + z * self.axis[2]
        s = x * self.side[0] + y * self.side[1] + z * self.side[2]
        v = x * self.up[0] + y * self.up[1] + z * self.up[2]
        return t, s, v

    def distance(self, x, y, z):
        t, s, v = self.local(x, y, z)
        t = np.asarray(t, np.float32)
        w = curve(self.width, t)
        h = np.where(v > 0, curve(self.dorsal, t), curve(self.palmar, t))
        end = np.maximum(t - (self.length - self.cap), 0) / self.cap + np.maximum(-self.tail + .006 - t, 0) / .006
        p = self.power
        q = (np.abs(s / w) ** p + np.abs(v / h) ** p + end ** 2) ** (1 / p)
        radius = np.sqrt(s * s + v * v + (end * self.cap) ** 2)
        return ((q - 1) * np.maximum(radius, 1e-5) / np.maximum(q, 1e-4)).astype(np.float32)


class Ellipsoid:
    def __init__(self, centre, radii, yaw=0, pitch=0):
        self.centre, self.radii = np.asarray(centre, float), np.asarray(radii, float)
        c, s = np.cos(yaw), np.sin(yaw)
        cp, sp = np.cos(pitch), np.sin(pitch)
        self.turn = np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]]) @ np.array([[c, 0, -s], [0, 1, 0], [s, 0, c]])
        reach = np.max(self.radii)
        self.low, self.high = self.centre - reach, self.centre + reach

    def distance(self, x, y, z):
        d = [x - self.centre[0], y - self.centre[1], z - self.centre[2]]
        local = [sum(self.turn[i, j] * d[j] for j in range(3)) for i in range(3)]
        q = np.sqrt(sum((local[i] / self.radii[i]) ** 2 for i in range(3)))
        radius = np.sqrt(sum(local[i] ** 2 for i in range(3)))
        return ((q - 1) * np.maximum(radius, 1e-5) / np.maximum(q, 1e-4)).astype(np.float32)


def surface_nets(field):
    """Quad mesh of the zero level: one vertex per crossing cell, one quad per crossing edge."""
    d = field.data
    inside = d < 0
    corners = np.zeros(np.array(d.shape) - 1, np.uint8)
    for n in range(8):
        i, j, k = n & 1, n >> 1 & 1, n >> 2 & 1
        corners += inside[i:d.shape[0] - 1 + i, j:d.shape[1] - 1 + j, k:d.shape[2] - 1 + k]
    cells = np.argwhere((corners > 0) & (corners < 8))
    index = np.full(corners.shape, -1, np.int32)
    index[tuple(cells.T)] = np.arange(len(cells))
    total, count = np.zeros((len(cells), 3)), np.zeros(len(cells))
    for axis in range(3):
        for a in range(2):
            for b in range(2):
                o = np.zeros(3, int)
                o[(axis + 1) % 3], o[(axis + 2) % 3] = a, b
                p = cells + o
                e = p.copy()
                e[:, axis] += 1
                v0, v1 = d[tuple(p.T)], d[tuple(e.T)]
                hit = (v0 < 0) != (v1 < 0)
                u = v0[hit] / (v0[hit] - v1[hit])
                point = p[hit].astype(float)
                point[:, axis] += u
                total[hit] += point
                count[hit] += 1
    verts = field.low + total / count[:, None] * field.step
    faces = []
    for axis in range(3):
        head = [slice(None)] * 3
        tail = [slice(None)] * 3
        head[axis], tail[axis] = slice(0, -1), slice(1, None)
        flip = inside[tuple(head)] != inside[tuple(tail)]
        edges = np.argwhere(flip)
        b, c = (axis + 1) % 3, (axis + 2) % 3
        edges = edges[(edges[:, b] > 0) & (edges[:, c] > 0)]
        edges = edges[(edges[:, b] < index.shape[b]) & (edges[:, c] < index.shape[c])]
        quad = []
        for db, dc in ((1, 1), (0, 1), (0, 0), (1, 0)):
            q = edges.copy()
            q[:, b] -= db
            q[:, c] -= dc
            quad.append(index[tuple(q.T)])
        quad = np.stack(quad, 1)
        out = inside[tuple(edges.T)]
        quad[~out] = quad[~out][:, ::-1]
        faces.append(quad)
    return verts.astype(np.float32), np.concatenate(faces)


class Surface:
    """Quad mesh with cached topology, smoothing, subdivision and normals."""

    def __init__(self, verts, quads):
        self.v, self.f = np.asarray(verts, np.float32), np.asarray(quads, np.int32)
        self._adjacency = None

    def adjacency(self):
        if self._adjacency is None:
            n = len(self.v)
            f = self.f.astype(np.int64)
            a, b = f.ravel(), np.roll(f, -1, 1).ravel()
            # Sorting beats np.unique's hash table many times over on millions of edges.
            key = np.sort(np.concatenate([a * n + b, b * n + a]))
            a, b = np.divmod(key[np.diff(key, prepend=-1) > 0], n)
            degree = np.bincount(a, minlength=n)
            first = np.cumsum(degree) - degree
            # One column per neighbour; short rows point at a zero past the end.
            table = np.full((degree.max(), n), n)
            table[np.arange(len(a)) - first[a], a] = b
            self._adjacency = table, np.maximum(degree, 1).astype(np.float32)
        return self._adjacency

    def smooth(self, values, rounds, factor=.5):
        (table, degree), x = self.adjacency(), np.asarray(values, np.float32)
        degree = degree.reshape(-1, *[1] * (x.ndim - 1))
        padded, near = np.zeros((len(x) + 1, *x.shape[1:]), np.float32), np.empty_like(x)
        for _ in range(rounds):
            padded[:-1] = x
            total = np.zeros_like(x)
            for neighbour in table:
                # Clipping never applies, but lets NumPy write straight into `near`.
                total += np.take(padded, neighbour, 0, out=near, mode='clip')
            x = x + factor * (total / degree - x)
        return x

    def relax(self, rounds):
        """Taubin smoothing: removes grid terracing without losing volume."""
        for _ in range(rounds):
            self.v = self.smooth(self.v, 1, .53)
            self.v = self.smooth(self.v, 1, -.56)

    def normals(self):
        a, b, c, d = (self.v[self.f[:, i]] for i in range(4))
        n = np.cross(c - a, d - b)
        out = np.zeros_like(self.v)
        for i in range(4):
            for j in range(3):
                out[:, j] += np.bincount(self.f[:, i], n[:, j], len(self.v)).astype(np.float32)
        return out / np.maximum(np.linalg.norm(out, axis=1), 1e-12)[:, None]

    def subdivide(self, *values):
        """Linear 1:4 split followed by a light relax; carries per-vertex arrays."""
        f, n = self.f, len(self.v)
        e = np.stack([f, np.roll(f, -1, 1)], 2).reshape(-1, 2)
        e.sort(1)
        key = e[:, 0].astype(np.int64) * n + e[:, 1]
        unique, inverse = np.unique(key, return_inverse=True)
        ends = np.stack([unique // n, unique % n], 1)
        mids = inverse.reshape(-1, 4) + n
        centre = n + len(unique) + np.arange(len(f))

        def grow(x):
            return np.concatenate([x, x[ends].mean(1), x[f].mean(1)]).astype(x.dtype)
        quads = np.concatenate([np.stack([f[:, i], mids[:, i], centre, mids[:, i - 1]], 1) for i in range(4)])
        fine = Surface(grow(self.v), quads)
        fine.v = fine.smooth(fine.v, 2, .5)
        return fine, [grow(np.asarray(x)) for x in values]


def trace(surface, scalar):
    """Zero contour of a vertex scalar as smoothed 3D polylines."""
    tris = np.concatenate([surface.f[:, [0, 1, 2]], surface.f[:, [0, 2, 3]]])
    s = np.where(scalar == 0, 1e-9, scalar)
    side = s[tris] > 0
    tris = tris[(side.sum(1) == 1) | (side.sum(1) == 2)]
    side = s[tris] > 0
    odd = np.where(side.sum(1) == 1, side.argmax(1), (~side).argmax(1))
    row = np.arange(len(tris))
    apex, p, q = tris[row, odd], tris[row, (odd + 1) % 3], tris[row, (odd + 2) % 3]
    n = len(surface.v)

    def key(a, b):
        return np.minimum(a, b).astype(np.int64) * n + np.maximum(a, b)
    k0, k1 = key(apex, p), key(apex, q)
    keys, inv = np.unique(np.concatenate([k0, k1]), return_inverse=True)
    a, b = keys // n, keys % n
    u = (s[a] / (s[a] - s[b]))[:, None]
    points = surface.v[a] * (1 - u) + surface.v[b] * u
    links = [[] for _ in keys]
    for i, j in zip(inv[:len(k0)], inv[len(k0):]):
        links[i].append(j)
        links[j].append(i)
    seen, lines = np.zeros(len(keys), bool), []
    for start in sorted(range(len(keys)), key=lambda i: len(links[i])):
        if seen[start]:
            continue
        path, node = [start], start
        seen[start] = True
        while True:
            step = [j for j in links[node] if not seen[j]]
            if not step:
                break
            node = step[0]
            seen[node] = True
            path.append(node)
        closed = len(path) > 2 and start in links[path[-1]]
        line = points[path]
        for _ in range(6):
            if closed:
                line = (np.roll(line, 1, 0) + 2 * line + np.roll(line, -1, 0)) / 4
            elif len(line) > 2:
                line = np.concatenate([line[:1], (line[:-2] + 2 * line[1:-1] + line[2:]) / 4, line[-1:]])
        if closed:
            line = np.concatenate([line, line[:1]])
        if len(line) > 8:
            lines.append(line)
    return lines


class Seam:
    """Distance and arc length to a set of polylines, for grooves and stitches."""

    def __init__(self, lines):
        points, arcs, offset = [], [], 0
        for line in lines:
            line = np.asarray(line, float)
            s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))])
            at = np.arange(0, s[-1], .00012)
            points.append(np.stack([np.interp(at, s, line[:, i]) for i in range(3)], 1))
            arcs.append(at + offset)
            offset += s[-1] + .1
        self.points, self.arcs = np.concatenate(points), np.concatenate(arcs)
        self.nearest = Nearest(self.points)

    def query(self, p):
        d, i = self.nearest.query(p, .008)
        return np.minimum(d, .008).astype(np.float32), self.arcs[i].astype(np.float32)


def rounded(u, v, half_u, half_v, radius):
    """Signed distance to a rounded rectangle, negative inside."""
    a, b = np.abs(u) - half_u + radius, np.abs(v) - half_v + radius
    return np.hypot(np.maximum(a, 0), np.maximum(b, 0)) + np.minimum(np.maximum(a, b), 0) - radius


def stitch(d, s, pitch=.0031, radius=.00030):
    """Height 0..1 of a lockstitch run along a line: rounded thread segments that dive at each hole."""
    phase = ((s + .12 * d) / pitch) % 1
    along = np.abs(phase - .5) / (.72 * .5)
    body = np.sqrt(np.clip(1 - (d / radius) ** 2, 0, 1))
    return body * np.sqrt(np.clip(1 - along ** 4, 0, 1)), np.exp(-(d / (radius * 1.1)) ** 2) * smoothstep(.86, 1.12, along)


def _hash(ix, iy, iz, seed):
    h = (ix.astype(np.uint32) * np.uint32(374761393) + iy.astype(np.uint32) * np.uint32(668265263)
         + iz.astype(np.uint32) * np.uint32(2147483647) + np.uint32(seed * 1274126177 & 0xffffffff))
    h = (h ^ h >> np.uint32(13)) * np.uint32(1274126177)
    h = (h ^ h >> np.uint32(16)) * np.uint32(2246822519)
    return ((h ^ h >> np.uint32(15)) & np.uint32(0xffffff)).astype(np.float32) / 0xffffff


def noise(p, scale, seed=0):
    """Smooth value noise in -1..1; `scale` is the feature size per axis in metres."""
    # Cache-sized slices: a whole sculpt at once takes twice as long.
    return np.concatenate([_noise(p[i:i + 32768], scale, seed) for i in range(0, len(p), 32768)])


def _noise(p, scale, seed):
    q = np.asarray(p, np.float32) / np.asarray(scale, np.float32)
    base = np.floor(q)
    f = q - base
    f = f * f * f * (f * (f * 6 - 15) + 10)
    i = base.astype(np.int64)
    out = 0
    for n in range(8):
        o = (n & 1, n >> 1 & 1, n >> 2 & 1)
        w = 1
        for a in range(3):
            w = w * (f[:, a] if o[a] else 1 - f[:, a])
        out = out + w * _hash(i[:, 0] + o[0], i[:, 1] + o[1], i[:, 2] + o[2], seed)
    return out * 2 - 1


def fbm(p, scale, octaves=4, seed=0, gain=.5):
    total, amount, norm = 0, 1, 0
    scale = np.asarray(scale, np.float32) * np.ones(3, np.float32)
    for o in range(octaves):
        total = total + amount * noise(p, scale / 2 ** o, seed + o * 17)
        norm += amount
        amount *= gain
    return total / norm


def ridge(p, scale, seed, sharp):
    """Soft fold crests 0..1 along the long axis of an anisotropic `scale`."""
    return (1 - np.abs(noise(p, scale, seed))) ** sharp
