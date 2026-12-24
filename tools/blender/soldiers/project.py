"""Projects each sculpt onto its runtime surface: one ray per texel sample, part by part."""
import numpy as np
from mathutils.bvhtree import BVHTree

# How far a sculpt may stand off its runtime surface.
REACH = .006
# Occlusion the runtime cannot resolve: seams and folds, then contact between parts.
CAVITY, CONTACT, SKY_RAYS = .012, .11, 8


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def texels(uv, size):
    """Texel centres each UV triangle covers: column, row, triangle and barycentrics."""
    p = uv * size - .5
    low, high = np.ceil(p.min(1) - 1e-3).astype(int), np.floor(p.max(1) + 1e-3).astype(int)
    span = np.maximum(high - low + 1, 0)
    count = span[:, 0] * span[:, 1]
    face = np.repeat(np.arange(len(uv)), count)
    step = np.arange(count.sum()) - np.repeat(np.cumsum(count) - count, count)
    x, y = low[face, 0] + step % span[face, 0], low[face, 1] + step // span[face, 0]
    share = barycentric(p, face, x, y)
    inside = share.min(1) >= -1e-3
    return x[inside], y[inside], face[inside], share[inside]


def barycentric(p, face, x, y):
    a, b, c = p[face].transpose(1, 0, 2)
    e, g, d = b - a, c - a, np.stack([x, y], 1) - a
    area = e[:, 0] * g[:, 1] - e[:, 1] * g[:, 0]
    area[np.abs(area) < 1e-9] = np.inf
    v, w = (d[:, 0] * g[:, 1] - d[:, 1] * g[:, 0]) / area, (e[:, 0] * d[:, 1] - e[:, 1] * d[:, 0]) / area
    return np.stack([1 - v - w, v, w], 1)


def trace(tree, start, direction, reach):
    """Face and point each ray hits; -1 where nothing is in reach."""
    face, hit, cast = np.full(len(start), -1), np.zeros((len(start), 3)), tree.ray_cast
    for i, (a, d) in enumerate(zip(start.tolist(), direction.tolist())):
        point, _, index, _ = cast(a, d, reach)
        if index is not None:
            face[i], hit[i] = index, point
    return face, hit


def openness(tree, p, n, reach):
    """Share of the sky unobstructed within reach of each point."""
    side = unit(np.cross(n, np.where(np.abs(n[:, :1]) < .7, [[1, 0, 0]], [[0, 1, 0]])))
    up = np.cross(n, side)
    turn = np.random.default_rng(3).random(len(p)) * 2 * np.pi
    clear = np.zeros(len(p))
    for i in range(SKY_RAYS):
        z = np.sqrt(1 - (i + .5) / SKY_RAYS)
        around, r = turn + i * 2.399963, np.sqrt(1 - z * z)
        d = side * (r * np.cos(around))[:, None] + up * (r * np.sin(around))[:, None] + n * z
        clear += trace(tree, p + n * reach * .03, d, reach)[0] < 0
    return clear / SKY_RAYS


def project(part, uv, corners, normal, tangent, sign, size, others):
    """Texel columns, rows and (normal, colour, roughness, metal, openness) values of one part.

    `corners`, `normal`, `tangent` and `sign` describe the runtime surface per triangle corner;
    `others` is the tree of everything that may shade it."""
    high, relief = part.high, part.high.normals()
    tree = BVHTree.FromPolygons(high.v.tolist(), high.f.tolist())
    x, y, face, share = texels(uv, size)

    def across(values):
        return np.einsum('ij,ijk->ik', share, values[face])

    p, n, t = across(corners), unit(across(normal)), across(tangent)
    hit, at = trace(tree, p + n * REACH, -n, 2 * REACH)
    for i in np.flatnonzero(hit < 0).tolist():
        point, _, index, _ = tree.find_nearest(p[i].tolist())
        hit[i], at[i] = index, point
    corner = high.f[hit]
    near = 1 / np.maximum(np.linalg.norm(high.v[corner] - at[:, None], axis=2), 1e-6)
    near /= near.sum(1, keepdims=True)

    def sample(values):
        return np.einsum('ij,ij...->i...', near, values[corner])

    fine = unit(sample(relief))
    # MikkTSpace: interpolated, unnormalised frame with the bitangent from the cross product.
    frame = np.stack([t, np.cross(n, t) * sign[face, 0][:, None], n], 1)
    shade = np.ones(len(x))
    coarse = (x % 2 == 0) & (y % 2 == 0)
    shade[coarse] = openness(tree, at[coarse], fine[coarse], CAVITY) * (.25 + .75 * openness(others, p[coarse], n[coarse], CONTACT))
    local = unit(np.linalg.solve(frame.transpose(0, 2, 1), fine[..., None])[..., 0])
    data = np.column_stack([local * .5 + .5, sample(part.color), sample(part.rough), sample(part.metal), shade])
    return x, y, data.astype(np.float32)


def soften(values, filled, rounds):
    """Average out sampling noise without crossing chart edges."""
    for _ in range(rounds):
        total, count = values * filled, filled.astype(np.float32)
        for step in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            near = np.roll(filled, step, (0, 1))
            total += np.roll(values, step, (0, 1)) * near
            count += near
        values = np.where(filled, total / np.maximum(count, 1), values)
    return values


def spread(image, filled, rounds):
    """Grow charts outwards so filtering and mips never read the gaps between them."""
    image[~filled] = 0
    for _ in range(rounds):
        total, count = np.zeros_like(image), np.zeros(filled.shape, np.float32)
        for step in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            near = np.roll(filled, step, (0, 1))
            total += np.roll(image, step, (0, 1)) * near[..., None]
            count += near
        edge = ~filled & (count > 0)
        image[edge] = total[edge] / count[edge][:, None]
        filled = filled | edge
    image[~filled] = image[filled].mean(0)
