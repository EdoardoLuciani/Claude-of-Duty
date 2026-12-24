"""Build the static M67 game prop: painted steel ball, M213 fuze, lever, jungle clip and pull pin."""
from math import cos, pi, radians, sin, tau
from pathlib import Path
import sys

import bpy
from mathutils import Vector

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent)]
from prop_kit.bake import Asset, export, output
from prop_kit.finishes import Canvas, Ink, metal, paint
from prop_kit.shapes import bend, box, circle, fillet, lathe, merge, rect, spline, stack, sweep

OUT = HERE.parents[2] / '.cache/blender/weapons/m67'
# Modelled at true size; the game's thrown grenade is this much larger to stay visible.
SCALE = .001455
BALL = 31.75
PIN_Z = 46.7

OLIVE, YELLOW = (.068, .074, .031), (.56, .36, .055)
ZINC, PHOSPHATE = (.40, .41, .40), (.052, .055, .054)


# ------------------------------------------------------------------------ finishes
def markings():
    """Yellow print rolled around the ball, facing the player when held."""
    c = Canvas(tau * BALL, 60, 14)
    c.rect(0, 25.6, tau * BALL, 1.9)
    c.text('GRENADE', 0, 15.6, 3.1, 'sans', spacing=1.1)
    c.text('HAND, FRAG', 0, 10.9, 3.1, 'sans', spacing=1.1)
    c.text('M67', 0, 3.4, 7.6, 'sans', spacing=1.05)
    c.text('DELAY  4-5 SEC', 0, -4.4, 2.6, 'sans', spacing=1.1)
    c.text('COMP B', 0, -8.6, 2.6, 'sans', spacing=1.1)
    c.text('LOT CD-24L067-012', 0, -13., 2., 'sans', spacing=1.1)
    return Ink(c, right=(.26, .966), wrap=BALL, color=YELLOW, rough=.62, depth=.05, worn=.52)


def stamp(body, w, h, cap, at, right, up, depth=-.9, **kw):
    c = Canvas(w, h, 24)
    for i, line in enumerate(body):
        c.text(line, 0, (len(body) / 2 - i - .5) * cap * 1.7, cap, 'stamp', spacing=1.1)
    return Ink(c, at, right, up, None, depth=depth, reach=4, **kw)


# -------------------------------------------------------------------------- shapes
def ball(q):
    top = 12.2
    profile = [(0, -30.3), (6.5, -30.3)] if q.fine else [(6.5, -30.3)]
    steps = q(20, 96)
    low, high = -1.268, 1.176
    for i in range(steps + 1):
        a = low + (high - low) * i / steps
        r, z = BALL * cos(a), BALL * sin(a)
        if q.fine:
            # The halves meet in a ground-down weld with a lip on either side.
            r += .30 * max(0, 1 - (z / .95) ** 2) - .16 * max(0, 1 - ((abs(z) - 1.35) / .4) ** 2)
        profile.append((r, z))
    if q.fine:
        profile = [p for p in profile if abs(p[1]) > 2.4]
        cut = next(i for i, p in enumerate(profile) if p[1] > 0)
        seam = []
        for i in range(49):
            z = -2.4 + 4.8 * i / 48
            r = (BALL ** 2 - z * z) ** .5
            seam.append((r + .34 * max(0, 1 - (z / .95) ** 2) - .22 * max(0, 1 - ((abs(z) - 1.3) / .4) ** 2), z))
        profile[cut:cut] = seam
    ripple = (lambda a, r, z: r + (.10 * sin(a * 96) * max(0, 1 - (z / .9) ** 2) if r > 20 else 0)) if q.fine else None
    return lathe(profile + [(top, 29.5)], q(56, 384), seams=2, turn=ripple)


def collar(q):
    """Welded bushing the fuze screws into."""
    return lathe(fillet([(13.4, 27.6), (13.4, 30.2), (11.4, 31.6), (11.4, 32.2)], [0, .8, .5, 0], q(1, 5), False), q(24, 96))


def flange(q):
    """Fuze skirt with wrench flats."""
    flats = 8
    turn = lambda a, r, z: min(r, 10.6 / cos((a + pi / flats) % (tau / flats) - pi / flats)) if r > 9.6 else r
    return lathe(fillet([(11.6, 31.4), (11.6, 35.6), (8.7, 36.8), (8.7, 38.6)], [.3, .7, .8, 0], q(1, 6), False), q(32, 192), turn=turn)


def housing(q):
    """Die-cast striker housing: a slab with rounded ends, shouldered below the lever ears."""
    seg = q(2, 10)
    rows = [(37.4, 15.4, 12.6, 4.4), (38.3, 17.2, 14.4, 5.2), (49.6, 17.0, 14.2, 5.2), (50.4, 18.6, 15.0, 4.2),
            (53.0, 18.4, 14.8, 4.2), (53.7, 17.2, 13.6, 3.7)]
    return stack([[(x, y, z) for x, y in rect(w, d, r, seg)] for z, w, d, r in rows], axis=(0, 0, 1))


def lever(q):
    """Stamped safety lever: hooked under the front ear, over the top and down beside the ball."""
    path = [(10.4, 49.0), (10.6, 52.2), (9.4, 54.3), (6.6, 55.0), (0, 55.0), (-7.6, 55.0), (-13.2, 53.4), (-17.6, 48.6),
            (-20.4, 41.6), (-24.0, 33.6), (-28.6, 24.6), (-32.4, 14.4), (-34.5, 3.6), (-34.7, -6.4), (-35.6, -13.4), (-37.0, -16.2)]
    width = [12, 13.2, 16.6, 17.6, 17.6, 17.6, 17.0, 15.2, 13.4, 12.6, 12.4, 12.4, 12.4, 12.4, 11.6, 8.6]
    flange = [1.5, 1.5, 2.2, 4.4, 4.8, 4.8, 4.6, 3.6, 2.4, 1.9, 1.8, 1.8, 1.8, 1.8, 1.6, 1.3]
    dish = [.08, .08, .1, .5, .9, .9, .8, .8, .9, .95, .95, .95, .95, .9, .5, .08]
    steps = q(26, 150)
    pts = spline([(x, 0, z) for x, z in path], steps)
    seg, gauge = q(1, 6), 1.05

    def section(i):
        t = i / steps * (len(path) - 1)
        k = min(int(t), len(path) - 2)
        w, f, d = (row[k] + (row[k + 1] - row[k]) * (t - k) for row in (width, flange, dish))
        half = [(-w / 2, -f), (-w / 2, 0), (-w * .27, 0), (-w * .19, -d)]
        outer = half + [(-x, y) for x, y in half[::-1]]
        inner = [(x + gauge * (1 if x < 0 else -1) if abs(x) > w * .3 else x, y - (gauge if y > -f else 0)) for x, y in outer]
        radii = [0, 1.7, .7, .7, .7, .7, 1.7, 0]
        shape = fillet(outer, radii, seg, False) + fillet(inner, [0, .7, .7, .7, .7, .7, .7, 0], seg, False)[::-1]
        return [(-x, y) for x, y in shape]
    return sweep(pts, section, crease=55)


def wire(points, r, q, loop=False, low=6):
    return sweep(points, circle(r, q(low, 20)), loop=loop, crease=80)


def clip(q):
    """Sprung wire that traps the lever against the fuze neck."""
    front = [(9.6 * cos(a), 9.6 * sin(a), 40.4) for a in (radians(d) for d in range(-84, 85, q(28, 7)))]
    return wire(front + bend([(-8, 9.8, 40.4), (-19.6, 8.6, 41.6), (-22.9, 7.4, 42.2), (-22.9, -7.4, 42.2), (-19.6, -8.6, 41.6), (-8, -9.8, 40.4)],
                             2.4, q(3, 8)), .72, q, True)


RING, WIRE = 13.6, 1.05
# The pull ring lies in the plane the left index hooks; see GRENADE_HOLD in the viewmodel.
NORMAL, EYE = Vector((0, -.8, -.6)), 13.4
SIDE = Vector((1, 0, 0)).cross(NORMAL)


def ring(q):
    n = q(44, 160)
    centre = Vector((EYE + RING, 0, PIN_Z))
    return wire([centre + RING * (cos(t) * Vector((1, 0, 0)) + sin(t) * SIDE) for t in (tau * i / n for i in range(n))], WIRE, q, True, 8)


def cotter(q):
    """One bent wire: in along a leg, round the pull ring and back, splayed at the far end."""
    bow = [Vector((EYE, 0, PIN_Z)) + 2.35 * (cos(t) * Vector((1, 0, 0)) + sin(t) * NORMAL)
           for t in (radians(a) for a in range(-140, 141, q(40, 10)))]
    leg = lambda rows: [Vector((x, 0, PIN_Z)) + z * NORMAL for x, z in rows]
    return wire(leg([(-15.6, -4.0), (-13.8, -2.6), (-11.4, -.75), (8.6, -.72)]) + bow + leg([(8.6, .72), (-11.4, .75), (-13.2, 2.4), (-14.4, 4.4)]), .62, q)


def build(folder):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    a = Asset('M67', folder, (2048, 2048), SCALE, reach=16)
    enamel = paint(OLIVE, wear=.6, gloss=.54, inks=[markings()], dust=.75, spots=.95, scuff=.9, rust=.25, peel=.5, bevel=.3, name='ball')
    sprung = paint(times(OLIVE, .92), wear=1.05, gloss=.5, dust=.6, spots=.8, scuff=1., rust=.2, bevel=.15, edge=.6, name='lever',
                   inks=[stamp(['FUZE HG M213', 'CD-24F213'], 17, 9, 1.7, (-.5, 0, 55), (0, 1, 0), (1, 0, 0), -.8)])
    cast = metal(ZINC, .5, tarnish=.75, stain=(.05, .048, .042), dust=.5, bevel=.35, name='die cast', polish=.5,
                 inks=[stamp(['M213'], 12, 5, 2.2, (0, 7.1, 43.6), (-1, 0, 0), (0, 0, 1), 1.)])
    dark = metal(PHOSPHATE, .5, tarnish=.4, dust=.45, bevel=.1, edge=.3, name='phosphate')
    bright = metal((.56, .55, .52), .3, brushed=.25, tarnish=.45, dust=.2, bevel=0, edge=.3, name='wire')

    a.add(ball, enamel, cage=1.2)
    a.add(collar, enamel, density=1.1)
    a.add(flange, cast, density=1.2)
    a.add(housing, cast, density=1.3).detail(
        lambda q: merge(*[box(2.6, 1.2, 11, .3, 3).placed((x, y, 38.8)) for x in (-3.4, 0, 3.4) for y in (-7.1,)]), cast)
    # The striker's hinge pin is peened over on both sides.
    for y in (-1, 1):
        a.add(lambda q: lathe(fillet([(1.7, 0), (1.7, .7), (0, 1.1)], [0, .35, 0], q(1, 4), False), q(10, 48)), cast,
              (-3.6, y * 7.3, 51.7), (-90 * y, 0, 0), share='hinge')
    for x in (-1, 1):
        a.add(lambda q: lathe(fillet([(2.7, -.6), (2.7, .9), (2.1, 1.2), (0, 1.2)], [0, .3, 0, 0], q(1, 4), False), q(12, 48)), cast,
              (x * 8.5, 0, PIN_Z), (0, 90 * x, 0), share='boss')
    a.add(lever, sprung, density=1.25, cage=1.1)
    a.add(clip, dark, cage=.8)
    with a.at(group='pin'):
        a.add(ring, bright, cage=.3)
        a.add(cotter, bright, cage=.25)
    a.bake(apart=('pin',))
    meshes = a.meshes({'body': ('MESH_grenade', (0, 0, 0)), 'pin': ('MESH_pin', (0, 0, 0))})
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / 'm67.blend'))
    export(folder / 'm67.glb', list(meshes.values()))


def times(color, k):
    return tuple(c * k for c in color)


if __name__ == '__main__':
    build(output(OUT))
