"""Bakes a weapon's named parts into one atlas, in place.

Recipes author parts as ordinary objects in metres. A part's bevel modifiers give the runtime
mesh at most one chamfer; the detailed twin keeps hard edges and rounds them in the shader by
the same width. `stamp` and the calls built on it add shape only the twin has. Animation, checks
and export then work on the finished objects."""
from concurrent.futures import ProcessPoolExecutor
from math import cos, sin, tau
import multiprocessing

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

from common import active
from prop_kit.bake import QUICK, Asset, Part, link
from prop_kit.finishes import Canvas, Ink
from prop_kit.shapes import Mesh, circle, rect
from texture_maps import finish_image
from world_props.kit import corner_normals, newells, triangulate

from .charts import unwrap
from .shapes import skin

LEAN = .00069       # chamfers under .7 mm exist only in the normal map
VARIANTS = 3        # repeated parts cycle through this many differently worn bakes
CREASE = 50
SIGHT = []          # the `visible` tests of one `hide`; forked workers inherit them, as a BVH cannot be pickled


class Workshop(Asset):
    """`size` is the square atlas in pixels. `apart` lists parents that move away or are swapped
    in play, so they neither shade nor hide anything; every other parent counts as one body.
    `density` maps name prefixes to atlas shares, by how close a part comes to the player's eye;
    the first match wins and other parts get 1.
    `glow` maps name prefixes to linear colors for the only parts that emit light."""

    def __init__(self, name, out, size=2048, apart=(), density={}, glow={}):
        super().__init__(name, out, (size, size), reach=22, grime=.45)
        self.apart, self.density, self.glow = set(apart), density, glow
        self.twins, self.inks, self.marked, self.keys = {}, {}, set(), {}

    # ---------------------------------------------------------------- authoring
    def finish(self, name, make):
        """A stand-in material for modelling; `make(inks)` builds its bake graph."""
        mat = bpy.data.materials.new(name)
        self.keys[mat.name] = make
        return mat

    def twin_shape(self, obj, raised, verts, faces, round, finish=None):
        """Cut a closed shape in asset millimetres from the twin, or stand it on there."""
        entry = (np.array(verts), faces), finish or obj.data.materials[0].name, round
        self.twins.setdefault(obj.data.name, []).append(('add' if raised else 'cut', entry))

    def stamp(self, obj, at, out, up, outline, depth, raised=False, finish=None, round=.2):
        """Press (or raise) an (across, up) outline in millimetres into the twin at `at` metres,
        on the surface facing `out`."""
        right, up, out = facing(out, up)
        at, n = Vector(at) * 1000, len(outline)
        verts = [tuple(at + right * x + up * y + out * z) for z in ((-.6, depth) if raised else (-depth, .9)) for x, y in outline]
        faces = [list(f) for f in skin(n, 2)]
        if sum(a[0] * b[1] - a[1] * b[0] for a, b in zip(outline, [*outline[1:], outline[0]])) < 0:
            faces = [f[::-1] for f in faces]
        self.twin_shape(obj, raised, verts, faces, round, finish)

    def fastener(self, obj, at, out, r=2.6, kind='hex', finish=None, sunk=.35, up=(0, 0, 1)):
        """A recessed screw or pin head that exists only in the bake; radii in millimetres."""
        up = up if abs(Vector(up).dot(Vector(out).normalized())) < .9 else (1, 0, 0)
        self.stamp(obj, at, out, up, circle(r * 1.16, 28), sunk + .5)
        head = {'pin': None, 'hex': [(r * .52 * cos(tau * i / 6 + .4), r * .52 * sin(tau * i / 6 + .4)) for i in range(6)],
                'slot': [(-r * .16, -r), (r * .16, -r), (r * .16, r), (-r * .16, r)],
                'torx': [(r * (.56 if i % 2 else .38) * cos(tau * i / 12), r * (.56 if i % 2 else .38) * sin(tau * i / 12)) for i in range(12)]}[kind]
        # The head is a ring of its own so its recess shows the bore, not the part behind.
        verts, faces = ring_mesh(circle(r, 28), head)
        right, up, out = facing(out, up)
        at, low, high = Vector(at) * 1000, -sunk - .5, -sunk + .25
        self.twin_shape(obj, True, [tuple(at + right * x + up * y + out * (low + (high - low) * z)) for x, y, z in verts], faces, .18, finish)

    def grooves(self, obj, at, out, up, count, pitch, size, depth=.5, raised=False, step=None, **how):
        """A row of equal slots or ribs; `size` is (across, up) and `step` its direction, across by default."""
        step = Vector(step).normalized() if step else facing(out, up)[0]
        shape = rect(*size, min(size) * .45, 3)
        for i in range(count):
            self.stamp(obj, Vector(at) + step * (i - (count - 1) / 2) * pitch * .001, out, up, shape, depth, raised, **how)

    def bands(self, obj, at, axis, r, width, depth=.5, count=1, pitch=0, raised=False, round=.15, finish=None):
        """Turned grooves (or rings) around `axis`, centred on `at`; sizes in millimetres."""
        axis, at = Vector(axis).normalized(), Vector(at) * 1000
        side = axis.orthogonal().normalized()
        across, n = axis.cross(side), 64
        inner, outer = (r - .6, r + depth) if raised else (r - depth, r + 1.2)
        for i in range(count):
            middle = at + axis * (i - (count - 1) / 2) * pitch
            rows = [(inner, -width / 2), (outer, -width / 2), (outer, width / 2), (inner, width / 2)]
            verts = [tuple(middle + side * k * cos(tau * j / n) + across * k * sin(tau * j / n) + axis * z)
                     for k, z in rows for j in range(n)]
            faces = skin(n, 4, loop=True)
            self.twin_shape(obj, raised, verts, faces, round, finish)

    def flutes(self, obj, at, axis, r, count, size, depth=.5, **how):
        """Equal slots around a turned part, `size` (around, along) in millimetres."""
        axis = Vector(axis).normalized()
        side = axis.orthogonal().normalized()
        for i in range(count):
            out = side * cos(tau * i / count) + axis.cross(side) * sin(tau * i / count)
            self.grooves(obj, Vector(at) + out * r * .001, out, axis, 1, 0, size, depth, **how)

    def ink(self, obj, artwork, finish=None):
        """Print or engrave artwork on a part, or on its details of another `finish`; its texels are never shared."""
        self.inks.setdefault(finish or obj.data.materials[0].name, []).append(artwork)
        self.marked.add(obj.data.name)

    def engrave(self, obj, label, at, right, up, cap, face='stamp', color=None, depth=-1.3, align='CENTER',
                rough=.6, worn=.25):
        """Letter a surface; `at` is the middle of the text's cap height, in metres."""
        cap *= 1000
        canvas = Canvas(cap * (len(label) * .95 + 2), cap * 1.9, min(40, 60 / cap))
        canvas.text(label, {'CENTER': 0, 'LEFT': -canvas.w / 2 + cap, 'RIGHT': canvas.w / 2 - cap}[align], 0, cap, face,
                    align, 1.06)
        shift = {'CENTER': 0, 'LEFT': 1, 'RIGHT': -1}[align] * (canvas.w / 2 - cap)
        at = Vector(at) * 1000 + Vector(right) * shift
        self.ink(obj, Ink(canvas, tuple(at), tuple(right), tuple(up), color, rough, depth, worn, reach=4))

    # ----------------------------------------------------------------- sampling
    @staticmethod
    def radius(obj):
        """The edge break the bake rounds to, in millimetres."""
        widths = [m.width for m in obj.modifiers if m.type == 'BEVEL']
        return max(.12, min(2.5, widths[0] * 1000)) if widths else .12

    @staticmethod
    def sample(obj, lean):
        """World-space vertices in millimetres and clean polygons. `lean` keeps wide chamfers."""
        for mod in obj.modifiers:
            if mod.type == 'BEVEL':
                mod.show_viewport = lean and mod.width >= LEAN
                mod.segments = 1
        bpy.context.view_layer.update()
        graph = bpy.context.evaluated_depsgraph_get()
        evaluated = obj.evaluated_get(graph)
        bm = bmesh.new()
        bm.from_mesh(evaluated.to_mesh())
        evaluated.to_mesh_clear()
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-6)
        bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=2e-6)
        # Booleans leave concave outlines, which only survive as triangles.
        bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4 or not convex(f)])
        bm.verts.index_update()
        matrix = obj.matrix_world
        verts = np.array([matrix @ v.co for v in bm.verts]) * 1000
        faces = [[v.index for v in (f.verts if matrix.determinant() > 0 else reversed(f.verts))] for f in bm.faces]
        bm.free()
        return verts, solid(verts, faces)

    def twin(self, obj, coord):
        """Detailed (mesh, finish) layers of one part."""
        verts, faces = self.sample(obj, False)
        layers = []
        for kind, ((other, shape), finish, radius) in self.twins.get(obj.data.name, ()):
            if kind == 'cut':
                verts, faces = difference((verts, faces), (other, shape))
                assert faces, (obj.name, 'a recess removed the whole part')
            else:
                layers.append((plain(other, shape, radius, coord), finish))
        return [(plain(verts, faces, self.radius(obj), coord), obj.data.materials[0].name), *layers]

    # ------------------------------------------------------------------- baking
    def run(self, collection):
        """Replace every mesh in `collection` with its finished runtime mesh."""
        bpy.context.view_layer.update()
        users = {}
        for obj in collection.objects:
            if obj.type == 'MESH':
                users.setdefault(obj.data.name, []).append(obj)
        owners, sources = [], []
        for name, (first, *_) in users.items():
            # A boolean cutter leaves an empty slot behind.
            assert len({m for m in first.data.materials if m}) == 1, (first.name, 'needs exactly one finish')
            verts, faces = self.sample(first, True)
            density = next((share for start, share in self.density.items() if first.name.startswith(start)), 1)
            part = Part(unwrap(verts, faces, CREASE), Matrix(), first.parent.name, len(self.parts), density, 1.2)
            self.parts.append(part)
            owners.append((part, users[name]))
            sources.append((name, first, verts, faces))
        self.hide(owners)
        buried = {first.name: volume(part.mesh) for part, (first, *_) in owners if all(self.unseen[id(part)])}
        inverted = [name for name, size in buried.items() if size < 0]
        assert not inverted, (self.name, inverted, 'inside out, so no face shows: does an outline cross itself?')
        if buried:
            self.report(f'never seen, so not exported: {", ".join(buried)}')
        kinds = {}
        for part, (name, first, verts, faces) in zip(self.parts, sources):
            shape = verts - verts.mean(0)
            kind = kinds.setdefault((first.data.materials[0].name, str(faces)), [])
            unique = name in self.marked or name in self.twins
            # A bake that never saw one of this part's visible faces would leave it black.
            alike = [] if unique else [other for other, at in kind if np.allclose(at, shape, atol=.012)
                                       and all(mine or not gone for mine, gone in zip(self.unseen[id(part)], self.unseen[id(other)]))]
            if len(alike) >= VARIANTS:
                # Equal faces chart in any order, so a copy takes its owner's charts too.
                owner = alike[part.share % VARIANTS]
                part.share, part.mesh.uvs, part.mesh.charts = owner.share, owner.mesh.uvs, owner.mesh.charts
                continue
            part.high = self.twin(first, grain(verts, faces))
            if not unique:
                kind.append((part, shape))
        self.report(f'{len(self.parts)} parts, {len(self.owners())} baked')
        for part in self.parts:
            seen = {chart for chart, gone in zip(part.mesh.charts, self.unseen[id(part)]) if not gone}
            part.mesh.uvs = [uv if chart in seen else [(u * .03 / part.density, v * .03 / part.density) for u, v in uv]
                             for uv, chart in zip(part.mesh.uvs, part.mesh.charts)]
        kept = set(bpy.data.images)
        built = {name: make(self.inks.get(name, [])) for name, make in self.keys.items()}
        artwork = set(bpy.data.images) - kept
        for part in self.owners():
            part.high = [(mesh, built[finish]) for mesh, finish in part.high]
        self.bake(self.apart)
        for finish in built.values():
            bpy.data.materials.remove(finish)
        bpy.data.batch_remove(artwork)
        mat = self.material()
        if self.glow:
            self.light(mat, owners)
        for part, objects in owners:
            data = self.runtime(part, objects[0])
            for obj in objects:
                obj.data = data
                obj.modifiers.clear()
                if not data.materials:
                    data.materials.append(mat)
        self.report(f'{sum(len(p.data.polygons) for _, (p, *_) in owners)} triangles kept as parts')

    def light(self, mat, owners, size=1024):
        """Give the finished material an emission map covering only the glowing parts' own charts."""
        pixels = np.zeros((size, size, 3), np.float32)
        for part, (first, *_) in owners:
            color = next((c for start, c in self.glow.items() if first.name.startswith(start)), None)
            for uv, gone in zip(self.uvs[id(part)], self.unseen[id(part)]):
                if color and not gone:
                    uv = np.array(uv) * size
                    low, high = np.floor(uv.min(0)).astype(int), np.ceil(uv.max(0)).astype(int)
                    pixels[low[1]:high[1], low[0]:high[0]] = color
        texture = mat.node_tree.nodes.new('ShaderNodeTexImage')
        texture.image = finish_image(self.name + '_emission', pixels, self.out, color=True)
        shader = mat.node_tree.nodes['Principled BSDF']
        mat.node_tree.links.new(texture.outputs['Color'], shader.inputs['Emission Color'])
        # The brightest part emits unit luminance, which the game scales to its real brightness.
        shader.inputs['Emission Strength'].default_value = 1 / max(float(np.dot(c, (.2126, .7152, .0722))) for c in self.glow.values())

    def hide(self, owners):
        """Mark faces without any line of sight out of their own rigid body."""
        self.unseen = {}
        bodies = {}
        for part, _ in owners:
            bodies.setdefault(part.group if part.group in self.apart else None, []).append(part)
        directions = sphere(48 if QUICK else 192)
        SIGHT.clear()
        for parts in bodies.values():
            verts, faces, base = [], [], 0
            for part in parts:
                verts.append(part.mesh.verts)
                # The same triangles `visible` samples, or a twisted quad could hide itself.
                faces += [[base + v for v in tri] for f in part.mesh.faces for tri in triangulate(part.mesh.verts, f)]
                base += len(part.mesh.verts)
            tree = BVHTree.FromPolygons(np.concatenate(verts).tolist(), faces)
            SIGHT.extend((tree, part.mesh.verts[f], directions) for part in parts for f in part.mesh.faces)
        # The `-t` budget: build-assets.ts runs several builds at once.
        workers = min(8, bpy.context.scene.render.threads)
        with ProcessPoolExecutor(workers, multiprocessing.get_context('fork')) as pool:
            hidden = pool.map(unseen, range(len(SIGHT)), chunksize=64)
            for parts in bodies.values():
                for part in parts:
                    self.unseen[id(part)] = [next(hidden) for _ in part.mesh.faces]
        SIGHT.clear()
        total = sum(map(len, self.unseen.values()))
        self.report(f'{sum(map(sum, self.unseen.values()))} of {total} faces can never be seen')

    def runtime(self, part, obj):
        """The part's triangles in its object's space, as baked."""
        inverse = obj.matrix_world.inverted() @ Matrix.Scale(.001, 4)
        turn = obj.matrix_world.to_3x3().transposed()
        faces, uvs, normals, unseen = [], [], [], []
        for f, row, uv, gone in zip(part.mesh.faces, self.shading(part, CREASE), self.uvs[id(part)], self.unseen[id(part)]):
            local = {v: c for c, v in enumerate(f)}
            for tri in triangulate(part.mesh.verts, f):
                faces.append(tri)
                uvs += [tuple(uv[local[v]]) for v in tri]
                normals += [tuple((turn @ Vector(row[local[v]])).normalized()) for v in tri]
                unseen.append(gone)
        data = bpy.data.meshes.new(obj.data.name)
        data.from_pydata([inverse @ Vector(v) for v in part.mesh.verts], [], faces, shade_flat=False)
        data.uv_layers.new(name='UVMap').data.foreach_set('uv', np.array(uvs, np.float32).ravel())
        data.normals_split_custom_set(normals)
        data.attributes.new('unseen', 'BOOLEAN', 'FACE').data.foreach_set('value', unseen)
        return data

    def detailed(self, parts, offsets):
        """All twins as one object, with flat-weighted normals and their edge radii."""
        high, finishes = super().detailed(parts, offsets)
        data, meshes = high.data, [m for part in parts for m, _ in part.high]
        data.attributes.new('round', 'FLOAT', 'POINT').data.foreach_set(
            'value', np.concatenate([np.full(len(m.verts), m.round, np.float32) for m in meshes]))
        if 'sharp_edge' in data.attributes:
            data.attributes.remove(data.attributes['sharp_edge'])
        data.normals_split_custom_set([tuple(n) for m in meshes for row in corner_normals(m) for n in row])
        return high, finishes


def spares(collection, parents):
    """Copy each parent's parts onto its spare. They share meshes, so they also share their bake."""
    for obj in [o for o in collection.objects if o.type == 'MESH' and o.parent in parents]:
        clone = obj.copy()
        collection.objects.link(clone)
        clone.name, clone.parent = obj.name + ' | spare', parents[obj.parent]


def join(objects, name):
    """Join finished parts into one draw without the faces nothing can see; vertex groups stay."""
    # Joining writes into the first part's mesh, which a spare may share.
    objects[0].data = objects[0].data.copy()
    active(objects[0])
    for obj in objects:
        obj.select_set(True)
    if len(objects) > 1:
        bpy.ops.object.join()
    obj = bpy.context.object
    obj.name = name
    mesh = obj.data
    normals = [tuple(n.vector) for n in mesh.corner_normals]
    unseen = [a.value for a in mesh.attributes['unseen'].data]
    uv = [tuple(l.uv) for l in mesh.uv_layers.active.data]
    kept = [p for p, gone in zip(mesh.polygons, unseen) if not gone]
    ids = {v: i for i, v in enumerate(sorted({v for p in kept for v in p.vertices}))}
    data = bpy.data.meshes.new(name)
    data.from_pydata([mesh.vertices[v].co for v in ids], [], [[ids[v] for v in p.vertices] for p in kept], shade_flat=False)
    data.uv_layers.new(name='UVMap').data.foreach_set('uv', [c for p in kept for l in p.loop_indices for c in uv[l]])
    data.normals_split_custom_set([normals[l] for p in kept for l in p.loop_indices])
    data.materials.append(mesh.materials[0])
    for group in mesh.materials[1:]:
        assert group == mesh.materials[0], (name, 'a part missed the bake')
    members = {group.name: [i for v, i in ids.items() if any(g.group == group.index for g in mesh.vertices[v].groups)]
               for group in obj.vertex_groups}
    obj.data = data
    obj.vertex_groups.clear()
    for group, rows in members.items():
        obj.vertex_groups.new(name=group).add(rows, 1, 'REPLACE')
    return obj


def facing(out, up):
    """Unit (right, up, out) of a surface facing `out`, with `up` squared to it."""
    out, up = Vector(out).normalized(), Vector(up)
    up = (up - out * up.dot(out)).normalized()
    return up.cross(out), up, out


def ring_mesh(outer, inner):
    """A capped disc on z 0..1 with an optional recess of the counter-clockwise `inner` outline from the top."""
    n, verts = len(outer), []
    verts += [(x, y, 0) for x, y in outer] + [(x * .97, y * .97, 1) for x, y in outer]
    faces = [list(range(n))[::-1]] + [[i, (i + 1) % n, (i + 1) % n + n, i + n] for i in range(n)]
    if inner is None:
        return verts, faces + [list(range(n, 2 * n))]
    m = len(inner)
    verts += [(x, y, 1) for x, y in inner] + [(x * .9, y * .9, .15) for x, y in inner]
    a, b = 2 * n, 2 * n + m
    turn = lambda k: np.arctan2(verts[k][1], verts[k][0]) % tau
    ring = sorted(range(n, 2 * n), key=turn)
    hole = sorted(range(a, b), key=turn)
    i = j = 0
    while i < n or j < m:    # bridge the two rims by angle
        if j == m or i < n and turn(ring[i]) <= turn(hole[j]):
            faces.append([ring[i], ring[(i + 1) % n], hole[j % m]])
            i += 1
        else:
            faces.append([ring[i % n], hole[(j + 1) % m], hole[j]])
            j += 1
    order = list(range(a, b))
    faces += [[p, q, q + m, p + m][::-1] for p, q in zip(order, order[1:] + order[:1])]
    return verts, faces + [[k + m for k in order]]


def convex(face):
    """Whether a quad can be split along either diagonal."""
    v = [loop.vert.co for loop in face.loops]
    return all((v[i] - v[i - 1]).cross(v[(i + 1) % len(v)] - v[i]).dot(face.normal) > -1e-12 for i in range(len(v)))


def solid(verts, faces):
    """Faces with any area: booleans leave slivers, which have no normal."""
    return [f for f, size in zip(faces, np.linalg.norm(newells(verts, faces), axis=1)) if size > 1e-6]


def plain(verts, faces, radius, coord):
    """A twin mesh; its charts are never used."""
    origin, frame = coord
    faces = solid(verts, faces)
    mesh = Mesh(verts, faces, [], [], 38, (np.asarray(verts) - origin) @ frame.T)
    mesh.round = radius
    return mesh


def grain(verts, faces):
    """A frame whose first axis follows the part's machining: round a turned part's length is
    the across direction, elsewhere the longest side leads."""
    middle = (verts.min(0) + verts.max(0)) / 2
    size = np.ptp(verts, axis=0)
    order = np.argsort(-size)
    return middle, np.eye(3)[order]


def volume(mesh):
    """Signed: negative when the faces of a closed mesh point inwards."""
    return sum(np.dot(mesh.verts[a], np.cross(mesh.verts[b], mesh.verts[c])) for f in mesh.faces for a, b, c in triangulate(mesh.verts, f)) / 6


def difference(solid, cutter):
    objects = []
    for verts, faces in (solid, cutter):
        data = bpy.data.meshes.new('twin')
        data.from_pydata([tuple(v) for v in verts], [], faces)
        objects.append(link('twin', data))
    mod = objects[0].modifiers.new('cut', 'BOOLEAN')
    mod.operation, mod.solver, mod.object = 'DIFFERENCE', 'EXACT', objects[1]
    bpy.context.view_layer.update()
    evaluated = objects[0].evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = evaluated.to_mesh()
    mesh.calc_loop_triangles()
    verts, faces = np.array([v.co[:] for v in mesh.vertices]), [list(t.vertices) for t in mesh.loop_triangles]
    evaluated.to_mesh_clear()
    for obj in objects:
        bpy.data.meshes.remove(obj.data)
    return verts, faces


def sphere(count):
    i = np.arange(count) + .5
    z, turn = 1 - 2 * i / count, i * 2.399963
    r = (1 - z * z) ** .5
    points = np.stack([r * np.cos(turn), r * np.sin(turn), z], 1)
    # Far-apart directions first: open faces then need only a ray or two.
    return points[np.argsort((np.arange(count) * 73) % count)]


def unseen(test):
    return not visible(*SIGHT[test])


def visible(tree, corners, directions):
    """Whether any sampled point of a face sees out of its body."""
    # Twice the whole polygon's area vector: its first corners may lie on one line.
    normal = newells(corners, [range(len(corners))])[0] * 2
    size = np.linalg.norm(normal)
    if size < 1e-9:
        return False
    normal /= size
    count = int(min(9, max(2, (size ** .5) / 3)))
    lift = Vector(normal * .02)
    out = Vector(normal)
    points = []
    for tri in triangulate(corners, list(range(len(corners)))):
        a, b, c = (corners[i] for i in tri)
        for i in range(count + 1):
            for j in range(count + 1 - i):
                u, v = .02 + .94 * i / count, .02 + .94 * j / count
                point = Vector(a + (b - a) * u + (c - a) * v) + lift
                if tree.ray_cast(point, out)[0] is None:
                    return True
                points.append(point)
    # Test each hemisphere direction across all sample points before moving to the next:
    # partially-buried faces clear on their open corner without exhausting every ray at a buried one.
    for ray in (Vector(d) for d in directions[directions @ normal > .02]):
        for point in points:
            if tree.ray_cast(point, ray)[0] is None:
                return True
    return False
