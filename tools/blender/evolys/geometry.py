"""EVOLYS shapes in game-basis millimetres: +X right, +Y up, +Z to the butt, bore on Y 75.

Side outlines are (z, y) pairs read off FN America's side renders at one uniform scale; the right
side comes from the rear three-quarter render, squared up on the features both sides share."""
import math

import bpy
from mathutils import Matrix, Vector

import picatinny
from prop_kit.shapes import circle, fillet, rect
from weapon_kit.shapes import chamfered, eased, skin, squircle

C = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))

BORE = 75
FACE, CROWN = -106.7, -512.7                    # the 406 mm barrel's two ends
MUZZLE = -574.6                                 # the flash hider, clipped onto the crown
RAIL_TOP, SLOT_ONE = 130.42, 105 - 30 * 10.05   # contact plane and the groove the top rail counts from
LOWER_RAIL = 16.59                              # contact plane under the handguard
FEED = -105.5                                   # where the belt's rounds stand along the bore
HINGE = (-40, 60, -176.5)
KNOB = (84.5, -172)                             # the charging knob's axis, (y, z)
STOCK = 49.7                                    # the stock is drawn out this far past FN's render

# Half sections, (across, up) from the top down.
WALL = [(13, 121), (17, 121), (21, 117), (21, 95.5), (24.5, 84), (24.5, 70.5), (21.5, 64.5), (24, 51), (24, 38), (21, 33), (21, 14)]
CHARGING_WALL = [(13, 121), (17, 121), (21, 117), (21, 95.5), (24.5, 92), (24.5, 75), (22.5, 73), (21.3, 62), (22.3, 59.5), (24, 54), (24, 46), (21.3, 37), (21.3, 14)]
GUARD = [(12.5, 121), (15.5, 113.5), (24.5, 87), (24.5, 68), (15.5, 39), (14, 34), (14, 29.5)]


def slope(y):
    """Where the handguard's lower flank stands at a height."""
    return 24.5 - (68 - y) * 9 / 29


def creased(section, width=.55):
    """A narrow flat along each fold, so that wide shallow facets shade flat right up to it."""
    out = []
    for a, b, c in zip(section[-1:] + section[:-1], section, section[1:] + section[:1]):
        out += [tuple(Vector(b).lerp(Vector(end), width / (Vector(end) - Vector(b)).length)) for end in (a, c)]
    return out


def build_geometry(asset, rigid, mats):
    """Author every part under the `rigid` pivots, by name; returns the belt's (parts, tab)."""
    tan, black, steel, sight, bright, rubber, canvas, webbing, brass, copper, nickel, earth = (
        mats[k] for k in ('tan', 'black', 'steel', 'sight', 'bright', 'rubber', 'canvas', 'webbing', 'brass', 'copper', 'nickel', 'earth'))
    body, guard, stock, irons = (rigid[k] for k in ('receiver', 'handguard', 'stock', 'IRON_sights'))

    # ------------------------------------------------------------ primitives
    def active(o):
        bpy.ops.object.select_all(action='DESELECT')
        o.select_set(True)
        bpy.context.view_layer.objects.active = o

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
            mod = o.modifiers.new('Machined edge radius', 'BEVEL')
            mod.width, mod.segments = bevel * .001, 1
        return o

    def plate(name, x0, x1, outline, mat=black, parent=body, chamfer=.8, bevel=.4):
        """A side outline cut from stock between two depths, its rim broken at 45 degrees."""
        middle, width = (x0 + x1) / 2, abs(x1 - x0)
        return loft(name, [[(middle + dx, y, z) for z, y in row] for dx, row in chamfered(outline, width, chamfer)], mat, parent, bevel)

    def bar(name, z0, z1, section, mat=black, parent=body, chamfer=0, bevel=.4):
        """An (x, y) section run along the bore."""
        rows = chamfered(section, z1 - z0, chamfer) if chamfer else [(-(z1 - z0) / 2, section), ((z1 - z0) / 2, section)]
        return loft(name, [[(x, y, (z0 + z1) / 2 + dz) for x, y in row] for dz, row in rows], mat, parent, bevel)

    def flank(name, side, inner, outer, outline, mat=black, parent=body, bevel=.4):
        """A plate whose two faces follow (y) -> across functions."""
        return loft(name, [[(side * at(y), y, z) for z, y in outline] for at in (inner, outer)], mat, parent, bevel)

    def box(name, at, size, mat=black, parent=body, chamfer=.6, bevel=.4):
        (x, y, z), (w, h, d) = at, size
        return plate(name, x - w / 2, x + w / 2, [(z + a * d / 2, y + b * h / 2) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))],
                     mat, parent, min(chamfer, w * .3, h * .3, d * .3), bevel)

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
        while o.modifiers.find(mod.name):
            bpy.ops.object.modifier_move_up(modifier=mod.name)
        bpy.ops.object.modifier_apply(modifier=mod.name)
        bpy.data.objects.remove(cutter, do_unlink=True)
        assert o.data.polygons, (o.name, 'a cut removed the whole part')

    def solid(rings):
        return loft('CUT', rings, None, None, 0)

    def window(o, x0, x1, outline, r=1.5):
        """Cut a round-cornered side outline between two depths."""
        shape = fillet(outline, r, 3) if r else outline
        cut(o, solid([[(x, y, z) for z, y in shape] for x in (x0, x1)]))

    def notch(o, z0, z1, x0, x1, y0, y1):
        window(o, x0, x1, [(z0, y0), (z1, y0), (z1, y1), (z0, y1)], 0)

    def belt_mouth():
        """The 45-degree path of the belt, a hand's breadth wider than its rounds."""
        t, n, middle = Vector((.7071, .7071)), Vector((-.7071, .7071)), Vector((-26, 71))
        ring = [middle + t * a + n * b for a, b in ((-48, -10.5), (22, -10.5), (22, 10.5), (-48, 10.5))]
        return solid([[(p.x, p.y, FEED + dz) for p in ring] for dz in (-41, 48.5)])

    def screw(name, side, off, z, y, r=3.4, mat=steel, parent=body):
        cyl(name, (side * off, y, z), r, 4, mat, parent, 'X', 16, .5)

    # -------------------------------------------------------------- receiver
    receiver = bar('Receiver body', -232, 104, creased([(-x, y) for x, y in WALL] + CHARGING_WALL[::-1]), tan)
    # Its belly steps up for the belt cradle and round the polymer trigger housing.
    window(receiver, -40, 40, [(-240, 10), (-150, 10), (-150, 30), (-240, 30)], 0)
    window(receiver, -40, 40, [(-151, 10), (-53, 10), (-53, 20), (-151, 20)], 0)
    window(receiver, -40, 40, [(-41, 10), (-41, 13.5), (-25, 29), (76, 29), (91, 14.5), (91, 10)], 0)
    notch(receiver, -159, -56, -40, -7, 57.5, 114.5)
    cut(receiver, belt_mouth())
    # Hinge side: the open pocket and the long scoop that runs up onto the hinge lug.
    window(receiver, -30, -11, [(-207.5, 86.5), (-185, 86.5), (-185, 111.5), (-207.5, 111.5)], 1)
    scoop = [(-229, 71.5), (-229, 85.5), (-210, 85.5), (-207, 83.5), (-196, 83.5), (-189, 79), (-196, 73), (-209, 71.5)]
    window(receiver, -40, -19, scoop)
    # Charging side: the handle's track, twin lightening pockets, two windows and the forward recess.
    notch(receiver, -240, 96, 21, 30, 80.3, 88.3)
    for z in (-157.5, -183.5):
        window(receiver, 11, 30, [(z, 97), (z + 23.5, 97), (z + 23.5, 112), (z, 112)], 1.2)
    window(receiver, 9, 40, [(-101, 93.5), (-67.5, 93.5), (-67.5, 110), (-101, 110)], .8)
    port = [(-147, 57.5), (-51, 57.5), (-51, 71), (-147, 71)]
    window(receiver, 5, 40, port, 2)
    window(receiver, 20, 40, [(-240, 74), (-209, 74), (-209, 86), (-240, 86)], 1)

    # Raised lands, all welded into the same forging.
    land = lambda name, side, off, outline, chamfer=1, base=18: plate(name, side * base, side * off, outline, tan, body, chamfer)
    land('Rear shoulder land', -1, 23.6, [(82, 117), (86.5, 92.5), (104, 92.5), (104, 117)])
    land('Latch land', -1, 24.2, [(-60, 103), (-50, 103), (-50, 117), (-60, 117)])
    land('Feed end block', -1, 24.7, [(-53, 14.5), (-53, 69), (-37, 69), (-33.5, 64), (-33.5, 40), (-41, 33), (-41, 14.5)], 1.5)
    for z in (-27, 78):
        land('Cross bolt boss', -1, 24.8, [(z - 7, 51), (z - 7, 65), (z - 4.5, 69.8), (z, 71.8), (z + 4.5, 69.8), (z + 7, 65), (z + 7, 51)], .8)
        screw('Cross bolt', -1, 23.8, z, 64)
    housing = land('Ejection housing', 1, 26, [(-158, 45.5), (-158, 74), (-20, 74), (-11, 61), (-19, 54), (-19, 46.5), (-59, 46.5), (-59, 40), (-127, 40), (-127, 45.5)], 2.2)
    # Spent cases leave over a sloped sill.
    lip = lambda drop, inset: fillet([(-147 + inset, 57.5 - drop), (-51, 57.5 - drop), (-51, 71), (-147 + inset, 71)], 2, 3)
    cut(housing, solid([[(x, y, z) for z, y in ring] for x, ring in ((17, lip(0, 0)), (26.4, lip(4, -1.5)))]))
    plate('Port dark throat', 3.5, 6, [(-149, 56), (-49, 56), (-49, 73), (-149, 73)], black, body, 0)
    plate('Case deflector', 23, 31.5, [(-14, 59), (-20.5, 69.5), (-57, 69.5), (-57, 64.5), (-50.5, 57), (-18, 57)], black, body, 1.6)
    frame = land('Sight window housing', 1, 25, [(-41, 92.5), (-45, 117), (-113, 117), (-113, 92.5)], 1.6)
    window(frame, 15, 40, [(-101, 93.5), (-67.5, 93.5), (-67.5, 110), (-101, 110)], .8)
    ears = [(-104.5, 93), (-104.5, 101.5), (-110, 103), (-110, 111), (-107, 113.5), (-55, 113.5), (-52, 111), (-52, 103), (-61, 101.5), (-61, 93),
            (-66.5, 93), (-66.5, 110.5), (-101.5, 110.5), (-101.5, 93)]
    plate('Window frame', 21, 26, ears, black, body, .6)
    plate('Window dark throat', 7.5, 10, [(-103, 92), (-66, 92), (-66, 112), (-103, 112)], black, body, 0)
    for z in (-106, -56.5):
        screw('Window screw', 1, 26, z, 107.3, 3)
    for z in (82, 14, -52, -120):
        land('Rail screw ramp', 1, 25, [(z + 12, 101), (z + 2, 101), (z - 9, 92), (z + 8, 92)], .8)
        screw('Rail screw', 1, 24.6, z, 96, 3)
    boss = land('Folding handle land', 1, 26.5, fillet([(-229, 88.5), (-205, 88.5), (-205, 110), (-229, 110)], 3.5, 2), 1.2)
    window(boss, 20, 40, [(-222, 92), (-213.5, 92), (-213.5, 104), (-222, 104)], 2)
    land('Handle stop shelf', 1, 35, [(-206, 71.5), (-173, 71.5), (-173, 77.5), (-206, 77.5)], 1.2)
    plate('Handle stop', 22, 33, [(-206, 77.5), (-190, 77.5), (-190, 86), (-194, 91.5), (-206, 91.5)], black, body, 1)
    mount = land('Pouch latch land', 1, 25.6, [(-38, 17), (-38, 41), (-59, 41), (-59, 17)], 1.4)
    notch(mount, -62, -41, 23.6, 40, 27.5, 31.5)
    screw('Pouch latch button', 1, 24.6, -55, 29.5, 2.6, black)
    land('Side mount', 1, 26.2, fillet([(-59, 16.5), (-59, 42), (-135.5, 42), (-135.5, 16.5)], 2, 1), 1)
    land('Side mount face', 1, 28.4, [(-76, 25), (-79, 25), (-79, 18.5), (-126, 18.5), (-126, 25), (-129, 25), (-129, 34), (-126, 34), (-126, 41), (-79, 41), (-79, 34), (-76, 34)], .8)
    for z in (-72.5, -132.5):
        for y in (22, 37):
            screw('Side mount screw', 1, 27, z, y, 3)
    for points in ([(89, 38.5), (79, 47), (65.5, 47), (65.5, 41), (69.5, 33.5), (86, 33.5)], [(-14, 38.5), (-25, 46.5), (-38.5, 46.5), (-35, 34), (-18, 34)],
                   [(-138, 34), (-141, 46), (-151, 46), (-149, 38), (-144, 34)], [(-177, 34), (-187, 46), (-203.5, 46), (-197, 34)]):
        plate('Receiver cap', 19, 25.6, points, black, body, 1)

    # Hinge lug: a shelf under the rail, a post, and the lug the scoop runs out through.
    shelf = [(-13, -206), (-20.5, -206), (-39, -177), (-41, -173), (-41, -151), (-31, -151), (-31, -141), (-21, -131), (-13, -131)]
    loft('Hinge shelf', [[(x, y, z) for x, z in shelf] for y in (112.5, 119.5)], tan, body, .8)
    plate('Hinge post', -16, -39.5, [(-185, 84), (-178.6, 84), (-178.6, 113), (-185, 113)], tan, body, .8)
    lug = loft('Hinge lug', [[(-16, y0, z), (-x, y0, z), (-x, y1, z), (-16, y1, z)] for z, x, y0, y1 in
                             ((-212, 24, 71, 86.5), (-201, 26, 71, 86.5), (-190, 36, 70.5, 87), (-187, 38, 70, 87.5), (-178.6, 38, 70, 87.5))], tan, body, .8)
    window(lug, -60, -19, scoop)
    eye = plate('Sling socket land', -17, -28.5, fillet([(-219.5, 49.5), (-193, 49.5), (-187.5, 56), (-188.5, 69), (-219.5, 69)], 2, 2), tan, body, 1.2)
    window(eye, -40, -22, [(-216.3, 55), (-203, 55), (-203, 67.3), (-216.3, 67.3)], 1.6)
    plate('Sling socket cup', -20, -22.4, [(-217, 54), (-202, 54), (-202, 68), (-217, 68)], black, body, 0)
    screw('Hinge lug screw', -1, 27.6, -193.5, 60, 3.8)
    screw('Hinge lug bolt', -1, 25.2, -217, 97.5, 4.4)
    plate('Barrel lock wedge', -16, -26.8, [(-232, 57.5), (-187, 57.5), (-187, 38), (-194, 30.5), (-221, 30.5), (-226, 36), (-227, 44), (-232, 52)], tan, body, 2.6)
    plate('Cradle stay', -16, -38, [(-176.5, 32), (-176.5, 55), (-173, 58), (-169, 62), (-152.5, 62), (-151.5, 54.5), (-163.5, 54.5), (-163.5, 32)], tan, body, 1.2)
    screw('Cradle stay latch', -1, 36.5, -170, 34.5, 2.4, black)
    # Belt cradle: a rimmed bowl with a bulge that carries the hanging rounds past the magazine well.
    cradle = plate('Belt cradle', -16, -48, fillet([(-156, 55), (-156, 20), (-48, 20), (-48, 55)], [0, 13, 13, 0], 3), tan, body, 1.2)
    window(cradle, -60, -27, [(-149.5, 70), (-149.5, 26), (-54, 26), (-54, 70)], [0, 9, 9, 0])
    window(cradle, -60, -18, [(-140, 27), (-129, 27), (-129, 49), (-140, 49)], 1.5)
    bulge = plate('Cradle bulge', -22, -43.5, fillet([(-126, 52), (-126, 21), (-75, 21), (-75, 52)], 7, 3), tan, body, 3)
    for part in (cradle, bulge):
        cut(part, belt_mouth())
    # The dovetail the pouch slides into.
    hooks = [(-135.5, 21), (-135.5, 10.5), (-128, 4), (-125.5, 6), (-131, 11), (-131, 15), (-87, 15), (-87, 11), (-92, 6), (-89.5, 4), (-82, 10.5), (-82, 21)]
    plate('Pouch dovetail', -15, 17, hooks, tan, body, .5)

    # Feed tray, seen with the cover open; its belt path is the same 45-degree cut.
    back = box('Feed back wall', (-9, 86, -105), (4, 52, 100), steel, chamfer=0)
    tray = plate('Feed tray', -21, -40, [(-175.5, 60.5), (-175.5, 66), (-160, 68.5), (-42.5, 68.5), (-42.5, 54.5), (-150, 54.5), (-152, 60.5)], black, body, .8)
    for part in (back, tray):
        cut(part, belt_mouth())
    for z in (-162, -51.5):
        plate('Feed guide', -11, -27, [(z - 4, 60), (z + 4, 60), (z + 4, 104), (z - 4, 104)], steel, body, 1)
    box('Bolt track', (-14, 101, -105), (9, 6, 98), steel)
    cyl('Hinge pin', (HINGE[0] + 3.5, 90, HINGE[2] + 1.5), 2.2, 45, steel, axis='Y', sides=12)

    # Rear plate, takedown pins and selectors.
    rear = plate('Rear plate', -22.5, 22.5, [(104, 14.5), (104, 121.5), (107.5, 121.5), (117, 109.5), (117, 94), (119.5, 91), (119.5, 40), (108.5, 15.5)], black, body, 3)
    window(rear, -40, 40, [(109.8, 98.5), (114.4, 98.5), (114.4, 107), (109.8, 107)], 2)
    plate('Rear pin plate', -17, -25, [(87.5, 22), (92.5, 28.6), (107.5, 28.6), (107.5, 15.5), (92.5, 15.5)], black, body, .8)
    turned('Takedown knob', (-20, 102.5, 96.5), [(0, 5), (-3, 5), (-3, 8.4), (-4, 8.9), (-9.6, 8.9), (-10.4, 8.2)], black, axis='X')
    for y in (102.5, 22.3):
        screw('Rear pin', 1, 22.6, 96.5, y, 3.8)
    screw('Rear pin', -1, 25, 97, 22.3, 4)
    for side in (-1, 1):
        turned('Selector drum', (0, 32, 20), [(side * 18, 6.6), (side * 27.4, 6.6), (side * 28.6, 5.4)], black, axis='X', sides=20)
        lever = [(16, 26.6), (22, 27.8), (29, 29), (35.3, 29.2), (36.3, 32), (34, 34.8), (31, 35.6), (26, 33.6), (22, 37.6)]
        plate('Selector lever', side * 22.4, side * 27, lever, black, body, 1.2)

    # ---------------------------------------------- trigger housing and grip
    module = [(-25, 29.6), (76, 29.6), (91, 14.4), (88, 12.3), (62, 12), (54.5, 9), (51, 3.5), (50.2, -4), (12, -9.5), (6.2, -8.3), (3.4, -3.2), (-.6, 1.9), (-5.8, 5.4), (-11, 7.5),
              (-16.4, 8.6), (-54, 8.6), (-56, 10), (-56, 13.8), (-41, 13.8)]
    plate('Lower trigger module', -19.8, 19.8, module, black, body, 2)
    inner = eased([(-47.2, 1), (-47.2, -7.5), (-46.5, -12), (-43.7, -16.4), (-39.8, -20.4), (-34.8, -22.7), (-28.3, -23.2), (-20.3, -24.4), (-13.9, -25.9), (-8.9, -26.9), (-2.4, -26.9),
                   (3.1, -24.7), (7, -20.9), (8.5, -16.4), (8, -12.5), (5.5, -8), (2.6, -3), (-1.4, 1.5), (-6.4, 5), (-11.4, 7), (-16.4, 8.2), (-40.3, 8.2), (-45.4, 5.4)], 2, True)
    outer = eased([(-6.5, 12), (3, 6), (14, -8), (17, -23.4), (10, -24.4), (3.6, -27.9), (0, -29.6), (-6.4, -29.9), (-13.9, -29.1), (-21.3, -27.4), (-33.8, -26.2), (-39.8, -24.9), (-45.7, -20.9), (-49.7, -15.4),
                   (-51.4, -9.5), (-52, 0), (-52.6, 13)], 2)
    arch = plate('Curved trigger guard', -8.6, 8.6, outer, black, body, 2)
    window(arch, -40, 40, inner, 0)
    # The hand reads the grip's section, so it is a loft: flat-sided, round-cornered, raked, with a toe.
    stations = eased([(12, 12, 6, 62, 15.5), (0, 0, 7.5, 50.4, 15.6), (-12, -12, 8.5, 54, 16), (-23, -23, 15.5, 59.6, 16.6), (-34, -32, 23.4, 65, 17), (-47, -43.5, 29.8, 71.6, 17.2),
                      (-60, -54.5, 36.2, 77.6, 17.2), (-72, -64.5, 41.6, 83.4, 17.2), (-81, -72, 44.6, 88, 17.2), (-86, -75.5, 42, 90.6, 17.4), (-90, -78.5, 42.6, 91.6, 16.6)], 2)
    rings = []
    for front_y, back_y, front, back, half in stations:
        ring = []
        for i in range(28):
            c, s = squircle(360 * i / 28)
            z = (front + back) / 2 + c * (back - front) / 2
            ring.append((s * half, front_y + (back_y - front_y) * (z - front) / (back - front), z))
        rings.append(ring)
    loft('Sculpted grip', rings, black, body, .4)
    # A hooked blade with a thinner web that fills back into the housing.
    face = eased([(-22, 12), (-16.4, 5), (-12.9, 1), (-10.6, -3.5), (-10.1, -7.5), (-11.1, -11.5), (-13.4, -15.4), (-16.4, -19.4), (-17.4, -22.6)], 2)
    behind = eased([(-13.4, -23.2), (-12.6, -20.6), (-9.8, -16.8), (-7.3, -12.4), (-6.3, -7.6), (-6.9, -2.6), (-9, 2.6), (-13, 12)], 2)
    plate('Curved trigger', -4, 4, face + [(-16.2, -24)] + behind, steel, rigid['trigger'], 1)
    # It stops just inside: a face mostly buried in the housing would be culled whole.
    web = [(-16.4, 10), (-13.5, 5), (-11, 1.4), (-8.6, -3), (-7.6, -7.6), (-8.8, -12.4), (-11.4, -17), (-14.4, -21.4), (-13.4, -22.8), (5, -10.6), (7.4, -9), (4.2, -2.2), (.2, 2.9), (-5.2, 6.6), (-10.8, 9)]
    plate('Trigger web', -2.6, 2.6, web, steel, rigid['trigger'], .6)

    # -------------------------------------------------------------- top rail
    for name, outline, a, b in picatinny.rail_parts('Continuous Picatinny spine', 'Rail tooth', -.3705, .0895, SLOT_ONE * .001, RAIL_TOP * .001, .1195):
        bar(name, a * 1000, b * 1000, [(x * 1000, y * 1000) for x, y in outline], tan, body, bevel=0)

    # ------------------------------------------------------------- handguard
    ring = [(-x, y) for x, y in GUARD]
    shell = bar('Truss handguard', -406, -231.5, creased(ring + GUARD[::-1]), tan, guard)
    cavity = [(12, 111.5), (20.8, 86.2), (20.8, 68.8), (12.4, 41.5), (10.8, 34.5)]
    cut(shell, solid([[(x, y, z) for x, y in [(-x, y) for x, y in cavity] + cavity[::-1]] for z in (-410, -237)]))
    window(shell, -60, 60, [(-420, 87), (-405.2, 87), (-401, 94), (-382, 112.5), (-370, 124), (-370, 140), (-420, 140)], 0)
    window(shell, -60, 60, [(-420, 65), (-404, 65), (-372, 28), (-372, 10), (-420, 10)], 0)
    for a in (-368.5, -320.5, -272.5):
        window(shell, -60, 60, [(a, 110), (a + 29.7, 110), (a + 16.5, 91.5), (a + 12, 91.5)], 1.8)
    for a, b, c, e in ((-396, -363, -375, -380.5), (-346.2, -315, -327.3, -333), (-297.8, -267, -278.5, -284)):
        window(shell, -60, 60, [(a, 90), (b, 90), (c, 108), (e, 108)], 1.8)
    window(shell, -60, 60, [(-249.5, 90), (-233.5, 90), (-233.5, 108), (-236, 108)], 1)
    for a, b in ((-388.8, -358.2), (-351.4, -321.1), (-314.1, -284), (-277.3, -246.6)):
        window(shell, -60, 60, [(a, 74.5), (b, 74.5), (b, 81.3), (a, 81.3)], 1.5)
    # The lower lattice shows only ahead of the hand cover, which hides the rest.
    window(shell, -60, 60, [(-393, 54.5), (-373.3, 54.5), (-379, 66), (-388, 66)], 3)
    window(shell, -60, 60, [(-372.6, 65.8), (-353.8, 65.8), (-360.5, 54.5), (-366.5, 54.5)], 2.6)
    window(shell, -60, 60, [(-381, 51), (-363.2, 51), (-369.5, 40.6), (-374.5, 40.6)], 2.4)
    for side in (-1, 1):
        skin_outline = [(-355.5, 66), (-361.5, 59), (-361.5, 45), (-356, 39.8), (-247, 39.8), (-242, 40), (-236.5, 46), (-236.5, 58), (-243, 66)]
        flank('Hand cover skin', side, lambda y: slope(y) - 1, lambda y: slope(y) + 2.2, skin_outline, rubber, guard, .8)
        pad = [(-349, 32), (-349, 40), (-345.5, 47.5), (-340, 50.5), (-257, 50.5), (-251.5, 46), (-248, 36), (-243.5, 31), (-236, 30), (-235, 27.5), (-235, 20.4), (-305, 20.4), (-307, 23), (-307.5, 30), (-310, 32)]
        plate('Hand cover pad', side * 17, side * 27.6, pad, rubber, guard, 2.2)
        plate('Handguard dovetail', side * 22.5, side * 25.3, fillet([(-406.2, 74.3), (-398, 74.3), (-398, 81.6), (-406.2, 81.6)], 1.2, 2), tan, guard, .4)

    # Barrel, gas system and the slotted flash hider with its wrench flats.
    turned('406 mm barrel', (0, BORE, 0), [(CROWN, 7.6), (CROWN + .6, 8), (-446, 8), (-441, 10.4), (-250, 10.4), (FACE - 3, 10.4), (FACE, 8)], steel, guard)
    turned('Gas block', (0, BORE, 0), [(-438.7, 11.2), (-437.5, 12.4), (-404, 12.4)], nickel, guard, sides=32)
    bar('Gas block web', -438.5, -404, [(-10.5, 71), (10.5, 71), (7, 60), (7, 46), (-7, 46), (-7, 60)], nickel, guard, 1)
    turned('Gas cylinder', (0, 45.5, 0), [(-438.5, 7.4), (-437.5, 8.4), (-396, 8.4), (-391.5, 7), (-386, 6)], nickel, guard)
    turned('Regulator knob', (0, 45.5, 0), [(-443.5, 6.2), (-442.7, 7), (-438, 7)], nickel, guard)
    plate('Regulator lever', -9.6, 9.6, [(-443, 43.5), (-440, 37), (-432.5, 36.6), (-432.5, 55), (-435.5, 56.5), (-436.5, 43.5)], nickel, guard, .8)
    plate('Gas block foot', -5.5, 5.5, [(-432, 40), (-430.5, 33), (-415, 33), (-411.5, 38), (-411.5, 42), (-432, 42)], nickel, guard, 1)
    cyl('Gas block pin', (0, 86.7, -432), 4.4, 13, nickel, guard, 'X', 16)
    cyl('Short stroke piston', (0, 47, -300), 4, 176, steel, guard, sides=12)
    device = rigid['MUZZLE_device']
    hider = turned('Flash hider', (0, BORE, 0), [(MUZZLE, 8.8), (MUZZLE + 1.2, 9.9), (-536.5, 9.9), (-535, 8.3), (-532.6, 8.3), (-531.4, 11.1), (-516, 11.7), (-513.6, 11.7), (CROWN + .1, 9.6)], steel, device, sides=30)
    cut(hider, turned('CUT', (0, BORE, 0), [(-600, 6.4), (-552, 6.4), (-548, 4.1), (-500, 4.1)], None, None, sides=20, bevel=0))
    for turn in (90, 210, 330):
        slot = fillet([(-590, -3.3), (-556, -3.3), (-556, 3.3), (-590, 3.3)], [0, 3, 3, 0], 3)
        spin = Matrix.Rotation(math.radians(turn), 3, 'Z')
        cut(hider, solid([[tuple(spin @ Vector((a, r, 0)) + Vector((0, BORE, z))) for z, a in slot] for r in (2, 20)]))
    # Exterior game-fit sleeve shown under a suppressor; its 18.6 mm clears the shared can's 19 mm mouth.
    sleeve = cyl('Suppressor adapter', (0, BORE, CROWN + 8), 9.3, 16, steel, rigid['MUZZLE_device_removed'], sides=32)
    cut(sleeve, turned('CUT', (0, BORE, 0), [(CROWN - 5, 4.1), (CROWN + 25, 4.1)], None, None, sides=20, bevel=0))

    # Under rail and the charging-side adapter for lights and lasers.
    box('Under rail neck', (0, LOWER_RAIL + 8.6, -307.2), (picatinny.NECK_HALF * 2000, 10.8, 169.6), tan, guard, 0)
    lower = Matrix.Translation(C @ Vector((0, LOWER_RAIL, -363.725)) * .001) @ Matrix.Rotation(math.pi, 4, 'Y')
    picatinny.build_rail('Foregrip rail adapter', lower, -.141325, .028275, tan, guard, asset)
    frame = Matrix.Translation(C @ Vector((34, LOWER_RAIL + 65, -373.725)) * .001) @ Matrix.Rotation(math.pi / 2, 4, 'Y')
    picatinny.build_rail('Laser rail adapter', frame, -.0226, .0226, tan, guard, asset)
    bar('Laser rail web', -392.7, -354.7, [(30.2, 73.6), (30.2, 89.6), (20.5, 90.6), (20.5, 72.6)], tan, guard, bevel=0)

    # ----------------------------------------------------------------- stock
    out = lambda points: [(z + STOCK, y) for z, y in points]
    turned('Buffer extension', (0, BORE, 0), [(117, 13.4), (322, 13.4)], steel, stock)
    turned('Receiver castle nut', (0, BORE, 0), [(118, 17), (121, 17), (121, 15.2), (128.6, 15.2), (129.4, 14.4)], steel, stock, sides=28)
    carrier = bar('Stock carrier', 170 + STOCK, 318 + STOCK, [(-15.5, 59), (-19.5, 64), (-19.5, 80), (-13, 90.4), (13, 90.4), (19.5, 80), (19.5, 64), (15.5, 59)], earth, stock, 1.6)
    window(carrier, -40, 40, out([(160, 55), (178, 55), (170, 71), (160, 71)]), 0)
    riser = bar('Cheek riser', 148.6 + STOCK, 310 + STOCK, [(-22.4, 67), (-22.4, 84), (-20.6, 98), (-15.5, 107), (-9, 110.3), (9, 110.3), (15.5, 107), (20.6, 98), (22.4, 84), (22.4, 67)], earth, stock, 1.4)
    window(riser, -40, 40, out([(140, 60), (320, 60), (320, 73), (310.5, 75), (308, 67.8), (274.5, 67.8), (268, 75.6), (222, 75.6), (215.5, 67.8), (193, 67.8), (177, 83.5), (169, 86.6), (157, 87), (152.5, 91.5), (140, 91.5)]), 0)
    window(riser, -40, 40, out([(320, 66), (276, 112), (270, 130), (330, 130)]), 0)
    cut(riser, bar('CUT', 140 + STOCK, 171.5 + STOCK, [(a, BORE + b) for a, b in circle(17.4, 20)], None, None, bevel=0))
    plate('Stock latch housing', -13, 13, out([(168, 60), (168, 42.6), (203, 42.6), (223, 28.5), (227, 30.5), (227.5, 45), (214, 60)]), earth, stock, 3)
    struts = plate('Stock frame', -11.5, 11.5, out([(211, 60), (226.5, 45), (227.5, 27), (295, -18), (297, -24), (302, -25.8), (317, -25.8), (319.5, -22), (317.2, 20), (318, 60)]), earth, stock, 2)
    window(struts, -40, 40, out([(237.5, 46), (250, 50), (280, 50), (291, 43.5), (294.5, 36), (303, 32), (305, 26), (305, 1), (301, -4.6), (296.5, -4.2), (240, 33.5)]), 2.4)
    window(struts, -40, 40, out([(259, 17.2), (262, 17.6), (281.5, 3.6), (281.3, .4), (278.5, .6)]), .8)
    window(struts, -40, 40, out([(307.4, 7), (312, 7), (312, 36), (307.4, 36)]), 1.4)
    window(struts, -40, 40, out([(303, -21.5), (309.5, -21.5), (309.5, -18), (303, -18)]), 1.2)
    cut(struts, cyl('CUT', (0, 41.2, 300.5 + STOCK), 4.3, 60, None, None, 'X', 16, 0))
    plate('Stock lever', -8, 8, out([(223, 55), (232, 58.4), (246, 53), (268.5, 37.6), (270, 33.5), (265.5, 31), (239, 44), (230, 49)]), earth, stock, 1.6)
    plate('Butt plate', -17, 17, out([(312, 88), (313.5, 91), (317, 91), (319.6, 82), (320.4, 60), (319, 25), (320, -18), (318.6, -25.6), (312, -25.6)]), earth, stock, 3)
    pad = out([(318, 85), (318, 89), (320.6, 89), (323, 83), (323.7, 70), (322.4, 45), (322.2, 20), (323.7, -14), (323, -22), (320.5, -24.4), (317.5, -24.4)])
    plate('Butt pad', -17.6, 17.6, pad, rubber, stock, 1.1)

    # --------------------------------------------------- folding iron sights
    sight_y = RAIL_TOP + 26
    for z, end in ((105 - 3 * 10.05, 1), (105 - 46 * 10.05, -1)):
        foot = [(-10.8, 0), (-10.8, 5), (-7, 8.4), (8, 8.4), (10.8, 5), (10.8, 0)]
        plate('Iron rail foot', -11.6, 11.6, [(z + end * a, RAIL_TOP + b) for a, b in foot], black, irons, 1)
        for side in (-1, 1):
            plate('Iron rail clamp', side * 9.4, side * 13.2, [(z - 8, RAIL_TOP - 5.4), (z + 8, RAIL_TOP - 5.4), (z + 8, RAIL_TOP + 4), (z - 8, RAIL_TOP + 4)], black, irons, 1.4)
            turned('Iron hinge drum', (0, RAIL_TOP + 8.4, z + end * 2.4), [(side * 4.4, 7.2), (side * 10, 7.2), (side * 11, 6.2)], black, irons, 'X', 20)
        cyl('Iron cross bolt', (0, RAIL_TOP + 2.4, z - end * 6.4), 1.9, 28, steel, irons, 'X', 12)
    rear_z, front_z = 105 - 3 * 10.05, 105 - 46 * 10.05
    leaf = [(-4.2, 7), (-3, 11), (-2.6, 17)] + [(-4 * math.sin(a), 26 - 4 * math.cos(a)) for a in (math.radians(42 + 276 * i / 26) for i in range(27))] + [(2.6, 17), (3, 11), (4.2, 7)]
    aperture = bar('Rear aperture', rear_z - 1.6, rear_z + 1.6, [(x, RAIL_TOP + y) for x, y in leaf], sight, irons, .5, .2)
    cut(aperture, turned('CUT', (0, sight_y, rear_z), [(-9, 1.2), (9, 1.2)], None, None, sides=24, bevel=0))
    hood = [(-4.4, 7), (-3.4, 12), (-3.6, 17)] + [(-9 * math.sin(a), 26 - 9 * math.cos(a)) for a in (math.radians(22 + 316 * i / 18) for i in range(19))] + [(3.6, 17), (3.4, 12), (4.4, 7)]
    ears = bar('Front sight hood', front_z - 2.6, front_z + 2.6, [(x, RAIL_TOP + y) for x, y in hood], black, irons, .7)
    cut(ears, turned('CUT', (0, sight_y, front_z), [(-9, 7.2), (9, 7.2)], None, None, sides=28, bevel=0))
    box('Front sight post', (0, sight_y - 4.6, front_z), (1.8, 9.2, 2), steel, irons, 0)

    # ----------------------------------------------------- feed cover, hinged at the front
    cover = rigid['feed_cover']
    # Matching corners of the seated rim and the raised face; every facet between them is FN's.
    rim = [(-175.5, 84), (-163, 110), (-90, 114.5), (-79, 116), (-57, 108.5), (-55, 66), (-175.5, 66)]
    face = [(-145, 78.5), (-134.5, 92), (-90, 92), (-77, 107), (-57, 106.5), (-55, 67), (-141, 67)]
    lid = loft('Feed cover', [[(-24, y, z) for z, y in rim], [(-31, y, z) for z, y in rim], [(-47, y, z) for z, y in face], [(-47.6, y, z) for z, y in
               [(-143, 78.3), (-133.8, 90.8), (-88.8, 90.8), (-76, 105.4), (-58, 105), (-56, 68), (-140, 68)]]], black, cover, .9)
    plate('Cover front knuckle', -24, -37, [(-166, 101), (-166, 116), (-149.5, 116), (-149.5, 107), (-160, 101)], black, cover, 1)
    latch = plate('Cover latch housing', -24, -45.5, [(-57, 66.5), (-57, 107), (-41, 107), (-39, 105), (-39, 68.5), (-41, 66.5)], black, cover, 1.2)
    window(latch, -60, -34, [(-54.5, 73.5), (-41.5, 73.5), (-41.5, 101.5), (-54.5, 101.5)], 1)
    cyl('Cover latch bar', (-39.5, 87.5, -45), 2.2, 28, steel, cover, 'Y', 12)
    for part in (lid, latch):
        cut(part, belt_mouth())
    lid.modifiers['Machined edge radius'].angle_limit = math.radians(8)    # its folds are shallow

    # ---------------------------------------------------- charging handle and bolt
    charging = rigid['charging_handle']
    y, z = KNOB
    box('Charging track', (21.6, y - .2, -80), (2.6, 7, 166), black, chamfer=0)
    plate('Charging slider', 22, 27.4, [(-54, 80.8), (-54, 87.6), (-117, 87.6), (-119, 89), (-126, 89), (-128, 87.6), (-168, 87.6), (-168, 80.8), (-128, 80.8), (-126, 79.4), (-119, 79.4), (-117, 80.8)], steel, charging, .9)
    plate('Charging root', 22, 32, [(z - 6, y - 4.4), (z + 9, y - 3.4), (z + 9, y + 3), (z + 5, y + 6), (z - 6, y + 6)], black, charging, 1.4)
    knob = turned('Charging pull knob', (0, y, z), [(28, 6.2), (33, 6.2), (36, 7.4), (40, 9), (45, 9), (49, 7.9), (53, 7.9), (57, 9), (62, 9), (63.4, 7.8)], black, charging, 'X')
    cut(knob, turned('CUT', (0, y, z), [(52, 4.4), (70, 4.4)], None, None, 'X', 16, 0))
    plate('Visible bolt through port', 6.4, 17, [(-147, 57), (-82, 57), (-82, 68), (-86, 71), (-147, 71)], bright, rigid['bolt'], 1)

    # ------------------------------------------- pouch: hangs across the gun, belt side deep
    pouch = rigid['pouch']
    z0, z1 = FEED - 40, FEED + 44
    front = fillet([(-77, -101), (78, -101), (78, -46), (22, -2), (-77, -2)], [7, 7, 5, 8, 4], 3)
    middle = Vector((0, -52))
    fabric = []
    for at, k in ((z0, .955), (z0 + 3.4, .99), (z0 + 22, 1.012), (z1 - 22, 1.012), (z1 - 3.4, .99), (z1, .955)):
        fabric.append([(*(middle + (Vector(p) - middle) * k), at) for p in front])
    bag = loft('Pouch fabric body', fabric, canvas, pouch, 0)
    cap = [(-80, -5), (-80, 8.4), (28, 8.4), (82, -34.5), (82, -48), (77.5, -48), (20.5, -5)]
    top = bar('Pouch rigid lid', z0 - 2, z1 + 2, cap, black, pouch, 2.6)
    belt_exit = [(-70.3, -40), (-48.3, -40), (-48.3, 20), (-70.3, 20)]
    cut(top, solid([[(x, y, at) for x, y in belt_exit] for at in (FEED - 37, FEED + 41.5)]))
    cut(bag, solid([[(x, y, at) for x, y in belt_exit] for at in (FEED - 37, FEED + 41.5)]))
    plate('Pouch belt keeper', -77.5, -82, [(-119, 0), (-119, 14.6), (-93, 14.6), (-93, 0)], black, pouch, .8)
    band = rect(158, z1 - z0 + 3, 9, 3, .5, 0)
    loft('Pouch zip', [[(x * k, y, (z0 + z1) / 2 - a * k) for x, a in band] for y, k in ((-103, .985), (-101.5, 1), (-94.5, 1), (-93, .985))], webbing, pouch, 0)
    plate('Pouch end flap', 70, 81.5, [(-124, -104.4), (-124, -83), (-92, -83), (-92, -104.4)], webbing, pouch, .8)
    cyl('Pouch flap stud', (82, -93, -108), 4.4, 2.4, black, pouch, 'X', 16)
    plate('Pouch slide', -14, 16, [(-123, 7), (-121, 11.5), (-96, 11.5), (-94, 7)], black, pouch, 0)

    # ------------------------------------------------- one linked round, copied along the belt
    belt = rigid['belt_rig']
    start = (-25, 73, FEED)
    link_parts = [
        turned('Belt brass', start, [(40, 5.6), (39.6, 5.98), (38.6, 5.98), (38.2, 5.1), (36.8, 5.1), (36, 5.9), (4, 5.6), (-5, 4.3), (-11, 4.3)], brass, belt, bevel=0),
        turned('Belt ogive', start, [(-10, 3.9), (-16, 3.9), (-20, 3.5), (-26, 2.4), (-33, .45), (-34, .1)], copper, belt, bevel=0),
    ]
    for dz in (-1.5, 10.5):
        band = turned('Disintegrating link', start, [(dz - 5.5, 6.5), (dz + 5.5, 6.5)], steel, belt, sides=20)
        cut(band, turned('CUT', start, [(dz - 9, 5.85), (dz + 9, 5.85)], None, None, sides=20, bevel=0))
        link_parts.append(band)
    tab = box('Link connecting tab', (0, 0, 0), (11, 3, 24), steel, belt, .4)
    return link_parts, tab
