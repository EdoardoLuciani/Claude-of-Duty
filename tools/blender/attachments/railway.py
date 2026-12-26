"""C-MORE Railway reflex sight on its rail base."""
from math import cos, pi, sin, tau
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import FORWARD, LEFT, RIGHT, UP, Attachment, Canvas, block, plate, rail, revolve
from prop_kit.shapes import carve, circle, fillet, rect
from weapon_kit.finishes import BLACK, NYLON, PHOSPHATE, STEEL, bright, coated, moulded
from weapon_kit.shapes import eased

LENS_Z, LENS_R = 38.26, 14.6        # the game's sight window is this circle
BOX, DECK, LEDGE = 21.5, 22.4, 16.6     # tops of the battery box, the cover plate and the ledge
SCREWS = (-33.7, 42.9)


def tombstone(r, foot, low):
    """A circle round the lens that runs straight down to a foot, as a counter-clockwise (x, z) outline."""
    arc = [(r * cos(a), LENS_Z + r * sin(a)) for a in (pi * (-.12 + 1.24 * i / 30) for i in range(31))]
    return [(-foot, low), (foot, low), *arc]


def wordmark():
    canvas = Canvas(40, 13, 24)
    canvas.text('C-M', -18.5, 2.0, 5.2, 'sans', 'LEFT', 1.1)
    canvas.disc(-.2, 2.2, 4.3)
    canvas.disc(-.2, 2.2, 3.6, 0)
    canvas.disc(-.2, 2.2, 1.0)
    canvas.text('RE', 4.8, 2.0, 5.2, 'sans', 'LEFT', 1.1)
    canvas.text('SYSTEMS', 11.6, -1.9, 1.3, 'sans')
    canvas.text('Pat. Nos. 5,369,888 & 5,594,584', 0, -4.6, 1.7, 'sans')
    return canvas


def dial():
    """OFF to HI around the brightness knob."""
    canvas = Canvas(19, 19, 24)
    for i in range(11):
        a = tau * (.75 - (i + 1) / 12.6)
        dx, dy = cos(a), sin(a)
        canvas.polygon([(dx * 4.6 - dy * .17, dy * 4.6 + dx * .17), (dx * 6.6 - dy * .17, dy * 6.6 + dx * .17),
                        (dx * 6.6 + dy * .17, dy * 6.6 - dx * .17), (dx * 4.6 + dy * .17, dy * 4.6 - dx * .17)])
    return canvas.lines([('OFF', -4.4, -7.9, 1.8), ('HI', 4.6, -7.9, 1.8)])


if __name__ == '__main__':
    worn = [((s * 15, y, z), 8, .5) for s in (-1, 1) for y, z in ((56, 52), (-59, 20), (8, 21))]
    a = Attachment('railway', 1536, {
        'polymer': lambda inks: moulded(NYLON, .46, grain=.45, wear=.4, dust=.22, inks=inks),
        'base': lambda inks: coated(BLACK, .42, wear=.4, scuff=.45, grain=.25, thin=1.8, dust=.18, inks=inks, knocks=worn + [((13, 48, -3), 9, .7)]),
        'steel': lambda inks: coated(PHOSPHATE, .44, STEEL, wear=.35, grain=.3, dust=.12, inks=inks),
        'jaw': lambda inks: bright((.20, .19, .175), .46, inks=inks),
        'ring': lambda inks: coated((.010, .016, .018), .24, wear=0, scuff=0, dust=.05),
    }, {'Lens arm': 1.5, 'Battery box': 1.2, 'Knob': 1.5, 'Retaining': 2})

    # Rail base: slotted through, its left side cut back round the two steel jaws.
    base = plate(fillet([(-13.6, -4), (13.6, -4), (13.6, 4.2), (12.4, 5.4), (-12.4, 5.4), (-13.6, 4.2)], 0, 1), -58.6, 51, 'y')
    slots = [plate(rect(b - c, 2.6, 1.29, 3, (b + c) / 2, 2.5), -20, 20, 'x') for c, b in ((-47, -23.6), (-9.5, 14.6), (20, 36))]
    pockets = [block((-20, y - 9.2, -9), (-8.2, y + 9.2, 2.9)) for y in SCREWS] + [block((-20, -23, -9), (-11.8, 32, .6))]
    a.add('Rail base', carve(base, rail(-70, 70), *slots, *pockets), 'base', .25)
    for i, y in enumerate(SCREWS):
        jaw = plate([(-15.88, -4), (-10.4, -4), (-7.8, -1.4), (-7.8, 2.8), (-14.4, 2.8), (-15.88, 1.4)], y - 9, y + 9, 'y')
        a.add(f'Jaw {i}', carve(jaw, rail(-70, 70)), 'jaw', .3)
        a.add(f'Clamp screw {i}', revolve([(13.5, 3.7), (15.2, 3.7), (15.88, 3.0)], 16, 'x', (0, y, 1.2)), 'steel')
        a.screw(f'Clamp screw {i}', (15.88, y, 1.2), RIGHT, 2.5, 'torx', sunk=-.1)
        a.screw(f'Jaw {i}', (-15.88, y, -.6), LEFT, 1.7, 'pin', sunk=.05)

    # Battery box with its knob, clip loop and access plate.
    a.add('Battery box', block((-11.2, -60.95, 5.5), (11.2, -13.4, BOX)), 'polymer', 1.3)
    a.add('Access plate', plate(rect(17.6, 11.4, .6, 1, 0, -19.4), BOX - .5, DECK - .15, 'z'), 'polymer', .3)
    loop = [(5.4, BOX - .5), (5.4, 25.4), (3.6, 28.2), (-3.6, 28.2), (-5.4, 25.4), (-5.4, BOX - .5)]
    hole = [(3.6, BOX - 1), (3.6, 25), (2.6, 26.6), (-2.6, 26.6), (-3.6, 25), (-3.6, BOX - 1)]
    a.add('Clip loop', carve(plate(loop, -35, -26.4, 'y'), plate(hole, -36, -25, 'y')), 'polymer', .3)
    a.add('Knob', revolve([(BOX - .5, 3.1), (BOX + .8, 3.1), (BOX + .8, 2.3), (27.6, 2.3), (28.2, 1.7)], 20, 'z', (0, -46.6, 0)), 'polymer')
    a.knurl('Knob', BOX + 1.2, 27.4, 2.3, 14, .55, 'z', (0, -46.6, 0))

    # The housing is waisted behind its cover plate and steps down to a ledge under the lens.
    waist = eased([(-14.25, -4.6), (-13.9, -7.4), (-12.4, -10.4), (-11.4, -13.7)], 2)
    waist += [(-x, y) for x, y in waist[::-1]]
    nose = plate([(9.4, LEDGE), (58, LEDGE), (60.2, 13.6), (58.5, 10.4), (52, 5.6), (52, 0), (80, 0), (80, 40), (9.4, 40)], -30, 30, 'x')
    a.add('Housing', carve(plate([*waist, (14.25, 62), (-14.25, 62)], 5.6, 19.45, 'z'), nose), 'polymer', .8)
    a.add('Cover plate', plate([*waist, (14.25, 8.6), (-14.25, 8.6)], 19.6, DECK, 'z'), 'polymer', .5)

    # The lens arm sweeps up from a flat deck into the hoop.
    sweep = eased([(8, 21.4), (20, 21.8), (28, 24.4), (34, 29.4), (38.4, 37), (41.2, 46), (42.8, 60)], 3)
    above = plate([*sweep, (0, 60), (0, 21.4)], -20, 20, 'x')
    under = plate([(70, 10), (70, 25.6), (56.6, 25.6), (52.6, 20.6), (52, 10)], -20, 20, 'x')
    bore = revolve([(38, LENS_R), (60, LENS_R)], 40, 'y', (0, 0, LENS_Z))
    scoop = revolve([(27, 9), (38.5, LENS_R)], 40, 'y', (0, 0, LENS_Z))
    a.add('Lens arm', carve(plate(tombstone(16.15, 14.0, LEDGE + .7), 11, 56, 'y'), above, under, bore, scoop), 'polymer', .5)
    a.add('Retaining ring', revolve([(46.2, LENS_R + .2), (46.2, 14.52), (47.4, 14.52), (47.4, LENS_R + .2)], 40, 'y', (0, 0, LENS_Z), closed=True), 'ring')
    # Lanyard ears either side of the front.
    ear = [(55.4 + 5.4 * cos(t), 19 + 5.4 * sin(t)) for t in (pi * (-.45 + 1.25 * i / 12) for i in range(13))] + [(48.6, 13.4), (49.4, 9.6), (55.6, 9.6)]
    eye = plate([(55.2 + y, 19.2 + z) for y, z in circle(2.6, 14)], -20, 20, 'x')
    for side in (-1, 1):
        lo, hi = sorted((side * 9.6, side * 14.6))
        a.add(f'Ear {side}', carve(plate(ear, lo, hi, 'x'), eye), 'polymer', .7)

    # Details. Side rows run rear to front.
    a.art('Battery box', wordmark(), (11.2, -36.8, 13.6), RIGHT, UP, None, depth=2.6)
    a.art('Battery box', dial(), (0, -46.6, BOX), UP, FORWARD, None, depth=2.4)
    for x in (-5.8, 5.8):
        a.screw('Access plate', (x, -19.4, DECK - .15), UP, 2.0, 'hex', finish='steel', sunk=0)
    for x in (-10, 10):
        a.screw('Cover plate', (x, -2.2, DECK), UP, 2.5, 'hex', finish='steel', sunk=0)
    a.stamp('Lens arm', (0, 19.6, 21.8), UP, FORWARD, circle(6, 32), .5)
    a.screw('Lens arm', (0, 19.6, 21.6), UP, 2.6, 'slot', finish='steel', sunk=-.5)
    a.text('Lens arm', 'UP', (0, 15.0, 21.4), UP, FORWARD, 2.0, None, 2.0, face='sans')
    for side in (-1, 1):
        out = (side, 0, 0)
        a.screw('Housing', (side * 14.25, 14, 11.6), out, 1.5, 'slot', finish='steel', sunk=.05)
        a.screw('Housing', (side * 14.25, 20.6, 11.0), out, 1.9, 'hex', finish='steel', sunk=.05)
        a.screw('Housing', (side * 14.25, 26.8, 11.2), out, 3.0, 'slot', finish='steel', sunk=-.1)
        a.screw('Housing', (side * 14.25, 33.4, 11.2), out, 3.2, 'hex', finish='steel', sunk=0)
        a.stamp('Housing', (side * 14.25, 47.2, 10.6), out, UP, rect(9.4, 2.6, 1.29, 4), 3.4, round=.3)
    a.art('Cover plate', Canvas(16, 5, 24).lines([('C-MORE', 0, 0, 2.6, 'sans')]), (0, -7.6, DECK), UP, FORWARD, None, depth=1.6)

    a.glass('coated single pane', revolve([(47.6, .001), (47.6, 14.55)], 32, 'y', (0, 0, LENS_Z), caps=(False, False)), '10', (.16, .079, .025))
    a.finish(MOUNT_base=(0, 0, 0), SOCKET_sight=(0, 46.9, LENS_Z))
