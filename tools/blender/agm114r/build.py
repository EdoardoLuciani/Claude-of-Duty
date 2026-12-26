"""Build the static AGM-114R missile: seeker, hull, belly raceway, rail lugs, wings and control fins.

Shapes are authored nose down the local +Z axis: stations are millimetres aft of the nose and the
rail side is local -Y. Artwork is placed in asset space, where the nose leads along -Y with the rail up."""
from math import cos, degrees, pi, sin, tau
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Matrix

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent)]
from prop_kit.bake import Asset, export, output
from prop_kit.finishes import Canvas, Ink, glass, metal, paint, rubber
from prop_kit.shapes import extrude, fillet, lathe, stack
from reflectance import ALUMINUM

OUT = HERE.parents[2] / '.cache/blender/weapons/agm114r'
LENGTH, RADIUS, SPAN = 1630, 89, 165    # 64 in, 7 in across, 13 in tip to tip
DOME, NOZZLE = 51, 40
RAIL = -pi / 2
QUARTERS = [tau / 8 * k for k in (1, 3, 5, 7)]

ENAMEL, YELLOW, AMBER = (.030, .030, .032), (.76, .43, .014), (.78, .36, .012)
STENCIL, IVORY = (.115, .150, .066), (.60, .59, .54)

NOSE = [(44, DOME), (49, 56.2), (58, 61), (72, 66), (92, 71.8), (118, 77.6), (152, 82.6), (192, 86.4), (234, 88.4), (276, RADIUS)]
JOINTS = (72, 118, 456, 765, 1060, 1507)
TAIL = [(1584, RADIUS), (LENGTH - 3, 85), (LENGTH, 82.5)]


def hull_radius(station):
    return float(np.interp(station, *zip(*NOSE, *TAIL)))


# ------------------------------------------------------------------------ artwork
def wrapped(canvas, station, side=1, radius=RADIUS, up=1, **ink):
    """Roll artwork round the hull, centred on one side. The canvas runs aft along +y, or forward
    along it with `up` -1."""
    return Ink(canvas, (0, station, 0), (side, 0, 0), (0, up, 0), wrap=radius, reach=12, **ink)


def lettering(side, w, h, rows, face='sans', spacing=1.05):
    """Lines (body, height above the centre, cap) that read along the hull, upright below the rail."""
    c = Canvas(w, h, 6)
    for body, y, cap, *rest in rows:
        c.text(body, -side * y, 0, cap, *(rest or [face]), spacing=spacing, turn=90 * side)
    return c


def markings():
    turn = tau * RADIUS
    band = Canvas(turn, 47, 4)
    band.rect(0, 0, turn, 47)
    # Between the wings the motor's band is four separate patches.
    patch = Canvas(turn, 50, 4)
    for k in range(-2, 3):
        patch.rect(k * turn / 4, 0, 92, 50)
    yellow = dict(color=YELLOW, rough=.5, depth=.3, worn=.15)
    inks = [wrapped(band, 342, **yellow), wrapped(band, 818, **yellow), wrapped(patch, 1086, **yellow)]
    for side in (1, -1):
        inks.append(wrapped(lettering(side, 74, 74, [('R2', 16, 24), ('R2', -16, 24)], 'stamp'), 101, side, 74,
                            color=STENCIL, rough=.7, depth=.25, worn=.45))
        inks += identity(side) + warning(side)
        inks.append(wrapped(lettering(side, 60, 170, [
            ('1410-01-000-0114', 19.5, 7.6), ('AGM-114R  HELLFIRE II', 6.5, 7.6), ('SER NO  R2-07261', -6.5, 7.6),
            ('LOT  MG26L114-002', -19.5, 7.6)], 'stamp'), 940, side, color=IVORY, rough=.65, depth=.1, worn=.5))
    # The seeker's test-port cover, let into the skin below the canards.
    cover = Canvas(56, 118, 8)
    cover.frame(0, 0, 54, 116, 1.1)
    for side in (1, -1):
        inks.append(Ink(cover, (0, 372, 0), (side * cos(.62), 0, -sin(.62)), (0, 1, 0), wrap=RADIUS, reach=12,
                        color=(.008, .008, .008), rough=.8, depth=-1.5, worn=-1))
    return inks


def identity(side):
    """Foil data plate, read around the hull with its head towards the nose."""
    dark, light = Canvas(112, 78, 10), Canvas(112, 78, 10)
    dark.rect(0, 0, 112, 78)
    light.frame(0, 0, 109, 75, 1.2)
    for x, y, w, h in ((-29, 29, 44, 9), (25, 29, 50, 9), (0, 9, 102, 17), (0, -9, 102, 7), (-26, -21, 48, 7), (28, -21, 44, 7)):
        light.rect(x, y, w, h)
    light.lines([('CONTRACT', -29, 21.5, 3.6), ('SER NO', 25, 21.5, 3.6), ('MANUFACTURER', 0, -15, 3.6),
                 ('NATL STOCK NO', -26, -27.2, 3.4), ('PART NO', 28, -27.2, 3.4), ('UNITED STATES ARMY', 0, -33, 4.2)])
    print_ = Canvas(112, 78, 10)
    print_.lines([('GUIDED MISSILE, SURFACE ATTACK', 0, 13.2, 3.9), ('AGM-114R', 0, 5.2, 6.2),
                  ('W31-26-C-0114', -29, 29, 4.2, 'stamp'), ('R2-07261', 25, 29, 4.6, 'stamp'),
                  ('1410-01-000-0114', -26, -21, 3.8, 'stamp'), ('13556114', 28, -21, 4, 'stamp')])
    place = dict(station=612, side=side, up=-1)
    return [wrapped(dark, **place, color=(.010, .010, .011), rough=.34, depth=.5, worn=-.6),
            wrapped(light, **place, color=(.56, .57, .57), rough=.3, metal=.7, depth=.05, worn=-.2),
            wrapped(print_, **place, color=(.012, .012, .012), rough=.4, depth=-.2, worn=-.6)]


def warning(side):
    plate = Canvas(82, 166, 8)
    plate.rect(0, 0, 82, 166)
    rim = Canvas(82, 166, 8)
    rim.frame(0, 0, 80, 164, .9)
    return [wrapped(plate, 1392, side, color=(.011, .011, .012), rough=.36, depth=.5, worn=-.2),
            wrapped(rim, 1392, side, color=(.10, .10, .10), rough=.4, depth=.1, worn=.1),
            wrapped(lettering(side, 80, 160, [('WARNING', 18, 23)], spacing=1.1), 1392, side, color=AMBER, rough=.4, depth=.1, worn=.1),
            wrapped(lettering(side, 80, 160, [('2-MAN LIFT', -8, 11), ('WT: 49 kg / 109 LBS', -26, 11)]), 1392, side,
                    color=IVORY, rough=.4, depth=.1, worn=.1)]


def seeker():
    """What shows through the dome: the gilt rim, the gimbal's slotted ring and its sprung mirror."""
    def layer(draw, **ink):
        c = Canvas(104, 104, 14)
        draw(c)
        return Ink(c, (0, 20, 0), (1, 0, 0), (0, 0, 1), reach=60, depth=0, worn=-2, **ink)

    def ring(c, outer, inner):
        c.disc(0, 0, outer)
        c.disc(0, 0, inner, 0)

    def slots(c):
        ring(c, 31, 23)
        for k in range(4):
            a = tau * (k + .5) / 4
            c.stroke([(20 * cos(a), 20 * sin(a)), (34 * cos(a), 34 * sin(a))], 5)

    def springs(c):
        ring(c, 5.4, 4.3)
        for k in range(4):
            a = tau * k / 4 + .12
            c.stroke([(6 * cos(a), 6 * sin(a)), (16 * cos(a), 16 * sin(a))], 1.3)
    return [layer(lambda c: ring(c, 46, 37), color=(.52, .33, .07), rough=.12, metal=.85),
            layer(lambda c: ring(c, 37, 35.8), color=(.80, .60, .26), rough=.1, metal=1),
            layer(slots, color=(.075, .078, .082), rough=.12),
            layer(lambda c: ring(c, 20, 17.4), color=(.004, .004, .004), rough=.08),
            layer(lambda c: c.disc(0, 0, 17.4), color=(.42, .42, .41), rough=.12, metal=1),
            layer(springs, color=(.05, .05, .05), rough=.2)]


# ------------------------------------------------------------------------- shapes
def turned(profile, n, seams=1):
    """Revolve (station, radius) points; the seam lies under the rail, another along the belly."""
    return stack([[(r * cos(a), r * sin(a), z) for a in (RAIL + tau * j / n for j in range(n))] for z, r in profile],
                 (False, False), axis=(0, 0, 1), seams=seams)


def standing(mesh, angle):
    """Stand a mesh drawn as (station, radius, thickness) on the hull at `angle`."""
    c, s = cos(angle), sin(angle)
    return mesh.moved(Matrix(((0, c, -s, 0), (0, s, c, 0), (1, 0, 0, 0), (0, 0, 0, 1))))


def crossing(mesh, angle):
    """Lay a mesh drawn as (width, radius, station) along the hull at `angle`."""
    c, s = cos(angle), sin(angle)
    return mesh.moved(Matrix(((s, c, 0, 0), (-c, s, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1))))


def plate(outline, thickness, angle, edge=0, seg=1):
    return standing(extrude(outline, thickness, edge, seg).placed((0, 0, -thickness / 2)), angle)


def dome(q):
    """A spherical cap that meets the housing at its rim."""
    height, n = NOSE[0][0], q(5, 24)
    ball = (height ** 2 + DOME ** 2) / (2 * height)
    wide = np.arccos(1 - height / ball)
    return turned([(ball * (1 - cos(wide * i / n)), ball * sin(wide * i / n)) for i in range(n + 1)], q(44, 192))


def hull(q):
    profile = NOSE + TAIL + [(LENGTH, NOZZLE)]
    if q.fine:
        # Section joints and the dome's retaining ring, cut as grooves.
        for z in JOINTS:
            r = hull_radius(z)
            profile = [p for p in profile if abs(p[0] - z) > 2.4]
            profile += [(z - 1.6, hull_radius(z - 1.6)), (z - .8, r - 1.5), (z + .8, r - 1.5), (z + 1.6, hull_radius(z + 1.6))]
        ends = [(LENGTH, 82.5), (LENGTH, 47), (LENGTH - 1.6, 46), (LENGTH - 1.6, 44), (LENGTH, 43), (LENGTH, NOZZLE)]
        profile = sorted(p for p in profile if p[0] < LENGTH) + ends
    return turned(profile, q(44, 264), 2)


def nozzle(q):
    return turned([(LENGTH, NOZZLE), (LENGTH - 4, 38), (LENGTH - 118, 21), (LENGTH - 118, 0)], q(22, 96))


def raceway(q):
    """Cable fairing from the seeker to the fin actuators."""
    rows = []
    for z, foot, top in ((248, 76, 82), (318, 80, 104), (1552, 80, 104), (1612, 74, 80)):
        side = [(26, foot), (22, top), (-22, top), (-26, foot)]
        rows.append([(x, y, z) for x, y in fillet(side, [0, 5, 5, 0], q(1, 6), False)])
    return stack(rows, wrap=False, caps=(False, False), crease=60)


def umbilical(q):
    """Forward rail lug; its arm reaches aft over the launcher's connector."""
    side = [(258, 78), (404, 78), (404, 103), (412, 111), (452, 113), (452, 125), (446, 130), (338, 130), (328, 126)]
    return plate(side, 37, RAIL, q(3, 3), q(1, 5))


def shoe(q):
    """Rail shoe: a T that hangs in the launcher's slot."""
    section = [(-15, 82), (15, 82), (15, 95), (27, 95), (27, 101), (-27, 101), (-27, 95), (-15, 95)]
    return crossing(extrude(section, 82, q(1, 1.2), q(1, 4)), RAIL)


def wing(q):
    return plate([(1040, 84), (1511, 84), (1511, SPAN), (1170, SPAN)], 6.4, QUARTERS[0], q(2, 2), q(1, 4))


def fin(q):
    """Control fin, clear of the hull on its shaft."""
    return plate([(1518, 92.5), (1606, 92.5), (1606, 138), (1550, SPAN), (1518, SPAN)], 6, QUARTERS[0], q(2, 2), q(1, 4))


def canard(q):
    return plate([(184, 78), (284, 82), (284, 124), (226, 124)], 5, QUARTERS[0], q(1.6, 1.6), q(1, 4))


def shaft(q):
    return lathe([(8.5, 80), (8.5, 98)], q(8, 48))


def screw(radius):
    """Countersunk head, dished around its socket."""
    rows = [(1.2, -.5), (1.2, .3), (1.08, .5), (.98, .1), (.86, .05), (.8, .45), (.4, .45), (.36, -.2), (0, -.2)]
    return lambda q: lathe([(r * radius, z) for r, z in rows], q(8, 40))


def build(folder):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    a = Asset('AGM114R', folder, (2048, 1024), reach=45, grime=.7)
    sprayed = dict(under=ALUMINUM, primer=(.17, .20, .07), rust=0, peel=.5, bevel=.4)
    body = paint(ENAMEL, wear=.12, gloss=.6, inks=markings(), dust=.35, spots=.05, scuff=.45, edge=1.2, name='hull', **sprayed)
    vane = paint((.026, .026, .028), wear=.55, gloss=.6, dust=.35, spots=.15, scuff=.6, edge=1, name='vane', **sprayed)
    fitting = paint((.024, .024, .025), wear=.5, gloss=.52, dust=.4, spots=.2, scuff=.7, edge=1, name='fitting', **sprayed)
    flange = paint((.026, .026, .028), wear=.2, gloss=.6, dust=.35, spots=.1, scuff=.5, edge=.5, name='flange', **sprayed)
    bright = metal((.42, .40, .33), .45, brushed=.4, tarnish=.45, stain=(.16, .13, .07), dust=.35, bevel=.4, edge=1, name='shoe')
    head = metal((.22, .22, .215), .42, tarnish=.4, dust=.3, bevel=0, name='screw')

    with a.at(rot=(-90, 0, 0)):
        a.add(dome, glass((.012, .012, .011), .06, .04, inks=seeker()), density=1.7, cage=2)
        skin = a.add(hull, body, cage=3)

        def fasten(station, count, radius=3.9, first=0.):
            """A row of heads around the hull."""
            for i in range(count):
                angle = first + tau * i / count
                r = hull_radius(station)
                skin.detail(screw(radius), head, (r * cos(angle), r * sin(angle), station), (0, 90, degrees(angle)))
        for station, count, first in ((132, 4, .5), (440, 10, .2), (472, 10, .2), (750, 8, .39), (782, 8, .39),
                                      (1044, 8, .39), (1076, 8, .39), (1492, 8, .2), (1572, 8, .39)):
            fasten(station, count, first=first)
        # Pairs of rivets hold the warhead's frames.
        for station in (536, 548, 676, 688):
            fasten(station, 12, 2.6, .13)
        # Closing screws of the test-port covers.
        for side in (0, pi):
            for station in (320, 372, 424):
                for lean in (.32, .92):
                    angle = side + (lean if side == 0 else -lean)
                    skin.detail(screw(3), head, (RADIUS * cos(angle), RADIUS * sin(angle), station), (0, 90, degrees(angle)))
        for k in range(8):
            angle = tau * (k + .5) / 8
            skin.detail(screw(4.6), bright, (63 * cos(angle), 63 * sin(angle), LENGTH))

        a.add(nozzle, rubber((.020, .018, .016), .92, dust=.1, name='char'), density=.7, cage=1)
        belly = a.add(raceway, vane, density=.9, cage=2)
        for station in range(360, 1540, 147):
            for x in (-14, 14):
                belly.detail(screw(3), head, (x, 104, station), (-90, 0, 0))
        lug = a.add(umbilical, fitting, density=1.3, cage=1.5)
        for x in (-1, 1):
            for station in (346, 388):
                lug.detail(screw(4.4), head, (x * 18.5, -114, station), (0, 90 * x, 0))
        for station in (725, 1428):
            a.add(shoe, bright, (0, 0, station), share='shoe', cage=1)
        for k in range(4):
            turn = dict(rot=(0, 0, 90 * k))
            panel = a.add(wing, vane, share='wing', cage=2.5, **turn)
            panel.detail(lambda q: plate([(1100, 86), (1498, 86), (1498, 107), (1122, 107)], 8.2, QUARTERS[0], .3), flange)
            for station in range(1136, 1500, 58):
                for face in (-1, 1):
                    panel.detail(lambda q, s=station, f=face: standing(screw(3.4)(q).placed((s, 97, f * 4.1), (90 - 90 * f, 0, 0)), QUARTERS[0]), head)
            a.add(fin, vane, share='fin', cage=1, **turn)
            a.add(canard, vane, share='canard', cage=1, density=1.1, **turn)
            a.add(shaft, head, (0, 0, 1562), (0, 90, 90 * k + 45), share='shaft', density=.8)
    a.bake()
    export(folder, 'agm114r', list(a.meshes({'body': ('MESH_missile', (0, 0, 0))}).values()))


if __name__ == '__main__':
    build(output(OUT))
