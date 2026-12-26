"""What every attachment recipe shares: an empty scene, parts and details in millimetres, and the export.

+Y points forward and +Z up, with the origin at the mounting datum. `finish` bakes the parts into one
mesh with one material; an optic's glass stays a second, transparent mesh."""
from math import copysign, cos, sin, tau
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

import picatinny
from attachment_source import surface
from prop_kit.bake import export, output
from prop_kit.finishes import Canvas, Ink
from prop_kit.shapes import extrude, frame, stack
from weapon_kit.bake import Workshop, facing, join

ROOT = Path(__file__).resolve().parents[3]
FORWARD, BACK, RIGHT, LEFT, UP, DOWN = (0, 1, 0), (0, -1, 0), (1, 0, 0), (-1, 0, 0), (0, 0, 1), (0, 0, -1)
# Local (across, up, along) axes of an outline extruded or revolved along each axis.
FRAMES = {'x': ((0, 1, 0), (0, 0, 1), (1, 0, 0)), 'y': ((1, 0, 0), (0, 0, 1), (0, 1, 0)), 'z': ((1, 0, 0), (0, 1, 0), (0, 0, 1))}


def turned(axis, at=(0, 0, 0)):
    """Placement of a shape built along +Z so that it runs along `axis`: a letter or a direction."""
    if axis in FRAMES:
        across, up, along = map(Vector, FRAMES[axis])
    else:
        across, up, along = facing(axis, UP if abs(Vector(axis).normalized().z) < .9 else FORWARD)
    return Matrix.Translation(Vector(at)) @ Matrix((across, up, along)).transposed().to_4x4()


def revolve(profile, n, axis='y', at=(0, 0, 0), closed=False, turn=None, start=0, caps=(True, True)):
    """Revolve (along, radius) points around `axis`. A `closed` profile makes a tube; without `caps` an open one is
    only a skin. `turn(angle, r, along)` may modulate the radius."""
    turn = turn or (lambda a, r, y: r)
    angles = [start + tau * i / n for i in range(n)]
    rings = [[(turn(a, r, y) * cos(a), turn(a, r, y) * sin(a), y) for a in angles] for y, r in profile]
    return stack(rings, caps, closed, (0, 0, 1)).moved(turned(axis, at)).outward()


def plate(outline, low, high, axis='x', at=(0, 0, 0)):
    """Extrude a counter-clockwise outline along `axis`, between two stations. An 'x' plate's outline is
    (y, z), a 'y' plate's (x, z) and a 'z' plate's (x, y)."""
    return extrude(outline, high - low).placed((0, 0, low)).moved(turned(axis, at)).outward()


def loft(rings):
    """A closed skin through equal rings of points."""
    return stack(rings).outward()


def block(low, high):
    return plate([(low[0], low[1]), (high[0], low[1]), (high[0], high[1]), (low[0], high[1])], low[2], high[2], 'z')


def rail(low, high, clearance=.1):
    """The swept Picatinny head and neck, with its top flat on z = 0: cut it out of a clamp."""
    return plate([(x * 1000 + copysign(clearance, x), z * 1000) for x, z in picatinny.section(bottom=-.030)], low, high, 'y')


def clipped(outline, edge):
    """The part of a convex outline inside another, or nothing when only a sliver is left."""
    for a, b in zip(edge, edge[1:] + edge[:1]):
        depth = [(b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) for p in outline]
        kept = []
        for p, q, d, e in zip(outline, outline[1:] + outline[:1], depth, depth[1:] + depth[:1]):
            kept += [p] * (d >= 0)
            if d * e < 0:
                kept.append(tuple(u + (v - u) * d / (d - e) for u, v in zip(p, q)))
        outline = kept
        if len(outline) < 3:
            return []
    area = sum(p[0] * q[1] - p[1] * q[0] for p, q in zip(outline, outline[1:] + outline[:1])) / 2
    return outline if area > .3 else []


class Attachment:
    """`size` is the atlas in pixels; `finishes` maps names to bake graphs and `density` part name
    prefixes to texel shares."""

    def __init__(self, id, size, finishes, density={}):
        self.id = id
        self.out = output(ROOT / '.cache/blender/attachments' / id)
        (self.out / 'textures').mkdir(exist_ok=True)
        bpy.ops.wm.read_factory_settings(use_empty=True)
        self.scene = bpy.context.scene
        self.scene.unit_settings.system = 'METRIC'
        self.collection = bpy.data.collections.new('parts')
        self.scene.collection.children.link(self.collection)
        self.root = self.empty('ATTACHMENT_' + id, None)
        self.shop = Workshop(id, self.out / 'textures', size, density=density)
        self.mats = {name: self.shop.finish(name, make) for name, make in finishes.items()}
        self.parts, self.lenses = {}, []

    def empty(self, name, at=(0, 0, 0)):
        obj = bpy.data.objects.new(name, None)
        self.scene.collection.objects.link(obj)
        if at is not None:
            obj.parent, obj.location, obj.empty_display_size = self.root, Vector(at) * .001, .006
        return obj

    def mesh(self, name, shape, material, collection):
        data = bpy.data.meshes.new(name)
        data.from_pydata([tuple(v * .001) for v in shape.verts], [], shape.faces)
        data.materials.append(material)
        obj = bpy.data.objects.new(name, data)
        collection.objects.link(obj)
        obj.parent = self.root
        return obj

    # ---------------------------------------------------------------- authoring
    def add(self, name, shape, finish, bevel=0):
        """A part from a closed shape. A bevel of .7 or more keeps one real chamfer; less only rounds the bake."""
        obj = self.mesh(name, shape, self.mats[finish], self.collection)
        if bevel:
            obj.modifiers.new('Edge radius', 'BEVEL').width = bevel * .001
        self.parts[name] = obj
        return obj

    def repeat(self, name, source, at=(0, 0, 0), rot=(0, 0, 0)):
        """Another instance of a part, moved by `at` and turned about the origin; both share one bake."""
        obj = self.parts[source].copy()
        self.collection.objects.link(obj)
        obj.name, obj.matrix_local = name, Matrix.Scale(.001, 4) @ frame(at, rot) @ Matrix.Scale(1000, 4)
        self.parts[name] = obj

    def glass(self, name, shape, prefix, color):
        """A lens; the game finds its material by `prefix` and sets the opacity."""
        name = f'{prefix} | {name}'
        mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
        mat.use_nodes = True
        shader = mat.node_tree.nodes['Principled BSDF']
        for key, value in {'Base Color': (*color, 1), 'Roughness': .04, 'Alpha': .13}.items():
            shader.inputs[key].default_value = value
        self.lenses.append(self.mesh(name, shape, mat, self.scene.collection))

    # Details below exist only in the bake. `out` is the way the detailed surface faces.
    def stamp(self, name, at, out, up, outline, depth, dark=False, finish=None, **how):
        """Press (or raise) an outline; a `dark` recess is convex and blackened."""
        self.shop.stamp(self.parts[name], Vector(at) * .001, out, up, outline, depth, finish=finish, **how)
        if dark:
            size = 2 * max(abs(c) for p in outline for c in p) + .4
            canvas = Canvas(size, size, min(40, 120 / size))
            canvas.polygon(outline)
            self.shade(name, canvas, at, out, up, finish)

    def screw(self, name, at, out, r, kind='hex', finish=None, sunk=.35, up=UP):
        """A screw head whose recess is blackened, as grime and shadow leave it."""
        self.shop.fastener(self.parts[name], Vector(at) * .001, out, r, kind, finish, sunk, up)
        canvas = Canvas(r * 2.2, r * 2.2, min(40, 60 / r))
        if kind == 'slot':
            canvas.rect(0, 0, r * .32, r * 2)
        elif kind != 'pin':
            canvas.disc(0, 0, r * .47)
        self.shade(name, canvas, at, out, up if abs(Vector(up).dot(Vector(out).normalized())) < .9 else RIGHT, finish)

    def shade(self, name, canvas, at, out, up, finish=None):
        """Blacken a recess, on a detail of another `finish` if given."""
        right, up, _ = facing(out, up)
        ink = Ink(canvas, tuple(at), tuple(right), tuple(up), (.003, .003, .004), .8, 0, 0, reach=1.6)
        self.shop.inks.setdefault(finish or self.parts[name].data.materials[0].name, []).append(ink)
        self.shop.marked.add(self.parts[name].data.name)

    def rows(self, name, at, out, up, count, pitch, size, depth=.5, **how):
        self.shop.grooves(self.parts[name], Vector(at) * .001, out, up, count, pitch, size, depth, **how)

    def bands(self, name, at, r, width, depth=.5, count=1, pitch=0, axis=FORWARD, **how):
        self.shop.bands(self.parts[name], Vector(at) * .001, axis, r, width, depth, count, pitch, **how)

    def sleeve(self, name, profile, n=128, axis='y', at=(0, 0, 0), turn=None, cut=False, round=.15, finish=None):
        """Lay a finely turned skin over a part: welds, knurling. Its closed (along, radius) profile may
        stand a little proud of the part, or `cut` a ring out of it."""
        shape = revolve(profile, n, axis, at, True, turn)
        self.shop.twin_shape(self.parts[name], not cut, shape.verts, shape.faces, round, finish)

    def knurl(self, name, low, high, r, ribs, depth=.35, axis='y', at=(0, 0, 0), **how):
        """Straight knurling around `axis`, its crests `depth` above radius `r`."""
        ridge = lambda a, k, y: k + depth * abs(cos(a * ribs / 2)) if k > r - .1 else k
        self.sleeve(name, [(low, r - .8), (low, r), (high, r), (high, r - .8)], ribs * 6, axis, at, ridge, **how)

    def text(self, name, label, at, out, up, cap, color=None, depth=-1.3, **how):
        right, up, _ = facing(out, up)
        self.shop.engrave(self.parts[name], label, Vector(at) * .001, right, up, cap * .001, color=color, depth=depth, **how)

    def art(self, name, canvas, at, out, up, color, **how):
        """Artwork on a flat face, centred on `at`."""
        right, up, _ = facing(out, up)
        self.shop.ink(self.parts[name], Ink(canvas, tuple(at), tuple(right), tuple(up), color, **{'reach': 3, **how}))

    def wrap(self, name, canvas, at, out, axis, r, color, **how):
        """Artwork rolled around `axis` through `at` at radius `r`, its middle facing `out`."""
        self.shop.ink(self.parts[name], Ink(canvas, tuple(at), tuple(out), tuple(axis), color, wrap=r, **how))

    # ----------------------------------------------------------------- products
    def finish(self, **sockets):
        """Bake, join and export, with an empty node for every socket."""
        for name, at in sockets.items():
            self.empty(name, at)
        self.shop.run(self.collection)
        self.body = join(list(self.parts.values()), self.id + '_body')
        for name in {lens.data.materials[0].name for lens in self.lenses}:
            join_lenses([lens for lens in self.lenses if lens.data.materials[0].name == name], self.id + '_glass')
        export(self.out, self.id, [self.root, *self.root.children])
        corners = [self.body.matrix_world @ Vector(c) * 1000 for c in self.body.bound_box]
        low, high = ([round(pick(c[i] for c in corners), 2) for i in range(3)] for pick in (min, max))
        print(f'ATTACHMENT_OK {self.id}: {len(self.body.data.polygons)} triangles, {low} to {high} mm', flush=True)

    def clear_bore(self, r, length):
        """The finished part must be exactly `length` long with an open bore of radius `r`."""
        box = [c[1] * 1000 for c in self.body.bound_box]
        assert abs(min(box)) < .01 and abs(max(box) - length) < .01, (self.id, 'length', min(box), max(box))
        tree = surface([self.body])
        for k in (0, .5, 1):
            for i in range(32):
                a = tau * i / 32
                origin = Vector((r * k * cos(a), -1, r * k * sin(a))) * .001
                assert tree.ray_cast(origin, FORWARD, length * .001 + .002)[0] is None, (self.id, 'bore obstructed')


def join_lenses(lenses, name):
    with bpy.context.temp_override(active_object=lenses[0], selected_editable_objects=lenses):
        bpy.ops.object.join()
    lenses[0].name = name


__all__ = ['Attachment', 'Canvas', 'BACK', 'DOWN', 'FORWARD', 'LEFT', 'RIGHT', 'UP', 'block', 'clipped', 'loft', 'plate', 'rail', 'revolve', 'turned']
