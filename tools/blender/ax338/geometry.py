"""AX338 shapes in game-basis millimetres: +X right, +Y up, +Z to the butt, bore on Y 75.

Side outlines are (z, y) pairs read off Accuracy International's brochure side view at the scale of
its rail pitch. Widths come from its front view and close-ups of the same chassis (README.md)."""
import math

import bpy
import numpy as np
from mathutils import Matrix, Vector

import picatinny
from common import active
from prop_kit.shapes import circle, fillet, frames
from weapon_kit.shapes import eased, squircle
from weapon_kit.solids import SIGHT_HEIGHT, solids

BORE = 75
FACE, CROWN = -138, -823.8                      # the 27 inch barrel's two ends
MUZZLE, BUTT = -898, 352                        # 1250 mm overall
RAIL_TOP, SLOT_ONE = 108, -88                   # contact plane and the groove optics count from
REAR_SIGHT, FRONT_SIGHT = (SLOT_ONE + k * picatinny.PITCH * 1000 for k in (9, -48))
SIGHT_Y = RAIL_TOP + SIGHT_HEIGHT
TUBE = (-606, -194.5)
SIDE_RAIL, LOWER_RAIL = 31, 44                  # contact planes of the light and foregrip adapters
LIGHT_Z, GRIP_Z = -455, -386                    # and where their mounts sit
GRIP_RAIL = (-104, 70)                          # the foregrip rail's ends, forward of its mount
KNOB = (53, 40.5, 28)
TRIGGER = (0, 14.5, 20)
HINGE = (-22.5, 42.5, 112.5)                    # the stock folds left about this pin
MAGAZINE = [(-30, 60), (-30, -36.5), (-128, -27.5), (-128, 60)]    # its shell's outline, 34 mm thick

PAD_BACK = [(346, 50), (344.4, 32), (343.4, 12), (344, -10), (346, -30), (349.2, -46), (BUTT, -57)]    # the pad's hollow, for the shoulder

# Half section, (across, up) from the top down; the receiver and the tube share its facets.
OCTAGON = [(9.5, 97), (20.5, 86), (20.5, 65), (10, 54.5)]
# The pistol grip by height: (y, back, front, half width).
GRIP = [(24, 92, 51, 19.2), (18, 90.8, 53.4, 18.6), (12, 89.2, 55.2, 16.9), (5, 89.5, 57, 15.7), (0, 91, 58.4, 15.5), (-6, 95.4, 59.6, 15.9), (-16, 104, 61.4, 17), (-30, 114.8, 64.2, 17.8),
        (-44, 123.8, 66.2, 18), (-52, 127.4, 67.2, 18), (-59, 128, 68, 17.8), (-64, 126.6, 69.2, 17), (-67.4, 122, 71, 15.4), (-69.2, 114, 74.5, 12.6)]
# Where the rubber insert meets the shell, going round its screw: (y, z).
INSERT = [(16.4, 73), (12, 69.4), (4, 72), (-8, 76), (-20, 80), (-32, 85.2), (-36, 90.6), (-39, 95.4), (-43.5, 97), (-48, 95.4), (-52, 92.8), (-69.2, 98), (-69.8, 98)]


GRIP_ROWS = eased(GRIP, 2)


def grip_at(y):
    """The pistol grip's (back, front, half width) at a height."""
    return tuple(float(np.interp(-y, [-r[0] for r in GRIP_ROWS], [r[k] for r in GRIP_ROWS])) for k in (1, 2, 3))


def cover_belly(z):
    """The tan forend cover's underside height, rising forwards."""
    return 16 + 11.4 * (-z - 145) / 137


def build_geometry(asset, rigid, mats):
    """Author every part under the `rigid` pivots, by name."""
    tan, black, polymer, steel, magazine, sight, bright, rubber, brass = (
        mats[k] for k in ('earth', 'black', 'polymer', 'steel', 'magazine', 'sight', 'bright', 'rubber', 'brass'))
    body, guard, stock, bolt = (rigid[k] for k in ('receiver', 'handguard', 'stock', 'bolt'))
    _, loft, plate, bar, box, turned, cyl, cut, solid, bore, window, notch, _, rail_irons = solids(asset, body, black, steel)

    def both(points):
        """A closed section from its right half."""
        return [(-x, y) for x, y in points] + points[::-1]

    def bolt_head(side, off, z, y, parent=body):
        """A flush chassis screw."""
        turned('Chassis screw', (0, y, z), [(side * (off - 3), 5.5), (side * (off + .7), 5.5)], steel, parent, 'X', 20, .4)

    # ------------------------------------------------------ action and chassis
    action = bar('Steel flat-bottom action', TUBE[1] + .3, 17, both(OCTAGON[:2] + [(20.5, 57.5)]), black)
    bore(action, (0, BORE, 0), [(-128, 11.8), (20, 11.8)], sides=28)
    window(action, 4, 40, [(-127, 69), (-34, 69), (-34, 87), (-127, 87)], 3)
    notch(action, -126, -32, -14, 14, 50, 74)
    # The handle's raceway, open to the rear.
    notch(action, -5.8, 30, 6, 40, 50, 90)
    chassis = plate('Bonded chassis', -22.4, 22.4, [(-19, 57.2), (-25.2, 51), (-29, 37), (-27, 25), (-23.2, -1.5), (-60, 3), (-100, 9), (-128, 13.5), (-143.4, 16.2), (-139.4, 36),
                                                    (-141.5, 43), (-146, 46.8), (-152, 48.4), (-150, 57.2)], black, body, 1.2)
    notch(chassis, -129.4, -28.6, -17.4, 17.4, -20, 70)
    tang = plate('Action tang', -16.5, 16.5, [(54, 59), (54, 67.5), (51.5, 69), (6.8, 69), (6.8, 45), (40, 45)], black, body, 1.4)
    bore(tang, (0, BORE, 0), [(0, 14.4), (60, 14.4)], sides=28)
    plate('Chassis spine', -14, 14, [(-26, 30), (-26, 59), (9, 59), (9, 50), (107, 50), (107, 30)], black, body, .8)

    # ------------------------------------------------ grip housing and trigger
    housing = plate('Grip housing', -19.6, 19.6, [(108, 59.6), (54, 60.2), (-21, 60), (-26, 50.6), (-29.6, 37), (-27.6, 25), (-25.4, 14), (-14, 20.6), (47, 20.6), (56, 16), (90.4, 16), (93.6, 21), (98, 24.8),
                                                  (103, 26), (108, 26.2)], tan, body, 3.6)
    notch(housing, -5, 6, 14.2, 40, 56, 70)
    # The guard bow flares forwards into the housing, as wide as the chassis it butts against.
    shoulder = [(26, 19.6, -29, -7), (18, 19.4, -26.6, -8.4), (8, 17.4, -24.2, -9), (0, 14.8, -22.6, -8.8), (-6, 12.4, -20.6, -7), (-11, 10.8, -17.4, -3), (-15, 10, -12.4, 4), (-17.3, 8.6, -6, 10)]
    front_post = loft('Guard shoulder', [[(half * squircle(a)[0], y, (front + back) / 2 + (back - front) / 2 * squircle(a)[1]) for a in range(0, 360, 15)] for y, half, front, back in shoulder], tan, body, 0)
    bow = eased([(-14, -13.5), (-8, -17.4), (28, -17.4), (37, -16), (45.4, -11.4), (51, -8), (56, -7), (61, -9)], 2) + [(61, 21), (-14, 21)]
    ring = plate('Tan trigger guard', -10.2, 10.2, bow, tan, body, 2.4)
    # The shoulder's opening stands back a hair, so its wall never lies flush with the bow's.
    for part, k in ((ring, 0), (front_post, .2)):
        window(part, -40, 40, fillet([(-9 - k, -13.5 - k), (46 + k, -13.5 - k), (46 + k, 20 + k), (-9 - k, 20 + k)], [11 + k, 15 + k, 11 + k, 11 + k], 5), 0)

    turn = [360 * i / 28 for i in range(28)]
    loft('Pistol grip spine', [[(half * squircle(a)[1], y, (back + front) / 2 + (back - front) / 2 * squircle(a)[0]) for a in turn] for y, back, front, half in GRIP_ROWS], tan, body, .3)
    # The rubber insert stands a hair proud of the same shape, behind the moulded seam.
    shell = []
    for y in sorted({r[0] for r in GRIP_ROWS if r[0] < 16} | {p[0] for p in INSERT}, reverse=True):
        back, front, half = grip_at(y)
        seam = float(np.interp(-y, [-p[0] for p in INSERT], [p[1] for p in INSERT]))
        middle, deep = (back + front) / 2, (back - front) / 2
        # The angle at which the section crosses the seam.
        edge = min(np.linspace(0, 180, 721), key=lambda a: abs(middle + deep * squircle(a)[0] - seam))
        arc = [((half + .7) * squircle(a)[1], y, middle + (deep + .7) * squircle(a)[0]) for a in np.linspace(-edge, edge, 19)]
        shell.append(arc + [(arc[-1][0] - 3, y, seam + .4), (arc[0][0] + 3, y, seam + .4)])
    loft('Grip rubber insert', shell, polymer, body, .3)
    for side in (-1, 1):
        turned('Grip screw', (0, -43.5, 89.5), [(side * 12, 6), (side * 18.5, 6), (side * 19, 5.4)], steel, body, 'X', 20, 0)
        for z, y in ((99.5, 42), (-17.5, 35)):
            bolt_head(side, 19.6, z, y)
    blade = eased([(12.6, 23), (12.6, 17), (15.8, 11), (17.4, 5), (17.2, 0), (15.8, -4.4), (13.8, -7.8)], 2) + eased([(15, -8.9), (18.6, -7), (21.4, -3.4), (23.6, 2), (24.2, 8), (24.8, 13), (27, 18), (27.4, 23)], 2)
    plate('Curved trigger', -3.6, 3.6, blade, steel, rigid['trigger'], 1.1)
    plate('Magazine latch', -5, 5, [(-26, 4), (-19.4, 4), (-13.6, -20.6), (-15.6, -22.8), (-18.8, -21.8)], steel, body, .8)

    # ------------------------------------------------------------------- bolt
    # Six deep flutes that stop short of the lugs.
    fluted = [(k * 60 + a, reach) for k in range(6) for a, reach in ((-17, 11), (-11, 9.3), (11, 9.3), (17, 11), (30, 11))]
    bar('Bolt tube', -89, 19, [(reach * math.sin(math.radians(a)), BORE + reach * math.cos(math.radians(a))) for a, reach in fluted], bright, bolt, bevel=0)
    cyl('Bolt head', (0, BORE, -106), 11, 36, bright, bolt, sides=36)
    turned('Bolt shroud', (0, BORE, 0), [(17.4, 13.6), (46, 13.6), (49, 12.6), (50.6, 10)], steel, bolt, sides=36)
    cyl('Cocking piece', (0, BORE, 52), 2.6, 11, bright, bolt, sides=16)
    plate('Safety catch', 11, 15.4, [(21, 71), (39, 71), (39, 78), (36, 81), (24, 81), (21, 78)], steel, bolt, 1)
    path = eased([(7, 71, .5), (14, 66.4, .5), (22, 61, .8), (30.5, 55, 3), (38.5, 49.6, 9.4), (44.6, 45.6, 17.4), (49, 42.8, 24)], 3)
    rings = []
    for i, (p, (_, across, up)) in enumerate(zip(path, frames([Vector(p) for p in path], False, (0, .55, -.84)))):
        t = i / (len(path) - 1)
        w, h = 5.6 - 2.4 * min(1, t * 1.5), 4.4 - 1.3 * t
        rings.append([tuple(Vector(p) + up * a * w + across * b * h) for a, b in circle(1, 14)])
    loft('Bolt handle stem', rings, steel, bolt, .2)
    ball = [math.radians(a) for a in range(-80, 81, 16)]
    turned('Bolt knob', KNOB, [(12 * math.sin(a), 12 * math.cos(a)) for a in ball], polymer, bolt, 'X', 26)

    # ------------------------------------------- folding stock and its fittings
    plate('Hinge receiver leaf', -18.4, 18.4, [(108.4, 26), (113, 26), (113, 59.4), (108.4, 59.4)], black, body, 1)
    plate('Stock hinge', -18.4, 18.4, fillet([(113.5, 25.6), (138.6, 25.6), (138.6, 59.4), (113.5, 59.4)], [2, 0, 0, 2], 2), black, stock, 2)
    for i, (y0, y1) in enumerate(((26.4, 36), (36.4, 49), (49.4, 59))):
        x, _, z = HINGE
        cyl('Hinge knuckle', (x, (y0 + y1) / 2, z), 5.4, y1 - y0, black, body if i == 1 else stock, 'Y', 20, .8)
        box('Hinge strap', (x + 3.4, (y0 + y1) / 2, z + (3.1 if i != 1 else -2.1)), (6, y1 - y0 - .4, 7), black, body if i == 1 else stock, .8)
    turned('Hinge release button', (0, 43, 125), [(14, 4.6), (20.4, 4.6), (21.6, 3.6)], steel, stock, 'X', 20)

    side_view = [(138.9, 60.4), (309.6, 61), (309.6, 14.6), (305.4, 13), (301.8, 9.4), (300.2, 4), (301.6, -1.4), (305.4, -5.4), (309.6, -7.4), (309.6, -40.4),
                 (322, -40.4), (326.4, -41.8), (328.8, -44.6), (329.6, -48), (329.6, -59.6), (285, -59.8), (280.6, -63.4), (276.4, -64.4), (271.4, -61.4), (267.6, -56), (265.4, -48),
                 (266, -38), (268.2, -25), (270.4, -14), (270.6, -7), (267.6, -2.2), (262, 0), (178, .2), (170.4, 1.4), (164.6, 5), (160.6, 10.6), (157, 17), (152.4, 21.8), (146.6, 24.4), (138.9, 25.4)]
    shell = plate('Dark Earth stockside', -21, 21, side_view, tan, stock, 4)
    for side in (-1, 1):
        # Sling socket: a steel cup in a moulded recess.
        window(shell, side * 17.6, side * 40, [(281, 26), (320, 26), (320, 56), (281, 56)], [5, 0, 0, 5])
        cup = plate('Stock sling cup', side * 16, side * 20.2, fillet([(296.4, 34), (311, 34), (311, 53.6), (296.4, 53.6)], [5, 0, 0, 5], 3), black, stock, .9)
        bore(cup, (0, 44, 304), [(side * 18, 4.6), (side * 30, 4.6)], 'X', 20)
        turned('Stock foot boss', (0, -37, 286.5), [(side * 17, 12), (side * 20.6, 10.6), (side * 22.6, 9), (side * 23, 8)], tan, stock, 'X', 24)
        bolt_head(side, 23, 286.5, -37, stock)
        for z in (262, 149.5):
            bolt_head(side, 21, z, 43, stock)
    turned('Cheek lock', (0, 48.5, 225), [(18, 7.6), (22.4, 7.6), (23.6, 6.6)], polymer, stock, 'X', 24)
    plate('Butt spacer', -19, 19, [(310.2, 57.6), (321.8, 57.6), (322.8, 40), (323.4, 10), (323, -12), (321, -40), (310.2, -40)], black, stock, 1.2)
    cyl('Butt pivot boss', (0, 4, 311), 10, 41.4, black, stock, 'X', 28, .6)
    plate('Butt spacer plate', -20.6, 20.6, [(323.8, 62), (331, 63.6), (331.6, 20), (331.6, -39.8), (323.8, -39.8)], polymer, stock, 1.4)
    pad = eased([(332, 64), (338, 66.4), (343, 66.2), (346.4, 62)] + PAD_BACK, 2) + [(350.4, -59.4), (342, -56.4), (334, -52), (332, -48)]
    # A wider rim folds over itself on this outline, which turns the baked ribs inside out.
    plate('Rubber butt pad', -21.6, 21.6, pad, rubber, stock, 1.4)
    for z in (244, 198):
        cyl('Cheek riser', (0, 68, z), 2.4, 20, steel, stock, 'Y', 16)
    cyl('Cheek riser screw', (0, 68, 231.5), 2.8, 20, steel, stock, 'Y', 16)
    comb = lambda k, drop: both([(8 * k, 99.4 - drop), (15 * k, 97.4 - drop), (19.8 * k, 92.6 - drop), (21.6 * k, 86 - drop * .4), (21.6 * k, 75)])
    ends = [(177.8, .95, 3), (179.4, .985, 1), (183, 1, 0), (300, 1, 0), (309, .985, 1.4), (315, .94, 5), (318.4, .87, 10.4), (319.4, .82, 14)]
    cheek = loft('Cheekpiece', [[(x, y, z) for x, y in comb(k, drop)] for z, k, drop in ends], polymer, stock, .8)
    for side in (-1, 1):
        for z0, z1 in ((273, 295), (183, 195)):
            window(cheek, side * 16, side * 40, [(z0, 60), (z1, 60), (z1, 87), (z0, 87)], [0, 0, 4, 4])
    cyl('Rear support collar', (0, -64.5, 297), 16.6, 14, black, stock, 'Y', 28, 1.2)
    cyl('Rear support stem', (0, -78, 295.5), 5.4, 16, steel, stock, 'Y', 20)
    cyl('Rear support pad', (0, -89.6, 295.5), 14.6, 13, rubber, stock, 'Y', 28, 1.4)

    # ------------------------------------------ octagonal tube, carrier and cover
    tube = bar('Octagonal slotted forend', *TUBE, both(OCTAGON), black, guard, bevel=.3)
    wall = 3.2
    inside = [(7.9, 97 - wall), (20.5 - wall, 84.6), (20.5 - wall, 66.4), (8.4, 54.5 + wall)]
    cut(tube, bar('CUT', TUBE[0] - 5, TUBE[1] + 5, both(inside), None, None, bevel=0))
    # KeySlots every 20 mm: a round end to the rear, then the narrower track.
    end = math.asin(2.6 / 4.6)
    key = [(4.6 * math.cos(a), 4.6 * math.sin(a)) for a in np.linspace(-math.pi + end, math.pi - end, 9)] + [(-11.6, 2.6), (-12.8, 1.4), (-12.8, -1.4), (-11.6, -2.6)]
    long = lambda length: fillet([(-length / 2, -2.6), (length / 2, -2.6), (length / 2, 2.6), (-length / 2, 2.6)], 2.5, 3)
    slope = Vector((1, 1, 0)).normalized()
    cutters = []
    def slot(outline, z, at, out):
        out = Vector(out)
        across = out.cross(Vector((0, 0, 1)))
        cutters.append(solid([[tuple(Vector((*at, z + dz)) + across * dy + out * d) for dz, dy in outline] for d in (-7, 5)]))
    for side in (-1, 1):
        upper, lower = (slope.x * side, slope.y, 0), (slope.x * side, -slope.y, 0)
        for i in range(19):
            slot(key, -207 - i * 20, (side * 20.5, BORE), (side, 0, 0))
        for i in range(5, 19):
            slot(key, -207 - i * 20, (side * 15, 91.5), upper)
            slot(key, -207 - i * 20, (side * 15.2, 59.7), lower)
        for z, length in ((-214.5, 23), (-250, 22), (-285, 22)):
            slot(long(length), z, (side * 15, 91.5), upper)
    for i in range(15, 19):
        slot(key, -207 - i * 20, (0, 54.5), (0, -1, 0))
    active(cutters[0])
    for cutter in cutters[1:]:
        cutter.select_set(True)
    bpy.ops.object.join()
    cut(tube, cutters[0])

    prow = lambda y, tip: [(x, y, z) for x, z in ((-22, -151), (-22, tip + 10), (-13, tip), (13, tip), (22, tip + 10), (22, -151))]
    loft('Tube carrier', [prow(48, -282.4), prow(64.8, -286.4)], black, guard, .5)
    rear, front = [(16, -145), (24, -143), (36, -140.8), (43, -142.6), (47, -148)], [(27, -281), (30, -283), (45, -286.4), (47, -285)]
    at = lambda rows, y: float(np.interp(y, *zip(*rows)))
    cover = []
    for t, k in ((0, .94), (.02, 1), (.9, 1), (.97, .86), (1, .74)):
        bottom = cover_belly(-145 - 137 * t)
        ring = both([(20.4, 46.8), (22.6, 44.8), (22.9, 41), (22.9, bottom + 16), (14.6, bottom + 2.4), (10.6, bottom)])
        cover.append([(x * k, y, at(rear, y) * (1 - t) + at(front, y) * t) for x, y in ring])
    cover = loft('Tan forend cover', cover, tan, guard, .6)
    box('Forend cover spine', (0, 45, -212), (24, 9, 130), black, guard)
    # Four finger scallops in each lower slope.
    for side in (-1, 1):
        for i in range(4):
            z = -178.5 - i * 25.2
            up = Vector((side * 8.3, 13.6, 0)).normalized()
            out = Vector((up.y * side, -up.x * side, 0))
            shape = fillet([(-7.6, -3), (7.6, -3), (7.6, 14.6), (-7.6, 14.6)], [0, 0, 4, 4], 3)
            foot = Vector((side * 14.6, cover_belly(z) + 2.4, z))
            cut(cover, solid([[tuple(foot + up * b + Vector((0, 0, a)) + out * d) for a, b in shape] for d in (-1.1, 6)]))

    # -------------------------------------------------------------- rails
    for name, outline, a, b in picatinny.rail_parts('Continuous top rail', 'Rail tooth', -.587, .017, SLOT_ONE * .001, RAIL_TOP * .001, .0965):
        bar(name, a * 1000, b * 1000, [(x * 1000, y * 1000) for x, y in outline], black, guard, bevel=0)
    bar('Laser rail adapter web', LIGHT_Z - 33, LIGHT_Z + 33, fillet([(SIDE_RAIL - 4.2, 82), (SIDE_RAIL - 4.2, 68), (19, 66), (19, 84)], 1, 1), black, guard, .8, .3)
    bar('Foregrip rail adapter backing', GRIP_Z - GRIP_RAIL[1] - 1, GRIP_Z - GRIP_RAIL[0] + 1, [(-10, LOWER_RAIL + 4.6), (10, LOWER_RAIL + 4.6), (10, 56), (-10, 56)], black, guard, 1, .3)
    for name, mount, a, b, bottom in (('Foregrip rail adapter', 'MOUNT_foregrip', *(v * .001 for v in GRIP_RAIL), -.005), ('Laser rail adapter', 'MOUNT_rail', -.0326, .0326, -.0045)):
        picatinny.build_rail(name, rigid[mount].matrix_world @ Matrix.Rotation(math.pi, 4, 'Y'), a, b, black, guard, asset, bottom)

    # ------------------------------------------------------ barrel and muzzle
    turned('27 inch barrel', (0, BORE, 0), [(CROWN, 9.6), (CROWN + .8, 10.4), (-420, 10.4), (-215, 14.6), (FACE, 14.6)], steel, body, sides=36)
    device = rigid['MUZZLE_device']
    hexagon = [(8, 90.4), (13.8, 81.6), (13.8, 60), (9.6, 55.8)]
    bar('Brake clamp', -834, -805, both(hexagon), steel, device, 1.8)
    brake = turned('Factory brake', (0, BORE, 0), [(-898, 9), (-895.6, 10.8), (-883, 10.8), (-882.6, 11.6), (-880.6, 13.6), (-877, 14.6), (-849.4, 14.6), (-848.6, 16.4), (-846.6, 17.2), (-835.6, 17.2), (-834, 16)], steel, device, sides=40)
    bore(brake, (0, BORE, 0), [(-900, 5.3), (-830, 5.3)], sides=24)
    for z0, z1 in ((-863, -850), (-880, -868)):
        window(brake, -30, 30, [(z0, 64.4), (z1, 64.4), (z1, 85.6), (z0, 85.6)], .8)
    # Exterior sleeve seated on the crown under a suppressor.
    sleeve = turned('338 threaded adapter', (0, BORE, 0), [(CROWN - 20, 11.5), (CROWN - 3, 11.5), (CROWN, 11)], steel, rigid['MUZZLE_device_removed'], sides=40)
    bore(sleeve, (0, BORE, 0), [(CROWN - 30, 5.5), (CROWN + 5, 5.5)], sides=32)

    # --------------------------------------------------------------- magazine
    mag = rigid['magazine']
    shell = plate('Magazine steel body', -17, 17, MAGAZINE, magazine, mag, 1.2)
    window(shell, -15.8, 15.8, [(-31.2, 70), (-31.2, -34), (-126.8, -25.4), (-126.8, 70)], 0)
    plate('Magazine floorplate', -18, 18, [(-29, -34.6), (-29, -38.4), (-129, -29.2), (-129, -25.6)], magazine, mag, 1)
    for side in (-1, 1):
        plate('Magazine feed lip', side * 10.4, side * 15.6, [(-31.4, 59.4), (-31.4, 61.4), (-110, 61.4), (-110, 59.4)], magazine, mag, .4)
    for x in (-6.8, 6.8):
        turned('Visible .338 cartridge', (x, 55.6, 0), [(-32.2, 6.6), (-32.8, 7.4), (-84, 7.1), (-93, 5.4), (-101, 4.5), (-103, 4.3), (-114, 3), (-124.8, .8)], brass, rigid['magazine_round'], sides=20, bevel=0)

    rail_irons(rigid['IRON_sights'], sight, RAIL_TOP, REAR_SIGHT, FRONT_SIGHT)
