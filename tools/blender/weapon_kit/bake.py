"""Bakes a weapon's named parts into one atlas, in place.

Recipes author parts as ordinary objects in metres. A part's bevel modifiers give the runtime
mesh at most one chamfer; the detailed twin keeps hard edges and rounds them in the shader by
the same width. `recess` and `relief` add shape only the twin has. Animation, checks and export
then work on the finished objects."""
from math import cos, sin, tau

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

from common import active
from prop_kit.bake import QUICK, Asset, Part, link
from prop_kit.finishes import Canvas, Ink
from prop_kit.shapes import Mesh
from world_props.kit import CAP_HEIGHT, corner_normals, newell, triangulate

from .charts import unwrap

LEAN = .00069       # chamfers under .7 mm exist only in the normal map
VARIANTS = 3        # repeated parts cycle through this many differently worn bakes
CREASE = 50


class Workshop(Asset):
    """`size` is the square atlas in pixels. `apart` lists parents that move away or are swapped
    in play, so they neither shade nor hide anything; every other parent counts as one body."""

    def __init__(self, name, out, size=2048, apart=(), density=None, grime=.45):
        super().__init__(name, out, (size, size), reach=22, grime=grime)
        self.apart, self.weigh = set(apart), density or (lambda name: 1)
        self.twins, self.inks, self.marked, self.keys = {}, {}, set(), {}

    # ---------------------------------------------------------------- authoring
    def finish(self, name, make):
        """A stand-in material for modelling; `make(inks)` builds its bake graph."""
        mat = bpy.data.materials.new(name)
        self.keys[mat.name] = make
        return mat

    def recess(self, obj, cutter):
        """Cut only the detailed twin. The cutter must be a closed mesh at its final place."""
        self.twins.setdefault(obj.data.name, []).append(('cut', self.taken(cutter)))
        return obj

    def relief(self, obj, extra):
        """Stand another part's shape on the detailed twin, with that part's own finish."""
        self.twins.setdefault(obj.data.name, []).append(('add', self.taken(extra)))
        return obj

    def stamp(self, obj, at, out, up, outline, depth, raised=False, finish=None, round=.2, slope=0):
        """Press (or raise) an (across, up) outline in millimetres into the twin at `at` metres,
        on the surface facing `out`. `slope` narrows a recess towards its floor."""
        out, up = Vector(out).normalized(), Vector(up)
        up = (up - out * up.dot(out)).normalized()
        right, at = up.cross(out), Vector(at) * 1000
        tops = (-.6, depth) if raised else (-depth, .9)
        verts, n = [], len(outline)
        middle = Vector((sum(x for x, _ in outline) / n, sum(y for _, y in outline) / n))
        for z in tops:
            shrink = slope * abs(depth) if (z == tops[1] if raised else z == tops[0]) else 0
            for x, y in outline:
                p = Vector((x, y)) - middle
                p = middle + p * max(.05, 1 - shrink / max(1e-6, p.length))
                verts.append(tuple(at + right * p.x + up * p.y + out * z))
        ring = Vector((0, 0, 0)).to_2d()
        turn = sum((Vector(a) - ring).cross(Vector(b) - ring) for a, b in zip(outline, [*outline[1:], outline[0]]))
        faces = [list(range(n))[::-1], list(range(n, 2 * n))] + [[i, (i + 1) % n, (i + 1) % n + n, i + n] for i in range(n)]
        if turn < 0:
            faces = [f[::-1] for f in faces]
        entry = (np.array(verts), faces), finish or obj.data.materials[0].name, round
        self.twins.setdefault(obj.data.name, []).append(('add' if raised else 'cut', entry))
        return obj

    def fastener(self, obj, at, out, r=2.6, kind='hex', finish=None, sunk=.35, up=(0, 0, 1)):
        """A recessed screw or pin head that exists only in the bake; radii in millimetres."""
        up = up if abs(Vector(up).dot(Vector(out).normalized())) < .9 else (1, 0, 0)
        disc = lambda k, n, turn=0: [(k * cos(tau * i / n + turn), k * sin(tau * i / n + turn)) for i in range(n)]
        self.stamp(obj, at, out, up, disc(r * 1.16, 28), sunk + .5)
        head = {'pin': None, 'hex': disc(r * .52, 6, .4), 'slot': [(-r * .16, -r), (r * .16, -r), (r * .16, r), (-r * .16, r)],
                'torx': [(r * (.56 if i % 2 else .38) * cos(tau * i / 12), r * (.56 if i % 2 else .38) * sin(tau * i / 12)) for i in range(12)]}[kind]
        # The head is a ring of its own so its recess shows the bore, not the part behind.
        verts, faces = ring_mesh(disc(r, 28), head)
        out_, up_ = Vector(out).normalized(), Vector(up)
        up_ = (up_ - out_ * up_.dot(out_)).normalized()
        right, origin = up_.cross(out_), Vector(at) * 1000
        low, high = -sunk - .5, -sunk + .25
        world = [tuple(origin + right * x + up_ * y + out_ * (low + (high - low) * z)) for x, y, z in verts]
        entry = (np.array(world), faces), finish or obj.data.materials[0].name, .18
        self.twins.setdefault(obj.data.name, []).append(('add', entry))
        return obj

    def grooves(self, obj, at, out, up, count, pitch, size, depth=.5, raised=False, step=None, **how):
        """A row of equal slots or ribs; `size` is (across, up) and `step` its direction, across by default."""
        out, up = Vector(out).normalized(), Vector(up)
        up = (up - out * up.dot(out)).normalized()
        step = Vector(step).normalized() if step else up.cross(out)
        w, h = size
        r = min(w, h) * .45
        shape = [(x * (w / 2 - r) + r * cos(a), y * (h / 2 - r) + r * sin(a))
                 for x, y, start in ((1, 1, 0), (-1, 1, 1), (-1, -1, 2), (1, -1, 3)) for a in (tau / 4 * (start + i / 3) for i in range(4))]
        for i in range(count):
            self.stamp(obj, Vector(at) + step * (i - (count - 1) / 2) * pitch * .001, out, up, shape, depth, raised, **how)
        return obj

    def bands(self, obj, at, axis, r, width, depth=.5, count=1, pitch=0, raised=False, **how):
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
            faces = [[a * n + j, a * n + (j + 1) % n, (a + 1) % 4 * n + (j + 1) % n, (a + 1) % 4 * n + j] for a in range(4) for j in range(n)]
            volume = sum(Vector(verts[f[0]]).dot(Vector(verts[f[a]]).cross(Vector(verts[f[a + 1]]))) for f in faces for a in (1, 2))
            faces = faces if volume > 0 else [f[::-1] for f in faces]
            entry = (np.array(verts), faces), how.get('finish') or obj.data.materials[0].name, how.get('round', .15)
            self.twins.setdefault(obj.data.name, []).append(('add' if raised else 'cut', entry))
        return obj

    def flutes(self, obj, at, axis, r, count, size, depth=.5, **how):
        """Equal slots around a turned part, `size` (around, along) in millimetres."""
        axis = Vector(axis).normalized()
        side = axis.orthogonal().normalized()
        for i in range(count):
            out = side * cos(tau * i / count) + axis.cross(side) * sin(tau * i / count)
            self.grooves(obj, Vector(at) + out * r * .001, out, axis, 1, 0, size, depth, **how)
        return obj

    def taken(self, obj):
        finish = obj.data.materials[0].name if obj.data.materials else None
        found = self.sample(obj, False), finish, self.radius(obj)
        bpy.data.objects.remove(obj, do_unlink=True)
        return found

    def ink(self, obj, artwork):
        """Print or engrave artwork on a part's finish; its texels are never shared."""
        self.inks.setdefault(obj.data.materials[0].name, []).append(artwork)
        self.marked.add(obj.data.name)

    def engrave(self, obj, label, at, right, up, cap, face='stamp', color=None, depth=-1.3, align='CENTER',
                rough=.6, worn=.25, spacing=1.06):
        """Letter a surface; `at` is the middle of the text's cap height, in metres."""
        cap *= 1000
        canvas = Canvas(cap * (len(label) * .95 + 2), cap * 1.9, min(40, 60 / cap))
        canvas.text(label, {'CENTER': 0, 'LEFT': -canvas.w / 2 + cap, 'RIGHT': canvas.w / 2 - cap}[align], 0, cap, face,
                    align, spacing)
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
                mod.segments, mod.harden_normals = 1, False
            elif mod.type == 'WEIGHTED_NORMAL':
                mod.show_viewport = False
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
        kinds, owners = {}, []
        for name, (first, *_) in users.items():
            # A boolean cutter leaves an empty slot behind.
            assert len({m for m in first.data.materials if m}) == 1, (first.name, 'needs exactly one finish')
            verts, faces = self.sample(first, True)
            mesh = unwrap(verts, faces, CREASE)
            finish, middle = first.data.materials[0].name, verts.mean(0)
            alike = [k for k in kinds.setdefault((finish, str(faces)), [])
                     if np.allclose(k[0], verts - middle, atol=.012)]
            unique = name in self.marked or name in self.twins or first.get('unique')
            copies = alike if len(alike) >= VARIANTS and not unique else ()
            key = copies[len(self.parts) % VARIANTS][1] if copies else len(self.parts)
            part = Part(mesh, Matrix(), first.parent.name, key, 1, float(first.get('cage', 1.2)))
            if not copies:
                coord = grain(verts, faces)
                part.high = self.twin(first, coord)
                if not unique:
                    kinds[finish, str(faces)].append((verts - middle, key))
            self.parts.append(part)
            owners.append((part, users[name]))
        self.report(f'{len(self.parts)} parts, {len(self.owners())} baked')
        self.hide(owners)
        for part, objects in owners:
            scale = {}
            weight = self.weigh(objects[0].name)
            for face, chart in enumerate(part.mesh.charts):
                scale[chart] = scale.get(chart, False) or not self.unseen[id(part)][face]
            part.mesh.uvs = [[(u * (weight if scale[c] else .03), v * (weight if scale[c] else .03)) for u, v in uv]
                             for uv, c in zip(part.mesh.uvs, part.mesh.charts)]
        built = {name: make(self.inks.get(name, [])) for name, make in self.keys.items()}
        for part in self.owners():
            part.high = [(mesh, built[finish]) for mesh, finish in part.high]
        self.bake(self.apart)
        mat = self.material()
        for part, objects in owners:
            data = self.runtime(part, objects[0])
            for obj in objects:
                obj.data = data
                obj.modifiers.clear()
                if not data.materials:
                    data.materials.append(mat)
        self.report(f'{sum(len(p.data.polygons) for _, (p, *_) in owners)} triangles kept as parts')

    def hide(self, owners):
        """Mark faces without any line of sight out of their own rigid body."""
        self.unseen = {}
        bodies = {}
        for part, _ in owners:
            bodies.setdefault(part.group if part.group in self.apart else None, []).append(part)
        directions = sphere(48 if QUICK else 192)
        for parts in bodies.values():
            verts, faces, base = [], [], 0
            for part in parts:
                verts.append(part.mesh.verts)
                faces += [[base + v for v in f] for f in part.mesh.faces]
                base += len(part.mesh.verts)
            tree = BVHTree.FromPolygons(np.concatenate(verts).tolist(), faces)
            for part in parts:
                self.unseen[id(part)] = [not visible(tree, part.mesh.verts[f], directions) for f in part.mesh.faces]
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
        verts, pos, coord, seed, radius, faces, slots, normals, materials = [], [], [], [], [], [], [], [], {}
        base = 0
        for k, part in enumerate(parts):
            for j, (m, finish) in enumerate(part.high):
                verts.append(m.verts + offsets[k])
                pos.append(m.verts)
                coord.append(m.coord)
                seed.append(np.full(len(m.verts), k * .37 + j * .011 + .1))
                radius.append(np.full(len(m.verts), m.round))
                for f, row in zip(m.faces, corner_normals(m)):
                    faces.append([base + i for i in f])
                    normals += [tuple(n) for n in row]
                slots += [materials.setdefault(finish, len(materials))] * len(m.faces)
                base += len(m.verts)
        data = bpy.data.meshes.new('high')
        data.from_pydata(np.concatenate(verts).tolist(), [], faces, shade_flat=False)
        for key, value in (('pos', pos), ('coord', coord)):
            data.attributes.new(key, 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', np.concatenate(value).astype(np.float32).ravel())
        for key, value in (('seed', seed), ('round', radius)):
            data.attributes.new(key, 'FLOAT', 'POINT').data.foreach_set('value', np.concatenate(value).astype(np.float32))
        for mat in materials:
            data.materials.append(mat)
        data.polygons.foreach_set('material_index', slots)
        data.normals_split_custom_set(normals)
        return link('high', data), list(materials)


def join(objects, name):
    """Join finished parts into one draw without the faces nothing can see; vertex groups stay."""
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


def ring_mesh(outer, inner):
    """A capped disc on z 0..1 with an optional recess of the `inner` outline from the top."""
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
    order = [a + k for k in range(m)] if sum(inner[k][0] * inner[(k + 1) % m][1] - inner[k][1] * inner[(k + 1) % m][0] for k in range(m)) > 0 else [a + k for k in range(m)][::-1]
    faces += [[p, q, q + m, p + m][::-1] for p, q in zip(order, order[1:] + order[:1])]
    return verts, faces + [[k + m for k in order]]


def convex(face):
    """Whether a quad can be split along either diagonal."""
    v = [loop.vert.co for loop in face.loops]
    return all((v[i] - v[i - 1]).cross(v[(i + 1) % len(v)] - v[i]).dot(face.normal) > -1e-12 for i in range(len(v)))


def solid(verts, faces):
    """Faces with any area: booleans leave slivers, which have no normal."""
    return [f for f in faces if np.linalg.norm(newell(verts[f])) > 1e-6]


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
    assert faces, 'a recess removed its whole part'
    return verts, faces


def sphere(count):
    i = np.arange(count) + .5
    z, turn = 1 - 2 * i / count, i * 2.399963
    r = (1 - z * z) ** .5
    points = np.stack([r * np.cos(turn), r * np.sin(turn), z], 1)
    # Far-apart directions first: open faces then need only a ray or two.
    return points[np.argsort((np.arange(count) * 73) % count)]


def visible(tree, corners, directions):
    """Whether any sampled point of a face sees out of its body."""
    normal = np.cross(corners[1] - corners[0], corners[2] - corners[0])
    size = np.linalg.norm(normal)
    if size < 1e-9:
        return False
    normal /= size
    rays = [Vector(d) for d in (normal, *directions[directions @ normal > .02])]
    count = int(min(9, max(2, (size ** .5) / 3)))
    lift = Vector(normal * .02)
    for tri in triangulate(corners, list(range(len(corners)))):
        a, b, c = (corners[i] for i in tri)
        for i in range(count + 1):
            for j in range(count + 1 - i):
                u, v = .02 + .94 * i / count, .02 + .94 * j / count
                point = Vector(a + (b - a) * u + (c - a) * v) + lift
                for ray in rays:
                    if tree.ray_cast(point, ray)[0] is None:
                        return True
    return False
