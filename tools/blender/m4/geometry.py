"""M4A1 Block II shapes in game-basis millimetres: +X right, +Y up, +Z to the butt, bore on Y 75.

Side outlines are (z, y) pairs read off a square-on photograph of an M4 with the same stock, grip and
magazine, at the scale of its takedown pins, 161.9 mm apart. Widths and the other side come from
close-ups of a Colt upper, a Colt lower, the stock and the RIS II (README.md)."""
import math

import bpy
import numpy as np
from mathutils import Matrix, Vector

import picatinny
from common import active
from prop_kit.shapes import circle, fillet, rect
from weapon_kit.bake import spares
from weapon_kit.detail import Detail
from weapon_kit.finishes import CUT
from weapon_kit.shapes import eased
from weapon_kit.solids import C, in_mm, solids

WHITE = (.42, .42, .40)
PITCH = picatinny.PITCH * 1000
BORE = 75
BOLT_FACE = -105
CROWN = BOLT_FACE - 368.3                       # a 14.5 inch barrel
FRONT_PIN, REAR_PIN = (-116, 54.4), (46, 54.4)
OPTIC_GROOVE, GUARD_GROOVE = -67, -250          # the grooves mounts count from
TOP_RAIL, BOTTOM_RAIL, SIDE_RAIL = 28.6, 28.55, 28.321    # contact planes from the bore
GUARD_REAR = -133 + PITCH                       # teeth line up with the guard groove
GUARD_FRONT = GUARD_REAR - 311.15
GAS, POCKET = -329, 27                          # the front sight's gas port and its half gap in the top rail
SIGHT_Y, PEEP_Z, POST_Z = 139.5, 34, GAS - 7
POST_BASE = 132.642
MUZZLE_REAR = CROWN + 13                        # the barrel shoulder
MUZZLE_TIP = MUZZLE_REAR - 66.04
COVER_HINGE = (17.6, 72, -66)
RELEASE = (17, 41.2, -35.8)
TRIGGER = (0, 38.5, -2.5)
SELECTOR = (25.5, 42.5)                         # (z, y)
RAIL_SCREWS = (-170, -348)

# The A2 grip: (front, back, half width) down its length, each end a (z, y) point.
GRIP = [((15.8, 28.6), (49.2, 28.6), 11.4), ((14.7, 15), (50.6, 15), 12), ((14.4, 5), (57, 4.4), 13),
        ((16.6, -3.3), (62.4, -3.6), 13.7), ((22, -13.5), (68.8, -14), 14.3), ((30, -29), (78.4, -29.4), 14.8),
        ((36.2, -41.4), (86, -41.8), 15), ((42, -53), (91.2, -49.6), 15.3), ((41.2, -58.8), (93.2, -54.4), 15.6),
        ((40.2, -62), (91.6, -57), 15.4), ((43.4, -66.6), (87, -59.8), 14.2)]
CHECKERING = [(50, 3.5), (43, 1), (34.4, -5), (34, -10), (40.6, -24), (45.6, -36), (54, -49.5), (57, -54.6), (61.5, -57),
              (72, -54.8), (81, -50.6), (82, -46.6), (76, -36), (65, -18), (55.4, -2.5), (53, 2)]
# The magazine by height: (rear, front) points of its curved shell.
MAGAZINE = [((-45, 57), (-104.4, 57)), ((-45, 2), (-104.6, 8)), ((-47.6, -20), (-106.6, -12)), ((-50.4, -38), (-109, -28)),
            ((-55, -57), (-113, -46.5)), ((-60.4, -76), (-118.4, -65)), ((-65.4, -92), (-122.6, -79)), ((-68.6, -101), (-124.6, -87))]


def both(half):
    """A whole (x, y) section from its right half, listed from the bottom up."""
    return half + [(-x, y) for x, y in half[::-1]]


def detail(d):
    """Everything only the bake sees. Markings follow photographs of a Colt M4A1 lower and the
    RIS II FSP rail; the serial is invented."""
    lower, upper = 'Colt lower forging', 'Colt upper forging'
    mm, at, line, pin = in_mm(d)
    def text(name, label, side, off, z, y, cap, **more):
        d.text(name, label, side, off * .001, at(z, y), cap * .001, **{'color': CUT, 'depth': -1.4, **more})

    d.roundel(lower, 'C', -1, .015, at(-89.3, 50.6), .0062, color=CUT)
    for label, y, cap in [('PROPERTY', 38.4, 2.5), ('OF U.S. GOVT.', 33.6, 1.9), ('M4A1 CARBINE', 29.4, 1.9), ('CAL 5.56 MM.', 25.2, 1.9), ('W556182', 20.4, 2.3)]:
        text(lower, label, -1, 15, -89, y, cap, align='CENTER')
    d.matrix_code(lower, -1, .0146, at(-59.6, 17.5), .0066, CUT)
    for label, y in [('COLT DEFENSE', 58), ('HARTFORD, CONN.', 54.6), ('U.S.A.', 51.2)]:
        text(lower, label, -1, 13.4, -8.5, y, 1.7, align='CENTER')
    for word, z, y in [('SAFE', 8, 48.6), ('SEMI', SELECTOR[0], 51.6), ('AUTO', 38.5, 42.5)]:
        for side in (-1, 1):
            text(lower, word, side, 13.4, z, y, 1.9, align='CENTER')
    # The property office's lasered label.
    for label, y in [('CAGE 13629', 28.6), ('PART# 12972700', 25.2), ('SERIAL# W556182', 21.8)]:
        text(lower, label, 1, 15, -57.5, y, 1.9, face='sans', color=WHITE, depth=-.3)
    d.matrix_code(lower, 1, .015, at(-93.5, 25.2), .0078, WHITE)
    text('USGI formed aluminum body', '11 14', -1, 11.2, -91, -60, 2.2, face='sans', depth=-1.2)
    # The well's left wall steps in between its two ribs, and folds into the grip frame.
    d.wall(lower, -1, .015, mm((-69.4, 60.6), (-53.2, 60.6), (-50.4, 6), (-67.2, 9.2)), .5, round=.3)
    for z, y, r in ((-22.4, 46, 2), (-2.5, 38.5, 2), (25.6, 57.2, 1.6)):
        for side in (-1, 1) if y < 50 else (1,):
            pin(lower, side, 13.4, (z, y), r)
    for z in (12.5, 38.5):
        line(lower, -1, 13.4, (z - 2.4, 46.6 if z < 20 else 47), (z + 2.4, 46.6 if z < 20 else 47), 3.6, 1, round=.3)
    pin('GI guard mounting ear.001', 1, 7, (6.2, .4), 1.4)
    pin('GI guard mounting ear.001', -1, 7, (6.2, .4), 1.4)
    # Forge marks, and the raised pad's own forging line.
    text(upper, 'C  AF', 1, 10.5, 18, 95, 3, depth=1.2)
    line(upper, -1, 17.6, (-84.6, 80), (-84.6, 87), .5, .3)
    for side in (-1, 1):
        line(upper, side, 10.5, (-120, 95.6), (52, 95.6), .5, .3)
        line(upper, side, 10.5, (37.5, 90.4), (37.5, 93), 4.4, 1.4)
    for z0, z1 in ((-104, -74.5), (-57.5, -29.5)):
        d.wall('Dust cover', 1, .0194, mm((z0, 75.5), (z1, 75.5), (z1, 90.5), (z0, 90.5)), .7, round=.8)
    d.rows(lower, (0, .024, -.1088), (0, 0, -1), (0, 1, 0), 9, 2.6, (18, 1.4), .6, step=(0, 1, 0))
    d.bands('Forward assist paddle', at(21.6, 76.5, 70), 5.6, .9, .4, count=2, pitch=2.2)
    neck = {-1: 'RIS II neck', 1: 'RIS II neck.001'}
    for side, name in neck.items():
        for i in range(31):
            z = GUARD_FRONT + (i + .5) * (GUARD_REAR - GUARD_FRONT) / 31
            if abs(z - GAS) > POCKET + 3:
                hole = mm(*((z + a, BORE + 20.1 + b) for a, b in circle(2.6, 16)))
                d.wall(name, side, .0102, hole, 1.5, round=.1)
                d.wall(name, side, .0102, hole, -.5, raised=True, finish='polymer')    # dark, as if open
    # Every second groove bed carries its slot code; the four rails count together from the receiver.
    guard, m = (GUARD_FRONT * .001, GUARD_REAR * .001), .001
    d.slot_numbers('Upper receiver rail web', (-136 + PITCH) * m, .055, OPTIC_GROOVE * m, (BORE + TOP_RAIL) * m, WHITE, 'T', first=0)
    for name, letter, out, height in [('top', 'T', (0, 1, 0), TOP_RAIL), ('bottom', 'B', (0, -1, 0), BOTTOM_RAIL), ('-1', 'L', (-1, 0, 0), SIDE_RAIL), ('1', 'R', (1, 0, 0), SIDE_RAIL)]:
        d.slot_numbers(f'RIS II {name} web', *guard, GUARD_GROOVE * m, height * m, WHITE, letter,
                       (lambda z: abs(z * 1000 - GAS) < POCKET + 7) if name == 'top' else None, first=16, out=out, centre=(0, BORE * m, 0))
    for name, part in d.parts.items():
        if name.startswith('RIS II rail screw'):
            x, y, z = sum((C.inverted() @ v.co for v in part.data.vertices), Vector()) / len(part.data.vertices)
            d.screw(name, (math.copysign(.0281, x), y, z), (math.copysign(1, x), 0, 0), 4.4, 'slot')
    # Furniture.
    d.rows('SOPMOD rubber buttpad', at(0, 31, 284.6), (0, 0, 1), (0, 1, 0), 25, 4.6, (80, 2), 1.4, step=(0, 1, 0), round=.4)
    d.rows('LMT adjustment lever', at(0, 11.5, 189.5), (0, -.73, -.68), (1, 0, 0), 7, 1.9, (.9, 17), .5, step=(0, -.68, .73))
    for side in (-1, 1):
        d.rows('LMT adjustment lever', at(side * 11, 15.4, 195), (side, 0, 0), (0, .73, .68), 7, 1.9, (.9, 10), .5, step=(0, -.68, .73))
    d.text('LMT structural web', 'LMT DEFENSE', -1, .0035, at(205, 25.6), .0022, 'sans', depth=.35)
    d.rows('A2 sculpted grip', at(0, -22, 74.4), (0, .5, .86), (0, .86, -.5), 5, 2.4, (1, 56), .5, step=(1, 0, 0), round=.4)
    # Turned grooves: labyrinth seals, barrel shoulder, castle nut and carrier.
    muzzle = MUZZLE_REAR - 40.2 + 13
    d.bands('FH556RC suppressor bearing', at(0, BORE, muzzle), 11.9, 1.0, .6, count=5, pitch=2.4)
    d.flutes('FH556RC mounting shank', at(0, BORE, muzzle + 17), 11.4, 12, (2.2, 9), .7)
    d.bands('Forward barrel', at(0, BORE, GUARD_FRONT - 14), 8.3, .8, .35, count=2, pitch=6)
    d.bands('Bolt carrier', at(0, BORE, -33), 12.3, 1.2, .4, count=3, pitch=9)
    d.rows('Charging T bow', at(0, 100, 76.5), (0, .51, .86), (0, 1, 0), 24, 2.1, (.9, 5), .5)
    d.flutes('MaTech windage drum', at(18, 113.6, 38), 8.4, 24, (1, 5), .5, axis=(1, 0, 0))
    d.rows('MaTech ranging wedge', at(10.1, 116.5, 17), (1, 0, 0), (0, 1, 0), 6, 2.6, (.5, 3.2), .35)
    text('MaTech ranging wedge', '3 4 5 6', -1, 10.1, 10, 116.5, 1.6, color=WHITE, depth=-.4)
    for z in (OPTIC_GROOVE + 8 * PITCH, OPTIC_GROOVE + 10 * PITCH):    # the cross bolts lie in the rail's grooves
        d.screw('MaTech clamp.001', at(18, 104, z), (1, 0, 0), 2.6, 'hex')
        pin('MaTech clamp', -1, 18, (z, 104), 2.6, 'slot')
    d.rows('Curved trigger', at(0, 14, -7), (0, .1, -1), (0, 1, .1), 3, 1.8, (.6, 14), .3)


def build_geometry(shop, materials):
    asset = bpy.data.collections.new('M4A1 | authored components')
    bpy.context.scene.collection.children.link(asset)
    anodized, fde, polymer, rubber, steel, burnished, magmat, brass, copper, follower, paint, sight, checkered = (
        materials[k] for k in ('anodized', 'fde', 'polymer', 'rubber', 'steel', 'burnished', 'magmat', 'brass', 'copper', 'follower', 'paint', 'sight', 'grip'))

    def empty(name, at=(0, 0, 0), parent=None):
        o = bpy.data.objects.new(name, None)
        asset.objects.link(o)
        o.parent, o.location, o.empty_display_size = parent, C @ Vector(at) * .001, .008
        return o

    rig = empty('M4_RIG')
    body = empty('receiver', parent=rig)
    guard_root, stock_root, irons, collar = (empty(name, parent=body) for name in ('handguard', 'stock', 'IRON_sights', 'IRON_sights_removed'))
    mag, spare, bolt = (empty(name, parent=rig) for name in ('magazine', 'magazine_spare', 'bolt'))
    head = empty('bolt_head', (0, BORE, -101.5), bolt)
    handle = empty('charging_handle', parent=rig)
    trigger = empty('trigger', TRIGGER, rig)
    cover = empty('dust_cover', COVER_HINGE, rig)
    release = empty('mag_release', RELEASE, rig)
    case = empty('spent_case', parent=rig)
    round_live, round_spare = empty('magazine_round', parent=mag), empty('magazine_spare_round', parent=spare)
    muzzle_device = empty('MUZZLE_device', parent=rig)
    muzzle_adapter = empty('MUZZLE_device_removed', parent=rig)
    bpy.context.view_layer.update()

    loft, plate, bar, box, turned, cyl, cut, solid, bore, window, notch, _ = solids(asset, body, anodized, steel)

    def tube(name, z0, z1, r, inner, mat=steel, parent=body, sides=28, chamfer=.3):
        o = turned(name, (0, BORE, 0), [(z0, r - chamfer), (z0 + chamfer, r), (z1 - chamfer, r), (z1, r - chamfer)], mat, parent, sides=sides)
        bore(o, (0, BORE, 0), [(z0 - 2, inner), (z1 + 2, inner)], sides=sides)
        return o

    def fuse(o, *others, how='UNION'):
        """Join castings into one skin, or keep only what they share."""
        mat = o.data.materials[0]
        for other in others:
            active(other)
            for mod in list(other.modifiers):
                bpy.ops.object.modifier_apply(modifier=mod.name)
            active(o)
            mod = o.modifiers.new('Casting', 'BOOLEAN')
            mod.operation, mod.solver, mod.object = how, 'MANIFOLD', other
            o.modifiers.move(len(o.modifiers) - 1, 0)
            bpy.ops.object.modifier_apply(modifier=mod.name)
            bpy.data.objects.remove(other, do_unlink=True)
        assert o.data.polygons, (o.name, 'lost its casting')
        o.data.materials.clear()
        o.data.materials.append(mat)
        return o

    def lump(x0, x1, outline, chamfer=1, r=0):
        """A bare plate to fuse into a casting."""
        return plate('LUMP', x0, x1, fillet(outline, r, 3) if r else outline, None, body, chamfer, 0)

    # --------------------------------------------------------------- upper receiver
    # A round bolt tunnel under a narrow neck that carries the rail.
    tunnel = [(16.3 * math.cos(a), BORE + 16.3 * math.sin(a)) for a in (math.radians(-27 + 77 * i / 9) for i in range(10))]
    upper = bar('Colt upper forging', -136 + PITCH, 62, both([(12.7, 62.4), (13.5, 63.2), (13.5, 66.4), *tunnel, (10.5, 98)]), bevel=.5)
    lip = [(46, 62.4), (55, 65), (60.4, 71), (62.6, 80), (62.6, 91)]    # its tail curves up round the bolt
    window(upper, -30, 30, lip[:4] + [(70, 80), (70, 50), (46, 50)], 0)
    housing = loft('LUMP', [[(x + a, 76.5 + b, z) for a, b in circle(r, 20)] for z, x, r in ((3, 9, 6), (15, 13.6, 8.2), (60.4, 20.2, 8.2), (61.4, 20.3, 7.4))], None, body, 0)
    deflector = loft('LUMP', [[(x, y, z) for z, y in points] for x, points in (
        (9, [(-3, 97), (-3.4, 77), (-27, 76), (-27, 97.6)]), (22.8, [(-6.6, 95.8), (-7.6, 83.6), (-25.8, 80.8), (-26.4, 97)]), (24.4, [(-8, 94.6), (-8.8, 84.8), (-24.6, 82.2), (-25.2, 95.6)]))], None, body, 0)
    fuse(upper,
         lump(-17.4, 17.4, lip + [(57.6, 91), (57.6, 81), (55.8, 74.6), (52, 70), (45.6, 67)], 1.2),
         lump(-15.2, 15.2, [(-113, 62.4), (-31, 62.4), (-31, 68.4), (-113, 68.4)], 1.2),
         lump(-17.6, -8, [(-98.4, 78.6), (-71.8, 78.6), (-71.8, 94), (-98.4, 94)], 1.8, 3),
         lump(8, 16.9, [(-110, 66), (-24.6, 66), (-24.6, 96), (-110, 96)], 1.4, 4),
         housing, deflector)
    bore(upper, (0, BORE, 0), [(-150, 12.9), (80, 12.9)], sides=48)
    # The gas key and charging handle run in their own channel above the bolt.
    notch(upper, -150, 80, -7.1, 7.1, 85.5, 95.8)
    window(upper, 6, 30, [(-105, 77.4), (-27.8, 77.4), (-27.8, 92.4), (-105, 92.4)], 5)
    paddle = [Vector((19.6, 76.5, 58)), Vector((21.8, 76.5, 72))]
    turn = (paddle[1] - paddle[0]).normalized()
    loft('Forward assist paddle', [[tuple(paddle[0] + turn * s + Vector((a, b, 0))) for a, b in circle(r, 18)] for s, r in ((0, 5), (11, 5), (11.6, 5.8), (14.6, 5.8), (15.6, 5))], steel, body, .15)
    # The port door folds down on its rod along the opening's lower edge.
    plate('Dust cover', 17.8, 19.4, fillet(rect(79.6, 20.4, cx=-66.4, cy=82.7), 3, 3), steel, cover, .4)
    turned('Dust cover hinge', (COVER_HINGE[0], COVER_HINGE[1], 0), [(-119, 1.4), (-107.2, 1.4), (-107.2, 2.1), (-26.6, 2.1), (-26.6, 1.4), (-21.6, 1.4)], steel, sides=14)
    cyl('Dust cover plunger', (19.4, 83, -66.4), 2.6, 13, burnished, cover, 'Y', 14)
    box('Dust cover plunger', (18.7, 83, -66.4), (2.6, 15, 9), steel, cover, .5)

    # --------------------------------------------------------------- lower receiver
    lower = plate('Colt lower forging', -13.4, 13.4, [(-34, 62.9), (-34, 29), (-15, 28.8), (14, 27.9), (49.2, 27.9), (50.4, 31), (53.4, 35), (58.4, 39.3), (65, 42), (74.6, 43.2), (76.6, 46), (76.6, 62.9)], chamfer=1, bevel=.5)
    tower = bar('LUMP', 62.3, 77, both([(9, 56), (14.4, 62), (17, 69), (17.2, 78), (15.6, 85.6), (12, 90.4), (7.4, 93.2)]), None, body, 1, 0)
    fuse(lower,
         # The magazine well with its beaded mouth, the front pin's lug and the raised frame round the buffer.
         lump(-15, 15, [(-27.4, 62.9), (-27.4, 41), (-29.4, 36.4), (-34, 32.8), (-38.6, 30), (-41, 26), (-41, 9), (-44, 1), (-109.4, 13.4), (-108.8, 19), (-108.4, 40), (-109.2, 45), (-112, 48.4), (-113.6, 62.9)], 1.2),
         lump(-16.7, 16.7, [(-42.8, 3.4), (-42.8, -1.2), (-45, -2.2), (-110.4, 10.8), (-113.4, 14), (-112.8, 16.6), (-109.6, 17.4)], 1.7),
         lump(-14, 14, [(-121.8, 57.4), (-121, 52), (-117.4, 48.8), (-112, 47), (-106, 50), (-106, 62.2), (-120.4, 62.2)], 1.4),
         lump(-16, 16, [(53, 50), (53, 58), (47, 62), (55, 65.2), (60.1, 71.2), (62.3, 80), (62.3, 84), (76.8, 84), (76.8, 50)], 1),
         tower,
         # Right: the long ridge under the port, the fence round the release and the rib below it.
         lump(6, 17.2, [(-112, 50.4), (-28.6, 50.4), (-28.6, 61.6), (-112, 61.6)], 2.2, 3),
         lump(6, 18.6, [(-45, 29.8), (-28.2, 29.8), (-28.2, 51), (-45, 51)], 1, 3),
         lump(6, 17, [(-43, 53), (-54, 53), (-52.6, 31), (-49.4, 22.6), (-45.6, 28)], 2),
         # Left: the bolt catch's boss.
         lump(-18.4, -6, [(-43.6, 49), (-28.6, 49), (-28.6, 60.6), (-43.6, 60.6)], 1, 3))
    notch(lower, -105.6, -44.2, -11.8, 11.8, -10, 70)
    bore(lower, (0, BORE, 0), [(50, 14.6), (90, 14.6)], sides=48)
    notch(lower, -16, 3, -4.4, 4.4, 20, 36)
    window(lower, 15.8, 30, [(-42.6, 32.8), (-30.4, 32.8), (-30.4, 49.4), (-42.6, 49.4)], 3)
    notch(lower, -38.8, -34, -30, -15.6, 45, 64)
    bore(lower, (0, 37.1, -60.2), [(-30, 6.8), (-13.4, 6.8)], 'X', 24)
    # The guard hinges between two ears, its opening nearly round.
    plate('GI guard mounting ear', -7, 7, [(-33, 36), (-34, 29.4), (-34.4, 26.8), (-38, 23), (-40.4, 17.6), (-40.8, 12), (-39.4, 7), (-36.8, 3.8), (-36.2, .4), (-38, -2.2), (-42.6, -2.2), (-43.9, 0), (-43.9, 36)], chamfer=.8)
    plate('GI guard mounting ear', -7, 7, [(17.6, 28.4), (18.6, -2.6), (2.6, -2.6), (-.6, -1.4), (-.6, 1.4), (1.4, 3.2), (4.8, 6.6), (6.7, 12), (7, 16.6), (5.6, 22), (2.8, 26), (-1, 28.4)], chamfer=.8)
    plate('GI trigger guard', -6, 6, [(1.6, 1.3), (1.6, -1.2), (-38.4, -1.2), (-38.4, 1.3)], steel, chamfer=.6)
    cyl('GI guard retaining pin', (0, .9, -40.2), 1.5, 14.6, steel, axis='X', sides=16)
    for z, y in (FRONT_PIN, REAR_PIN):
        turned('Takedown pin', (0, y, z), [(-14.6, 2.6), (-14.2, 3.2), (13, 3.2), (13, 5), (15, 5), (15.6, 4.4)], steel, axis='X', sides=16)
    # Stock-side ring: end plate and staked castle nut.
    end_plate = bar('Receiver end plate', 77.2, 80, both([(8, 55), (13, 58.4), (16.4, 68), (16.6, 78), (15, 85.4), (11.6, 90), (7, 92.4)]), steel, chamfer=.5)
    bore(end_plate, (0, BORE, 0), [(70, 14.7), (90, 14.7)], sides=40)
    nut = tube('Castle nut', 80.1, 89, 18, 14.7)
    for i in range(4):
        x, y = 18 * math.cos(i * math.pi / 2 + .4), 18 * math.sin(i * math.pi / 2 + .4)
        notch(nut, 85.6, 92, x - 2.4, x + 2.4, BORE + y - 2.4, BORE + y + 2.4)

    # --------------------------------------------------------------------- controls
    z, y = SELECTOR
    turned('Selector shaft', (0, y, z), [(-16.4, 5), (-15.8, 5.8), (-12, 5.8), (12, 4.8), (14, 4.8), (14.5, 4.2)], steel, axis='X', sides=24)
    # Set to AUTO: the pointer looks back, the thumb lever forward.
    plate('Selector lever', -17.2, -13.6, [(z + 9, y), (z + 4.6, y + 4.6), (z - 1, y + 5.6), (z - 6, y + 2.8), (z - 19, y + 2.4), (z - 20.6, y), (z - 19, y - 2.4), (z - 6, y - 2.8), (z - 1, y - 5.6), (z + 4.6, y - 4.6)], steel, chamfer=.6)
    plate('Selector lever', -20.6, -16.8, fillet(rect(15, 4.4, cx=z - 13, cy=y), 1.6, 2), steel, chamfer=.8)
    plate('Bolt catch paddle', -20, -16.8, [(-34.4, 46), (-34.4, 61.6), (-31.6, 64), (-30.6, 67.4), (-31.8, 70.8), (-34.4, 73), (-38.4, 73), (-41, 70.8), (-42.2, 67.4), (-41.2, 64), (-38.4, 61.6), (-38.4, 46)], steel, chamfer=.8)
    cyl('Bolt catch pin', (-16.9, 54.6, -36.1), 1.3, 16.4, steel, axis='Z', sides=10)
    plate('Magazine catch arm', -17.4, -14.2, [(-66.4, 37.1), (-64.4, 40), (-58, 40.4), (-31.6, 41.6), (-28.9, 38.3), (-31.6, 35), (-58, 33.8), (-64.4, 34.2)], steel, chamfer=1)
    cyl('Magazine catch rivet', (-17.4, 38.3, -32.6), 1.9, 1.6, steel, axis='X', sides=14)
    x, y, z = RELEASE
    plate('Magazine release button', x - 4, x + 2.6, fillet(rect(8.4, 13, cx=z, cy=y), 4, 4), steel, release, .8)
    for i in range(4):
        box('Magazine button serration', (x + 2.6, y + (i - 1.5) * 2.4, z), (.8, 1, 6.4 - abs(i - 1.5)), burnished, release, .2)
    blade = eased([(-14.6, 36), (-14.4, 28.4), (-9.6, 23), (-6.8, 16), (-7.4, 8.6), (-10.6, 3.6), (-9, 2.4), (-4.4, 8), (-2.2, 15), (-2.2, 21), (-3.6, 28), (-1, 36)], 2)
    plate('Curved trigger', -3.2, 3.2, blade, steel, trigger, 1)

    # ------------------------------------------------- barrel, bolt and charging handle
    for name, z0, z1, r in [('Chamber extension', -129, BOLT_FACE, 12.8), ('SOCOM heavy barrel', -285, -129, 9.7), ('M203 relief', -309, -285, 8.5),
                            ('Forward barrel', MUZZLE_REAR, -309, 8.3), ('Muzzle thread', CROWN, MUZZLE_REAR, 6.35)]:
        tube(name, z0, z1, r, 2.85)
    bore(bpy.data.objects['Chamber extension'], (0, BORE, 0), [(-108.3, 9.95), (-100, 9.95)], sides=40)    # the bolt head seats here
    tube('Buffer extension', 64.6, 223, 14.55, 12.8, anodized)
    plate('Buffer extension keel', -4.8, 4.8, [(81, 61.6), (216, 61.6), (216, 55.6), (81, 55.6)], chamfer=.8)
    carrier = tube('Bolt carrier', -93, 63, 12.3, 3.4, burnished, bolt)
    for z in (-76, -65, -54):
        bore(carrier, (0, 80.4, z), [(8, 1.35), (20, 1.35)], 'X', 12)
    tube('Bolt head', -106.5, -91, 6.9, 4.8, burnished, head)
    cyl('Recessed bolt face', (0, BORE, -104.25), 4.75, 1.5, burnished, head, sides=24, chamfer=.1)
    for i in range(1, 8):
        a = i * math.tau / 8
        loft('Bolt locking lug', [[(math.cos(a + t) * r, BORE + math.sin(a + t) * r, z) for r, t in ((6.5, -.18), (9.8, -.18), (9.8, .18), (6.5, .18))] for z in (-106.5, -98.5)], burnished, head, .15)
    key = box('Carrier gas key', (0, 89, -35.5), (9, 7, 48), steel, bolt, .35)
    bore(key, (0, 89.9, 0), [(-63, 1.78), (-37, 1.78)], sides=16)
    for z in (-49.5, -19.5):
        cyl('Gas key screw', (0, 93.2, z), 2.3, 1.5, steel, bolt, 'Y', 16)
    # The handle's folded stem wraps, rather than cuts through, the gas key.
    stem = box('Charging handle stem', (0, 94.75, -30), (13, 1.5, 190), anodized, handle, .2)
    notch(stem, -130, 70, -5, 5, 90, 94.8)
    plate('Charging T bow', -31.5, 31.5, [(63, 94.5), (75, 94.5), (78, 97.5), (75, 102.5), (66.4, 102.5), (63, 100.4)], anodized, handle, 1.6)
    plate('Charging latch', -33.4, -20, [(53, 95.4), (53, 100), (57, 101.4), (66, 101.8), (74.6, 101.8), (77.2, 97.6), (74.4, 95), (60, 95)], steel, handle, .9)
    cyl('Charging latch pin', (-24.6, 101.6, 68), 1.6, 2.6, steel, handle, 'Y', 14)

    # ------------------------------------------------------------------------ RIS II
    middle, length = (GUARD_FRONT + GUARD_REAR) / 2, GUARD_REAR - GUARD_FRONT
    in_pocket = lambda z: abs(z - GAS) < POCKET

    def vents(p0, p1, r, whole=False, count=19, corners=16):
        """One pierced wall between two (x, y) corners from the bore; `whole` leaves it solid by the front sight."""
        a, b = Vector(p0), Vector(p1)
        u, mid, width, pitch = (b - a).normalized(), (a + b) / 2, (b - a).length, length / count
        normal = Vector((u.y, -u.x))
        normal *= math.copysign(1.8, normal.dot(mid))    # outwards, one wall thick
        angles = sorted({i * math.tau / corners for i in range(corners)} | {math.atan2(y, x) % math.tau for x in (-width / 2, width / 2) for y in (-pitch / 2, pitch / 2)})
        faces, lookup = [], {}
        def point(across, z, back):
            p = mid + u * across - normal * back
            return lookup.setdefault((round(p.x, 6), round(p.y + BORE, 6), round(z, 6)), len(lookup))
        for cell in range(count):
            z = GUARD_FRONT + (cell + .5) * pitch
            edge = [(c * t, s * t) for c, s in ((math.cos(a), math.sin(a)) for a in angles) for t in [min(width / 2 / max(abs(c), 1e-9), pitch / 2 / max(abs(s), 1e-9))]]
            front, rear = ([point(x, z + y, back) for x, y in edge] for back in (False, True))
            blank = whole and in_pocket(z)
            if blank:
                faces += [front, rear[::-1]]
            else:
                hole, far = ([point(math.cos(a) * r, z + math.sin(a) * r, back) for a in angles] for back in (False, True))
            for i in range(len(angles)):
                j = (i + 1) % len(angles)
                if not blank:
                    faces += [(front[i], front[j], hole[j], hole[i]), (rear[j], rear[i], far[i], far[j]), (hole[i], hole[j], far[j], far[i])]
                rim = all(abs(abs(edge[k][0]) - width / 2) < 1e-6 for k in (i, j))
                end = {0: -1, count - 1: 1}.get(cell)
                if rim or end and all(abs(edge[k][1] - end * pitch / 2) < 1e-6 for k in (i, j)):
                    faces.append((front[j], front[i], rear[i], rear[j]))
        data = bpy.data.meshes.new('RIS II diagonal vents')
        data.from_pydata([C @ Vector(v) * .001 for v in lookup], [], faces)
        o = bpy.data.objects.new(data.name, data)
        asset.objects.link(o)
        active(o)
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.mesh.normals_make_consistent(inside=False)
        bpy.ops.object.mode_set(mode='OBJECT')
        data.materials.append(fde)
        o.parent, o.matrix_parent_inverse = body, body.matrix_world.inverted()

    for side in (-1, 1):
        vents((side * 23.5, 9), (side * 10.2, 17), 6, whole=True)
        vents((side * 23.5, -7.7), (side * 7.7, -23.5), 6.1)
        neck = plate('RIS II neck', side * 8.2, side * 10.2, rect(length, 6.4, cx=middle, cy=BORE + 20.2), fde, chamfer=0, bevel=.2)
        notch(neck, GAS - POCKET, GAS + POCKET, -20, 20, 80, 110)
        bar('RIS II structural web', GUARD_FRONT, GUARD_REAR, [(side * x, BORE + y) for x, y in ((23.5, -7.7), (23.5, 9), (14.605, 9), (14.605, -7.7))], fde, bevel=.2)
        for z in RAIL_SCREWS:
            turned('RIS II rail screw', (0, BORE, z), [(side * 24, 4.6), (side * 27.7, 4.6), (side * 28.1, 4.2)], steel, axis='X', sides=14)
    bar('RIS II structural web', GUARD_FRONT, GUARD_REAR, [(-7.7, BORE - 23.5), (7.7, BORE - 23.5), (7.7, BORE - 14.605), (-7.7, BORE - 14.605)], fde, bevel=.2)
    crown = bar('RIS II structural web', GUARD_FRONT, GUARD_REAR, [(-10, BORE + 22.8), (10, BORE + 22.8), (10, BORE + 23.4), (-10, BORE + 23.4)], fde, bevel=.2)
    notch(crown, GAS - POCKET, GAS + POCKET, -20, 20, 90, 110)
    # Stand just proud of the panel ends: flush faces would black out each other's occlusion.
    flange = tube('RIS II bolt-up flange', GUARD_REAR - 8, GUARD_REAR + .4, 26, 14.605, fde, sides=40)
    notch(flange, GUARD_REAR - 12, GUARD_REAR + 4, -2.25, 2.25, 88.9, 93.1)
    for side in (-1, 1):
        # Clear of a clamp's lip where the rail runs over the rim.
        low = BORE + TOP_RAIL - picatinny.NECK_DEPTH * 1000 - .2
        notch(flange, GUARD_REAR - 9, GUARD_REAR + 1, *sorted((side * 7.5, side * 26.5)), low, low + 10)

    def rail(name, z0, z1, origin, radius, turns=0, mat=fde, pocket=False):
        """A Picatinny rail whose contact plane stands `radius` from the bore, `turns` quarter turns from the top."""
        c, s = round(math.cos(turns * math.pi / 2)), round(math.sin(turns * math.pi / 2))
        for part, outline, a, b in picatinny.rail_parts(name + ' web', name + ' tooth', *(v * .001 for v in (z0, z1, origin, radius, radius - 5.6))):
            a, b, tooth = a * 1000, b * 1000, part.endswith('tooth')
            if pocket and tooth and in_pocket((a + b) / 2):
                continue
            o = loft(part, [[(1000 * (x * c - y * s), BORE + 1000 * (x * s + y * c), z) for x, y in outline] for z in (a, b)], mat, body, 0)
            if pocket and not tooth:
                notch(o, GAS - POCKET, GAS + POCKET, -20, 20, 70, 130)

    rail('Upper receiver rail', -136 + PITCH, 55, OPTIC_GROOVE, TOP_RAIL, mat=anodized)
    for name, radius, turns in (('top', TOP_RAIL, 0), ('-1', SIDE_RAIL, 1), ('bottom', BOTTOM_RAIL, 2), ('1', SIDE_RAIL, 3)):
        rail('RIS II ' + name, GUARD_FRONT, GUARD_REAR, GUARD_GROOVE, radius, turns, pocket=name == 'top')

    # ------------------------------------------------------------- front sight and gas
    boss = turned('A2 gas boss', (0, BORE, 0), [(-349, 12.4), (-348.4, 12.9), (-338.4, 12.9), (-337.4, 10.4), (-313.8, 10.4), (-312.8, 12.9), (-302.4, 12.9), (-301.8, 12.4)], steel, irons, sides=28)
    bore(boss, (0, BORE, 0), [(-360, 8.35), (-290, 8.35)], sides=28)
    tower = plate('A2 tower casting', -9.6, 9.6, [(-301.7, 83), (-302, 96.4), (-304, 101), (-332.6, 137.4), (-336, 140.8), (-340.4, 142), (-345, 139.8), (-347.2, 135.4), (-348.2, 128), (-348.8, 83)], steel, irons, 1.2)
    window(tower, -20, 20, [(-309.4, 94), (-339.4, 94.4), (-341.8, 97), (-341.8, 107.6), (-339.4, 110.4), (-336.2, 111), (-334.2, 113), (-334, 121.4), (-332, 123.4), (-327.6, 123.4), (-325, 121.6), (-309.6, 99.8), (-308.4, 97)], 0)
    notch(tower, -360, -318, -5.6, 5.6, 130, 160)    # leaves two ears guarding the post
    box('A2 post platform', (0, POST_BASE - 2, POST_Z), (12, 4, 16), steel, irons, .4)
    cyl('Front sight post', (0, (POST_BASE + SIGHT_Y) / 2, POST_Z), 1.3, SIGHT_Y - POST_BASE, steel, irons, 'Y', 16, 0)
    # A 1.4 mm painted band stands 10 microns proud of the post, so the surfaces never coincide.
    cyl('Front sight tip', (0, SIGHT_Y - .7 + .0005, POST_Z), 1.31, 1.401, paint, irons, 'Y', 16, 0)
    for z in (-308, -343.4):
        cyl('A2 taper pin', (0, 64, z), 1.8, 25, steel, irons, 'X', 14)
    pipe = turned('Gas tube', (0, 89.9, 0), [(GAS - 10, 1.65), (-58.5, 1.65)], burnished, sides=16, bevel=0)
    bore(pipe, (0, 89.9, 0), [(GAS - 12, .7), (-56.5, .7)], sides=12)
    socket = box('A2 gas-tube socket', (0, 89.5, GAS - 5), (6.5, 5, 20), steel, irons, .12)
    bore(socket, (0, 89.9, GAS - 5), [(-13, 1.8), (13, 1.8)], sides=16)
    # With an optic fitted, a low collar keeps the gas system without the tower.
    tube('Low-profile gas collar', GAS - 16, GAS + 16, 12.5, 8.35, steel, collar)
    seat = box('Low-profile gas tube seat', (0, 86, GAS - 5), (13, 14, 20), steel, collar, .5)
    bore(seat, (0, BORE, GAS), [(-20, 8.35), (20, 8.35)], sides=40)
    bore(seat, (0, 89.9, GAS - 5), [(-13, 1.8), (13, 1.8)], sides=16)
    for o in collar.children:
        o.hide_render = True

    # ------------------------------------------------------------------ muzzle devices
    # SureFire's nominal 66.04 mm; the catalog's metric figure disagrees (README.md).
    shank = tube('FH556RC mounting shank', MUZZLE_REAR - 18, MUZZLE_REAR, 11.4, 3, steel, muzzle_device)
    bore(shank, (0, BORE, 0), [(CROWN - .7, 6.4), (MUZZLE_REAR + 2, 6.4)], sides=40)
    tube('FH556RC suppressor bearing', MUZZLE_REAR - 34, MUZZLE_REAR - 18, 11.9, 3, steel, muzzle_device)
    for i in range(4):
        a = i * math.tau / 4 + .2
        loft('FH556RC tine', [[(math.cos(a + t) * reach, BORE + math.sin(a + t) * reach, z) for reach, t in ((r, -.33), (r, 0), (r, .33), (r - 3, .33), (r - 3, 0), (r - 3, -.33))]
                              for z, r in ((MUZZLE_REAR - 30, 11.9), (MUZZLE_REAR - 43, 10.9), (MUZZLE_TIP + 1, 10.1), (MUZZLE_TIP, 9.8))], steel, muzzle_device, .3)
    # 1/2-28 barrel to the shared can's 5/8-24 rear seat.
    tube('M4 thread adapter', CROWN, MUZZLE_REAR, 7.9375, 6.4, steel, muzzle_adapter)

    # --------------------------------------------------------------------------- grip
    turnings = [math.copysign(abs(v) ** .68, v) for v in (f(math.tau * i / 32) for i in range(32) for f in (math.cos, math.sin))]
    def grip_rings(out=0):
        rows = []
        for front, back, half in GRIP:
            f, b = Vector(front), Vector(back)
            middle, run = (f + b) / 2, (f - b) / 2
            rows.append([(turnings[2 * i + 1] * (half + out), *(middle + run * turnings[2 * i])[::-1]) for i in range(32)])
        return rows
    loft('A2 sculpted grip', grip_rings(), polymer, body, 0)
    for side in (-1, 1):
        panel = loft('A2 grip checkering', grip_rings(.35), checkered, body, 0)
        fuse(panel, plate('CUT', side * 2, side * 30, CHECKERING, None, body, 0, 0), how='INTERSECT')
    plate('A2 finger ledge', -10.4, 10.4, [(23.4, -11), (20.4, -19.4), (19.2, -23.6), (20.6, -26.6), (28, -27.2), (31, -29.4), (37, -24), (30, -10)], polymer, chamfer=2.6)

    # -------------------------------------------------------------------------- stock
    # The cheek rolls over the buffer tube and down round two storage tubes.
    pod = (22.6, 53)
    round_pod = [(pod[0] + 10.6 * math.cos(a), pod[1] + 10.6 * math.sin(a)) for a in (math.radians(-100 + 140 * i / 9) for i in range(10))]
    cheek = both([(9.4, 47.4), (12, 44.4), *round_pod, (25.6, 68.4), (18, 81.6), (13.6, 87.6), (8, 91.4)])
    stock = bar('LMT SOPMOD body', 106, 273, cheek, polymer)
    window(stock, -50, 50, [(90, 100), (107.4, 100), (108.6, 88), (111.4, 75), (118, 62), (124.4, 43.6), (125, 30), (90, 30)], 0)
    bore(stock, (0, BORE, 0), [(90, 14.8), (262, 14.8)], sides=40)
    for side in (-1, 1):
        bore(stock, (side * pod[0], pod[1], 0), [(90, 9.3), (131, 9.3)], sides=24)
        cyl('LMT storage cap', (side * pod[0], pod[1], 122), 8.8, 18, polymer, sides=18)
        plate('LMT cap turn tab', side * pod[0] - 1.7, side * pod[0] + 1.7, [(114, 47), (111.4, 49), (111.4, 57), (114, 59)], polymer, chamfer=.6)
        # Behind, the wall is cut away round the tube's other end.
        window(stock, *sorted((side * 17, side * 50)), [(262, 73), (269.6, 73), (269.6, 41), (262, 40), (259, 44), (257, 50), (258, 55.6)], 0)
        cyl('LMT storage tube', (side * pod[0], pod[1], 262), 9, 15, polymer, sides=18)
    web = plate('LMT structural web', -3.5, 3.5, [(121, 50), (269, 50), (269, -24), (257, -23), (208, 11), (170, 34), (124, 31)], polymer)
    window(web, -10, 10, [(202.6, 31.4), (246.4, 31.4), (246.4, 36.8), (202.6, 36.8)], 2.6)
    window(web, -10, 10, [(249.4, -5.6), (254.6, -5.6), (254.6, 28), (249.4, 28)], 2.5)
    plate('LMT lower flange', -11.4, 11.4, [(272, -26.4), (254.6, -23.6), (205.6, 10.4), (208.6, 14), (257, -18.6), (272, -20.4)], polymer)
    block = plate('LMT front block', -8.4, 8.4, [(122.6, 49), (118.2, 32.4), (122, 30), (145, 30), (145, 49)], polymer)
    bore(block, (0, 37.4, 129.6), [(-20, 2), (20, 2)], 'X', 14)
    bar('LMT rear brace', 267.6, 273.2, both([(6, -27.4), (11.6, -25), (14.6, -17), (15.8, 8), (17, 28), (20, 44)]), polymer)
    box('LMT pad latch', (0, 3.6, 263), (15, 12, 7), polymer)
    for side in (-1, 1):
        socket = turned('LMT QD socket', (0, 15.6, 235), [(side * 2, 7.4), (side * 8.6, 7.4), (side * 9.4, 6.6)], steel, axis='X', sides=18)
        bore(socket, (0, 15.6, 235), [(side * 1, 4.7), (side * 12, 4.7)], 'X', 18)
        for (z0, y0), (z1, y1) in (((239.6, 20.4), (261, 43)), ((231, 10.6), (221, 1.6))):
            across = Vector((z1 - z0, y1 - y0)).normalized().orthogonal() * 1.1
            plate('LMT web rib', *sorted((side * 3, side * 8)), [(z0 + across.x, y0 + across.y), (z1 + across.x, y1 + across.y), (z1 - across.x, y1 - across.y), (z0 - across.x, y0 - across.y)], polymer, chamfer=.4)
    lever = [(136.6, 28), (138.4, 33.4), (142, 38), (147.6, 40.8), (176, 41), (184, 38), (195, 28), (206.4, 19.4), (206, 9), (203.6, 5), (199.6, 4.2), (194.4, 6.6), (181, 19), (171, 25.6), (142, 25.6)]
    plate('LMT adjustment lever', -11, 11, lever, polymer, chamfer=1.2)
    cyl('LMT adjustment pin', (0, 22, 158.6), 4.7, 9, steel, axis='Y', sides=20)
    pad = both([(8, -28.2), (13.4, -25.6), (16.2, -18), (17.2, 8), (18.6, 28), (24.6, 40), (30.6, 52), (31.6, 66), (28, 80), (20, 88), (9, 91.6)])
    bar('SOPMOD rubber buttpad', 272.6, 284.6, pad, rubber, chamfer=3)

    # -------------------------------------------------------------------- rear sight
    box('MaTech rail base', (0, 109, 23), (33, 11, 50), steel, irons, .8)
    # Each jaw covers the teeth and hooks under their lower flank, .15 mm clear.
    jaw = [(10.75, 110), (10.75, 101.9), (8.4, 99.55), (8.4, 98.8), (16.4, 98.8), (18, 100.4), (18, 110)]
    for side in (-1, 1):
        bar('MaTech clamp', 1, 45, [(side * x, y) for x, y in jaw[::side]], steel, irons, .5)
    plate('MaTech ranging wedge', -10, 10, [(-2, 111), (35, 111), (33, 126), (25, 128), (16, 120), (-2, 118)], steel, irons, .7)
    cyl('MaTech pivot', (0, 121, 28), 3.8, 28, steel, irons, 'X')
    stalk = plate('MaTech aperture stalk', -2.25, 2.25, [(29, 119), (33, 119), (38, 137), (31, 139)], sight, irons, .4, 0)
    # A cupped 2.2 mm peep.
    peep = [(-1.7, 3.5), (0, 3.8), (1.7, 3.6), (2, 3.2), (1.9, 2.8), (0, 1.1), (-1.7, 1.1)]
    data = bpy.data.meshes.new('MaTech open aperture')
    data.from_pydata([C @ Vector((x, SIGHT_Y + y, PEEP_Z + z)) * .001 for z, r in peep for x, y in circle(r, 48)], [],
                     [(j * 48 + i, j * 48 + (i + 1) % 48, (j + 1) % 7 * 48 + (i + 1) % 48, (j + 1) % 7 * 48 + i) for j in range(7) for i in range(48)])
    aperture = bpy.data.objects.new('MaTech open aperture', data)
    asset.objects.link(aperture)
    data.materials.append(sight)
    aperture.parent, aperture.matrix_parent_inverse = irons, irons.matrix_world.inverted()
    turned('MaTech windage drum', (0, 113.6, 38), [(13, 4), (14, 4), (14, 7.8), (14.6, 8.4), (20.8, 8.4), (22.4, 6.4)], steel, irons, 'X', 28)
    # The stalk stops .1 mm below the open bore.
    low, high = (pick(v.co.z for v in stalk.data.vertices) for pick in (min, max))
    for v in stalk.data.vertices:
        v.co.z = low + (v.co.z - low) * ((SIGHT_Y - 1.2) * .001 - low) / (high - low)

    # ---------------------------------------------------------------------- magazine
    ribs = [(.15, 0), (.165, .55), (.205, .55), (.22, 0), (.385, 0), (.4, .55), (.44, .55), (.455, 0), (.64, 0), (.665, .7), (.765, .7), (.79, 0)]
    wall = [(0, 2.4), (.012, .7), (.04, 0), *ribs, (.96, 0), (.988, .7), (1, 2.4)]    # (rear to front, set in)
    rings = []
    for rear, front in MAGAZINE:
        r, f = Vector(rear), Vector(front)
        side = [(11.2 - inward, *(r + (f - r) * t)[::-1]) for t, inward in wall]
        rings.append(side + [(-x, y, z) for x, y, z in side[::-1]])
    shell = loft('USGI formed aluminum body', rings, magmat, mag, .1)
    notch(shell, -103.4, -46.4, -10.3, 10.3, 46, 60)
    for side in (-1, 1):
        plate('USGI feed lip', side * 8.6, side * 10.2, [(-98, 55), (-94, 60.6), (-58, 60.6), (-47, 55), (-49, 50), (-96, 50)], magmat, mag, .3)
    plate('USGI floorplate', -12.2, 12.2, [(-67.4, -99.8), (-68.6, -104), (-72.4, -105.2), (-125.6, -91.8), (-126.6, -88.2), (-125.4, -85.8)], magmat, mag, .7)
    plate('USGI floorplate', -7, 7, [(-82, -101.8), (-82.6, -104.6), (-91, -102.4), (-90.4, -99.6)], magmat, mag, .4)
    box('USGI follower', (0, 48, -75), (20.4, 4, 55), follower, mag, .7)
    shape = [(0, 4.78), (-1.15, 4.78), (-1.15, 4.3), (-2.5, 4.3), (-2.5, 4.7), (-30, 4.4), (-37, 4.2), (-40, 2.85), (-44.7, 2.85)]
    ogive = [(-44.7, 2.85), (-47.7, 2.8), (-52.2, 1.9), (-56.2, .8), (-57.4, .1)]
    for x, y in ((-4.5, 57.4), (4.5, 52.4)):
        turned('Magazine cartridge', (x, y, -46.6), shape, brass, round_live, sides=20, bevel=0)
        turned('Magazine projectile', (x, y, -46.6), ogive, copper, round_live, sides=20, bevel=0)
    turned('Review fired case', (0, 0, 22.35), shape, brass, case, sides=20, bevel=0)

    detail(Detail(shop, asset, lambda v: C @ v, (1, 0, 0), (0, 0, 1), (0, 1, 0)))
    for o in asset.objects:
        if o.type == 'MESH' and o.parent == body:
            parent = guard_root if o.name.startswith('RIS II') else stock_root if o.name.startswith(('LMT ', 'SOPMOD ')) else body
            o.parent, o.matrix_parent_inverse = parent, parent.matrix_world.inverted()
    spares(asset, {mag: spare, round_live: round_spare})

    for name, at in [('MOUNT_optic', (0, BORE + TOP_RAIL, OPTIC_GROOVE)), ('MOUNT_muzzle', (0, BORE, MUZZLE_REAR)), ('SOCKET_muzzle', (0, BORE, MUZZLE_TIP)),
                     ('SOCKET_ejection', (23, 85, -66)), ('SOCKET_sight', (0, SIGHT_Y, PEEP_Z)), ('SOCKET_front_post', (0, SIGHT_Y, POST_Z)),
                     ('SOCKET_bolt_face', (0, BORE, BOLT_FACE)), ('SOCKET_barrel_crown', (0, BORE, CROWN))]:
        empty(name, at, rig)
    # The right rail's seat: the TOR Mini sits outboard, ahead of the support hand and front sight.
    empty('MOUNT_rail', (SIDE_RAIL, BORE, GUARD_GROOVE - 16 * PITCH), guard_root).rotation_euler.y = -math.pi / 2
    empty('MOUNT_foregrip', (0, BORE - BOTTOM_RAIL, GUARD_GROOVE), guard_root)
    parts = [rig, bolt, head, handle, trigger, cover, release, mag, spare, case, round_live, round_spare]
    parents = [body, muzzle_device, muzzle_adapter, guard_root, stock_root, irons, collar, *parts[1:]]
    return asset, parts, parents
