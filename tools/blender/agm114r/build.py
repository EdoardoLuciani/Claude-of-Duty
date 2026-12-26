"""Build the static AGM-114R missile: seeker, hull, belly raceway, rail lugs, wings and control fins.

Shapes are authored nose down the local +Z axis: stations are millimetres aft of the nose and the
rail side is local -Y. Artwork is placed in asset space, where the nose leads along -Y with the rail up."""
from math import cos, degrees, pi, sin, tau
from pathlib import Path
import sys

import bpy
import numpy as np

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
DIAGONAL = pi / 4

ENAMEL, YELLOW, STENCIL = (.030, .030, .032), (.76, .43, .014), (.115, .150, .066)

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
    for body, y, cap in rows:
        c.text(body, -side * y, 0, cap, face, spacing=spacing, turn=90 * side)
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
    return inks


# ------------------------------------------------------------------------- shapes
def turned(profile, n, seams=1):
    """Revolve (station, radius) points; the seam lies under the rail, another along the belly."""
    return lathe([(r, z) for z, r in profile], n, seams=seams, caps=(False, False)).placed(rot=(0, 0, degrees(RAIL)))


def standing(mesh, angle):
    """Stand a mesh drawn as (station, radius, thickness) on the hull at `angle`."""
    return mesh.placed(rot=(-90, -90, degrees(angle)))


def plate(outline, thickness, angle, edge, seg=1):
    return standing(extrude(outline, thickness, edge, seg).placed((0, 0, -thickness / 2)), angle)


def dome(q):
    """A spherical cap that meets the housing at its rim."""
    height, n = NOSE[0][0], q(5, 16)
    ball = (height ** 2 + DOME ** 2) / (2 * height)
    wide = np.arccos(1 - height / ball)
    return turned([(ball * (1 - cos(wide * i / n)), ball * sin(wide * i / n)) for i in range(n + 1)], q(44, 96))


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
    return turned(profile, q(44, 128), 2)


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
    return plate(side, 37, RAIL, 3, q(1, 5))


def shoe(q):
    """Rail shoe: a T that hangs in the launcher's slot."""
    section = [(-15, 82), (15, 82), (15, 95), (27, 95), (27, 101), (-27, 101), (-27, 95), (-15, 95)]
    return extrude(section, 82, q(1, 1.2), q(1, 4)).placed(rot=(0, 0, 180))


def wing(q):
    return plate([(1040, 84), (1511, 84), (1511, SPAN), (1170, SPAN)], 6.4, DIAGONAL, 2, q(1, 4))


def fin(q):
    """Control fin, clear of the hull on its shaft."""
    return plate([(1518, 92.5), (1606, 92.5), (1606, 138), (1550, SPAN), (1518, SPAN)], 6, DIAGONAL, 2, q(1, 4))


def canard(q):
    return plate([(184, 78), (284, 82), (284, 124), (226, 124)], 5, DIAGONAL, 1.6, q(1, 4))


def shaft(q):
    return lathe([(8.5, 80), (8.5, 98)], q(8, 48))


def build(folder):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    a = Asset('AGM114R', folder, (1024, 512), reach=45, grime=.7)
    sprayed = dict(under=ALUMINUM, primer=(.17, .20, .07), rust=0, peel=.5, bevel=.4)
    body = paint(ENAMEL, wear=.12, gloss=.6, inks=markings(), dust=.35, spots=.05, scuff=.45, edge=1.2, name='hull', **sprayed)
    vane = paint((.026, .026, .028), wear=.55, gloss=.6, dust=.35, spots=.15, scuff=.6, edge=1, name='vane', **sprayed)
    fitting = paint((.024, .024, .025), wear=.5, gloss=.52, dust=.4, spots=.2, scuff=.7, edge=1, name='fitting', **sprayed)
    flange = paint((.026, .026, .028), wear=.2, gloss=.6, dust=.35, spots=.1, scuff=.5, edge=.5, name='flange', **sprayed)
    bright = metal((.42, .40, .33), .45, brushed=.4, tarnish=.45, stain=(.16, .13, .07), dust=.35, bevel=.4, edge=1, name='shoe')
    head = metal((.22, .22, .215), .42, tarnish=.4, dust=.3, bevel=0, name='screw')

    with a.at(rot=(-90, 0, 0)):
        a.add(dome, glass((.012, .012, .011), .06, .04), density=1.7, cage=2)
        a.add(hull, body, cage=3)
        a.add(nozzle, rubber((.020, .018, .016), .92, dust=.1, name='char'), density=.7, cage=1)
        a.add(raceway, vane, density=.9, cage=2)
        a.add(umbilical, fitting, density=1.3, cage=1.5)
        for station in (725, 1428):
            a.add(shoe, bright, (0, 0, station), share='shoe', cage=1)
        for k in range(4):
            turn = dict(rot=(0, 0, 90 * k))
            panel = a.add(wing, vane, share='wing', cage=2.5, **turn)
            panel.detail(lambda q: plate([(1100, 86), (1498, 86), (1498, 107), (1122, 107)], 8.2, DIAGONAL, .3), flange)
            a.add(fin, vane, share='fin', cage=1, **turn)
            a.add(canard, vane, share='canard', cage=1, density=1.1, **turn)
            a.add(shaft, head, (0, 0, 1562), (0, 90, 90 * k + 45), share='shaft', density=.8)
    a.bake()
    export(folder, 'agm114r', list(a.meshes({'body': ('MESH_missile', (0, 0, 0))}).values()))


if __name__ == '__main__':
    build(output(OUT))
