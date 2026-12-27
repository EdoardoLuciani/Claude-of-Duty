"""Hard-surface parts for recipes drawn in game-basis millimetres: +X right, +Y up, +Z to the butt."""
import math

import bpy
from mathutils import Matrix, Vector

from common import active
from prop_kit.shapes import circle, fillet, rect
from weapon_kit.shapes import chamfered, skin

C = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))
SIGHT_HEIGHT = 26    # the folding irons' aim line above their rail


def solids(asset, body, black, steel):
    """The part builders of one recipe; parts default to its `body` pivot and two materials."""
    def loft(name, rings, mat=black, parent=body, bevel=.4):
        """Skin equal rings of (x, y, z) points."""
        data = bpy.data.meshes.new(name)
        data.from_pydata([C @ Vector(p) * .001 for ring in rings for p in ring], [], skin(len(rings[0]), len(rings)))
        o = bpy.data.objects.new(name, data)
        asset.objects.link(o)
        active(o)
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.mesh.normals_make_consistent(inside=False)
        bpy.ops.object.mode_set(mode='OBJECT')
        if mat:
            data.materials.append(mat)
        if parent:
            bpy.context.view_layer.update()
            o.parent, o.matrix_parent_inverse = parent, parent.matrix_world.inverted()
        if bevel:
            o.modifiers.new('Machined edge radius', 'BEVEL').width = bevel * .001
        return o

    def plate(name, x0, x1, outline, mat=black, parent=body, chamfer=.8, bevel=.4):
        """A side outline cut from stock between two depths, its rim broken at 45 degrees."""
        middle, width = (x0 + x1) / 2, abs(x1 - x0)
        return loft(name, [[(middle + dx, y, z) for z, y in row] for dx, row in chamfered(outline, width, chamfer)], mat, parent, bevel)

    def bar(name, z0, z1, section, mat=black, parent=body, chamfer=0, bevel=.4):
        """An (x, y) section run along the bore."""
        rows = chamfered(section, z1 - z0, chamfer) if chamfer else [(-(z1 - z0) / 2, section), ((z1 - z0) / 2, section)]
        return loft(name, [[(x, y, (z0 + z1) / 2 + dz) for x, y in row] for dz, row in rows], mat, parent, bevel)

    def box(name, at, size, mat=black, parent=body, chamfer=.6):
        (x, y, z), (w, h, d) = at, size
        return plate(name, x - w / 2, x + w / 2, rect(d, h, cx=z, cy=y), mat, parent, min(chamfer, w * .3, h * .3, d * .3))

    def turned(name, at, stations, mat=steel, parent=body, axis='Z', sides=24, bevel=.15):
        """A lathed part through `at`, from (offset, radius) stations along `axis`."""
        x, y, z = at
        place = {'X': lambda a, b, s: (x + s, y + a, z + b), 'Y': lambda a, b, s: (x + a, y + s, z + b), 'Z': lambda a, b, s: (x + a, y + b, z + s)}[axis]
        return loft(name, [[place(a, b, s) for a, b in circle(r, sides)] for s, r in stations], mat, parent, bevel)

    def cyl(name, at, r, length, mat=steel, parent=body, axis='Z', sides=24, chamfer=.4):
        half = length / 2
        return turned(name, at, [(-half, r - chamfer), (chamfer - half, r), (half - chamfer, r), (half, r - chamfer)], mat, parent, axis, sides)

    def cut(o, cutter):
        """Subtract ahead of the edge bevel, so an opening's rim catches light too."""
        active(o)
        mod = o.modifiers.new('Opening', 'BOOLEAN')
        mod.operation, mod.solver, mod.object = 'DIFFERENCE', 'EXACT', cutter
        o.modifiers.move(len(o.modifiers) - 1, 0)
        bpy.ops.object.modifier_apply(modifier=mod.name)
        bpy.data.objects.remove(cutter, do_unlink=True)
        assert o.data.polygons, (o.name, 'a cut removed the whole part')

    def solid(rings):
        return loft('CUT', rings, None, None, 0)

    def bore(o, at, stations, axis='Z', sides=20):
        cut(o, turned('CUT', at, stations, None, None, axis, sides, 0))

    def window(o, x0, x1, outline, r=1.5):
        """Cut a round-cornered side outline between two depths."""
        shape = fillet(outline, r, 3) if r else outline
        cut(o, solid([[(x, y, z) for z, y in shape] for x in (x0, x1)]))

    def notch(o, z0, z1, x0, x1, y0, y1):
        window(o, x0, x1, [(z0, y0), (z1, y0), (z1, y1), (z0, y1)], 0)

    def screw(name, side, off, z, y, r=3.4, mat=steel):
        cyl(name, (side * off, y, z), r, 4, mat, body, 'X', 16, .5)

    def rail_irons(parent, sight, top, rear, front):
        """Folding aperture and hooded post, clamped to a rail of contact height `top`."""
        for z, end in ((rear, 1), (front, -1)):
            foot = [(-10.8, 0), (-10.8, 5), (-7, 8.4), (8, 8.4), (10.8, 5), (10.8, 0)]
            plate('Iron rail foot', -11.6, 11.6, [(z + end * a, top + b) for a, b in foot], black, parent, 1)
            for side in (-1, 1):
                plate('Iron rail clamp', side * 9.4, side * 13.2, [(z - 8, top - 5.4), (z + 8, top - 5.4), (z + 8, top + 4), (z - 8, top + 4)], black, parent, 1.4)
                turned('Iron hinge drum', (0, top + 8.4, z + end * 2.4), [(side * 4.4, 7.2), (side * 10, 7.2), (side * 11, 6.2)], black, parent, 'X', 20)
            cyl('Iron cross bolt', (0, top + 2.4, z - end * 6.4), 1.9, 28, steel, parent, 'X', 12)
        leaf = [(-4.2, 7), (-3, 11), (-2.6, 17)] + [(-4 * math.sin(a), 26 - 4 * math.cos(a)) for a in (math.radians(42 + 276 * i / 26) for i in range(27))] + [(2.6, 17), (3, 11), (4.2, 7)]
        aperture = bar('Rear aperture', rear - 1.6, rear + 1.6, [(x, top + y) for x, y in leaf], sight, parent, .5, .2)
        bore(aperture, (0, top + SIGHT_HEIGHT, rear), [(-9, 1.2), (9, 1.2)], sides=24)
        hood = [(-4.4, 7), (-3.4, 12), (-3.6, 17)] + [(-9 * math.sin(a), 26 - 9 * math.cos(a)) for a in (math.radians(22 + 316 * i / 18) for i in range(19))] + [(3.6, 17), (3.4, 12), (4.4, 7)]
        ears = bar('Front sight hood', front - 2.6, front + 2.6, [(x, top + y) for x, y in hood], black, parent, .7)
        bore(ears, (0, top + SIGHT_HEIGHT, front), [(-9, 7.2), (9, 7.2)], sides=28)
        box('Front sight post', (0, top + SIGHT_HEIGHT - 4.6, front), (1.8, 9.2, 2), steel, parent, 0)

    return loft, plate, bar, box, turned, cyl, cut, solid, bore, window, notch, screw, rail_irons
