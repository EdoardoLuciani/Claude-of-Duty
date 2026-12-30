"""Modelling kit: every part yields a closed low-poly mesh with metre-true UV charts and a
detailed high-poly twin for the bake. Blender axes: X right, -Y front, Z up, metres."""
from contextlib import contextmanager
from dataclasses import dataclass, field
from math import ceil, cos, pi, sin, tau

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector, bvhtree, geometry, noise

from marking_font import apply as marking_font

# Blender seeds noise_vector per process, but meshes and atlas come from separate runs.
noise.seed_set(1)

# Cap height of each marking face at size 1.
CAP_HEIGHT = {'stamp': .546, 'sans': .539, 'oblique': .535, 'square': .386}


@dataclass
class Mesh:
    """Polygon soup with per-corner UVs in metres; `charts` groups faces into UV islands;
    a tuple (chart,) reuses that chart without baking it again."""
    verts: np.ndarray
    faces: list
    uvs: list
    charts: list
    crease: float = 40

    def moved(self, matrix):
        m = np.array(matrix)
        verts = self.verts @ m[:3, :3].T + m[:3, 3]
        if np.linalg.det(m[:3, :3]) < 0:
            return Mesh(verts, [f[::-1] for f in self.faces], [u[::-1] for u in self.uvs],
                        self.charts, self.crease)
        return Mesh(verts, self.faces, self.uvs, self.charts, self.crease)


@dataclass
class Part:
    mesh: Mesh
    share: tuple       # parts with the same share key reuse one set of charts
    density: float


@dataclass
class Prop:
    name: str
    density: float = 1
    cage: float = .012
    raw: bool = False      # keep metre UVs for a tiling or transparent material
    masks: object = None   # raw props: (position, normal) -> wear, grime, occlusion
    parts: list = field(default_factory=list)
    high: list = field(default_factory=list)
    stack: list = field(default_factory=lambda: [Matrix()])

    # ------------------------------------------------------------ placement
    @contextmanager
    def at(self, loc=(0, 0, 0), rot=(0, 0, 0), scale=1):
        """Nest a local frame. Rotations are XYZ Euler radians."""
        self.stack.append(self.stack[-1] @ frame(loc, rot, scale))
        yield
        self.stack.pop()

    def add(self, low, high, mat, loc=(0, 0, 0), rot=(0, 0, 0), share=None, density=1,
            decal=False):
        """Register a low mesh and its high twin; without a material the twin is dropped.
        `share` parts bake only once."""
        matrix = self.stack[-1] @ frame(loc, rot)
        if low is not None:
            # A tuple share key spans props; a plain one stays inside this prop.
            key = share if isinstance(share, tuple) else (
                self.name, len(self.parts) if share is None else share)
            self.parts.append(Part(low.moved(matrix), key, density))
        if high is not None and mat is not None:
            verts, faces, coords, smooth = high
            if matrix.determinant() < 0:
                faces = [f[::-1] for f in faces]
            self.high.append((np.asarray(verts, float) @ np.array(matrix)[:3, :3].T
                              + np.array(matrix)[:3, 3], faces, coords, mat, smooth,
                              len(self.high) * .37 + .11, decal))

    # ----------------------------------------------------------- primitives
    def box(self, size, loc=(0, 0, 0), mat=None, rot=(0, 0, 0), chamfer=0, share=None,
            warp=0, taper=1):
        """Box with an optional low-poly chamfer. Grain follows the longest side."""
        w, d, h = size
        low = chamfer_box(w, d, h, chamfer, taper) if chamfer else plain_box(w, d, h, taper)
        verts, faces = grid_box(w, d, h, taper)
        if warp:
            offset = Vector((len(self.high) * 3.1, 7, 2))
            bend = lambda p: p + np.array(noise.noise_vector(Vector(p) * 1.3 + offset)) * warp
            verts = np.array([bend(p) for p in verts])
            low.verts = np.array([bend(p) for p in low.verts])
        axis = int(np.argmax(size))
        coords = verts[:, [axis, (axis + 1) % 3, (axis + 2) % 3]]
        self.add(low, (verts, faces, coords, False), mat, loc, rot, share)

    def lathe(self, profile, loc=(0, 0, 0), mat=None, rot=(0, 0, 0), sides=16, hi=64, share=None,
              density=1, hi_profile=None, crease=40, wobble=None, relief=None, repeat=1,
              closed=False):
        """Revolve (radius, z) points, bottom to top along the outside, about Z. `closed`
        joins the last point to the first (rings); otherwise open ends are capped.
        `repeat` splits the wall UV into identical angular charts. `wobble(p, a)` bends both
        meshes and `relief(p, a)` only the high one."""
        def shape(pts, n, extra=None):
            def f(i, j):
                r, z = pts[i]
                a = tau * j / n
                p = Vector((r * cos(a), r * sin(a), z))
                p = extra(p, a) if extra else p
                return wobble(p, a) if wobble else p
            return f
        low = revolve(profile, sides, shape(profile, sides), closed, repeat, crease)
        pts = hi_profile or profile
        hv, hf, hc = surface_high(shape(pts, hi, relief), pts, hi, closed)
        self.add(low, (hv, hf, hc, True), mat, loc, rot, share, density)

    def cyl(self, r, h, loc=(0, 0, 0), mat=None, rot=(0, 0, 0), sides=12, bevel=0, **kw):
        """Capped cylinder centred on `loc` along Z; `bevel` rounds both rims."""
        lo = [(r, -h / 2), (r, h / 2)]
        hi = lo if not bevel else [(r - bevel, -h / 2), (r, -h / 2 + bevel), (r, h / 2 - bevel),
                                   (r - bevel, h / 2)]
        kw.setdefault('hi', max(32, sides * 2))
        self.lathe(hi if bevel and kw.pop('round', False) else lo, loc, mat, rot, sides,
                   hi_profile=hi, **kw)

    def tube(self, points, r, mat=None, sides=6, steps=None, share=None, loop=False):
        """Round bar through `points`; `r` may be a list. `steps` resamples as a spline."""
        pts = [Vector(p) for p in points]
        radii = list(r) if isinstance(r, (list, tuple)) else [r] * len(pts)
        lo_pts, lo_r = (spline(pts, radii, steps, loop) if steps else (pts, radii))
        hi_pts, hi_r = (spline(pts, radii, steps * 3, loop) if steps else (pts, radii))
        low = sweep(lo_pts, lo_r, sides, loop)
        hv, hf, hc = sweep_high(hi_pts, hi_r, 16, loop)
        self.add(low, (hv, hf, hc, True), mat, share=share)

    def surf(self, fn, nu, nv, mat=None, hi=4, close_u=False, caps=(False, False), size=None,
             share=None, density=1, crease=60, detail=None, split=1):
        """Parametric sheet fn(u, v) in [0, 1]^2, `u` optionally wrapping. `detail(p, u, v)`
        displaces only the high mesh. `split` cuts the wrapped wall into charts."""
        fine = (lambda u, v: detail(fn(u, v), u, v)) if detail else fn
        low = sheet(fn, nu, nv, close_u, caps, crease, split)
        hv, hf, hc = sheet_high(fine, nu * hi, nv * hi, close_u, caps, size)
        self.add(low, (hv, hf, hc, True), mat, share=share, density=density)

    def prism(self, outline, depth, mat=None, loc=(0, 0, 0), crease=30, chamfer=0):
        """Extrude a counter-clockwise (x, z) outline along Y, centred."""
        low = extrude(outline, depth, crease, chamfer)
        self.add(low, (low.verts, low.faces, low.verts.copy(), False), mat, loc)

    def solid(self, verts, faces, mat=None, loc=(0, 0, 0), share=None, crease=35, detail=0,
              rough=0, freq=6, groups=None, rot=(0, 0, 0)):
        """Arbitrary closed mesh, box-projected; the high twin is subdivided and roughened.
        `groups` numbers faces whose projections would otherwise overlap."""
        low = Mesh(np.array(verts, float), [list(f) for f in faces], [], [], crease)
        box_project(low)
        if groups:
            low.charts = [c + 10 * g for c, g in zip(low.charts, groups)]
        hv, hf = (subdivided(low, detail, rough, freq) if detail else (low.verts, low.faces))
        self.add(low, (hv, hf, np.asarray(hv).copy(), bool(detail)), mat, loc, rot, share=share)

    # ---------------------------------------------------------- high-only detail
    def stud(self, loc, r=.006, h=.004, mat=None, normal=(0, 0, 1), sides=16, dome=True):
        """Nail, rivet or bolt head that exists only in the normal map."""
        ring = [(r, 0), (r, h * .5), (r * .7, h), (0, h)] if dome else [(r, 0), (r, h), (0, h)]
        quat = Vector((0, 0, 1)).rotation_difference(Vector(normal))
        self.add(None, (*spin(ring, sides), dome), mat, loc, quat.to_euler())

    def carve(self, size, loc=(0, 0, 0), mat=None, rot=(0, 0, 0)):
        """High-only box: a board, slot or strip that the bake flattens into a map."""
        verts, faces = grid_box(*size)
        axis = int(np.argmax(size))
        self.add(None, (verts, faces, verts[:, [axis, (axis + 1) % 3, (axis + 2) % 3]], False),
                 mat, loc, rot)

    def hull(self, size, loc=(0, 0, 0)):
        """Low-only box that receives whatever `carve` puts behind its faces."""
        self.box(size, loc)

    def bead(self, points, r, mat=None):
        """High-only round bead: weld, stitch line or piping."""
        pts = [Vector(p) for p in points]
        hv, hf, hc = sweep_high(pts, [r] * len(pts), 8, False)
        self.add(None, (hv, hf, hc, True), mat)

    def text(self, body, height, loc, mat, rot=(0, 0, 0), face='stamp'):
        """High-only lettering facing -Y before `rot`, projected onto the surface behind it.
        `height` is the cap height and `face` a marking_font.py name."""
        curve = bpy.data.curves.new('text', 'FONT')
        curve.body, curve.size, curve.resolution_u = body, height / CAP_HEIGHT[face], 3
        marking_font(curve, face)
        curve.align_x, curve.align_y = 'CENTER', 'CENTER'
        obj = bpy.data.objects.new('text', curve)
        bpy.context.collection.objects.link(obj)
        bpy.context.view_layer.update()
        flat = bpy.data.meshes.new_from_object(
            obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        bpy.data.objects.remove(obj)
        bm = bmesh.new()
        bm.from_mesh(flat)
        for _ in range(4):
            long = [e for e in bm.edges if e.calc_length() > .012]
            bmesh.ops.subdivide_edges(bm, edges=long, cuts=1)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.verts.index_update()
        turn = self.stack[-1] @ frame(loc, rot) @ frame(rot=(pi / 2, 0, 0))
        verts = self._drape([turn @ v.co for v in bm.verts], turn.to_3x3() @ Vector((0, 0, -1)))
        faces = [[v.index for v in f.verts] for f in bm.faces]
        bm.free()
        self._decal(verts, faces, mat, turn.to_3x3() @ Vector((0, 0, -1)))

    def line(self, points, width, mat, inward=(0, 1, 0)):
        """High-only painted seam along `points`, projected along `inward`."""
        turn = self.stack[-1]
        inward = (turn.to_3x3() @ Vector(inward)).normalized()
        path = [turn @ Vector(p) for p in points]
        dense = [a.lerp(b, k / n) for a, b in zip(path, path[1:])
                 for n in [max(1, ceil((b - a).length / .012))] for k in range(n)] + [path[-1]]
        verts = []
        for i, q in enumerate(dense):
            run = dense[min(i + 1, len(dense) - 1)] - dense[max(i - 1, 0)]
            side = run.cross(inward).normalized() * width / 2
            verts += [q - side, q + side]
        faces = [[2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2] for i in range(len(dense) - 1)]
        self._decal(self._drape(verts, inward), faces, mat, inward)

    def _drape(self, points, inward):
        """Move points along `inward` onto the nearest modelled surface; None where they miss."""
        inward = inward.normalized()
        trees = [bvhtree.BVHTree.FromPolygons([tuple(v) for v in high[0]], high[1])
                 for *high, decal in self.high if not decal]
        out = []
        for q in points:
            start = q - inward * .08
            reach = min((hit[3] for tree in trees
                         if (hit := tree.ray_cast(start, inward, .25))[0]), default=None)
            out.append(reach and start + inward * (reach - .0012))
        return out

    def _decal(self, verts, faces, mat, inward):
        faces = [f for f in faces if all(verts[i] for i in f)]
        verts = np.array([v or (0, 0, 0) for v in verts])
        faces = [f[::-1] if np.dot(newell(verts[f]), inward) > 0 else f for f in faces]
        self.stack.append(Matrix())
        self.add(None, (verts, faces, verts.copy(), False), mat, decal=True)
        self.stack.pop()

    def blade(self, root, tip, side, width, mat, share, widest=.35, droop=0, lift=0):
        """Opaque leaf: a kinked two- or four-triangle blade from root to tip. Every blade
        with the same `share` samples one baked leaf."""
        root, tip, side = Vector(root), Vector(tip), Vector(side).normalized()
        length = (tip - root).length
        mid = root.lerp(tip, widest) + Vector((0, 0, droop * length))
        up = side.cross(tip - root).normalized() * lift * width
        a, b = mid - side * width / 2 + up, mid + side * width / 2 + up
        if lift:
            verts, faces = [root, a, mid, b, tip], [[0, 2, 1], [0, 3, 2], [1, 2, 4], [2, 3, 4]]
            flat = [(0, 0), (widest, -1), (widest, 0), (widest, 1), (1, 0)]
        else:
            verts, faces = [root, a, b, tip], [[0, 2, 1], [1, 2, 3]]
            flat = [(0, 0), (widest, -1), (widest, 1), (1, 0)]
        uv = [(x * length, y * width / 2) for x, y in flat]
        mesh = Mesh(np.array([tuple(v) for v in verts]), faces, [[uv[i] for i in f] for f in faces],
                    [0] * len(faces), 180)
        first = not any(p.share == (self.name, share) for p in self.parts)
        # Only the baked blade needs a high twin; the crown must not occlude it.
        self.add(mesh, (mesh.verts, faces, [(x, y, 0) for x, y in flat], True) if first else None,
                 mat, share=share)


def frame(loc=(0, 0, 0), rot=(0, 0, 0), scale=1):
    scale = (scale,) * 3 if isinstance(scale, (int, float)) else scale
    return Matrix.LocRotScale(Vector(loc), Euler(rot), Vector(scale))


# ------------------------------------------------------------------ low meshes
def plain_box(w, d, h, taper=1):
    x, y, z = w / 2, d / 2, h / 2
    t = taper
    v = np.array([(-x, -y, -z), (x, -y, -z), (x, y, -z), (-x, y, -z),
                  (-x * t, -y * t, z), (x * t, -y * t, z), (x * t, y * t, z), (-x * t, y * t, z)])
    return box_charts(Mesh(v, [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
                               [4, 5, 6, 7], [3, 2, 1, 0]], [], [], 30), (w, d, h))


def chamfer_box(w, d, h, c, taper=1):
    """24-vertex chamfered box: six faces, twelve edges, eight corners."""
    c = min(c, w / 2.2, d / 2.2, h / 2.2)
    half = np.array((w, d, h)) / 2
    verts, index = [], {}
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (-1, 1):
                sign = np.array((sx, sy, sz))
                for axis in range(3):
                    p = half - c
                    p[axis] = half[axis]
                    p = p * sign
                    if sz > 0:
                        p[:2] *= taper
                    index[sx, sy, sz, axis] = len(verts)
                    verts.append(p)
    faces = []
    for axis in range(3):
        u, v = (axis + 1) % 3, (axis + 2) % 3
        for s in (-1, 1):
            ring = []
            for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                sign = [0, 0, 0]
                sign[axis], sign[u], sign[v] = s, a, b
                ring.append(index[(*sign, axis)])
            faces.append(ring if s > 0 else ring[::-1])
        for a in (-1, 1):
            for b in (-1, 1):
                lo, hi = [0, 0, 0], [0, 0, 0]
                lo[axis], hi[axis] = -1, 1
                lo[u] = hi[u] = a
                lo[v] = hi[v] = b
                ring = [index[(*lo, u)], index[(*hi, u)], index[(*hi, v)], index[(*lo, v)]]
                faces.append(ring if a * b < 0 else ring[::-1])
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (-1, 1):
                ring = [index[sx, sy, sz, a] for a in range(3)]
                faces.append(ring if sx * sy * sz > 0 else ring[::-1])
    return box_charts(Mesh(np.array(verts), faces, [], [], 80), (w, d, h))


def newell(p):
    """Area vector of a polygon, or of each polygon in a stack."""
    return np.cross(p, np.roll(p, -1, -2)).sum(-2) / 2


def newells(verts, faces):
    """`newell` of every face, batched by corner count."""
    count, out = np.array([len(f) for f in faces]), np.empty((len(faces), 3))
    for n in np.unique(count):
        rows = np.flatnonzero(count == n)
        out[rows] = newell(verts[np.array([faces[i] for i in rows])])
    return out


def path_lengths(points, closed=False):
    """Distance along a path at every point, ending back at the start if `closed`."""
    p = np.array([tuple(q) for q in points])
    steps = np.linalg.norm(np.diff(p, axis=0, append=p[:1]), axis=1)
    return np.concatenate([[0], np.cumsum(steps if closed else steps[:-1])])


def box_charts(mesh, size):
    """One strip of two sides along the longest axis plus one end. The hidden twin of each
    face (back, underside, far end) reuses its chart, tagged as an alias tuple."""
    axis = int(np.argmax(size))
    u, v = (axis + 1) % 3, (axis + 2) % 3
    # Strip order keeps the front (-Y) and top (+Z) as the baked sides.
    order = ([(u, -1), (v, 1), (u, 1), (v, -1)] if axis == 0
             else [(v, -1), (u, 1), (v, 1), (u, -1)])
    mesh.uvs, mesh.charts = [], []
    for f in mesh.faces:
        p = mesh.verts[f]
        n = newell(p)
        n = n / max(1e-12, np.linalg.norm(n))
        k = int(np.argmax(np.abs(n)))
        # Chamfers join a long side so each strip stays continuous.
        if abs(n[k]) < .95 and abs(n[axis]) < .75:
            k = next(int(o) for o in np.argsort(-np.abs(n)) if o != axis)
        s = 1 if n[k] > 0 else -1
        if k == axis:
            mesh.uvs.append([(q[u] * s, q[v]) for q in p])
            mesh.charts.append(1 if s > 0 else (1,))
            continue
        slot = order.index((k, s))
        other = u if k == v else v
        # The far side repeats the near one turned about Z, so lettering stays upright.
        turned = slot == 2 and axis != 2
        run = p[:, other] * (1 if slot < 2 or turned else -1) + size[other] / 2
        if slot % 2:
            run = run + size[u if order[0][0] == v else v]
        mesh.uvs.append(list(zip(p[:, axis] * (-1 if turned else 1), run)))
        mesh.charts.append(0 if slot < 2 else (0,))
    return mesh


def revolve(pts, n, shape, closed, repeat, crease):
    rows = len(pts)
    poles = [not closed and pts[i][0] < 1e-6 for i in range(rows)]
    index, verts = [], []
    for i in range(rows):
        if poles[i]:
            index.append([len(verts)] * n)
            verts.append(shape(i, 0))
        else:
            index.append([len(verts) + j for j in range(n)])
            verts += [shape(i, j) for j in range(n)]
    run = path_lengths(pts, closed)
    reach = max(p[0] for p in pts)
    faces, uvs, charts = [], [], []
    per = n // repeat
    # A flat annulus unrolls badly, so near-horizontal bands become planar discs.
    chart, kind = 0, None
    for i in range(rows if closed else rows - 1):
        k = (i + 1) % rows
        dr, dz = pts[k][0] - pts[i][0], pts[k][1] - pts[i][1]
        flat = abs(dz) < abs(dr) * .35 and not closed
        style = ('disc', np.sign(dr)) if flat else 'wall'
        if style != kind:
            chart, kind = chart + 1, style
        v0, v1 = run[i], run[i + 1]
        for j in range(n):
            q = [index[i][j], index[i][(j + 1) % n], index[k][(j + 1) % n], index[k][j]]
            if flat:
                side = -1 if style[1] > 0 else 1
                uv = [(verts[m][0] * side, verts[m][1]) for m in q]
            else:
                c = j % per
                w = tau * reach / n
                uv = [(c * w, v0), ((c + 1) * w, v0), ((c + 1) * w, v1), (c * w, v1)]
            keep = [m for m in range(4) if m == 0 or q[m] != q[m - 1]]
            if len(keep) > 2 and q[keep[0]] == q[keep[-1]]:
                keep = keep[:-1]
            if len(keep) < 3:
                continue
            faces.append([q[m] for m in keep])
            uvs.append([uv[m] for m in keep])
            charts.append(chart)
    if not closed:
        for i, up in ((0, False), (rows - 1, True)):
            if poles[i]:
                continue
            ring = index[i] if up else index[i][::-1]
            faces.append(ring)
            uvs.append([(verts[m][0] * (1 if up else -1), verts[m][1]) for m in ring])
            charts.append(-1 - up)
    return Mesh(np.array(verts), faces, uvs, charts, crease)


def spline(pts, radii, steps, loop):
    n = len(pts)
    count = steps if loop else steps + 1
    out, rad = [], []
    for s in range(count):
        t = s / steps * (n if loop else n - 1)
        i = min(int(t), n - 1 if loop else n - 2)
        f = t - i
        at = (lambda k: pts[k % n]) if loop else (lambda k: pts[max(0, min(n - 1, k))])
        p0, p1, p2, p3 = at(i - 1), at(i), at(i + 1), at(i + 2)
        out.append(.5 * ((2 * p1) + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f
                         + (3 * p1 - p0 - 3 * p2 + p3) * f ** 3))
        rad.append(radii[i % n] * (1 - f) + radii[(i + 1) % n] * f)
    return out, rad


def rings(pts, radii, n, loop):
    """Rotation-minimising frames along a path."""
    count = len(pts)
    tangent = []
    for i in range(count):
        a = pts[(i - 1) % count] if loop or i else pts[i]
        b = pts[(i + 1) % count] if loop or i < count - 1 else pts[i]
        tangent.append((b - a).normalized())
    ref = Vector((0, 0, 1)) if abs(tangent[0].z) < .9 else Vector((1, 0, 0))
    side = tangent[0].cross(ref).normalized()
    out = []
    for i in range(count):
        side = (side - tangent[i] * side.dot(tangent[i])).normalized()
        up = tangent[i].cross(side)
        # Widen mitred bends so the bar keeps its thickness.
        prev = (pts[i] - pts[i - 1]).normalized() if i or loop else tangent[i]
        widen = 1 / max(.6, prev.dot(tangent[i]))
        out.append([pts[i] + (side * cos(tau * j / n) + up * sin(tau * j / n)) * radii[i] * widen
                    for j in range(n)])
    return out


def sweep(pts, radii, n, loop):
    ring = rings(pts, radii, n, loop)
    count = len(pts)
    verts = [p for r in ring for p in r]
    run = path_lengths(pts, loop)
    width = tau * max(radii) / n
    faces, uvs, charts = [], [], []
    for i in range(count if loop else count - 1):
        k = (i + 1) % count
        for j in range(n):
            m = (j + 1) % n
            faces.append([i * n + j, i * n + m, k * n + m, k * n + j])
            uvs.append([(run[i], j * width), (run[i], (j + 1) * width),
                        (run[i + 1], (j + 1) * width), (run[i + 1], j * width)])
            charts.append(0)
    if not loop:
        for i, flip in ((0, True), (count - 1, False)):
            f = [i * n + j for j in range(n)]
            uv = [(radii[i] * cos(tau * j / n), radii[i] * sin(tau * j / n)) for j in range(n)]
            faces.append(f[::-1] if flip else f)
            uvs.append(uv[::-1] if flip else uv)
            charts.append(1 + (not flip))
    return Mesh(np.array(verts), faces, uvs, charts, 50)


def sheet(fn, nu, nv, close_u, caps, crease, split):
    cols = nu if close_u else nu + 1
    grid = [[Vector(fn(i / nu, j / nv)) for i in range(cols)] for j in range(nv + 1)]
    verts = [p for row in grid for p in row]
    at = lambda i, j: verts[j * cols + i % cols]
    # Chart axes use mean lengths, so tapering surfaces stretch instead of shearing.
    du = np.mean([[(at(i + 1, j) - at(i, j)).length for j in range(nv + 1)] for i in range(nu)], 1)
    dv = np.mean([[(at(i, j + 1) - at(i, j)).length for i in range(cols)] for j in range(nv)], 1)
    u, v = np.concatenate([[0], np.cumsum(du)]), np.concatenate([[0], np.cumsum(dv)])
    faces, uvs, charts = [], [], []
    for j in range(nv):
        for i in range(nu):
            k = (i + 1) % cols
            faces.append([j * cols + i, j * cols + k, (j + 1) * cols + k, (j + 1) * cols + i])
            uvs.append([(u[i], v[j]), (u[i + 1], v[j]), (u[i + 1], v[j + 1]), (u[i], v[j + 1])])
            charts.append(i * split // nu)
    for end, wanted in enumerate(caps):
        if wanted:
            row = [(nv * cols if end else 0) + i for i in range(cols)]
            row = row if end else row[::-1]
            p = np.array([verts[i] for i in row])
            faces.append(row)
            uvs.append(planar(p))
            charts.append(split + end)
    # A pinched row would leave zero-area faces.
    return cleaned(Mesh(np.array(verts), faces, uvs, charts, crease))


def cleaned(mesh):
    """Weld coincident vertices and drop the faces they collapse."""
    key, remap, verts = {}, [], []
    for p in mesh.verts:
        k = tuple(np.round(p, 6))
        if k not in key:
            key[k] = len(verts)
            verts.append(p)
        remap.append(key[k])
    faces, uvs, charts = [], [], []
    for f, uv, c in zip(mesh.faces, mesh.uvs, mesh.charts):
        ids = [remap[i] for i in f]
        keep = [m for m in range(len(ids)) if ids[m] != ids[m - 1]]
        if len(keep) >= 3:
            faces.append([ids[m] for m in keep])
            uvs.append([uv[m] for m in keep])
            charts.append(c)
    return Mesh(np.array(verts), faces, uvs, charts, mesh.crease)


def planar(p):
    n = newell(p)
    n = n / max(1e-12, np.linalg.norm(n))
    ref = np.array((0, 0, 1.)) if abs(n[2]) < .9 else np.array((0, 1., 0))
    x = np.cross(ref, n)
    x /= np.linalg.norm(x)
    y = np.cross(n, x)
    return [(q @ x, q @ y) for q in p]


def extrude(outline, depth, crease, chamfer):
    n, y = len(outline), depth / 2
    if chamfer:
        inner = inset(outline, chamfer)
        layers = [(inner, -y), (outline, -y + chamfer), (outline, y - chamfer), (inner, y)]
    else:
        layers = [(outline, -y), (outline, y)]
    verts = np.array([(px, ly, pz) for ring, ly in layers for px, pz in ring])
    run = path_lengths(outline, True)
    faces = [list(range(n)), [len(verts) - n + i for i in range(n)][::-1]]
    uvs = [[(px, pz) for px, pz in layers[0][0]], [(-px, pz) for px, pz in layers[0][0]][::-1]]
    charts = [0, (0,)]
    for k in range(len(layers) - 1):
        for i in range(n):
            j = (i + 1) % n
            faces.append([k * n + j, k * n + i, (k + 1) * n + i, (k + 1) * n + j])
            uvs.append([(layers[k][1], run[i + 1]), (layers[k][1], run[i]),
                        (layers[k + 1][1], run[i]), (layers[k + 1][1], run[i + 1])])
            charts.append(2)
    return Mesh(verts, faces, uvs, charts, crease)


def inset(outline, c):
    out, n = [], len(outline)
    for i in range(n):
        p, a, b = (Vector(outline[k % n]) for k in (i, i - 1, i + 1))
        e0, e1 = (p - a).normalized(), (b - p).normalized()
        n0, n1 = Vector((-e0.y, e0.x)), Vector((-e1.y, e1.x))
        m = (n0 + n1).normalized()
        out.append(tuple(p + m * c / max(.35, m.dot(n0))))
    return out


def box_project(mesh):
    """Chart faces by dominant normal axis; used for rocks and other lumps."""
    mesh.uvs, mesh.charts = [], []
    for f in mesh.faces:
        p = mesh.verts[f]
        n = newell(p)
        k = int(np.argmax(np.abs(n) * (1, 1, 1.05)))
        s = 1 if n[k] >= 0 else -1
        u, v = ((1, 2), (0, 2), (0, 1))[k]
        flip = s * (1, -1, 1)[k]
        mesh.uvs.append([(q[u] * flip, q[v]) for q in p])
        mesh.charts.append(k * 2 + (s > 0))
    return mesh


# ----------------------------------------------------------------- high meshes
def grid_box(w, d, h, taper=1):
    """Subdivided box for shading and warp; its edges are rounded by the bake's bevel."""
    size, half = (w, d, h), np.array((w, d, h)) / 2
    verts, faces, index = [], [], {}

    def vertex(p):
        k = tuple(np.round(p, 6))
        if k not in index:
            index[k] = len(verts)
            q = np.array(p)
            q[:2] *= 1 + (taper - 1) * (q[2] / h + .5)
            verts.append(q)
        return index[k]
    for axis in range(3):
        u, v = (axis + 1) % 3, (axis + 2) % 3
        nu, nv = (max(1, min(24, ceil(size[k] / .06))) for k in (u, v))
        for s in (-1, 1):
            for i in range(nu):
                for j in range(nv):
                    ring = []
                    for a, b in ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)):
                        p = np.zeros(3)
                        p[axis] = half[axis] * s
                        p[u] = size[u] * (a / nu - .5)
                        p[v] = size[v] * (b / nv - .5)
                        ring.append(vertex(p))
                    faces.append(ring if s > 0 else ring[::-1])
    return np.array(verts), faces


def surface_high(shape, pts, n, closed):
    rows = len(pts)
    verts = [shape(i, j) for i in range(rows) for j in range(n)]
    faces = []
    for i in range(rows if closed else rows - 1):
        k = (i + 1) % rows
        for j in range(n):
            m = (j + 1) % n
            f = [i * n + j, i * n + m, k * n + m, k * n + j]
            if pts[i][0] < 1e-6:
                f = [f[0], f[2], f[3]]
            elif pts[k][0] < 1e-6:
                f = f[:3]
            faces.append(f)
    if not closed:
        if pts[0][0] > 1e-6:
            faces.append(list(range(n))[::-1])
        if pts[-1][0] > 1e-6:
            faces.append([(rows - 1) * n + j for j in range(n)])
    verts = np.array(verts)
    return verts, faces, verts.copy()


def spin(ring, n, closed=False):
    """High-only revolve of (radius, z) points about Z."""
    return surface_high(lambda i, j: Vector((ring[i][0] * cos(tau * j / n),
                                             ring[i][0] * sin(tau * j / n), ring[i][1])),
                        ring, n, closed)


def sweep_high(pts, radii, n, loop):
    mesh = sweep(pts, radii, n, loop)
    count = len(pts)
    run = path_lengths(pts)
    coords = [(run[i], radii[i] * cos(tau * j / n), radii[i] * sin(tau * j / n))
              for i in range(count) for j in range(n)]
    return mesh.verts, mesh.faces, np.array(coords)


def sheet_high(fn, nu, nv, close_u, caps, size):
    cols = nu if close_u else nu + 1
    verts = [fn(i / nu, j / nv) for j in range(nv + 1) for i in range(cols)]
    if size:
        coords = [(i / nu * size[0], j / nv * size[1], 0) for j in range(nv + 1)
                  for i in range(cols)]
    else:
        coords = [tuple(p) for p in verts]
    faces = []
    for j in range(nv):
        for i in range(nu):
            k = (i + 1) % cols
            faces.append([j * cols + i, j * cols + k, (j + 1) * cols + k, (j + 1) * cols + i])
    if caps[0]:
        faces.append(list(range(cols))[::-1])
    if caps[1]:
        faces.append([nv * cols + i for i in range(cols)])
    return np.array(verts, float), faces, np.array(coords, float)


def subdivided(low, levels, rough, freq):
    """Midpoint-subdivide triangles, then push vertices along normals by fractal noise."""
    verts = [tuple(p) for p in low.verts]
    tris = [t for f in low.faces for t in triangulate(low.verts, f)]
    for _ in range(levels):
        cache, out = {}, []

        def mid(a, b):
            k = (min(a, b), max(a, b))
            if k not in cache:
                cache[k] = len(verts)
                verts.append(tuple((np.array(verts[a]) + np.array(verts[b])) / 2))
            return cache[k]
        for a, b, c in tris:
            x, y, z = mid(a, b), mid(b, c), mid(c, a)
            out += [(a, x, z), (x, b, y), (z, y, c), (x, y, z)]
        tris = out
    p, t = np.array(verts), np.array(tris)
    n = np.zeros_like(p)
    fn = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
    for k in range(3):
        np.add.at(n, t[:, k], fn)
    n /= np.maximum(1e-12, np.linalg.norm(n, axis=1, keepdims=True))
    if rough:
        push = np.array([noise.fractal(Vector(q) * freq + Vector((3.1, 1.7, 9.2)), .75, 2.1, 5)
                         for q in p])
        # Only outward: texels whose ray slips past a sunken edge would bake black.
        p = p + n * np.maximum(0, push + .5)[:, None] * rough
    return p, [list(q) for q in tris]


# ---------------------------------------------------------------------- shapes
def triangulate(verts, face):
    if len(face) == 3:
        return [tuple(face)]
    if len(face) == 4:
        return [(face[0], face[1], face[2]), (face[0], face[2], face[3])]
    tris = geometry.tessellate_polygon([[Vector(verts[i]) for i in face]])
    out = []
    want = newell(np.array([verts[i] for i in face]))
    for t in tris:
        ids = [face[i] for i in t]
        n = newell(np.array([verts[i] for i in ids]))
        out.append(tuple(ids if np.dot(n, want) >= 0 else ids[::-1]))
    return out


def convex(points):
    """Convex hull triangles of a point cloud."""
    bm = bmesh.new()
    for p in points:
        bm.verts.new(p)
    result = bmesh.ops.convex_hull(bm, input=bm.verts)
    bmesh.ops.delete(bm, geom=[v for v in {*result['geom_interior'], *result['geom_unused']}
                               if isinstance(v, bmesh.types.BMVert)], context='VERTS')
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.verts.index_update()
    verts = [tuple(v.co) for v in bm.verts]
    faces = [[v.index for v in f.verts] for f in bm.faces]
    bm.free()
    return verts, faces


def boulder(rng, size, points):
    """Angular broken lump: hull of jittered sphere samples, flattened underneath."""
    out = []
    for i in range(points):
        z = 1 - 2 * (i + .5) / points
        a = i * 2.399963 + rng.uniform(-.35, .35)
        r = (1 - z * z) ** .5
        k = rng.uniform(.74, 1.08)
        p = np.array((r * cos(a), r * sin(a), z)) * k
        p[2] = max(p[2], -.72)
        out.append(p * np.array(size) / 2)
    return convex(out)


def pack(sizes, width, height):
    """Skyline bottom-left packing: (x, y, turned) per size, or None if it overflows."""
    sky, out = [(0, 0, width)], [None] * len(sizes)
    for i in sorted(range(len(sizes)), key=lambda i: -max(sizes[i])):
        best = None
        for turn in (False, True):
            w, h = sizes[i][::-1] if turn else sizes[i]
            for k, (x, _, _) in enumerate(sky):
                if x + w > width:
                    break
                y, m = 0, k
                while m < len(sky) and sky[m][0] < x + w:
                    y = max(y, sky[m][1])
                    m += 1
                if y + h <= height and (best is None or (y + h, x) < best[0]):
                    best = (y + h, x), x, y, w, h, turn
        if best is None:
            return None
        _, x, y, w, h, turn = best
        out[i] = x, y, turn
        fresh = [(x, y + h, w)]
        for sx, sy, sw in sky:
            if sx < x:
                fresh.append((sx, sy, min(sw, x - sx)))
            if sx + sw > x + w:
                left = max(sx, x + w)
                fresh.append((left, sy, sx + sw - left))
        sky = sorted(fresh)
        merged = [sky[0]]
        for a, b, c in sky[1:]:
            if b == merged[-1][1]:
                merged[-1] = (merged[-1][0], b, merged[-1][2] + c)
            else:
                merged.append((a, b, c))
        sky = merged
    return out


def corner_normals(mesh):
    """Area-and-angle-weighted corner normals split at the crease angle."""
    normals = newells(mesh.verts, mesh.faces)
    area = np.linalg.norm(normals, axis=1)
    normals /= np.maximum(area, 1e-12)[:, None]
    count = np.array([len(f) for f in mesh.faces])
    face, vert = np.repeat(np.arange(len(count)), count), np.concatenate(mesh.faces)
    first = np.cumsum(count) - count
    place = np.arange(len(vert)) - first[face]
    before, after = (vert[first[face] + (place + step) % count[face]] for step in (-1, 1))
    e0, e1 = mesh.verts[before] - mesh.verts[vert], mesh.verts[after] - mesh.verts[vert]
    d = (e0 * e1).sum(1) / np.maximum(1e-12, np.linalg.norm(e0, axis=1) * np.linalg.norm(e1, axis=1))
    weighted = normals[face] * (np.arccos(np.clip(d, -1, 1)) * area[face])[:, None]
    # Pair each corner with every corner at its position, then keep pairs below the crease.
    spot = np.unique(np.round(mesh.verts, 6), axis=0, return_inverse=True)[1].ravel()[vert]
    order, shared = np.argsort(spot, kind='stable'), np.bincount(spot)
    size = shared[spot]
    corner = np.repeat(np.arange(len(vert)), size)
    offset = np.arange(len(corner)) - np.repeat(np.cumsum(size) - size, size)
    other = order[(np.cumsum(shared) - shared)[spot[corner]] + offset]
    smooth = (normals[face[corner]] * normals[face[other]]).sum(1) >= cos(np.radians(mesh.crease))
    corner, other = corner[smooth], other[smooth]
    total = np.stack([np.bincount(corner, weighted[other, axis], len(vert)) for axis in range(3)], 1)
    total /= np.maximum(1e-12, np.linalg.norm(total, axis=1))[:, None]
    return np.split(total, first[1:])
