"""Sculpting toolkit for tiling surfaces. Every field is an N x N float32 array that wraps on both
axes; row j is v = j / N (up the wall), column i is u = i / N. Heights are metres."""
from functools import lru_cache

import numpy as np

N = 2048


def rng(seed):
    return np.random.default_rng(seed)


@lru_cache(1)
def grid():
    """u and v in 0..1 at texel centres."""
    axis = (np.arange(N, dtype=np.float32) + .5) / N
    return np.meshgrid(axis, axis)


@lru_cache(1)
def _frequency():
    fy = np.fft.fftfreq(N, 1 / N).astype(np.float32)[:, None]
    fx = np.arange(N // 2 + 1, dtype=np.float32)[None]
    return fx, fy


def step(lo, hi, x):
    """Smoothstep; lo > hi inverts it."""
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    if np.ndim(t) == 2 and (np.ndim(a) in (1, 3) or np.ndim(b) in (1, 3)):
        t = t[..., None]
    return a + (np.asarray(b, np.float32) - a) * t


def unit(x):
    lo, hi = np.percentile(x[::8, ::8], (.5, 99.5))
    return np.clip((x - lo) / (hi - lo), 0, 1)


def _filtered(white, gain):
    return np.fft.irfft2(np.fft.rfft2(white) * gain, s=(N, N)).astype(np.float32)


def noise(seed, lo, hi, beta=1., stretch=(1, 1)):
    """Fractal noise between `lo` and `hi` cycles per tile, zero mean, unit deviation. A larger
    `beta` favours the coarse end; `stretch` elongates features along u or v."""
    fx, fy = _frequency()
    f = np.hypot(fx * stretch[0], fy * stretch[1])
    with np.errstate(divide='ignore'):
        gain = np.where((f >= lo * .5) & (f <= hi * 2), f ** -(beta + 1.), 0)
    gain = gain * step(lo * .5, lo, f) * step(hi * 2, hi, f)
    field = _filtered(rng(seed).standard_normal((N, N), np.float32), gain)
    return field / field.std()


def blur(x, radius):
    """Gaussian blur; `radius` in texels, optionally (u, v)."""
    fx, fy = _frequency()
    ru, rv = radius if isinstance(radius, tuple) else (radius, radius)
    return _filtered(x, np.exp(-2 * (np.pi / N) ** 2 * ((fx * ru) ** 2 + (fy * rv) ** 2)))


def sample(x, u, v):
    """Bilinear wrapped lookup at u, v in tile units."""
    px, py = u * N - .5, v * N - .5
    i, j = np.floor(px), np.floor(py)
    a, b = (px - i).astype(np.float32), (py - j).astype(np.float32)
    i0, j0 = i.astype(np.int32) % N, j.astype(np.int32) % N
    i1, j1 = (i0 + 1) % N, (j0 + 1) % N
    return ((x[j0, i0] * (1 - a) + x[j0, i1] * a) * (1 - b)
            + (x[j1, i0] * (1 - a) + x[j1, i1] * a) * b)


def warp(x, du, dv):
    u, v = grid()
    return sample(x, u + du, v + dv)


def voronoi(count, seed, jitter=.8, du=0, dv=0):
    """Cells on a jittered `count` (u, v) grid: (border distance, id, offset u, offset v), all
    distances in tile units. Border distance is exact, so it bevels evenly."""
    nx, ny = count if isinstance(count, tuple) else (count, count)
    u, v = grid()
    u, v = np.float32(nx) * (u + du), np.float32(ny) * (v + dv)
    r = rng(seed)
    # Seed points with a margin, so neighbours index without wrapping.
    ox = np.pad(.5 + (r.random((ny, nx), np.float32) - .5) * np.float32(jitter), 3, 'wrap')
    oy = np.pad(.5 + (r.random((ny, nx), np.float32) - .5) * np.float32(jitter), 3, 'wrap')
    names = np.pad(np.arange(nx * ny, dtype=np.int32).reshape(ny, nx), 3, 'wrap')
    out = [np.empty((N, N), t) for t in (np.float32, np.int32, np.float32, np.float32)]
    sx, sy = np.float32(1 / nx), np.float32(1 / ny)
    for top in range(0, N, 32):  # small bands stay in cache
        rows = slice(top, top + 32)
        fu, fv = np.floor(u[rows]), np.floor(v[rows])
        tu, tv = u[rows] - fu, v[rows] - fv
        ci, cj = fu.astype(np.int32) % nx + 3, fv.astype(np.int32) % ny + 3

        def point(a, b):
            return ((ox[cj + b, ci + a] + np.float32(a) - tu) * sx,
                    (oy[cj + b, ci + a] + np.float32(b) - tv) * sy)

        best, bx, by, ident = None, None, None, None
        for a, b in [(a, b) for b in (-1, 0, 1) for a in (-1, 0, 1)]:
            x, y = point(a, b)
            d = x * x + y * y
            if best is None:
                best, bx, by, ident = d, x, y, names[cj + b, ci + a]
                continue
            near = d < best
            best, bx, by = np.where(near, d, best), np.where(near, x, bx), np.where(near, y, by)
            ident = np.where(near, names[cj + b, ci + a], ident)
        border = np.full_like(best, 9)
        for a, b in [(a, b) for b in range(-2, 3) for a in range(-2, 3)]:
            x, y = point(a, b)
            x, y = x - bx, y - by
            length = np.sqrt(x * x + y * y)
            d = ((bx + x / 2) * x + (by + y / 2) * y) / np.maximum(length, np.float32(1e-9))
            border = np.where(length > 1e-6, np.minimum(border, d), border)
        for field, value in zip(out, (border, ident, -bx, -by)):
            field[rows] = value
    return tuple(out)


def per(ident, seed, lo=0., hi=1.):
    """One random value per id."""
    return (lo + rng(seed).random(int(ident.max()) + 1, np.float32) * (hi - lo))[ident]


def cracks(seed, cells, wander=.02, keep=.5):
    """Thin broken crack lines: 1 on the line, 0 a texel or two away."""
    a, b = noise(seed, 2, 60, .7), noise(seed + 1, 2, 60, .7)
    border, *_ = voronoi(cells, seed + 2, .95, a * wander, b * wander)
    gate = step(1 - keep - .35, 1 - keep + .35, unit(noise(seed + 3, 1, 8, .6)))
    return step(2.6 / N, .4 / N, border) * gate


def courses(rows, counts, seed, joint, wander=0., skew=0.):
    """Masonry courses: `rows` heights (relative), `counts` blocks per course. Returns distance to
    the joint in tile units, block id, and the block's local -1..1 coordinates."""
    u, v = grid()
    if wander:
        u = u + noise(seed + 90, 1, 24, .9) * wander
        v = v + noise(seed + 91, 1, 24, .9) * wander
    edges = np.concatenate([[0], np.cumsum(rows)]) / np.sum(rows)
    row = np.clip(np.searchsorted(edges, v % 1, side='right') - 1, 0, len(rows) - 1)
    r = rng(seed)
    d = np.minimum(v % 1 - edges[row], edges[row + 1] - v % 1)
    ident = np.zeros((N, N), np.int32)
    lx = np.zeros((N, N), np.float32)
    side = np.zeros((N, N), np.float32)
    base = 0
    for k, count in enumerate(counts):
        cut = np.arange(count) / count + (r.random(count) - .5) * skew / count
        cut = np.sort((cut + r.random() + (k % 2) * .5 / count) % 1)
        here = row == k
        x = u[here] % 1
        i = np.searchsorted(cut, x, side='right') - 1
        lo = np.where(i < 0, cut[-1] - 1, cut[i])
        hi = np.where(i + 1 >= count, cut[0] + 1, cut[(i + 1) % count])
        hi = np.where(i < 0, cut[0], hi)
        side[here] = np.minimum(x - lo, hi - x)
        lx[here] = (x - (lo + hi) / 2) / ((hi - lo) / 2)
        ident[here] = base + i % count
        base += count
    ly = (v % 1 - (edges[row] + edges[row + 1]) / 2) / ((edges[row + 1] - edges[row]) / 2)
    return np.minimum(d, side).astype(np.float32) - joint / 2, ident, lx, ly.astype(np.float32)


def scatter(height, seed, count, size, metres, sink=(.2, .6), where=None, flat=1.):
    """Drop faceted stones onto a height field. `size` is the (min, max) radius in metres.
    Returns the new height and a stone id per texel (-1 on the ground)."""
    r = rng(seed)
    height = height.copy()
    ident = np.full((N, N), -1, np.int32)
    texel = metres / N
    radii = np.sort(size[0] * (size[1] / size[0]) ** (r.random(count) ** 2.2))
    for k, radius in enumerate(radii):
        cx, cy = r.integers(0, N, 2)
        if where is not None and r.random() > where[cy, cx]:
            continue
        half = int(np.ceil(radius * 1.35 / texel))
        if half < 1:
            continue
        axis = np.arange(-half, half + 1, dtype=np.float32) * texel / radius
        x, y = np.meshgrid(axis, axis)
        turn = r.random() * np.pi
        x, y = x * np.cos(turn) + y * np.sin(turn), y * np.cos(turn) - x * np.sin(turn)
        y = y * r.uniform(1., 1.6)
        # A convex stone is the lowest of a handful of random planes, softened by a dome.
        top = np.sqrt(np.maximum(0, 1.15 - x * x - y * y)) - .15
        for _ in range(7):
            a, tilt = r.random() * 2 * np.pi, r.uniform(.25, 2.6)
            top = np.minimum(top, r.uniform(.45, .95) * np.hypot(1, tilt) * .72
                             - tilt * (x * np.cos(a) + y * np.sin(a)))
        rows, cols = np.ix_(np.arange(cy - half, cy + half + 1) % N,
                            np.arange(cx - half, cx + half + 1) % N)
        under = height[cy, cx]
        stone = under + (top * flat - r.uniform(*sink)) * radius
        hit = (stone > height[rows, cols]) & (top > 0)
        block, ids = height[rows, cols], ident[rows, cols]
        block[hit], ids[hit] = stone[hit], k
        height[rows, cols], ident[rows, cols] = block, ids
    return height, ident


def cavity(height, metres, radius):
    """Signed relief against its surroundings at `radius` metres: + on edges, - in gaps."""
    return height - blur(height, radius * N / metres)


def occlusion(height, metres, strength=1.):
    """Sky visibility from a few blur scales of the height field."""
    shade = 0
    for radius, weight in ((.004, .8), (.012, 1.), (.035, 1.), (.09, .6)):
        shade = shade + np.maximum(0, -cavity(height, metres, radius)) / radius * weight
    return 1 / (1 + shade * strength * 1.6)


def tint(value, *stops):
    """Colour ramp through (position, '#rrggbb') stops, returned in linear light."""
    at = [p for p, _ in stops]
    rgb = np.array([[int(c[i:i + 2], 16) / 255 for i in (1, 3, 5)] for _, c in stops])
    rgb = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4)
    value = np.asarray(value, np.float32)
    if value.ndim == 0:
        return np.array([np.interp(value, at, rgb[:, k]) for k in range(3)], np.float32)
    # A fine lookup table: interpolating millions of texels per channel is slow.
    table = np.stack([np.interp(np.linspace(0, 1, 1024), at, rgb[:, k]) for k in range(3)], -1)
    return table.astype(np.float32)[np.clip(value * 1023 + .5, 0, 1023).astype(np.int16)]


def flat(colour):
    """One '#rrggbb' colour in linear light."""
    return tint(0., (0, colour))


def normal(height, metres):
    """x and y of the unit normal, Sobel filtered."""
    k = N / metres / 8
    right, left = np.roll(height, -1, 1), np.roll(height, 1, 1)
    up, down = np.roll(height, -1, 0), np.roll(height, 1, 0)
    dx = 2 * (right - left) + np.roll(right - left, -1, 0) + np.roll(right - left, 1, 0)
    dy = 2 * (up - down) + np.roll(up - down, -1, 1) + np.roll(up - down, 1, 1)
    x, y = -dx * k, -dy * k
    scale = 1 / np.sqrt(1 + x * x + y * y)
    return x * scale, y * scale
