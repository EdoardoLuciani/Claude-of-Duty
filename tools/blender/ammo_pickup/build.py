"""Field supply can: an open steel ammunition can with linked 7.62, loaded magazines and cartons."""
from math import cos, pi, radians, sin
from pathlib import Path
import sys

import bpy
from mathutils import Vector

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent)]
from prop_kit.bake import Asset, export, output
from prop_kit.finishes import Canvas, Ink, metal, paint, polymer, rubber
from prop_kit.shapes import bead, bend, box, circle, extrude, fillet, frame, lathe, loft, merge, rect, sheet, stack, sweep

OUT = HERE.parents[2] / '.cache/blender/props/ammo-pickup'
GREEN, YELLOW = (.060, .072, .034), (.60, .39, .055)
CARD, PRINT = (.33, .235, .135), (.03, .028, .025)
W, D, FLOOR, RIM = 372, 236, 25, 226        # outer footprint, underside and rolled edge
HINGE, SWING = (0, D / 2 + 7, RIM - 1), -112  # lid pin and its open angle
PITCH, ROUNDS = 12.95, 18                   # one belt row


# ------------------------------------------------------------------------ artwork
def stencil():
    c = Canvas(300, 130, 5)
    c.text('AMMUNITION', 0, 34, 24, 'stamp', spacing=1.06)
    c.rect(0, 14.5, 262, 2.2)
    c.text('200 CARTRIDGES  7.62 MM', 0, 2, 12.5, 'stamp', spacing=1.06)
    c.text('NATO BALL M80  LINKED M13', 0, -16, 10, 'stamp', spacing=1.06)
    c.text('LOT CD-24L067-012', -30, -34, 8, 'stamp', spacing=1.06)
    c.disc(112, -34, 13)
    c.disc(112, -34, 10.8, 0)
    c.rect(112, -34, 22, 2)
    c.rect(112, -34, 2, 22)
    return c


def lid_art():
    c = Canvas(260, 150, 5)
    c.text('AMMO', 0, 24, 44, 'stamp', spacing=1.08)
    c.text('FIELD SUPPLY  EACH 30 LB', 0, -22, 12, 'stamp', spacing=1.08)
    c.rect(0, -38, 210, 2.4)
    return c


def notice():
    """Packing slip glued inside the lid: paper first, then its print."""
    paper, text = Canvas(150, 104, 7), Canvas(150, 104, 11)
    paper.rect(0, 0, 146, 100)
    text.text('PACKING RECORD', 0, 39, 8, 'stamp', spacing=1.05)
    text.rect(0, 31, 134, 1.2)
    for i, line in enumerate(('CTG 7.62 MM BALL M80 LINKED     200', 'MAG 5.56 MM 30 RD LOADED          4',
                              'CTG 9 MM BALL M882 CTN 50         2', 'CTG 12 GA 00 BUCK CTN 25          1')):
        text.text(line, -64, 23 - 9.4 * i, 4.6, 'stamp', 'LEFT')
    text.rect(0, -15, 134, .8)
    text.text('KEEP DRY.  RESEAL AFTER USE.  RETURN EMPTY CAN.', 0, -22, 4, 'stamp')
    text.text('INSPECTED', -38, -35, 5, 'stamp')
    text.frame(-38, -35, 48, 12, .9)
    for i in range(40):
        text.rect(10 + i * 1.4, -36, .5 + .7 * ((i * 11) % 7 > 3), 13)
    return paper, text


# -------------------------------------------------------------------------- shapes
def can(q):
    """One pressed skin: folded foot, drafted wall, rolled rim and the inner wall down to the load."""
    rows = [(FLOOR, W - 26, D - 26, 14), (FLOOR + 1.5, W - 14, D - 14, 20), (FLOOR + 8, W - 9, D - 9, 22), (FLOOR + 12, W - 13, D - 13, 20),
            (FLOOR + 18, W - 12, D - 12, 20), (RIM - 22, W - 7, D - 7, 21), (RIM - 17, W - 1, D - 1, 23), (RIM - 5, W - 1, D - 1, 23),
            (RIM - 1, W - 1, D - 1, 23), (RIM, W - 4, D - 4, 22), (RIM - 1.4, W - 13, D - 13, 18), (RIM - 6, W - 18, D - 18, 16), (150, W - 24, D - 24, 14)]
    if not q.fine:
        rows = [rows[i] for i in (0, 2, 3, 5, 6, 8, 10, 12)]
    return loft(rows, q(3, 14), seams=4)


def rib(length, wide, high):
    return lambda q: extrude(rect(length, wide, wide / 2 - .1, 10), high, high * .85, 5)


def lid(q):
    """Local frame: hinge pin at the origin, closed lid reaching towards -Y, top at +Z."""
    y = -D / 2 - 5
    rows = [(-17, W + 5, D + 5, 25), (-17.6, W + 9, D + 9, 27), (-16.4, W + 9.6, D + 9.6, 27), (4, W + 9, D + 9, 27), (8, W + 5, D + 5, 25),
            (9.4, W - 4, D - 4, 22), (9.4, W - 40, D - 40, 16), (13, W - 52, D - 52, 12)]
    under = [(6.6, W - 56, D - 56, 12), (3, W - 44, D - 44, 16), (2.6, W - 5, D - 5, 20), (0, W - 3, D - 3, 21), (-16, W, D, 23)]
    if not q.fine:
        rows, under = [rows[i] for i in (1, 3, 5, 6, 7)], [under[i] for i in (0, 1, 2)]
    # One closed loop from the skirt over the top, and back along the underside.
    outer, inner = (loft([(*r, 0, y) for r in side], q(3, 12), 4, (False, True)) for side in (rows, [rows[0]] + under[::-1]))
    return merge(outer, inner.flipped())


def lying(profile, coarse, tip, start, span, sides):
    """A cartridge lying along Y, nose forward and `tip` from its base; only its exposed upper
    side is modelled. `profile` gives (length, radius), `coarse` the rows the runtime keeps."""
    def shape(q):
        rows = profile if q.fine else [profile[i] for i in coarse]
        n = q(sides, 28)
        arc = [radians(start + span * i / n) for i in range(n + 1)]
        ring = lambda r, y: [(r * cos(t), y, r * sin(t)) for t in arc]
        skin = lambda rings: stack(rings, (False, False), wrap=False, crease=60)
        return merge(skin([ring(r, tip - y) for y, r in rows]), skin([ring(r, tip) for r in (.01, profile[0][1])]))
    return shape


# 7.62 x 51 for the belts, 5.56 x 45 for the magazines.
cartridge = lying([(0, 5.9), (1.3, 5.95), (1.4, 5.2), (2.9, 5.2), (3.6, 5.95), (39.5, 5.75), (43.6, 4.35), (51, 4.3), (51.15, 3.92), (58, 3.75),
                   (64, 2.7), (68.5, 1.35), (71, .5)], (0, 5, 6, 7, 10, 12), 35.5, -14, 208, 5)
small_round = lying([(0, 4.75), (1, 4.8), (1.2, 4.1), (2.4, 4.1), (3, 4.8), (36, 4.5), (39.5, 3.2), (44.7, 3.2), (44.9, 2.84), (51, 2.5), (55.5, 1.2),
                     (57.4, .3)], (0, 5, 6, 9, 11), 29, 0, 180, 7)


def sag(i, row):
    """Height of round `i` where its belt settles into the can."""
    return 2.2 * sin(i * .55 + row * 1.9)


def links(row):
    """M13 belt: a corrugated steel web riding over the cases."""
    length = ROUNDS * PITCH

    def crest(x):
        return 6.75 * max(.12, sin(pi * min(1, max(0, ((x / PITCH) % 1 - .02) / .96)))) ** .62 + sag(x / PITCH - .5, row)

    def shape(q):
        return merge(*[sheet(lambda u, v: (u * length, a + (b - a) * v, crest(min(u * length, length - 1e-6))), ROUNDS * q(4, 20), 1, .9 if q.fine else 0, 70)
                       for a, b in ((15.5, 27.5), (1.5, 9.5))])
    return shape


def magazine(q):
    """Top of a loaded aluminium 30-round magazine standing in the can."""
    body = loft([(130, 22.6, 62, 3), (187, 22.6, 62, 3), (188.4, 20.4, 60, 2.4)], q(1, 8), seams=1)
    if not q.fine:
        return body
    return merge(body, *[extrude(rect(3, 50, 1.4, 6), 1, .7, 4).placed((s * 11, -2, 160), (0, 90 * s, 0)) for s in (-1, 1)])


def lips(q):
    """Feed lips curling over the top round."""
    section = fillet([(11.2, -4), (11.2, 5.2), (5.2, 8.6), (4.9, 7.6), (10, 4.5), (10, -4)], [0, 2.4, 0, 0, 1.8, 0], q(1, 6))
    one = stack([[(x, y, z) for x, z in section] for y in (-21, 27)], axis=(0, 1, 0))
    return merge(one, one.placed(scale=(-1, 1, 1)))


def small_round(q):
    profile = [(0, 4.75), (1, 4.8), (1.2, 4.1), (2.4, 4.1), (3, 4.8), (36, 4.5), (39.5, 3.2), (44.7, 3.2), (44.9, 2.84), (51, 2.5), (55.5, 1.2), (57.4, .3)]
    if not q.fine:
        profile = [profile[i] for i in (0, 5, 6, 9, 11)]
    n = q(7, 28)
    arc = [radians(180 * i / n) for i in range(n + 1)]
    body = stack([[(r * cos(t), 29 - y, r * sin(t)) for t in arc] for y, r in profile], (False, False), wrap=False, crease=60)
    cap = stack([[(r * cos(t), 29, r * sin(t)) for t in arc] for r in (.01, 4.75)], (False, False), wrap=False, crease=60)
    return merge(body, cap)


def carton(w, d, h):
    def shape(q):
        body = box(w, d, h, .7, q(1, 3))
        if not q.fine:
            return body
        # Tuck flap standing slightly proud along one edge.
        return merge(body, box(w - 3, d * .3, .7, .25, 2).placed((0, -d * .34, h - .3)))
    return shape


def bail(span, drop, r=3.4):
    """Hanging wire handle with a rolled grip."""
    path = [(-span / 2, 0, 0), (-span / 2, 0, -drop), (span / 2, 0, -drop), (span / 2, 0, 0)]
    return lambda q: sweep(bend(path, 13, q(3, 10)), circle(r, q(6, 20)), guide=(0, 1, 0), crease=80)


def build(folder):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    a = Asset('AmmoCan', folder, (2048, 2048), reach=70, grime=1.)
    front, top = stencil(), lid_art()
    paper, text = notice()
    skin = dict(gloss=.52, dust=.8, bevel=.9, edge=1.7, peel=.35)
    body = paint(GREEN, wear=.72, rust=.42, spots=.75, scuff=.9, name='can', **skin, inks=[
        Ink(front, (0, -D / 2, 116), (1, 0, 0), (0, 0, 1), YELLOW, worn=.75, reach=14),
        Ink(front, (0, D / 2, 116), (-1, 0, 0), (0, 0, 1), YELLOW, worn=.75, reach=14)])
    # Art on the lid is laid out in its closed frame, then swung with it.
    swing = frame(HINGE, (SWING, 0, 0))
    swung = lambda y, z: swing @ Vector((0, y, z))
    down = swing.to_3x3() @ Vector((0, -1, 0))
    cover = paint(GREEN, wear=.72, rust=.36, spots=.7, scuff=.9, name='lid', **skin, inks=[
        Ink(top, swung(-D / 2 - 5, 13), (-1, 0, 0), down, YELLOW, worn=.7, reach=9),
        Ink(paper, swung(-D / 2 - 5, 6.6), (1, 0, 0), down, (.50, .455, .34), .85, depth=.6, worn=.12, reach=7),
        Ink(text, swung(-D / 2 - 5, 6.6), (1, 0, 0), down, PRINT, .8, worn=.25, depth=0, reach=7)])
    hard = paint(GREEN, wear=1.05, rust=.4, gloss=.5, dust=.7, bevel=.5, edge=1.4, spots=.7, scuff=1., name='fittings')
    zinc = metal((.52, .52, .50), .38, tarnish=.7, stain=(.10, .055, .028), dust=.55, bevel=.4, edge=1., name='zinc')
    seal = rubber((.018, .018, .019), .85, dust=.6, bevel=.6, name='gasket')
    brass = metal((.86, .64, .27), .25, tarnish=.75, stain=(.28, .14, .035), dust=.25, bevel=.15, edge=.4, name='brass', brushed=.12)
    jacket = metal((.84, .47, .33), .27, tarnish=.9, stain=(.16, .06, .025), dust=.25, bevel=.1, edge=.4, name='jacket')
    steel = metal((.15, .152, .155), .5, tarnish=.5, dust=.35, bevel=.1, edge=.5, name='links', polish=.7)
    alloy = paint((.07, .072, .072), wear=.6, gloss=.45, under=(.80, .81, .82), primer=(.20, .20, .20), dust=.5, bevel=.3, edge=1., name='magazine')
    void = polymer((.012, .012, .011), .9, grain=0, wear=0, dust=.9, bevel=0, name='floor')

    # --- can
    shell = a.add(can, body, cage=5)
    for turned in (0, 180):
        with a.at(rot=(0, 0, turned)):
            shell.detail(bead(W - 66, 116, 14, 5, 2.6), body, (0, -D / 2 + 4.4, 116), (89, 0, 0), a.frames[-1])
    for turned in (90, -90):
        with a.at(rot=(0, 0, turned)):
            shell.detail(bead(D - 66, 116, 14, 5, 2.6), body, (0, -W / 2 + 4.4, 116), (89, 0, 0), a.frames[-1])
            for x in range(-3, 4):
                shell.detail(lambda q: lathe([(3.4, 0), (3, .5), (1.4, .1), (0, .1)], 24), body, (x * 26, -W / 2 + .6, RIM - 11), (90, 0, 0), a.frames[-1])

    # --- end handles
    for side in (-1, 1):
        with a.at((side * (W / 2 - 4), 0, 176), (0, 0, 90 * side)):
            for x in (-46, 46):
                plate = a.add(lambda q: extrude(fillet([(-13, -15), (13, -15), (13, 9), (6, 15), (-6, 15), (-13, 9)], 2.5, q(1, 5)), 3, .8, q(1, 4)), hard,
                              (x, 0, 0), (90, 0, 0), share='plate', density=.9)
                for dx, dy in ((-8, -9), (8, -9)):
                    plate.detail(lambda q: lathe([(3.1, 2.6), (2.9, 3.9), (1.6, 4.9), (0, 5.1)], 24), hard, (dx, dy, 0))
                a.add(lambda q: extrude(fillet([(-6.5, 0), (6.5, 0), (6.5, 8), (-6.5, 8)], [0, 0, 5, 5], q(2, 8)), 15, .6, q(1, 4)), hard,
                      (x - 7.5, -2, 8), (90, 0, 90), share='eye', density=.9)
            a.add(bail(92, 46), zinc, (0, -7, 11), (-5, 0, 0), share='bail', density=.8)
            a.add(lambda q: lathe([(6.6, -28), (6.6, 28)], q(10, 48)), seal, (0, -11, -35), (0, 90, 0), share='grip', density=.8)

    # --- latches, thrown open against the front
    path = [(0, -6.5, -10), (0, -9.5, -16), (0, -8.6, -34), (0, -9.5, -52), (0, -14.5, -60)]
    for x in (-118, 118):
        with a.at((x, -D / 2 + 1.5, RIM - 24)):
            a.add(lambda q: extrude(rect(44, 40, 3, q(1, 6)), 3, .8, q(1, 4)), hard, (0, 0, -8), (90, 0, 0), share='bed', density=.9).detail(
                lambda q: merge(*[lathe([(2.8, 2.6), (2.6, 3.8), (1.4, 4.7), (0, 4.8)], 24).placed((sx * 17, sy * 15, 0)) for sx in (-1, 1) for sy in (-1, 1)]), hard)
            a.add(lambda q: lathe([(3.6, -19), (3.6, 19)], q(8, 32)), zinc, (0, -5.5, -14), (0, 90, 0), share='axle')
            a.add(lambda q: sweep(bend(path, 14, 8) if q.fine else path, fillet([(-16, -1.4), (16, -1.4), (16, 1.4), (-16, 1.4)], .9, q(1, 5))),
                  hard, share='lever', density=1.1)
            a.add(lambda q: sweep(bend([(-13, 0, 0), (-13, 0, -31), (13, 0, -31), (13, 0, 0)], 6, q(2, 8)), circle(1.8, q(6, 18)), guide=(0, 1, 0), crease=80), zinc,
                  (0, -12.4, -16), (6, 0, 0), share='loop', density=.8)

    # --- lid, hinge and seal
    for x in (-112, 112):
        a.add(lambda q: lathe([(5, -27), (5, 27)], q(8, 40)), zinc, (x, HINGE[1], HINGE[2]), (0, 90, 0), share='knuckle', density=.8).detail(
            lambda q: merge(*[lathe([(5.06, i * 11 - .7), (5.5, i * 11 - .5), (5.5, i * 11 + .5), (5.06, i * 11 + .7)], 40) for i in (-1, 0, 1)]), seal)
        a.add(lambda q: box(50, 3, 30, .8, q(1, 4)), hard, (x, D / 2 + 1, RIM - 36), share='strap', density=.7)
    with a.at(HINGE, (SWING, 0, 0)):
        cap = a.add(lid, cover, cage=4)
        for x in (-1, 1):
            cap.detail(rib(150, 11, 2.6), cover, (x * 128, -D / 2 - 5, 12.4), (0, 0, 90))
        a.add(lambda q: loft([(*row, 0, -D / 2 - 5) for row in
                              ((3, W - 6, D - 6, 20), (-2, W - 6, D - 6, 20), (-4, W - 10, D - 10, 18), (-2, W - 17, D - 17, 15), (3, W - 17, D - 17, 15))],
                             q(3, 12), 4, loop=True), seal, density=.7)

    # --- load
    a.add(lambda q: box(W - 22, D - 22, 4), void, (0, 0, 166), density=.25)
    for row in range(3):
        y = -71.5 + 71.5 * row
        for i in range(ROUNDS):
            a.add(cartridge, brass, (-170 + i * PITCH, y, 190 + sag(i, row)), (0, 0, 180 if row % 2 else 0), share='round', density=1.7, cage=1.3).detail(
                lambda q: lathe([(4.42, 0), (3.93, .05), (3.77, 6.8), (2.72, 12.8), (1.4, 17.4), (.55, 20), (0, 20.2)], 40), jacket, (0, 35.5 - 51.1, 0), (90, 0, 0))
        a.add(links(row), steel, (-170 - PITCH / 2, y, 190), scale=(1, -1 if row % 2 else 1, 1), density=1.1, cage=.6)
    for i in range(4):
        with a.at((79 + i * 25.4, -70 + (i % 2) * 2.5, (i * 7 % 3) * 1.6)):
            a.add(magazine, alloy, share='magazine', density=1.)
            a.add(lips, alloy, (0, 0, 187.6), share='lips', density=1.)
            a.add(small_round, brass, (0, 1.5, 190.6), share='small', density=1.6).detail(
                lambda q: lathe([(3.3, 0), (2.9, .05), (2.52, 6), (1.22, 10.6), (0, 12.7)], 32), jacket, (0, 29 - 44.8, 0), (90, 0, 0))
    for (w, d, h), (x, y, z), turn, density, title, line in (
            ((104, 62, 34), (118, 4.5, 166), 1.5, 1, '9 MM BALL', '50 CARTRIDGES M882'),
            ((104, 66, 26), (118, 74, 166), -1, 1, '12 GA 00 BUCK', '25 SHELLS M19'),
            ((70, 40, 24), (124, 66, 192), 14, 1.1, '5.56 MM', '20 CARTRIDGES')):
        a.add(carton(w, d, h), card(title, line, (x, y, z + h)), (x, y, z), (0, 0, turn), density=density)

    a.bake()
    can_, = a.meshes({'body': ('Ammo_Case', (0, 0, 0))}).values()
    export(folder, 'ammo-pickup', [can_])


def card(title, line, at):
    c = Canvas(96, 54, 8)
    c.text(title, 0, 14, 9, 'stamp', spacing=1.05)
    c.rect(0, 6, 66, 1)
    c.text(line, 0, -1, 5.5, 'stamp', spacing=1.05)
    return polymer(CARD, .88, grain=.5, wear=.6, scuff=.4, dust=.45, bevel=.3, edge=1.2, pore=.8, name='carton',
                   inks=[Ink(c, at, (1, 0, 0), (0, 1, 0), PRINT, .8, worn=.35, reach=5)])


if __name__ == '__main__':
    build(output(OUT))
