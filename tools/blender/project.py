"""Projects dense sculpts, coloured per vertex, onto runtime surfaces: one ray per texel, no renderer.
Arrays are Y-up metres."""
from dataclasses import dataclass

import numpy as np
from mathutils.bvhtree import BVHTree

from mesh_arrays import from_blender, positions
from player_arms.sculpt import unit

SKY_RAYS = 8
STEPS = ((0, 1), (0, -1), (1, 0), (-1, 0))


@dataclass
class Runtime:
    """The surface a sculpt is projected onto, as values per triangle corner."""
    uv: np.ndarray
    corners: np.ndarray
    normal: np.ndarray
    tangent: np.ndarray
    sign: np.ndarray

    @classmethod
    def of(cls, obj):
        mesh = obj.data
        mesh.calc_loop_triangles()
        mesh.calc_tangents(uvmap='Atlas')

        def read(items, key, width, kind=np.float32):
            values = np.empty(len(items) * width, kind)
            items.foreach_get(key, values)
            return values.reshape(-1, width)
        loops, triangles = mesh.loops, read(mesh.loop_triangles, 'loops', 3, np.int32)
        normal, tangent = (from_blender(read(loops, key, 3))[triangles] for key in ('normal', 'tangent'))
        out = cls(read(mesh.uv_layers['Atlas'].data, 'uv', 2)[triangles], positions(obj)[read(loops, 'vertex_index', 1, np.int32)[:, 0]][triangles],
                  normal, tangent, read(loops, 'bitangent_sign', 1)[triangles][..., 0])
        mesh.free_tangents()
        return out

    def __getitem__(self, triangles):
        return Runtime(self.uv[triangles], self.corners[triangles], self.normal[triangles], self.tangent[triangles], self.sign[triangles])


class Source:
    """A sculpt ready to be traced, with colour (3), roughness and metalness, or a spare channel, per vertex."""

    def __init__(self, surface, values):
        self.surface, self.values, self.relief = surface, values, surface.normals()
        self.tree = BVHTree.FromPolygons(surface.v.tolist(), surface.f.tolist())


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


def project(source, runtime, at, reach, openness_at):
    """Columns, rows and (normal, source values, openness) of the texels `at`, as `texels` lists them.

    `reach` is how far the sculpt may stand off the runtime surface, above and below it.
    `openness_at(p, n, hit, fine)` shades points and normals of the runtime surface and the sculpt."""
    x, y, face, share = at
    v, f = source.surface.v, source.surface.f

    def across(values):
        return np.einsum('ij,ijk->ik', share, values[face])

    p, n, t = across(runtime.corners), unit(across(runtime.normal)), across(runtime.tangent)
    above, below = reach
    hit, point = trace(source.tree, p + n * above, -n, above + below)
    # Rays that slip between triangles or start inside a fold meet the sculpt from within.
    corners = v[f[hit]]
    within = np.einsum('ij,ij->i', np.cross(corners[:, 2] - corners[:, 0], corners[:, -1] - corners[:, 1]), n) <= 0
    for i in np.flatnonzero((hit < 0) | within).tolist():
        nearest, _, index, _ = source.tree.find_nearest(p[i].tolist())
        hit[i], point[i] = index, nearest
    corner = f[hit]
    near = 1 / np.maximum(np.linalg.norm(v[corner] - point[:, None], axis=2), 1e-6)
    near /= near.sum(1, keepdims=True)

    def sample(values):
        return np.einsum('ij,ijk->ik', near, values[corner])

    fine = unit(sample(source.relief))
    # MikkTSpace: interpolated, unnormalised frame with the bitangent from the cross product.
    frame = np.stack([t, np.cross(n, t) * runtime.sign[face, 0][:, None], n], 1)
    shade = np.ones(len(x))
    coarse = (x % 2 == 0) & (y % 2 == 0)
    shade[coarse] = openness_at(p[coarse], n[coarse], point[coarse], fine[coarse])
    local = unit(np.linalg.solve(frame.transpose(0, 2, 1), fine[..., None])[..., 0])
    return x, y, np.column_stack([local * .5 + .5, sample(source.values), shade]).astype(np.float32)


def compose(projected, size):
    """The normal and colour maps, and at half their size openness packed with the last two source values."""
    texture, filled = np.zeros((size, size, 9), np.float32), np.zeros((size, size), bool)
    for x, y, data in projected:
        texture[y, x], filled[y, x] = data, True
    # Openness is traced on every other texel; the packed map keeps exactly those.
    half = np.s_[::2, ::2]
    packed, chart = np.concatenate([texture[half][..., 8:], texture[half][..., 6:8]], 2), filled[half]
    packed[..., 0] = soften(packed[..., 0], chart, 3)
    spread(texture[..., :6], filled, 12)
    spread(packed, chart, 6)
    return {'normal': texture[..., :3], 'color': texture[..., 3:6], 'surface': packed}


def soften(values, filled, rounds):
    """Average out sampling noise without crossing chart edges."""
    for _ in range(rounds):
        total, count = values * filled, filled.astype(np.float32)
        for step in STEPS:
            near = np.roll(filled, step, (0, 1))
            total += np.roll(values, step, (0, 1)) * near
            count += near
        values = np.where(filled, total / np.maximum(count, 1), values)
    return values


def spread(image, filled, rounds):
    """Grow charts outwards so filtering and mips never read the gaps between them."""
    image[~filled], filled = 0, filled.copy()
    height, width = filled.shape
    for _ in range(rounds):
        edge = np.nonzero(~filled & np.any([np.roll(filled, step, (0, 1)) for step in STEPS], 0))
        near = [((edge[0] - y) % height, (edge[1] - x) % width) for y, x in STEPS]
        count = sum(filled[at].astype(np.float32) for at in near)
        image[edge] = sum(image[at] for at in near) / count[:, None]
        filled[edge] = True
    image[~filled] = image[filled].mean(0)
