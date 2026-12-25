"""Modelling helpers for the building kit.

A module is authored in metres with its opening or run centred on x = 0, front facing -Y and
the wall face at y = 0. `solid` parts also become collision; ornament does not."""
import math
import random

import bmesh
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

MODULES = {}


def module(size=None, wall=False):
    """Register a recipe. `size` is the opening it was drawn for, which the exporter refits;
    `wall` shades it as hung on a wall whose face is y = 0."""
    def register(make):
        MODULES[make.__name__] = (size, wall, make)
        return make
    return register


class Module:
    def __init__(self):
        self.parts = {}  # (palette key, solid) -> [(bmesh, grain axis)]
        self.random = random.Random(7)

    def add(self, key, bm, solid=False, at=(0, 0, 0), turn=None):
        """Place a part. Its u axis runs along its own longest side, so timber grain follows."""
        spans = [max(v.co[a] for v in bm.verts) - min(v.co[a] for v in bm.verts) for a in range(3)]
        axes = sorted(range(3), key=lambda a: -spans[a])
        uv = bm.loops.layers.uv.new('uv')
        shift = self.random.random() * 7, self.random.random() * 7
        bm.normal_update()
        for face in bm.faces:
            facing = max(range(3), key=lambda a: abs(face.normal[a]))
            along, across = [a for a in axes if a != facing]
            for loop in face.loops:
                co = loop.vert.co
                loop[uv].uv = co[along] + shift[0], co[across] + shift[1]
        bm.transform(Matrix.Translation(at) @ (turn or Matrix()).to_4x4())
        self.parts.setdefault((key, solid), []).append(bm)
        return self

    # ------------------------------------------------------------------------ primitives

    def box(self, key, at, size, bevel=.008, solid=False, turn=None, hide='', worn=1.):
        """Bevelled block. `hide` drops faces buried in the wall: any of 'x X y Y z Z'."""
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1)
        bmesh.ops.scale(bm, vec=size, verts=bm.verts)
        for side in hide:
            axis, sign = 'xyz'.index(side.lower()), 1 if side.isupper() else -1
            bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal[axis] * sign > .9],
                             context='FACES_ONLY')
        round_edges(bm, bevel, worn)
        return self.add(key, bm, solid, at, turn)

    def prism(self, key, outline, y0, y1, bevel=.008, solid=False, hide='Y', at=(0, 0, 0), turn=None):
        """A polygon of (x, z) points, counter-clockwise from the front, from y0 back to y1."""
        bm = bmesh.new()
        front = [bm.verts.new((x, y0, z)) for x, z in outline]
        back = [bm.verts.new((x, y1, z)) for x, z in outline]
        bm.faces.new(front)
        if 'Y' not in hide:
            bm.faces.new(back[::-1])
        for k in range(len(front)):
            n = (k + 1) % len(front)
            bm.faces.new((front[n], front[k], back[k], back[n]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        if 'Y' in hide and max(bm.faces, key=lambda f: len(f.verts)).normal.y > 0:
            bmesh.ops.reverse_faces(bm, faces=bm.faces)
        round_edges(bm, bevel)
        return self.add(key, bm, solid, at, turn)

    def moulding(self, key, profile, x0, x1, solid=False, caps=True, at=(0, 0, 0), turn=None):
        """A (y, z) profile, listed from the bottom of the wall round to its top, run along x."""
        bm = bmesh.new()
        ends = [[bm.verts.new((x, y, z)) for y, z in profile] for x in (x0, x1)]
        for k in range(len(profile) - 1):
            bm.faces.new((ends[0][k], ends[1][k], ends[1][k + 1], ends[0][k + 1]))
        if caps:
            bm.faces.new(ends[0])
            bm.faces.new(ends[1][::-1])
        orient(bm, Vector((0, -1, 0)))
        edge = bm.faces.layers.float.new('wear')
        for face in bm.faces:
            face[edge] = .55 if face.calc_area() < .035 * (x1 - x0) else .12
        return self.add(key, bm, solid, at, turn)

    def tube(self, key, path, radius, sides=5, solid=False, at=(0, 0, 0), turn=None):
        """A round bar swept along points."""
        bm = bmesh.new()
        points = [Vector(p) for p in path]
        rings = []
        for k, p in enumerate(points):
            ahead = (points[min(k + 1, len(points) - 1)] - points[max(k - 1, 0)]).normalized()
            side = ahead.cross(Vector((0, 1, 0)))
            side = side.normalized() if side.length > .01 else Vector((1, 0, 0))
            up = side.cross(ahead)
            r = radius[k] if isinstance(radius, (list, tuple)) else radius
            rings.append([bm.verts.new(p + side * (math.cos(a) * r) + up * (math.sin(a) * r))
                          for a in (math.tau * (s + .5) / sides for s in range(sides))])
        for a, b in zip(rings, rings[1:]):
            for s in range(sides):
                n = (s + 1) % sides
                bm.faces.new((a[s], a[n], b[n], b[s]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        wear = bm.faces.layers.float.new('wear')
        for face in bm.faces:
            face[wear] = .5
        return self.add(key, bm, solid, at, turn)

    def lathe(self, key, profile, sides=12, solid=False, at=(0, 0, 0), turn=None, worn=.3):
        """A (radius, z) profile, bottom to top, spun around z."""
        bm = bmesh.new()
        rings = [[bm.verts.new((r * math.cos(a), r * math.sin(a), z)) if r > 1e-5 else None
                  for a in (math.tau * s / sides for s in range(sides))] for r, z in profile]
        for k, ring in enumerate(rings):
            if ring[0] is None:
                rings[k] = [bm.verts.new((0, 0, profile[k][1]))] * sides
        for a, b in zip(rings, rings[1:]):
            for s in range(sides):
                n = (s + 1) % sides
                corners = list(dict.fromkeys((a[s], a[n], b[n], b[s])))
                if len(corners) > 2:
                    bm.faces.new(corners)
        bm.normal_update()
        wear = bm.faces.layers.float.new('wear')
        for face in bm.faces:
            face[wear] = worn
        return self.add(key, bm, solid, at, turn)

    def pane(self, key, x0, x1, z0, z1, y, solid=False):
        bm = bmesh.new()
        bm.faces.new([bm.verts.new(p) for p in ((x0, y, z0), (x1, y, z0), (x1, y, z1), (x0, y, z1))])
        orient(bm, Vector((0, -1, 0)))
        return self.add(key, bm, solid)


def orient(bm, front):
    """Consistent winding with the biggest face looking towards `front`'s side."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if sum(f.normal.dot(front) * f.calc_area() for f in bm.faces) < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)


def round_edges(bm, width, worn=1.):
    wear = bm.faces.layers.float.new('wear')
    for face in bm.faces:
        face[wear] = .08
    if not width:
        return
    edges = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > .5]
    done = bmesh.ops.bevel(bm, geom=edges, offset=width, segments=1, profile=.5, affect='EDGES',
                           clamp_overlap=True)
    for face in done['faces']:
        face[wear] = worn


# ---------------------------------------------------------------------------------- export

RAYS = []
for k in range(28):
    z = 1 - (k + .5) / 28
    a = k * 2.399963
    RAYS.append(Vector((math.cos(a) * math.sqrt(1 - z * z), math.sin(a) * math.sqrt(1 - z * z), z)))


def corner_normals(bm):
    """Face-weighted normals: broad faces stay flat and their bevels round off between them."""
    out = {}
    for vert in bm.verts:
        for loop in vert.link_loops:
            n = Vector()
            for other in vert.link_faces:
                if other.normal.dot(loop.face.normal) > .45:
                    n += other.normal * (other.calc_area() * other.calc_area() + 1e-9)
            out[loop] = n.normalized()
    return out


def export(name):
    """{'size', 'parts': [{key, solid, positions, normals, uvs, colors, triangles}]} in level axes."""
    size, wall, make = MODULES[name]
    m = Module()
    make(m)
    joined = []
    for (key, solid), parts in m.parts.items():
        for bm in parts:
            bmesh.ops.triangulate(bm, faces=bm.faces)
            bm.normal_update()
        joined.append((key, solid, parts))
    verts, faces = [], []
    for _, _, parts in joined:
        for bm in parts:
            start = len(verts)
            bm.verts.index_update()
            verts += [v.co.copy() for v in bm.verts]
            faces += [[start + v.index for v in f.verts] for f in bm.faces]
    tree = BVHTree.FromPolygons(verts, faces)
    shade = {}

    def openness(co, n):
        """Share of nearby sky a point sees, past the module and the wall it hangs on."""
        k = tuple(round(c, 3) for c in (*co, *n))
        if k not in shade:
            turn = Vector((0, 0, 1)).rotation_difference(n)
            start, hits = co + n * .004, 0
            for ray in RAYS:
                d = turn @ ray
                behind = wall and d.y > .02 and (0 - start.y) / d.y < .7 and start.y < 0
                if behind or tree.ray_cast(start, d, .7)[0] is not None:
                    hits += 1
            shade[k] = 1 - hits / len(RAYS)
        return shade[k]

    out = []
    for key, solid, parts in joined:
        index, mesh = {}, dict(key=key, solid=solid, positions=[], normals=[], uvs=[], colors=[], triangles=[])
        for bm in parts:
            normals = corner_normals(bm)
            uv = bm.loops.layers.uv['uv']
            wear = bm.faces.layers.float.get('wear')
            for face in bm.faces:
                for loop in face.loops:
                    co, n, t = loop.vert.co, normals[loop], loop[uv].uv
                    sky = openness(co, n)
                    worn = (face[wear] if wear else 0) * (.35 + .65 * sky)
                    row = (-co.x, co.z, co.y, -n.x, n.z, n.y, t.x, t.y,
                           worn, min(1, (1 - sky) * .75 + max(0, -n.z) * .2), (1 - sky) * .9)
                    row = tuple(round(c, 4) for c in row)
                    if row not in index:
                        index[row] = len(index)
                        mesh['positions'] += row[:3]
                        mesh['normals'] += row[3:6]
                        mesh['uvs'] += row[6:8]
                        mesh['colors'] += row[8:]
                    mesh['triangles'].append(index[row])
            bm.free()
        out.append(mesh)
    return dict(size=size, parts=out)
