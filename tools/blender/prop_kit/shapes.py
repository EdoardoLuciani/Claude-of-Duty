"""Hard-surface shapes in millimetres. A shape is a function of a level of detail `q`, so one
recipe yields the runtime mesh (`q(low, high)` picks low) and its detailed twin for the bake.
Every shape is a stack of rings, which gives it straight, true-scale UV charts for free."""
from dataclasses import dataclass, field
from math import acos, cos, pi, sin, tan, tau

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

from world_props.kit import newell, newells, spline as catmull_rom


class Level:
    def __init__(self, fine):
        self.fine = fine

    def __call__(self, low, high):
        return high if self.fine else low


LOW, HIGH = Level(False), Level(True)


@dataclass
class Mesh:
    """Polygons with per-corner UVs in millimetres; `charts` groups faces into UV islands.
    `coord` keeps the shape's own coordinates so grain follows the part."""
    verts: np.ndarray
    faces: list
    uvs: list
    charts: list
    crease: float = 50
    coord: np.ndarray = field(default=None)

    def __post_init__(self):
        self.verts = np.asarray(self.verts, float)
        if self.coord is None:
            self.coord = self.verts.copy()

    def moved(self, matrix):
        m = np.array(matrix)
        out = Mesh(self.verts @ m[:3, :3].T + m[:3, 3], self.faces, self.uvs, self.charts, self.crease, self.coord)
        return out.flipped() if np.linalg.det(m[:3, :3]) < 0 else out

    def placed(self, at=(0, 0, 0), rot=(0, 0, 0), scale=1):
        return self.moved(frame(at, rot, scale))

    def flipped(self):
        return Mesh(self.verts, [f[::-1] for f in self.faces], [u[::-1] for u in self.uvs],
                    self.charts, self.crease, self.coord)

    def volume(self):
        """Signed: negative when the faces of a closed mesh point inwards."""
        return sum(np.dot(self.verts[f[0]], np.cross(self.verts[a], self.verts[b]))
                   for f in self.faces for a, b in zip(f[1:], f[2:])) / 6

    def outward(self):
        """Orient a closed mesh so that its volume is positive."""
        return self if self.volume() > 0 else self.flipped()


def frame(at=(0, 0, 0), rot=(0, 0, 0), scale=1):
    """Placement matrix; rotations are XYZ Euler degrees."""
    scale = (scale,) * 3 if isinstance(scale, (int, float)) else scale
    return Matrix.LocRotScale(Vector(at), Euler([r * pi / 180 for r in rot]), Vector(scale))


def merge(*meshes):
    """One mesh of several, each keeping its own charts."""
    verts, faces, uvs, charts, coord, base, first = [], [], [], [], [], 0, 0
    for m in meshes:
        verts.append(m.verts)
        coord.append(m.coord)
        faces += [[i + base for i in f] for f in m.faces]
        uvs += m.uvs
        charts += [c + first for c in m.charts]
        base += len(m.verts)
        first += max(m.charts) + 1
    return Mesh(np.concatenate(verts), faces, uvs, charts, meshes[0].crease, np.concatenate(coord))


# ---------------------------------------------------------------------- outlines
def fillet(points, radius, seg, closed=True):
    """Round the corners of a 2D polyline; `radius` may be a list, 0 keeps a corner sharp."""
    pts = [Vector(p) for p in points]
    n, out = len(pts), []
    radii = radius if isinstance(radius, (list, tuple)) else [radius] * n
    for i, p in enumerate(pts):
        r = radii[i]
        if r <= 0 or not closed and i in (0, n - 1):
            out.append(tuple(p))
            continue
        a, b = pts[i - 1] - p, pts[(i + 1) % n] - p
        d1, d2 = a.normalized(), b.normalized()
        half = acos(max(-1, min(1, d1.dot(d2)))) / 2
        if half > pi / 2 - .01 or half < .01:
            out.append(tuple(p))
            continue
        cut = min(r / tan(half), a.length * .499, b.length * .499)
        r = cut * tan(half)
        centre = p + (d1 + d2).normalized() * (r / sin(half))
        s, e = p + d1 * cut - centre, p + d2 * cut - centre
        turn = s.angle_signed(e)
        for k in range(seg + 1):
            t = -turn * k / max(1, seg)
            out.append((centre.x + s.x * cos(t) - s.y * sin(t), centre.y + s.x * sin(t) + s.y * cos(t)))
    return out


def rect(w, h, r=0, seg=1, cx=0, cy=0):
    """Counter-clockwise rounded rectangle."""
    pts = [(cx + x * w / 2, cy + y * h / 2) for x, y in ((1, 1), (-1, 1), (-1, -1), (1, -1))]
    return fillet(pts, r, seg) if r else pts


def circle(r, n):
    return [(r * cos(tau * i / n), r * sin(tau * i / n)) for i in range(n)]


def inset(outline, c):
    """Offset a counter-clockwise outline inwards."""
    out, n = [], len(outline)
    for i in range(n):
        p, a, b = (Vector(outline[k % n]) for k in (i, i - 1, i + 1))
        e0, e1 = p - a, b - p
        if e0.length < 1e-9 or e1.length < 1e-9:
            out.append(tuple(p))
            continue
        e0.normalize(), e1.normalize()
        n0, n1 = Vector((-e0.y, e0.x)), Vector((-e1.y, e1.x))
        m = (n0 + n1).normalized()
        out.append(tuple(p + m * c / max(.35, m.dot(n0))))
    return out


# ------------------------------------------------------------------------- rings
def planar(p, normal):
    ref = np.array((0, 0, 1.)) if abs(normal[2]) < .9 else np.array((0, 1., 0))
    x = np.cross(ref, normal)
    x /= max(1e-12, np.linalg.norm(x))
    return np.stack([p @ x, p @ np.cross(normal, x)], 1)


def stack(rings, caps=(True, True), loop=False, axis=None, crease=50, seams=1, wrap=True):
    """Skin equal rings of 3D points. Bands facing `axis` become planar charts with their cap;
    the rest unroll as `seams` strips. `loop` joins the last ring to the first; without `wrap`
    each ring is an open line."""
    grid = np.array([[tuple(p) for p in ring] for ring in rings], float)
    rows, n = grid.shape[:2]
    cols = n if wrap else n - 1
    around = np.linalg.norm(np.roll(grid, -1, 1) - grid, axis=2)
    u = np.concatenate([[0], np.cumsum(around.mean(0))])
    along = np.linalg.norm(np.roll(grid, -1, 0) - grid, axis=2).mean(1)
    v = np.concatenate([[0], np.cumsum(along)])
    verts, faces, uvs, charts = grid.reshape(-1, 3), [], [], []
    bands = rows if loop else rows - 1
    facing = np.zeros(bands)
    axis = None if axis is None else np.asarray(axis, float)
    quads = []
    for i in range(bands):
        k, row = (i + 1) % rows, []
        for j in range(cols):
            m = (j + 1) % n
            row.append([i * n + j, i * n + m, k * n + m, k * n + j])
        quads.append(row)
        if axis is not None:
            area = newells(verts, row)
            size = np.linalg.norm(area, axis=1).sum()
            lean = (area @ axis).sum() / max(size, 1e-12)
            facing[i] = np.sign(lean) if abs(lean) > .74 else 0
    chart, kind = 0, None
    for i, row in enumerate(quads):
        if facing[i] != kind:
            chart, kind = chart + seams, facing[i]
        for j, f in enumerate(row):
            keep = [c for c in range(4) if np.linalg.norm(verts[f[c]] - verts[f[c - 1]]) > 1e-7]
            if len(keep) < 3:
                continue
            if kind:
                uv = planar(verts[f], axis * kind)
            else:
                uv = np.array([(u[j], v[i]), (u[j + 1], v[i]), (u[j + 1], v[i + 1]), (u[j], v[i + 1])])
            faces.append([f[c] for c in keep])
            uvs.append([tuple(uv[c]) for c in keep])
            charts.append(chart + (0 if kind else j * seams // cols))
    first, last = min(charts), chart
    for end, wanted in enumerate(caps):
        if loop or not wanted or not wrap:
            continue
        ring = list(range((rows - 1) * n, rows * n) if end else range(n))[::1 if end else -1]
        p = verts[ring]
        if np.linalg.norm(newell(p)) < 1e-9:
            continue
        side = facing[-1] if end else facing[0]
        normal = newell(p) / np.linalg.norm(newell(p))
        uv = planar(p, axis * side if side else normal)
        faces.append(ring)
        uvs.append([tuple(q) for q in uv])
        charts.append((last if end else first) if side else last + seams + end)
    out = weld(Mesh(verts, faces, uvs, charts, crease))
    return out.outward() if wrap and (loop or all(caps)) else out


def weld(mesh):
    """Merge coincident vertices, so poles and closed seams shade as one surface."""
    key, first, back = np.unique(np.round(mesh.verts, 5), axis=0, return_index=True, return_inverse=True)
    back = back.ravel()
    faces, uvs, charts = [], [], []
    for f, uv, c in zip(mesh.faces, mesh.uvs, mesh.charts):
        ids = [int(back[i]) for i in f]
        keep = [k for k in range(len(ids)) if ids[k] != ids[k - 1]]
        if len(keep) >= 3:
            faces.append([ids[k] for k in keep])
            uvs.append([uv[k] for k in keep])
            charts.append(c)
    return Mesh(mesh.verts[first], faces, uvs, charts, mesh.crease, mesh.coord[first])


# ------------------------------------------------------------------------ shapes
def lathe(profile, n, crease=50, seams=1, turn=None, caps=None):
    """Revolve (radius, z) points about Z. `turn(angle, r, z)` may modulate the radius. Ends off
    the axis are capped unless `caps` says otherwise."""
    turn = turn or (lambda a, r, z: r)
    return stack([[(turn(a, r, z) * cos(a), turn(a, r, z) * sin(a), z) for a in (tau * j / n for j in range(n))]
                  for r, z in profile], caps or (profile[0][0] > 1e-6, profile[-1][0] > 1e-6), axis=(0, 0, 1),
                 crease=crease, seams=seams)


def knurl(depth, ribs, r0, z0, z1, sharp=1):
    """Lathe `turn` cutting ribs into the wall outside radius `r0`, between two heights."""
    return lambda a, r, z: r - (depth * max(0, cos(a * ribs)) ** sharp if r > r0 and z0 < z < z1 else 0)


def flats(n, apothem, r0):
    """Lathe `turn` milling `n` wrench flats into the wall outside radius `r0`."""
    return lambda a, r, z: min(r, apothem / cos((a + pi / n) % (tau / n) - pi / n)) if r > r0 else r


def loft(sections, seg, seams=1, caps=(True, True), loop=False):
    """Rounded rectangles stacked along Z: (z, width, depth, corner radius[, x, y])."""
    return stack([[(x, y, s[0]) for x, y in rect(s[1], s[2], max(s[3], .01), seg, *s[4:])] for s in sections],
                 caps, loop, axis=(0, 0, 1), seams=seams)


def extrude(outline, depth, r=0, seg=1):
    """Extrude a counter-clockwise (x, y) outline from z = 0 to `depth` with rounded rims."""
    if not r:
        return stack([[(x, y, z) for x, y in outline] for z in (0, depth)], axis=(0, 0, 1))
    steps = [(r * (1 - sin(pi / 2 * k / seg)), r * (1 - cos(pi / 2 * k / seg))) for k in range(seg + 1)]
    layers = [(c, z) for c, z in steps] + [(c, depth - z) for c, z in steps[::-1]]
    return stack([[(x, y, z) for x, y in (inset(outline, c) if c > 1e-9 else outline)] for c, z in layers],
                 axis=(0, 0, 1))


def box(w, d, h, r=0, seg=1, plan=None):
    """Block centred on x, y resting on z = 0; `plan` rounds the vertical edges more than `r`."""
    corner = r if plan is None else plan
    return extrude(rect(w, d, corner, seg) if corner else rect(w, d), h, r, seg)


def bead(w, h, r, wide, high):
    """Raised line around a rounded rectangle, for the bake only."""
    return lambda q: sweep([(x, y, 0) for x, y in rect(w, h, r, 10)], [(x * wide / 2, y * high) for x, y in circle(1, 16)],
                           loop=True, guide=(0, 0, 1))


def frames(points, loop, guide):
    """Tangent, side and up along a path; `guide` fixes the up direction, else minimal twist."""
    n, tangents = len(points), []
    for i in range(n):
        a = points[(i - 1) % n] if loop or i else points[i]
        b = points[(i + 1) % n] if loop or i < n - 1 else points[i]
        tangents.append((b - a).normalized())
    out = []
    ref = Vector(guide) if guide else (Vector((0, 0, 1)) if abs(tangents[0].z) < .9 else Vector((1, 0, 0)))
    side = tangents[0].cross(ref).normalized()
    for t in tangents:
        side = t.cross(Vector(guide)).normalized() if guide else (side - t * side.dot(t)).normalized()
        out.append((t, side, side.cross(t)))
    return out


def sweep(points, section, loop=False, guide=None, crease=50):
    """Sweep a closed 2D section (side, up), or `section(i)`, along 3D points."""
    pts = [Vector(p) for p in points]
    rows = []
    for i, (p, (_, side, up)) in enumerate(zip(pts, frames(pts, loop, guide))):
        shape = section(i) if callable(section) else section
        rows.append([p + side * x + up * y for x, y in shape])
    return stack(rows, loop=loop, crease=crease)


def spline(points, steps):
    """Catmull-Rom resampling of 3D points."""
    return catmull_rom([Vector(p) for p in points], [0] * len(points), steps, False)[0]


def bend(points, r, seg):
    """Round the corners of a 3D polyline, for wire and tube."""
    p, out = [Vector(q) for q in points], []
    for i, q in enumerate(p):
        if i in (0, len(p) - 1):
            out.append(q)
            continue
        a, b = p[i - 1] - q, p[i + 1] - q
        half = a.angle(b) / 2
        if half > pi / 2 - .02:
            out.append(q)
            continue
        cut = min(r / tan(half), a.length * .49, b.length * .49)
        rr = cut * tan(half)
        d1, d2 = a.normalized(), b.normalized()
        centre = q + (d1 + d2).normalized() * (rr / sin(half))
        s, e = d1 * cut + q - centre, d2 * cut + q - centre
        whole = s.angle(e)
        for k in range(seg + 1):
            t = k / seg
            out.append(centre + (s * sin((1 - t) * whole) + e * sin(t * whole)) / sin(whole))
    return out


def sheet(fn, nu, nv, thickness=0, crease=60):
    """Parametric surface fn(u, v) -> point, closed into a slab when it has a thickness."""
    grid = np.array([[tuple(fn(i / nu, j / nv)) for i in range(nu + 1)] for j in range(nv + 1)], float)
    if not thickness:
        return stack(grid, wrap=False, caps=(False, False), crease=crease)
    du, dv = np.gradient(grid, axis=1), np.gradient(grid, axis=0)
    n = np.cross(du, dv)
    n /= np.maximum(np.linalg.norm(n, axis=2, keepdims=True), 1e-9)
    back = grid - n * thickness
    return stack([np.concatenate([a, b[::-1]]) for a, b in zip(grid, back)], crease=crease)


def carve(mesh, *cutters):
    """Boolean difference; the result is charted by the axis its faces look along."""
    objects = []
    for m in (mesh, merge(*cutters) if len(cutters) > 1 else cutters[0]):
        data = bpy.data.meshes.new('carve')
        data.from_pydata([tuple(v) for v in m.verts], [], m.faces)
        objects.append(bpy.data.objects.new('carve', data))
        bpy.context.scene.collection.objects.link(objects[-1])
    cut = objects[0].modifiers.new('cut', 'BOOLEAN')
    cut.operation, cut.solver, cut.object, cut.use_self = 'DIFFERENCE', 'EXACT', objects[1], True
    bpy.context.view_layer.update()
    result = objects[0].evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    bm = bmesh.new()
    bm.from_mesh(result)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-4)
    bm.verts.index_update()
    verts, faces = [tuple(v.co) for v in bm.verts], [[v.index for v in f.verts] for f in bm.faces]
    bm.free()
    objects[0].evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh_clear()
    for obj in objects:
        bpy.data.meshes.remove(obj.data)
    return charted(verts, faces, mesh.crease)


def charted(verts, faces, crease=50):
    """Planar charts for an arbitrary mesh: connected faces that share a dominant axis."""
    verts = np.asarray(verts, float)
    normals = newells(verts, faces)
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
    lead = np.argmax(np.abs(normals) * (1, 1, 1.03), 1)
    label = lead * 2 + (normals[np.arange(len(faces)), lead] > 0)
    root = list(range(len(faces)))

    def find(i):
        while root[i] != i:
            root[i] = root[root[i]]
            i = root[i]
        return i
    edges = {}
    for i, f in enumerate(faces):
        for a, b in zip(f, f[1:] + f[:1]):
            other = edges.setdefault((min(a, b), max(a, b)), i)
            if other != i and label[other] == label[i] and np.dot(normals[i], normals[other]) > cos(crease * pi / 180):
                root[find(i)] = find(other)
    ids, uvs, charts = {}, [], []
    for i, f in enumerate(faces):
        axis = np.zeros(3)
        axis[lead[i]] = 1 if label[i] % 2 else -1
        uvs.append([tuple(q) for q in planar(verts[f], axis)])
        charts.append(ids.setdefault(find(i), len(ids)))
    return Mesh(verts, [list(f) for f in faces], uvs, charts, crease)

