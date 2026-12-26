"""SIG SAUER SRD762Ti direct-thread rifle can."""
from math import cos, pi, sin
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import Attachment, Canvas, plate, revolve
from prop_kit.shapes import carve, rect
from weapon_kit.finishes import CARBON, CUT, coated

LENGTH, BORE = 236, 5.2
SEGMENT = 37.8
TITANIUM = (.40, .37, .33)
GRAPHITE = (.036, .038, .038)
MUZZLE = [((0, LENGTH, 0), 11, .9)]
RUBBED = [((x, y, z), 10, .6) for x, y, z in ((-15, 228, 15), (16, 226, -12), (-20, 52, 8), (20, 180, 8), (9, 118, 20))]

# The state's outline that the maker engraves round its address, traced as a line.
BORDER = [(-10.2, -7.4), (-9.0, -5.6), (-8.8, -2.2), (-9.4, .6), (-8.6, 2.4), (-9.2, 4.2), (-8.2, 5.6), (-8.4, 7.0), (-5.6, 7.6), (-1.6, 7.7)]


def address(rows):
    """The maker's address block with its border line, read along the bore."""
    canvas = Canvas(26, 17, 24)
    canvas.stroke(BORDER, .26)
    return canvas.lines([(row, 1.4, 5.4 - i * 2.1, 1.35, 'sans') for i, row in enumerate(rows)])


def welds(low, high, count, r, crown=.34):
    """The tubeless body's profile: each baffle is welded to the next under a soft, slightly uneven bead."""
    out, pitch = [(low, r - .8)], (high - low) / count
    for i in range(count):
        wide = .30 + .07 * sin(i * 2.4)
        for k in range(9):
            t = k / 9
            bead = max(0, cos((t - .5) * pi / wide)) if abs(t - .5) < wide / 2 else 0
            out.append((low + (i + t) * pitch, r + bead * crown - .10 * t))
    return out + [(high, r), (high, r - .8)]


if __name__ == '__main__':
    a = Attachment('srd762ti', 1024, {
        'graphite': lambda inks: coated(GRAPHITE, .60, TITANIUM, wear=.30, scuff=.55, grain=.5, thin=1.5, dust=.12,
                                        inks=inks, knocks=RUBBED, soot=MUZZLE),
        'bore': lambda inks: coated(CARBON, .8, TITANIUM, dust=0),
    }, {'Blast': .25, 'Mount': 1.3})
    # Six wrench flats run out into the shoulder. Inside, a dish aimed at the muzzle: the bake drops steeper
    # walls as unseen, and the bore would look out through the rear.
    sleeve = revolve([(0, 9.5), (0, 14.6), (.6, 15.2), (16, 15.2), (18, 15.8), (26, 20.6), (29, 21.7), (32, 22), (71.6, 22), (72, 21.6),
                      (72, 20.4), (30, 20), (29.3, 9.5)], 48, closed=True)
    mill = plate([(-20, 12.9), (20, 12.9), (20, 30), (-20, 30)], -1, 19.5, 'y')
    a.add('Mount and sleeve', carve(sleeve, *(mill.placed(rot=(0, i * 60, 0)) for i in range(6))), 'graphite', .3)
    # Four baffles bake once; turned copies carry on, so their wear does not line up.
    a.add('Baffles', revolve([(72, 21.35), (72 + SEGMENT, 21.35)], 40, caps=(False, False)), 'graphite')
    a.sleeve('Baffles', welds(72, 72 + SEGMENT, 4, 21.4), 96, round=.3)
    for i in range(1, 4):
        a.repeat(f'Baffles {i}', 'Baffles', (0, i * SEGMENT, 0), (0, i * 81, 0))
    # The baffles are only a skin; without this wall the bore looks out through them. Its facets are wide
    # enough for the bake to see each one through the bore.
    a.add('Blast liner', revolve([(29.5, 20.6), (29.5, 21), (223.2, 21), (223.2, 20.6)], 12, closed=True), 'bore')
    a.add('End cap', revolve([(222.9, 20.2), (222.9, 21.9), (229, 21.9), (231.4, 21.2), (232.6, 19.6), (232.6, 17.8), (231, 16.6), (231, BORE), (219, BORE),
                              (219, 20.2)], 40, closed=True), 'graphite', .5)
    tooth = plate(rect(6.2, 5.2, .9, 2, cx=15.4), 230.5, LENGTH, 'y')
    for i in range(8):
        a.add(f'Tooth {i}', tooth.placed(rot=(0, i * 45, 0)), 'graphite', .8)
    a.add('Blast baffle', revolve([(205, 20.5), (217, 5.6), (218.5, 5.6), (207, 20.8)], 24, closed=True), 'bore')

    a.bands('Mount and sleeve', (0, 69.8, 0), 22, .5, .4)
    rows = ['SIG SAUER, INC.', 'EXETER, NH, USA', 'SRD762TI', '7.62mm', 'SN: 63A008417', 'LIVE FREE OR DIE']
    for side in (-1, 1):
        a.art('Mount and sleeve', address(rows), (side * 20, 51, 9), (side, 0, .45), (0, 0, 1), CUT, depth=-1.4, reach=9)
    a.finish(SOCKET_mount=(0, 0, 0), SOCKET_muzzle=(0, LENGTH, 0))
    a.clear_bore(5.1, LENGTH)
