"""Al-Maktaba MK-IV field terminal: a moulded transit case around a data recorder."""
from math import cos, pi, sin, tau
from pathlib import Path
import random
import sys

import bpy
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent)]
from prop_kit.bake import Asset, export, link, output
from prop_kit.finishes import Canvas, Ink, cloth, glass, metal, paint, polymer, rubber
from prop_kit.shapes import Mesh, bend, box, circle, extrude, fillet, frame, lathe, loft, merge, rect, sheet, spline, stack, sweep

OUT = HERE.parents[2] / '.cache/blender/props/intel-case'
HINGE, SPARK = (0, 236, 380), (130, -60, 288)
BEACON = (-294, -161)
Y = -8                  # depth centre of both shells
DECK = 272              # instrument panel
SCREEN = ((-38, 104, 296), 24)   # display centre and tilt

OLIVE, BLACK, ORANGE = (.056, .074, .036), (.026, .027, .028), (.52, .125, .026)
PALE, RED, AMBER = (.56, .54, .45), (.42, .02, .012), (.60, .36, .04)
GOLD, ALLOY = (.92, .70, .30), (.78, .79, .80)


# ------------------------------------------------------------------------ artwork
def lines(w, h, rows, density=6, face='stamp'):
    c = Canvas(w, h, density)
    for body, x, y, cap, *rest in rows:
        c.text(body, x, y, cap, *(rest or [face]), spacing=1.07)
    return c


def nameplate():
    c = lines(272, 100, [('AL-MAKTABA', 0, 22, 22, 'square'), ('FIELD INTELLIGENCE TERMINAL', 0, -5, 8.4), ('MK-IV', -92, -30, 13, 'square'),
                         ('SEALED 0120', 6, -25, 6.4), ('SER 24067-012', 6, -36, 6.4)], 7)
    c.frame(0, 0, 268, 96, 1.4)
    c.rect(0, -14.5, 248, 1)
    for i in range(26):
        c.rect(62 + i * 2.3, -30, .8 + .9 * ((i * 7) % 5 > 2), 17)
    return c


def hazard():
    c = Canvas(120, 46, 7)
    for i in range(-6, 14):
        x = -66 + i * 12
        for y in (17, -17):
            c.polygon([(x, y - 5), (x + 6, y - 5), (x + 16, y + 5), (x + 10, y + 5)])
    c.rect(0, 0, 120, 23.6, 0)
    c.text('TAMPER ALARM ARMED', 0, 4.4, 8.2, 'stamp', spacing=1.05)
    c.text('AUTHORIZED PERSONNEL ONLY', 0, -6.4, 5, 'stamp', spacing=1.05)
    return c


def contour_map():
    """A plotted sector map: contours, streets, grid and the marked objectives."""
    w, h, k = 300, 190, 5
    ground, streets, grid, marks = (Canvas(w, h, k) for _ in range(4))
    rows, cols = ground.pixels.shape
    y, x = np.mgrid[0:rows, 0:cols] / ground.k
    rng = np.random.default_rng(67)
    level = np.zeros_like(x)
    for _ in range(26):
        fx, fy, p = rng.uniform(-.055, .055), rng.uniform(-.055, .055), rng.uniform(0, tau)
        level += np.sin(x * fx + y * fy + p) / (1 + 30 * np.hypot(fx, fy))
    slope = np.hypot(*np.gradient(level * 3.2)) * ground.k + 1e-4
    band = np.abs((level * 3.2 + .5) % 1 - .5) / slope
    ground.pixels[:] = np.clip(1.1 - band / .42, 0, 1)
    for a, b, t in (((-150, -40), (150, 34), 3.2), ((-64, -95), (-18, 95), 2.6), ((62, -95), (96, 95), 2.2), ((-150, 52), (20, 95), 1.6)):
        d = np.array((b[0] - a[0], b[1] - a[1]))
        n = np.array((-d[1], d[0])) / np.hypot(*d) * t / 2
        streets.polygon([tuple(np.array(a) + n), tuple(np.array(a) - n), tuple(np.array(b) - n), tuple(np.array(b) + n)])
    pick = random.Random(12)
    for _ in range(64):
        streets.rect(pick.uniform(-140, 140), pick.uniform(-85, 85), pick.uniform(5, 13), pick.uniform(4, 11))
    for i in range(-5, 6):
        grid.rect(i * 28, 0, .5, h)
    for i in range(-3, 4):
        grid.rect(0, i * 28, w, .5)
    grid.text('SECTOR 7  AL-NOOR MARKET', -76, 84, 6, 'stamp')
    for mx, my in ((-38, 22), (74, -30), (18, 58)):
        marks.disc(mx, my, 10)
        marks.disc(mx, my, 8.4, 0)
        for s in (1, -1):
            marks.polygon([(mx - 5, my - 5 * s - .8), (mx - 5, my - 5 * s + .8), (mx + 5, my + 5 * s + .8), (mx + 5, my + 5 * s - .8)][::s])
    marks.text('CACHE', 74, -47, 7, 'stamp')
    return ground, streets, grid, marks


KEYS = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL;', 'ZXCVBNM,./']


# -------------------------------------------------------------------------- shapes
def tub(q):
    rows = [(14, 610, 372, 40), (17, 632, 392, 46), (26, 656, 412, 52), (44, 668, 424, 55), (318, 692, 444, 58), (330, 704, 452, 60), (336, 728, 462, 62),
            (340, 732, 464, 62), (364, 732, 464, 62), (367, 728, 460, 60), (367, 690, 422, 46), (364, 686, 418, 44), (DECK - 6, 676, 408, 40)]
    if not q.fine:
        rows = [rows[i] for i in (0, 2, 4, 6, 8, 9, 10, 12)]
    return loft([(*r, 0, Y) for r in rows], q(4, 16), seams=4)


def cover(q):
    rows = [(372, 728, 460, 60), (374, 732, 464, 62), (396, 732, 464, 62), (400, 728, 460, 60), (404, 706, 444, 56), (424, 694, 432, 54), (434, 682, 420, 50),
            (439, 664, 402, 44), (440, 648, 386, 38)]
    if not q.fine:
        rows = [rows[i] for i in (0, 2, 3, 4, 5, 7, 8)]
    return loft([(*r, 0, Y) for r in rows], q(4, 16), seams=4)


def groove(w, h, r, wide=4, high=1.6):
    """Moulded line on a panel, for the bake only."""
    return lambda q: sweep([(x, y, 0) for x, y in rect(w, h, r, 10)], [(wide * cos(t) / 2, high * sin(t)) for t in (tau * i / 12 for i in range(12))],
                           loop=True, guide=(0, 0, 1))


def gusset(width, z0, z1, proud, embed=14):
    """Tapered vertical rib standing on a wall; local -Y points out of the case."""
    def shape(q):
        rows = [(z0, width - 6, embed, 2), (z0 + 16, width, embed + proud, 4), (z1 - 14, width, embed + proud, 4), (z1, width - 8, embed + 1, 2)]
        return loft([(z, w, d, r, 0, embed / 2 - d / 2) for z, w, d, r in rows], q(1, 6))
    return shape


def boot(q):
    """Corner bumper wrapped around the case foot."""
    rows = [(0, 96, 88, 24), (5, 112, 104, 30), (58, 118, 110, 32), (74, 108, 100, 30), (78, 92, 84, 26)]
    return loft(rows if not q.fine else [(0, 92, 84, 22), (1.5, 101, 93, 26), (6, 112, 104, 30), (56, 118, 110, 32), (66, 116, 108, 32), (74, 108, 100, 30), (78, 92, 84, 26)], q(2, 14))


def lever(q):
    """Double-throw latch: a dished plate with a flared finger lip."""
    path = [(0, 0, 96), (0, -3, 90), (0, -3, 24), (0, -5, 12), (0, -15, 0)]
    section = fillet([(-33, -3), (33, -3), (33, 3), (26, 4), (-26, 4), (-33, 3)], 1.6, q(1, 5))
    return sweep(path if not q.fine else bend(path, 12, 8), section, guide=None)


def rivets(points, r=3.4, h=2):
    return lambda q: merge(*[lathe([(r, 0), (r * .94, h * .55), (r * .6, h * .92), (0, h)], 24).placed(p) for p in points])


def bolt(q):
    """Captive hex-socket screw."""
    if not q.fine:
        return lathe([(5.2, 0), (4.8, 2.6)], 10)
    return lathe([(5.2, 0), (5.2, 2.1), (4.7, 2.6), (2.6, 2.6), (2.5, .8), (0, .5)], 60, turn=lambda a, r, z: r if r > 3 or r < .1 else r / cos((a + pi / 6) % (pi / 3) - pi / 6) * .88)


def tube(points, r, steps):
    return lambda q: sweep(spline(points, q(steps, steps * 4)), circle(r, q(6, 18)), crease=80)


def sled(q):
    """Removable drive, seen from its handle end."""
    body = box(120, 42, 34, 2.4, q(1, 5), 4)
    if not q.fine:
        return body
    vents = [box(2.4, 17, 1.4, .5, 3).placed((-50 + i * 5, 0, 33.4)) for i in range(7)]
    return merge(body, *vents)


def plug(r, high, ribs):
    """Bayonet connector with a knurled ring."""
    profile = fillet([(r + 4, 0), (r + 4, 3), (r, 3.4), (r, high), (r - 3.4, high), (r - 3.6, high - 8), (0, high - 8)], [0, .8, .3, .8, .5, 0, 0], 4, False)
    low = [(r + 4, 0), (r + 4, 3), (r, 3.4), (r, high), (r - 3.4, high), (r - 3.6, high - 8), (0, high - 8)]
    return lambda q: lathe(profile if q.fine else low, q(18, ribs * 10),
                           turn=(lambda a, rr, z: rr - (.9 * max(0, cos(a * ribs)) if rr > r - .6 and 5 < z < high - 2.5 else 0)) if q.fine else None)


def foam(q):
    """Convoluted liner; its waves are flattened into the maps."""
    base = loft([(350, 604, 338, 34, 0, Y), (356, 628, 360, 42, 0, Y), (373, 634, 366, 44, 0, Y)], q(3, 12), seams=2)
    if not q.fine:
        return base
    wave = sheet(lambda u, v: (296 * (2 * u - 1), Y - 163 * (2 * v - 1), 349.4 - 5.5 * (sin(u * 96) * sin(v * 54)) * min(1, 18 * min(u, 1 - u, v, 1 - v))), 260, 150, 0)
    return merge(base, wave)


def build(folder):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    a = Asset('IntelCase', folder, (2048, 2048), reach=90, grime=.8)
    plate, warn = nameplate(), hazard()
    side = lines(170, 90, [('PROPERTY OF STATION 12', 0, 28, 9), ('DO NOT OPEN', 0, 6, 18), ('GROSS 14.2 KG', -30, -20, 7), ('THIS SIDE UP', -30, -32, 7)])
    for s in (-1, 1):
        side.rect(54 + s * 9, -28, 4, 18)
        side.polygon([(54 + s * 9 - 7, -20), (54 + s * 9 + 7, -20), (54 + s * 9, -11)])
    tag = lines(112, 34, [('MK-IV  FIELD TERMINAL', 0, 7, 7.4), ('SEALED IP67', 0, -7, 6)], 8)
    tag.frame(0, 0, 110, 32, 1)
    legends = lines(640, 390, [('DATA', -250, 178, 7), ('ZEROIZE', 215, 43, 6), ('PWR', 272, 43, 6), ('AUX', 299, 43, 6), ('J1', 132, 180, 6), ('J2', 186, 180, 6),
                               ('SERVICE', 130, -32, 5.4), ('RECORDER CONTROL', -38, 24, 5), ('BATTERY 28 V', 276, 184, 5), ('ACCESS A2', 226, -36, 5)], 6)
    for x, y, w, h in ((-250, 40, 146, 262), (130, -52, 78, 58), (252, 18, 128, 64)):
        legends.frame(x, y, w, h, .9)
    keys = Canvas(230, 100, 12)
    for r, row in enumerate(KEYS):
        for i, ch in enumerate(row):
            keys.text(ch, -94.5 + i * 21, 36 - r * 21, 6.2, 'sans')
    for body, x in (('SHIFT', -84), ('EXEC', 84)):
        keys.text(body, x, -40, 4.6, 'sans')
    ground, streets, grid, marks = contour_map()

    up, over = (0, 0, 1), (0, 1, 0)
    front, left = (1, 0, 0), (0, -1, 0)
    skin = dict(rough=.62, grain=.9, wear=1., scuff=.9, pore=1.3, bevel=1.2, edge=3.4)
    shell = polymer(OLIVE, dust=1., name='shell', **skin, inks=[
        Ink(side, (-346, Y, 196), left, up, PALE, worn=.8, reach=16), Ink(warn, (21, -148, 440), front, over, AMBER, worn=.5, reach=5)])
    bumper = rubber(BLACK, .84, wear=.7, dust=.6, bevel=1.6, name='bumper')
    seal = rubber((.016, .016, .017), .8, wear=.2, dust=.5, bevel=.6, name='seal')
    orange = paint(ORANGE, wear=.85, gloss=.45, under=ALLOY, primer=(.35, .35, .34), dust=.6, bevel=.6, edge=1.8, spots=.6, scuff=1., name='latch')
    dark = paint(BLACK, wear=.9, gloss=.46, under=ALLOY, primer=(.06, .06, .06), dust=.55, bevel=.5, edge=1.5, spots=.35, scuff=.9, name='anodized', inks=[
        Ink(tag, (0, -252, 316), front, up, PALE, worn=.4, reach=8)])
    steel = metal((.56, .56, .55), .36, tarnish=.6, dust=.5, bevel=.4, edge=1.2, name='steel')
    etched = paint(BLACK, wear=.6, gloss=.4, under=ALLOY, primer=(.05, .05, .05), dust=.45, bevel=.4, edge=1., spots=.2, scuff=1., name='nameplate',
                   inks=[Ink(plate, (21, -15, 445), front, over, (.62, .63, .62), .36, worn=.15, depth=-.4, metal=1., reach=5)])
    panel = paint((.045, .048, .047), wear=.45, gloss=.55, under=ALLOY, primer=(.08, .08, .08), dust=.35, bevel=.4, edge=1.2, spots=.25, scuff=.6, name='deck',
                  inks=[Ink(legends, (0, 0, DECK), front, over, PALE, worn=.2, reach=4)])
    grey = polymer((.105, .11, .105), .55, grain=.4, wear=.7, dust=.3, bevel=.5, edge=1.4, name='module')
    drive = metal(ALLOY, .42, brushed=.6, tarnish=.4, dust=.25, bevel=.4, edge=1.2, name='drive')
    soft = rubber((.034, .035, .037), .72, wear=.5, dust=.25, bevel=.6, name='keys', inks=[
        Ink(keys, (-38, -46, DECK + 14), front, over, PALE, worn=.15, reach=8)])
    screen = glass((.004, .007, .006), .1, dust=.15, name='display')
    gold = metal(GOLD, .28, tarnish=.3, dust=.1, bevel=.2, edge=.6, name='contacts')
    red = polymer(RED, .42, grain=.2, wear=.7, dust=.2, bevel=.4, name='guard')
    cell = polymer((.030, .034, .026), .6, grain=.5, wear=.8, dust=.35, bevel=.6, name='battery', inks=[
        Ink(lines(96, 60, [('BB-2590/U', 0, 18, 9.5), ('LI-ION  28.8 V  9.9 AH', 0, 3, 5.6), ('DO NOT INCINERATE', 0, -9, 4.6), ('24067-3', 0, -20, 4.6)], 8),
            (276, 132, DECK + 66), front, over, AMBER, worn=.35, reach=4)])
    pcb = polymer((.012, .075, .030), .38, grain=.1, wear=.1, dust=.25, bevel=.1, name='board')
    chip = polymer((.014, .014, .015), .5, grain=.5, wear=.2, dust=.25, bevel=.3, name='chip')
    liner = rubber((.045, .046, .050), .95, wear=.1, dust=.35, bevel=0, name='foam')
    paper = polymer((.50, .44, .31), .5, grain=.1, wear=.2, scuff=.8, dust=.25, bevel=.2, name='map', inks=[
        Ink(c, (0, Y, 346), front, (0, -1, 0), tone, .5, worn=.05, depth=0, reach=6, opacity=o)
        for c, tone, o in ((ground, (.24, .13, .055), .75), (streets, (.20, .17, .13), .8), (grid, (.04, .09, .20), .8), (marks, (.52, .02, .012), 1))])
    label = polymer((.42, .40, .34), .7, grain=.1, wear=.2, dust=.2, bevel=0, name='label')
    strap = cloth((.030, .032, .030), 1.6, dust=.4, name='webbing')
    wires = {k: rubber(c, .5, wear=.1, dust=.2, bevel=0, name=k) for k, c in (('red', (.36, .018, .012)), ('black', (.018, .018, .018)), ('yellow', (.52, .32, .02)))}

    # ==================================================================== lower shell
    tub_ = a.add(tub, shell, cage=7)
    for face, w in ((0, 0), (180, 0)):
        with a.at((0, Y, 0), (0, 0, face)):
            tub_.matrix = a.frames[-1]
            for x in (-1, 1):
                tub_.detail(groove(96, 190, 12), shell, (x * 214, -217, 178), (92.1, 0, 0))
    tub_.matrix = a.frames[0]
    for x in (-296, -140, 140, 296):
        a.add(gusset(34, 60, 328, 13), shell, (x, Y - 215, 0), share='rib', density=.8)
        a.add(gusset(34, 60, 328, 13), shell, (x, Y + 215, 0), (0, 0, 180), share='rib')
    for s in (-1, 1):
        for y in (-128, 128):
            a.add(gusset(34, 60, 328, 13), shell, (s * 339, Y + y, 0), (0, 0, 90 * s), share='rib')
        for y in (-1, 1):
            a.add(boot, bumper, (s * 288, Y + y * 166, 0), (0, 0, 0 if s * y < 0 else 180), share=('boot', s * y), density=.8)
    a.add(lambda q: stack([[(x, y + Y, z) for x, y in rect(w, d, r, q(4, 14))] for w, d, r, z in
                           ((724, 456, 58, 362), (724, 456, 58, 369), (716, 448, 55, 371), (700, 432, 49, 369), (700, 432, 49, 362))], loop=True, axis=(0, 0, 1), seams=4), seal, density=.6)
    for x in (-215, 215):
        with a.at((x, Y - 232, 0)):
            a.add(lambda q: box(84, 14, 74, 2.5, q(1, 5)), dark, (0, 1, 284), share='latch bed', density=.8)
            a.add(lever, orange, (0, -10, 282), share='lever', density=1.1, cage=3).detail(
                groove(42, 44, 6, 3, 1.2), orange, (0, -6, 58), (90, 0, 0)).detail(
                lambda q: merge(*[box(50, 1.8, 2, .8, 3).placed((0, -3.6 - i * .9, 17 - i * 4.4), (90, 0, 0)) for i in range(3)]), orange)
            a.add(lambda q: lathe(fillet([(5, -40), (5, 40)], 0, 1, False), q(10, 40)), steel, (0, -9, 340), (0, 90, 0), share='latch pin')
            for s in (-1, 1):
                a.add(lambda q: box(7, 17, 34, 2, q(1, 5)), dark, (s * 40, -8, 322), share='latch cheek', density=.8)
    a.add(lambda q: box(122, 12, 44, 2.5, q(1, 5)), dark, (0, Y - 238, 294), density=2.2)
    for x in (-104, 104):
        a.add(lambda q: box(38, 26, 58, 5, q(2, 6)), dark, (x, Y - 228, 172), share='handle shoe', density=.8).detail(
            rivets([(0, 0, 0)], 6, 3), steel, (0, -13, 42), (90, 0, 0))
    a.add(lambda q: sweep(bend([(-104, 0, 0), (-104, -34, -12), (104, -34, -12), (104, 0, 0)], 18, q(3, 10)), circle(6, q(8, 20)), crease=80), steel, (0, Y - 238, 206), density=.8)
    a.add(lambda q: lathe(fillet([(9, -74), (15, -68), (15, 68), (9, 74)], [0, 5, 5, 0], q(2, 6), False), q(12, 96),
                          turn=(lambda t, r, z: r - (1.1 * max(0, cos(z * .55)) ** 4 if abs(z) < 62 else 0)) if q.fine else None), bumper,
          (0, Y - 272, 194), (0, 90, 0), density=.9)
    # Pressure equalisation valve.
    a.add(lambda q: lathe(fillet([(17, 0), (17, 6), (11, 7), (11, 12), (0, 12)], [0, 1.5, 1, 1.5, 0], q(1, 5), False), q(16, 144),
                          turn=(lambda t, r, z: r - (.9 * max(0, cos(t * 18)) if r > 15 and z > .5 else 0)) if q.fine else None), steel, (88, Y - 221, 268), (90, 0, 0), density=.9)

    # Hinges: fixed leaf and its barrel.
    for x in (-230, 230):
        a.add(lambda q: box(74, 9, 62, 2, q(1, 5)), dark, (x, 222, 304), share='leaf', density=.7).detail(rivets([(-24, -20, 0), (24, -20, 0), (0, -8, 0)]), steel, (0, 4.4, 35), (-90, 0, 0))
        a.add(lambda q: lathe(fillet([(9.5, -13), (9.5, 13)], 0, 1, False), q(12, 48)), dark, (x, *HINGE[1:]), (0, 90, 0), share='barrel', density=.7)
        a.add(lambda q: box(24, 8, 24, 2, q(1, 4)), dark, (x, 231.5, 352), share='neck', density=.7)

    # ================================================================ instrument deck
    deck = a.add(lambda q: extrude(rect(674, 406, 39, q(4, 14)), 8, 1, q(1, 3)), panel, (0, Y, DECK - 8), density=1.15)
    for x in (-318, -170, 92, 318):
        for y in (-196, 180):
            a.add(bolt, steel, (x, y, DECK), share='bolt', density=1.1)
    # Four data drives in their cage.
    a.add(lambda q: box(140, 216, 16, 2.5, q(1, 5)), dark, (-250, 40, DECK), density=.8)
    for i in range(4):
        with a.at((-250, -36 + i * 50.6, DECK + 10 + (6 if i == 2 else 0))):
            a.add(sled, drive, share='sled', density=1.15).detail(lambda q: box(52, 26, .5), label, (24, 0, 33.9))
            a.add(lambda q: sweep(bend([(-19, 0, 0), (-19, 0, 15), (19, 0, 15), (19, 0, 0)], 6, q(2, 7)), rect(9, 4.4, 1.4, q(1, 5)), guide=(0, 1, 0)), orange,
                  (-30, 0, 32), share='pull', density=1.1)
    # Tilted display and its hood.
    centre, tilt = SCREEN
    with a.at(centre, (tilt, 0, 0)):
        a.add(lambda q: box(244, 128, 30, 5, q(2, 6)), grey, (0, 0, -26), density=.95)
        a.add(lambda q: stack([[(x, y, z) for x, y in rect(w, h, r, q(2, 8))] for w, h, r, z in ((236, 120, 8, 0), (236, 120, 8, 9), (228, 112, 6, 11), (212, 96, 3, 11), (206, 90, 2, 5), (206, 90, 2, 0))],
                              loop=True, axis=(0, 0, 1)), dark, density=1.)
        a.add(lambda q: box(208, 92, 2.5), screen, (0, 0, 3), density=.8)
    # Keyboard.
    a.add(lambda q: box(232, 108, 8, 3, q(1, 5), 6), dark, (-38, -46, DECK), density=.8)

    def cap(w):
        return lambda q: stack([[(x, y, z) for x, y in rect(ww, dd, r, q(1, 5))] for ww, dd, r, z in
                                (((w, 18, 2.4, 0), (w - 3.4, 14.4, 2, 6)) if not q.fine else
                                 ((w, 18, 2.4, 0), (w - .5, 17.5, 2.4, 3), (w - 1.8, 16.2, 2.2, 5.4), (w - 3.4, 14.4, 2, 6), (w * .3, 4, .8, 5.3)))], (False, True), axis=(0, 0, 1))
    for r in range(4):
        for i in range(10):
            a.add(cap(18), soft, (-132.5 + i * 21, -10 - r * 21, DECK + 8), density=1.7)
    for x, w in ((-122, 39), (-38, 122), (46, 39)):
        a.add(cap(w), soft, (x, -92, DECK + 8), density=1.5)

    # Service header: the socket that sparks while the alarm runs.
    a.add(lambda q: box(62, 26, 12, 2, q(1, 5)), chip, (SPARK[0], SPARK[1], DECK), density=1.1)
    for i in range(6):
        a.add(lambda q: box(4.6, 12, 4, .5, q(1, 3)), gold, (SPARK[0] - 22 + i * 8.8, SPARK[1], DECK + 12), share='contact', density=1.1)
    # Bayonet connectors.
    for x, r in ((132, 17), (186, 17)):
        a.add(plug(r, 24, 16), steel if x < 150 else dark, (x, 146, DECK), density=1.05).detail(
            lambda q: merge(*[lathe([(1.5, 0), (1.5, 3), (0, 4)], 16).placed((7 * cos(t), 7 * sin(t), 15)) for t in (tau * k / 6 for k in range(6))]), gold)
    # Battery with its strap.
    a.add(lambda q: box(96, 104, 66, 5, q(2, 6)), cell, (276, 124, DECK), density=.95).detail(
        lambda q: merge(*[box(3, 80, 1.6, .7, 3).placed((s * (42 - k * 5), 0, 65.4)) for s in (-1, 1) for k in range(2)]), cell)
    a.add(lambda q: box(100, 20, 69.5, 5.6, q(2, 5)), strap, (276, 92, DECK), density=.8)
    a.add(lambda q: box(26, 30, 5, 1.4, q(1, 5)), steel, (290, 92, DECK + 68.5), density=.9)
    # Guarded zeroize switch and two toggles.
    a.add(lambda q: merge(box(26, 40, 6, 1.2, q(1, 4)), *[box(4, 38, 24, 1.4, q(1, 4)).placed((s * 11, 0, 0)) for s in (-1, 1)], box(26, 24, 4, 1.4, q(1, 4)).placed((0, 6, 22), (14, 0, 0))), red,
          (216, 14, DECK), density=1.1)
    for x, lean in ((272, 24), (299, -24)):
        a.add(lambda q: lathe(fillet([(9, 0), (9, 4), (6, 5), (6, 9), (0, 9)], [0, .6, 0, .8, 0], q(1, 4), False), q(10, 48),
                              turn=(lambda t, r, z: min(r, 7.8 / cos((t + pi / 6) % (pi / 3) - pi / 6)) if r > 7 else r) if q.fine else None), steel, (x, 14, DECK), share='bush', density=1.1)
        a.add(lambda q: lathe(fillet([(2.4, 0), (3.6, 20), (0, 21.5)], [0, 1.6, 0], q(1, 5), False), q(8, 32)), steel, (x, 14, DECK + 7), (lean, 0, 0), share='bat', density=1.1)
    # Open access panel onto the signal board.
    with a.at((226, -112, DECK)):
        a.add(lambda q: stack([[(x, y, z) for x, y in rect(w, h, r, q(1, 6))] for w, h, r, z in ((196, 128, 8, 0), (196, 128, 8, 5), (190, 122, 6, 7), (176, 108, 3, 7), (174, 106, 3, 0))],
                              loop=True, axis=(0, 0, 1)), dark, density=.9)
        board = a.add(lambda q: box(176, 108, 2), pcb, (0, 0, .2), density=1.3)
        pick = random.Random(4)
        for _ in range(90):
            x, y = pick.uniform(-82, 82), pick.uniform(-48, 48)
            w = pick.choice((3, 4, 6))
            board.detail(lambda q, w=w: box(w, 2.2, 1.3, .2, 1), pick.choice((chip, steel, gold, chip)), (x, y, 1.8), (0, 0, pick.choice((0, 90))))
        for i in range(26):
            y = -46 + i * 3.6
            board.detail(lambda q, i=i: box(30 + (i * 37 % 60), .7, .3), gold, (-60 + (i * 53 % 90), y, 1.9))
        a.add(lambda q: box(46, 46, 6, 1, q(1, 3)), chip, (-34, 6, 2), density=1.2).detail(lambda q: lathe([(2, 0), (2, .3), (0, .3)], 20), steel, (-17, 17, 5.9))
        fins = a.add(lambda q: box(44, 40, 16, .6, q(1, 3)), steel, (34, 22, 2), density=1.)
        fins.detail(lambda q: merge(*[box(1.6, 40.6, .8, .2, 1).placed((-19 + 4.2 * i, 0, 15.6)) for i in range(10)]), chip)
        for i in range(3):
            a.add(lambda q: lathe(fillet([(6.4, 0), (6.4, 17), (0, 17.4)], [0, 1, 0], q(1, 4), False), q(10, 48)), wires['black'] if i else grey, (68, -36 + i * 16, 2), share='capacitor', density=1.1)
        a.add(lambda q: box(56, 12, 11, 1, q(1, 3)), chip, (12, -36, 2), density=1.1).detail(lambda q: merge(*[box(3, 5, .8).placed((-24 + 5.3 * i, 0, 10.6)) for i in range(10)]), gold)
    # Harness: battery to header, header to board, drives to display.
    for k, (tone, y) in enumerate((('red', 0), ('black', 7), ('yellow', 14))):
        a.add(tube([(236, 84 + y, DECK + 30), (214, 78 + y, DECK + 40), (184, 60 + y, DECK + 24 + k * 3), (168, 10 + y, DECK + 7), (152 - k * 9, -24, DECK + 9), (150 - k * 9, -48, DECK + 11)], 2.7, 14), wires[tone], density=.9)
    a.add(tube([(116, -72, DECK + 9), (110, -92, DECK + 14), (118, -122, DECK + 12), (150, -146, DECK + 14), (208, -148, DECK + 9)], 4.4, 12), wires['black'], density=.9)
    a.add(tube([(-184, 116, DECK + 20), (-172, 124, DECK + 24), (-166, 146, DECK + 10), (-140, 172, DECK + 5), (-60, 178, DECK + 5), (60, 176, DECK + 5), (112, 160, DECK + 10)], 4.2, 18), wires['black'], density=.8)

    # ============================================================================ lid
    with a.at(group='lid'):
        lid = a.add(cover, shell, cage=5)
        for x in (-1, 1):
            lid.detail(groove(250, 250, 18, 5, 2), shell, (x * 148, Y + 16, 440))
        for x, y, d in ((-286, 38, 262), (286, 6, 326)):
            a.add(lambda q, d=d: box(62, d, 16, 5, q(2, 6), 9), shell, (x, y - 8, 434), density=.85)
            a.add(lambda q, d=d: box(34, d - 34, 5, 2, q(1, 5), 6), bumper, (x, y - 8, 448), density=.85).detail(
                lambda q, d=d: merge(*[box(26, 5, 1.6, .7, 3).placed((0, k * 14, 4.4)) for k in range(-int(d / 34), int(d / 34) + 1)]), bumper)
        a.add(lambda q: box(290, 112, 5, 1.6, q(1, 5), 8), etched, (21, -15, 440), density=1.7)
        for x in (-137, 137):
            for y in (-48, 48):
                a.add(bolt, steel, (21 + x, -15 + y, 443.6), scale=.7, share='bolt')
        for x in (-215, 215):
            a.add(lambda q: box(64, 9, 17, 2.4, q(1, 5)), dark, (x, Y - 233, 379), share='striker', density=.8)
        for x in (-230, 230):
            for s in (-1, 1):
                a.add(lambda q: lathe(fillet([(9.5, -11), (9.5, 11)], 0, 1, False), q(12, 48)), dark, (x + s * 25.5, *HINGE[1:]), (0, 90, 0), share='moving barrel', density=.7)
                a.add(lambda q: lathe(fillet([(4, 0), (4, 5.5), (0, 6)], [0, 1.5, 0], q(1, 5), False), q(8, 32)), steel, (x + s * 36.5, *HINGE[1:]), (0, 90 * s, 0), share='pin head', density=.9)
                a.add(lambda q: box(21, 8, 13, 1.5, q(1, 4)), dark, (x + s * 25.5, 229.5, 380), share='moving neck', density=.7)
            a.add(lambda q: box(74, 9, 30, 2, q(1, 5)), dark, (x, 228.5, 390.5), share='moving leaf', density=.7).detail(rivets([(-24, 0, 0), (24, 0, 0)]), steel, (0, 4.4, 17), (-90, 0, 0))
        # Beacon mount and guard.
        with a.at((*BEACON, 432)):
            a.add(lambda q: lathe(fillet([(43, 0), (43, 9), (36, 14), (31, 14), (31, 20), (26, 22)], [0, 3, 1, 1, 1.5, 0], q(1, 6), False), q(24, 96)), dark, density=1.)
            for turn in (45, 135):
                a.add(lambda q: sweep(bend([(-37, 0, 8), (-35, 0, 40), (-16, 0, 57), (16, 0, 57), (35, 0, 40), (37, 0, 8)], 13, q(2, 7)), circle(2.6, q(6, 18)), guide=(0, 1, 0), crease=80), steel,
                      rot=(0, 0, turn), share='guard', density=.9)
        a.add(foam, liner, density=.55, cage=7)
        a.add(lambda q: box(304, 194, 3, .6, q(1, 3), 5), paper, (0, Y, 345.6), density=1.35)
        for x in (-1, 1):
            a.add(lambda q: box(17, 330, 5, 1, q(1, 3)), strap, (x * 118, Y, 344), density=.8)

    a.bake(apart=('lid',))
    assemble(a, folder)


# --------------------------------------------------------------------- lights, export
def lamp(name, mesh, rgb, origin=(0, 0, 0)):
    """Glowing parts carry their own material; gameplay replaces it."""
    data = bpy.data.meshes.new(name)
    data.from_pydata([tuple((c - o) * .001 for c, o in zip(v, origin)) for v in mesh.verts], [], mesh.faces, shade_flat=False)
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = True
    shader = mat.node_tree.nodes['Principled BSDF']
    shader.inputs['Base Color'].default_value = shader.inputs['Emission Color'].default_value = (*rgb, 1)
    shader.inputs['Emission Strength'].default_value = 1
    data.materials.append(mat)
    return link(name, data)


def readout():
    """Phosphor text on the display, as flat dashes, plus the panel's status lamps."""
    centre, tilt = SCREEN
    pick, tiles = random.Random(8), []
    dash = lambda x, y, w, h: tiles.append(Mesh([(x, y, 5.9), (x + w, y, 5.9), (x + w, y + h, 5.9), (x, y + h, 5.9)], [[0, 1, 2, 3]], [[(0, 0)] * 4], [0]))
    for row in range(7):
        x = -94
        while x < (8 if row else 60):
            w = pick.choice((5, 9, 13, 18))
            dash(x, 30 - row * 11, w, 4.2 if row else 5.6)
            x += w + 4
    # Signal trace in a framed box.
    for x, y, w, h in ((22, -38, 74, 1), (22, 22, 74, 1), (22, -38, 1, 61), (95, -38, 1, 61)):
        dash(x, y, w, h)
    for i in range(15):
        dash(26 + i * 4.5, -34, 3, 6 + 42 * abs(sin(i * 1.27) * cos(i * .41)))
    glow = [m.moved(frame(centre, (tilt, 0, 0))) for m in tiles]
    dome = lathe([(3.6, 0), (2.6, 1.8), (0, 2.4)], 8)
    glow += [dome.placed((-203, -36 + i * 50.6 + 9, DECK + 43.8 + (6 if i == 2 else 0))) for i in range(4)]
    glow += [dome.placed((x, 38, DECK - .2)) for x in (244, 256)]
    return merge(*glow)


def assemble(a, folder):
    empty = lambda name, at, parent=None: place(link(name, None), at, parent)
    root = empty('INTEL_CASE', (0, 0, 0))
    hinge = empty('INTEL_HINGE', HINGE, root)
    spark = empty('INTEL_SPARK', SPARK, root)
    made = a.meshes({'body': ('INTEL_BODY', (0, 0, 0)), 'lid': ('INTEL_LID', HINGE)})
    lens = loft([(452, 52, 52, 25.9, *BEACON), (470, 48, 48, 23.9, *BEACON), (480, 34, 34, 16.9, *BEACON), (484, 14, 14, 6.9, *BEACON)], 3)
    beacon, leds = lamp('INTEL_BEACON', lens, (.8, .015, .005), HINGE), lamp('INTEL_LEDS', readout(), (.06, .8, .34))
    made['body'].parent = leds.parent = root
    made['lid'].parent = beacon.parent = hinge
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / 'intel-case.blend'))
    export(folder / 'intel-case.glb', [root, hinge, spark, *made.values(), beacon, leds])


def place(obj, at, parent):
    obj.location = [c * .001 for c in at]
    obj.parent = parent
    return obj


if __name__ == '__main__':
    build(output(OUT))
