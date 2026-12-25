"""Desert and eroded mountains from the town's edge out to the horizon.

A height field on a polar grid, folded into ridges and cut by gullies that run down its own
slopes, then decimated; normals and masks still come from the full field."""
import math

import bpy
import numpy as np

SPOKES, INNER, OUTER, RINGS, TARGET = 1024, 78., 1080., 88, 46000


def gradient_noise(seed):
    table = np.random.default_rng(seed)
    angle = table.random((256, 256)) * math.tau
    gx, gy = np.cos(angle), np.sin(angle)

    def sample(x, y):
        i, j = np.floor(x).astype(int), np.floor(y).astype(int)
        fx, fy = x - i, y - j
        u, v = (t * t * t * (t * (t * 6 - 15) + 10) for t in (fx, fy))

        def corner(a, b):
            k = (i + a) & 255, (j + b) & 255
            return gx[k] * (fx - a) + gy[k] * (fy - b)
        low = corner(0, 0) * (1 - u) + corner(1, 0) * u
        high = corner(0, 1) * (1 - u) + corner(1, 1) * u
        return (low * (1 - v) + high * v) * 1.5
    return sample


def smooth(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def gullies(x, y, dx, dy, seed):
    """Stripes across the slope, so their troughs run down it: cosine waves blended over cells."""
    table = np.random.default_rng(seed).random((2, 256, 256)) - .5
    i, j = np.floor(x).astype(int), np.floor(y).astype(int)
    total, weight = 0., 1e-6
    for a in (-1, 0, 1):
        for b in (-1, 0, 1):
            k = (i + a) & 255, (j + b) & 255
            ox = x - (i + a + .5 + table[0][k] * .7)
            oy = y - (j + b + .5 + table[1][k] * .7)
            w = np.exp(-(ox * ox + oy * oy) * 2.6)
            total = total + w * np.cos((ox * -dy + oy * dx) * math.tau * 1.1)
            weight = weight + w
    return total / weight


def country():
    noise = gradient_noise(11)
    ring = INNER * (OUTER / INNER) ** (np.arange(RINGS) / (RINGS - 1))
    angle = np.arange(SPOKES) / SPOKES * math.tau
    r, a = np.meshgrid(ring, angle, indexing='ij')
    x, y = r * np.cos(a), r * np.sin(a)

    def slope(h):
        out = np.gradient(h, ring, axis=0)
        round_ = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / (2 * math.tau / SPOKES * r)
        return out * np.cos(a) - round_ * np.sin(a), out * np.sin(a) + round_ * np.cos(a)

    wx, wy = x + noise(x * .003, y * .003) * 90, y + noise(x * .003 + 40, y * .003) * 90
    folds, gain, f = 0., 1., .0021
    for k in range(5):
        fold = 1 - np.abs(noise(wx * f + k * 17, wy * f + 5)) * 1.7
        folds = folds + gain * fold * fold * (1 if k == 0 else np.clip(folds, 0, 1))
        gain, f = gain * .42, f * 2.1
    far = smooth(210, 900, r)
    mass = smooth(.5, 1.75, folds + (far - .5) * .5)
    h = far * (.25 + .75 * mass) * mass * 330
    # a last ridge closes the gaps on the skyline
    crest = 1 - np.abs(noise(x * .0032 + 7, y * .0032 + 3))
    h = np.maximum(h, smooth(760, 960, r) * (crest * crest * 150 + noise(x * .009, y * .009) * 22 - 20))
    dunes = (noise(x * .011, y * .017) * 9 + noise(x * .03 + 9, y * .05) * 2.5) * smooth(90, 170, r)
    rocky = smooth(4, 34, h)
    # broken benches where harder beds stand out
    bench = h / 26 + noise(x * .006, y * .006) * .7
    h = h + (smooth(.25, .75, bench % 1) - bench % 1) * 26 * .3 * rocky
    for k, (f, depth) in enumerate(((.0046, 34), (.0105, 17), (.024, 7), (.055, 3))):
        dx, dy = slope(h)
        steep = np.hypot(dx, dy) + 1e-6
        cut = 1 - gullies(x * f, y * f, dx / steep, dy / steep, 20 + k)
        h = h - cut * depth * .6 * rocky * smooth(.05, .6, steep)
    # screes: nothing stands steeper than its neighbours can hold up
    span = np.gradient(r, axis=0)
    around = r * math.tau / SPOKES
    for _ in range(24):
        h = np.minimum(h, np.minimum(np.roll(h, 1, 1), np.roll(h, -1, 1)) + around * 2.3)
        h[1:-1] = np.minimum(h[1:-1], np.minimum(h[:-2], h[2:]) + span[1:-1] * 2.)
    h = np.maximum(h, 0) - .7 + dunes * (1 - rocky)

    dx, dy = slope(h)
    n = np.dstack([-dx, -dy, np.ones_like(h)])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    soft = h
    for _ in range(10):
        soft = (soft * 2 + np.roll(soft, 1, 1) + np.roll(soft, -1, 1)
                + np.vstack([soft[:1], soft[:-1]]) + np.vstack([soft[1:], soft[-1:]])) / 6
    hollow = np.clip((soft - h) / (r * .012), -1, 1)
    # sand lies on whatever is flat enough to hold it and fills the hollows
    sand = np.clip(smooth(.86, .97, n[..., 2] + np.clip(hollow, -.3, 1) * .06) + (1 - rocky), 0, 1)
    shade = np.clip(hollow, 0, 1) * rocky

    corners = np.arange(RINGS * SPOKES).reshape(RINGS, SPOKES)
    here, there = corners, np.roll(corners, -1, 1)
    quads = np.dstack([here[:-1], here[1:], there[1:], there[:-1]]).reshape(-1, 4)
    mesh = bpy.data.meshes.new('country')
    mesh.from_pydata(np.dstack([x, y, h]).reshape(-1, 3).tolist(), [], quads.tolist())
    thing = bpy.data.objects.new('country', mesh)
    bpy.context.scene.collection.objects.link(thing)
    cut = thing.modifiers.new('cut', 'DECIMATE')
    cut.ratio = TARGET / (len(quads) * 2)
    mesh = thing.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    mesh.calc_loop_triangles()
    at = np.empty(len(mesh.vertices) * 3, np.float32)
    mesh.vertices.foreach_get('co', at)
    at = at.reshape(-1, 3)
    faces = np.empty(len(mesh.loop_triangles) * 3, np.int32)
    mesh.loop_triangles.foreach_get('vertices', faces)
    faces = faces.reshape(-1, 3)

    # nearest sample of the full field for whatever the decimated vertex lost
    turn = np.round(np.arctan2(at[:, 1], at[:, 0]) / math.tau * SPOKES).astype(int) % SPOKES
    out = np.hypot(at[:, 0], at[:, 1])
    row = np.clip(np.round(np.log(np.maximum(out, INNER) / INNER) / math.log(OUTER / INNER) * (RINGS - 1)), 0, RINGS - 1).astype(int)
    normal, lay, dark = n[row, turn], sand[row, turn], shade[row, turn]
    parts = []
    flat = lay[faces].min(1) > .97
    for key, pick in (('desert', faces[flat]), ('massif', faces[~flat])):
        used, tri = np.unique(pick, return_inverse=True)
        p, q = at[used], normal[used]
        # beds follow the contours: u runs round the horizon and v climbs
        uv = np.column_stack([turn[used] / SPOKES * math.tau * 640, p[:, 2] * 1.25])
        seam = tri.reshape(-1, 3)
        color = np.column_stack([np.zeros(len(used)), lay[used], dark[used]])
        wrap = np.ptp(turn[used][seam], axis=1) > SPOKES / 2
        if wrap.any():  # the triangles that close the ring need the next lap's u
            late = seam[wrap].ravel()
            extra = np.arange(len(late)) + len(used)
            shift = np.where(turn[used][late] < SPOKES / 2, math.tau * 640, 0)
            uv = np.vstack([uv, uv[late] + np.column_stack([shift, np.zeros(len(late))])])
            p, q, color = np.vstack([p, p[late]]), np.vstack([q, q[late]]), np.vstack([color, color[late]])
            seam[wrap] = extra.reshape(-1, 3)
        axes = lambda v: np.column_stack([-v[:, 0], v[:, 2], v[:, 1]])
        parts.append(dict(key=key, solid=False, positions=axes(p).round(2).ravel().tolist(),
                          normals=axes(q).round(3).ravel().tolist(), uvs=uv.round(2).ravel().tolist(),
                          colors=color.round(3).ravel().tolist(), triangles=seam.ravel().tolist()))
    return dict(size=None, parts=parts)
