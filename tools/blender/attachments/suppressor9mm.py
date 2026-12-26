"""Rugged Obsidian 9 pistol can, in its short configuration with the booster at the rear."""
from math import cos, sin, tau
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import FORWARD, Attachment, revolve
from weapon_kit.finishes import CUT, bright, coated

LENGTH, BORE = 135, 5.2
BLACK = (.0125, .0130, .0140)
RUBBED = [((x, y, z), 8, .7) for x, y, z in ((-10, 131, 9), (11, 130, -8), (-13, 60, 5), (12, 96, 6))]


if __name__ == '__main__':
    a = Attachment('suppressor9mm', 1024, {
        'black': lambda inks: coated(BLACK, .46, wear=.42, scuff=.55, grain=.3, thin=1.9, dust=.12, inks=inks, knocks=RUBBED,
                                     soot=[((0, LENGTH, 0), 8, .8)]),
        'piston': lambda inks: bright((.30, .215, .135), .34, dust=.1),    # heat-tinted titanium nitride
        'bore': lambda inks: coated((.012, .011, .010), .8, dust=0),
    }, {'Piston': 1.3, 'Retainer': 1.3, 'Blast': .3})
    a.add('Piston', revolve([(0, 7.05), (0, 8.1), (.5, 8.5), (8, 8.5), (8, 7.8), (19, 7.8), (19, 7.05)], 32, closed=True), 'piston')
    # The retaining cap has eight scallops for its spanner.
    a.add('Retainer', revolve([(9.4, 8.6), (9.4, 10.2), (10.4, 11.2), (12, 11.2), (17, 11.2), (17.8, 10.6), (19, 10.6), (19, 8.6)], 64, closed=True,
                              turn=lambda t, r, y: r - (1.5 * max(0, cos(t * 8)) ** 1.5 if r > 10 and y < 17.5 else 0)), 'black', .3)
    a.add('Booster housing', revolve([(18.6, 9), (18.6, 12.2), (19.8, 13.4), (22, 14.1), (63, 14.1), (63, 12)], 40, closed=True), 'black')
    # Eight milled pockets and the short cuts above them.
    a.shop.flutes(a.parts['Booster housing'], (0, .0345, 0), FORWARD, 14.1, 8, (6.2, 19.5), 1.2, round=.3)
    a.add('Tube', revolve([(63.5, 11.5), (62.9, 13.9), (128.6, 13.9), (128.6, 11.5)], 40, closed=True), 'black')
    a.bands('Tube', (0, 95.5, 0), 13.9, .45, .4, 3, 16.5, round=.1)
    a.add('End cap', revolve([(128, 11.5), (129, 14.1), (132.4, 14.1), (LENGTH - .3, 13.0), (LENGTH, 12.6), (LENGTH, 8.4), (133.6, 7.2), (133.6, BORE),
                              (127, BORE), (127, 11.5)], 40, closed=True), 'black', .3)
    for i in range(6):    # spanner notches round the front rim
        t = tau * i / 6
        a.stamp('End cap', (cos(t) * 11, LENGTH, sin(t) * 11), FORWARD, (cos(t), 0, sin(t)), [(-1.1, -1.4), (1.1, -1.4), (1.1, 1.4), (-1.1, 1.4)], .9)
    a.add('Blast baffle', revolve([(114, 13), (125, 5.6), (126.4, 5.6), (116, 13.4)], 24, closed=True), 'bore')

    for side in (-1, 1):
        out, up = (side, 0, .5), (0, 0, 1)
        a.text('Booster housing', 'RUGGED', (side * 13, 54, 7.4), out, up, 1.8, CUT, face='square')
        a.text('Booster housing', 'OBSIDIAN 9', (side * 14, 54, 4.4), out, up, 1.8, CUT, face='square')
    a.finish(SOCKET_mount=(0, 0, 0), SOCKET_muzzle=(0, LENGTH, 0))
    a.clear_bore(5.1, LENGTH)
