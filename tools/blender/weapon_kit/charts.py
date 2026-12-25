"""UV charts in millimetres for finished part meshes: curved walls unroll along their axis,
everything else projects flat, and chamfers join the face they border."""
from math import cos, pi, radians, tau

import numpy as np

from prop_kit.shapes import Mesh, planar
from world_props.kit import newell

SMOOTH = cos(radians(40))    # neighbours closer than this belong to one curved wall
FLAT = cos(radians(56))      # a flat chart may lean this far from its first face
CURVED = cos(radians(75))    # a wall turning further than this unrolls


def neighbours(faces):
    """Pairs of faces that share an edge."""
    edges, pairs = {}, [[] for _ in faces]
    for i, f in enumerate(faces):
        for a, b in zip(f, f[1:] + f[:1]):
            other = edges.setdefault((min(a, b), max(a, b)), i)
            if other != i:
                pairs[i].append(other)
                pairs[other].append(i)
    return pairs


def unroll(verts, faces, normals, area, members):
    """UVs of a cylindrical or conical wall, by arc length around its axis; None if it is neither."""
    n, w = normals[members], area[members]
    centred = (n - np.average(n, axis=0, weights=w)) * np.sqrt(w / w.sum())[:, None]
    _, spread, axes = np.linalg.svd(centred, full_matrices=False)
    if len(spread) < 3 or spread[2] > .07 or spread[1] < .2:
        return None
    axis = axes[2] / np.linalg.norm(axes[2])
    slope = float(np.average(n @ axis, weights=w))
    if abs(slope) > .85:
        return None
    # The side nearest straight down hides the seam.
    down = np.array((0, 0, -1.)) - axis * -axis[2]
    x = down / np.linalg.norm(down) if np.linalg.norm(down) > .2 else np.cross(axis, (0, 1., 0))
    x /= np.linalg.norm(x)
    y = np.cross(axis, x)
    ids = sorted({v for i in members for v in faces[i]})
    p = np.stack([verts[ids] @ x, verts[ids] @ y], 1)
    middle = (p.min(0) + p.max(0)) / 2
    p -= middle
    turn, reach = np.arctan2(p[:, 1], p[:, 0]) % tau, np.linalg.norm(p, axis=1)
    if reach.min() < 1e-4:
        return None
    # Arc length by angle, so rounded boxes keep true scale along their flats.
    grid = np.linspace(0, tau, 181)
    # A cone's rings share angles, so take their mean radius instead of zigzagging between them.
    angles, where = np.unique(turn.round(3), return_inverse=True)
    radius = np.interp(grid, angles, np.bincount(where, reach) / np.bincount(where), period=tau)
    ring = np.stack([radius * np.cos(grid), radius * np.sin(grid)], 1)
    length = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(ring, axis=0), axis=1))])
    at = dict(zip(ids, turn))
    out = []
    for i in members:
        angles = np.array([at[v] for v in faces[i]])
        if np.ptp(angles) > pi:
            angles = np.where(angles < pi, angles + tau, angles)
        laps, rest = np.divmod(angles, tau)
        out.append(np.stack([np.interp(rest, grid, length) + laps * length[-1],
                             verts[faces[i]] @ axis / (1 - slope * slope) ** .5], 1))
    # Walls that fold back around the axis, such as a row of slots, would lie over each other.
    covered = sum(abs(q[:, 0] @ np.roll(q[:, 1], -1) - q[:, 1] @ np.roll(q[:, 0], -1)) / 2 for q in out)
    return out if covered < 1.5 * w.sum() else None


def unwrap(verts, faces, crease=50):
    """A charted Mesh. Vertices are millimetres and faces are closed polygons."""
    verts, faces = np.asarray(verts, float), [list(f) for f in faces]
    area_vector = np.array([newell(verts[f]) for f in faces])
    area = np.maximum(np.linalg.norm(area_vector, axis=1), 1e-12)
    normals = area_vector / area[:, None]
    beside = neighbours(faces)
    uvs, charts, count = [None] * len(faces), [-1] * len(faces), 0

    def grow(seed, accept):
        found, stack = {seed}, [seed]
        while stack:
            i = stack.pop()
            for j in beside[i]:
                if j not in found and charts[j] < 0 and accept(i, j):
                    found.add(j)
                    stack.append(j)
        return sorted(found)

    order = np.argsort(-area, kind='stable')
    seen = set()
    for seed in order:
        if seed in seen:
            continue
        members = grow(seed, lambda i, j: normals[i] @ normals[j] > SMOOTH)
        seen.update(members)
        if len(members) < 5 or (normals[members] @ normals[seed]).min() > CURVED:
            continue
        flat = unroll(verts, faces, normals, area, members)
        if flat is None:
            continue
        for i, uv in zip(members, flat):
            uvs[i], charts[i] = [tuple(q) for q in uv], count
        count += 1
    for seed in order:
        if charts[seed] >= 0:
            continue
        for i in grow(seed, lambda _, j: normals[j] @ normals[seed] > FLAT):
            uvs[i], charts[i] = [tuple(q) for q in planar(verts[faces[i]], normals[seed])], count
        count += 1
    return Mesh(verts, faces, uvs, charts, crease)
