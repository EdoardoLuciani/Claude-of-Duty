"""Trijicon ACOG 4x32 (TA31F) on a TA51 thumbscrew mount."""
from math import cos, sin, tau
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import LEFT, RIGHT, UP, Attachment, Canvas, loft, plate, rail, revolve
from prop_kit.shapes import carve, circle, fillet, rect, spline, sweep
from weapon_kit.finishes import BLACK, bright, coated, lens, painted, rubber, cartridge
from weapon_kit.shapes import eased

AXIS = 41
TURRET, CAP = -6, -16               # stations of the adjusters and of the access cap
SCREWS = -27, 34
WHITE = (.34, .34, .33)


def ring(y, half, low, high, square=1., count=36):
    """One section of the forged housing; `square` below 1 fills its corners."""
    middle, rise = (low + high) / 2, (high - low) / 2
    out = []
    for i in range(count):
        c, s = cos(tau * i / count), sin(tau * i / count)
        out.append((half * abs(c) ** square * (1 if c > 0 else -1), y, middle + rise * abs(s) ** square * (1 if s > 0 else -1)))
    return out


def round_(y, r):
    return ring(y, r, AXIS - r, AXIS + r)


def data():
    """The lasered block on the left side."""
    canvas = Canvas(26, 24, 26)
    n, cell = 14, .5
    for i in range(n):
        for j in range(n):
            if i == 0 or j == 0 or (i * 7 + j * 11 + i * j * 5 + (i ^ j)) % 5 < 2:
                canvas.rect((i - n / 2 + .5) * cell, 7.4 + (j - n / 2 + .5) * cell, cell * 1.02, cell * 1.02)
    return canvas.lines([('S/N 767135', 0, 2.4, 1.5), ('Trijicon ACOG  Contains tritium.', 0, .1, .95), ('The purchaser is exempt from', 0, -1.6, .95),
                         ('any regulatory responsibility.', 0, -3.3, .95), ('Foreign Patents', 0, -5.0, .95), ('Reg. U.S. Pat. & Tm. Off.', 0, -6.7, .95)], 'sans')


if __name__ == '__main__':
    lip = [((x, y, z), 9, 1.0) for x, y, z in ((0, 82, 64), (15, 80, 57), (-15, 80, 57), (20, 74, 44), (-20, 74, 44), (12, 66, 27), (-12, 66, 27), (0, 62, 23))]
    worn = lip + [((0, -6, 72), 11, .75), ((28, -6, 44), 9, .8), ((0, -69, 57), 9, .6), ((-14, 50, 62), 7, .6), ((0, 78, 70), 6, .9)]
    a = Attachment('acog', 2048, {
        'housing': lambda inks: coated(BLACK, .47, wear=.42, scuff=.55, grain=.55, thin=1.9, dust=.26, inks=inks, knocks=worn),
        'mount': lambda inks: coated((.0165, .0172, .0182), .40, wear=.4, scuff=.5, grain=.3, dust=.2, inks=inks, knocks=[((s * 14, y, 2), 7, .6) for s in (-1, 1) for y in (-49, 45)]),
        'screw': lambda inks: bright((.045, .045, .047), .36, dust=.12, inks=inks),
        'steel': lambda inks: bright((.32, .315, .30), .36, dust=.15, inks=inks),
        'inside': lambda inks: coated((.006, .006, .007), .62, wear=.1, scuff=0, dust=.05),
        'rubber': lambda inks: rubber((.0105, .0108, .0112), .74, dust=.2),
        'fiber': lambda inks: painted((.62, .018, .010), .16),
        'clear': lambda inks: painted((.40, .42, .36), .12),
        'brass': lambda inks: cartridge(),
        'objective': lambda inks: lens((.022, .042, .040)),
        'eyepiece': lambda inks: lens((.030, .032, .045)),
    }, {'Lens': .8, 'Inner': .5, 'Thumbscrew': 1.6, 'Elevation': 1.5, 'Windage': 1.5, 'Fiber': 1.5, 'Eyecup': .9})

    # One forging: eyepiece flange, prism box, barrel and bell, each running softly into the next.
    body = loft([round_(-43.4, 15.6), round_(-42.6, 16.4), round_(-36, 16.8), round_(-35.4, 16.2), ring(-25, 16.6, 24.6, 57.6, .95), ring(-21, 18.2, 21.2, 59.6, .74),
                 ring(-17, 19.2, 20.2, 60.6, .62), ring(3, 19.2, 20.2, 60.4, .62), ring(7, 17.6, 22.2, 58.8, .78), ring(11, 16.2, 24.6, 57.4, .95), round_(27, 17.4),
                 round_(30.4, 18.4), round_(33.2, 21.0), round_(36, 21.8), round_(64, 22.2), round_(84, 22.6)])
    # The hood is cut back along an S from its brow to its chin.
    rim = eased([(90, 66.6), (81.6, 66.4), (81.2, 61), (78.8, 53), (74, 43.6), (68.4, 33.6), (63.4, 25.4), (62, 18), (62, 10)], 2)
    mouth = plate([*rim, (100, 10), (100, 66.6)], -40, 40, 'x')
    hollow = revolve([(47, 17.2), (52, 17.4), (52.2, 19.6), (90, 20.3)], 36, 'y', (0, 0, AXIS))
    a.add('Housing', carve(body, mouth, hollow), 'housing', .5)
    a.add('Inner rings', revolve([(47.6, 17.3), (47.6, 16.2), (49.2, 16.2), (49.4, 17.2), (51, 17.3)], 36, 'y', (0, 0, AXIS), caps=(False, False)), 'inside')
    a.add('Lens objective', revolve([(47.8, 16.6), (49.6, 11), (50.8, 5), (51.1, 0)], 32, 'y', (0, 0, AXIS), caps=(False, False)), 'objective')
    a.add('Eyecup', revolve([(-43, 14.8), (-43.0, 16.0), (-44.4, 16.2), (-55, 16.2), (-55.6, 16.9), (-68.6, 17.4), (-70, 16.6), (-70, 15.4), (-69, 14.4), (-65.6, 13.8), (-65.6, 13)], 40, 'y',
                            (0, 0, AXIS), closed=True), 'housing')
    a.add('Lens eyepiece', revolve([(-64.6, 14.2), (-66.2, 9.6), (-67, 4.4), (-67.2, 0)], 32, 'y', (0, 0, AXIS), caps=(False, False)), 'eyepiece')
    a.bands('Eyecup', (0, -49.6, AXIS), 16.2, .5, .4, 2, 3.4)
    # The flange's four clamp lugs carry bright knurled screws.
    for i, (x, z) in enumerate(((13.4, 58.2), (-13.4, 58.2), (13.4, 25.2), (-13.4, 25.2))):
        a.add(f'Lug {i}', revolve([(-41.4, 3.0), (-41, 3.5), (-28.6, 3.5), (-24, 2.4), (-20, .6)], 14, 'y', (x, 0, z)), 'housing')
        a.add(f'Lug screw {i}', revolve([(-45, 2.0), (-44.6, 2.5), (-41.2, 2.5)], 12, 'y', (x, 0, z)), 'steel')
        a.knurl(f'Lug screw {i}', -44.5, -41.8, 2.45, 26, .2, 'y', (x, 0, z))
        out = (1 if x > 0 else -1, 0, 0)
        a.screw(f'Lug {i}', (x + out[0] * 3.5, -33.5, z), out, 1.3, 'hex', finish='screw', sunk=.3)

    # Adjuster caps, each with two rows of teeth.
    for name, axis, at, low, r in (('Elevation cap', UP, (0, TURRET, 0), 59, 10.7), ('Windage cap', RIGHT, (0, TURRET, 44), 15.4, 10.2)):
        a.add(name, revolve([(low - 2, r + 1.4), (low + 1, r - .2), (low + 5.2, r - .2), (low + 5.4, r), (low + 7.8, r), (low + 8.0, r - .7), (low + 8.8, r - .7), (low + 9, r),
                             (low + 12.4, r), (low + 13.4, r - 1)], 36, axis, at, caps=(False, True)), 'housing')
        for start, end in ((5.5, 7.7), (9.1, 12.3)):
            a.knurl(name, low + start, low + end, r - .05, 66, .4, axis, at)
    a.add('Access cap', revolve([(17, 7.4), (19.4, 6.0), (21.4, 5.8), (22.2, 5.0)], 24, LEFT, (0, CAP, 44), caps=(False, True)), 'housing')
    # Wire tether between the caps, with its brass crimps.
    wire = spline([(3, -16.4, 66.8), (6, -24, 63.4), (14, -27.4, 60.2), (20.4, -23, 55.6), (22.6, -16.6, 50.4)], 14)
    a.add('Tether', sweep(wire, circle(.42, 5)), 'steel')
    a.add('Tether crimp 0', revolve([(-2.6, 1.0), (2.6, 1.0)], 8, (.35, -1, -.42), (4.6, -20.6, 65)), 'brass', .3)
    a.add('Tether crimp 1', revolve([(-2.6, 1.0), (2.6, 1.0)], 8, (.35, .9, -.8), (22, -18.6, 52.4)), 'brass', .3)

    # The spine carries the red collector under its clear cover and ends in two brow rails.
    spine = [(y, h, w) for y, h, w in ((3.6, 59.6, 5.0), (8, 61.4, 5.4), (30, 65.6, 6.0), (44, 68.2, 6.6), (74, 70.2, 6.8), (80.4, 70.0, 6.6), (82, 68.4, 6.2))]
    a.add('Fiber spine', carve(loft([[(-w - 2.6, y, h - 9), (w + 2.6, y, h - 9), (w + .5, y, h - 1.4), (w - .6, y, h), (-w + .6, y, h), (-w - .5, y, h - 1.4)] for y, h, w in spine]),
                               plate([(0, 56), (6, 57.4), (30, 62.8), (44, 65.4), (74, 67.6), (90, 67.2), (90, 80), (0, 80)], -3.3, 3.3, 'x'), mouth), 'housing', .5)
    a.add('Fiber collector', sweep([(0, y, z) for y, z in ((5.2, 58.4), (30, 63.9), (44, 66.6), (73, 68.8))], [(2.5 * x, 1.5 * z) for x, z in circle(1, 8)]), 'fiber')
    a.add('Fiber nub', revolve([(72.8, 2.7), (80.2, 2.7), (81.8, 1.6)], 12, 'y', (0, 0, 69.0)), 'clear')

    # TA51 mount: sloped web, long side bar and two big thumbscrews on the left.
    web = plate([(-33, 5), (44, 5), (50, 8), (47, 11), (38, 15.4), (37, 25), (-3, 25), (-31, 25)], -9.4, 9.4, 'x')
    a.add('Mount web', web, 'housing', .8)
    shoe = plate([(-15.4, -4), (15.4, -4), (16, -3.2), (16, 6.2), (12.6, 9.2), (-12.6, 9.2), (-16, 6.2), (-16, -3.2)], -50, 46, 'y')
    a.add('Mount shoe', carve(shoe, rail(-60, 60)), 'mount', .5)
    a.add('Mount bar', plate(fillet([(-49.4, -1), (45.4, -1), (45.4, 5.6), (-49.4, 5.6)], 1.2, 2), -19.4, -15.6, 'x'), 'mount', .5)
    for i, y in enumerate(SCREWS):
        a.add(f'Thumbscrew {i}', revolve([(19.0, 5.8), (20.4, 5.8), (20.4, 9.5), (21, 10.0), (24.6, 10.0), (25.25, 9.2), (25.25, 0)], 36, LEFT, (0, y, 2.2), caps=(False, False)), 'screw')
        a.knurl(f'Thumbscrew {i}', 21, 24.5, 9.95, 70, .35, LEFT, (0, y, 2.2))
        turn = (0, 1, .22) if i else (0, .9, .7)
        a.stamp(f'Thumbscrew {i}', (-25.25, y, 2.2), LEFT, turn, rect(1.8, 13.6), 1.2, dark=True)
        a.screw(f'Thumbscrew {i}', (-25.25, y, 2.2), LEFT, 2.3, 'pin', sunk=.35)
        a.screw('Mount shoe', (16, y, 2.2), RIGHT, 3.0, 'slot', finish='steel', sunk=.05)

    # Cast and lasered markings.
    side = AXIS + 3
    a.text('Housing', 'Trijicon', (16.6, 18.6, side + 2.8), RIGHT, UP, 3.5, None, 3.4, face='sans')
    a.text('Housing', 'ACOG', (16.6, 18.6, side - 3.2), RIGHT, UP, 3.5, None, 3.4, face='sans')
    a.text('Mount web', 'ACOG4X32', (9.4, 13, 17.4), RIGHT, UP, 2.6, None, 3.0, face='sans')
    a.text('Mount web', 'MADE IN USA', (-9.4, 13, 17.4), LEFT, UP, 2.6, None, 3.0, face='sans')
    a.art('Housing', data(), (-16.8, 19, AXIS + 1), LEFT, UP, WHITE, depth=-.2, worn=.1, reach=5)
    a.finish(MOUNT_base=(0, 0, 0), SOCKET_sight=(0, -68, AXIS))
