"""Precision Armament M4-72 muzzle brake."""
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import UP, Attachment, Canvas, loft, plate, revolve
from prop_kit.shapes import carve
from weapon_kit.finishes import CUT, STEEL, coated

LENGTH, R = 66.04, 12.48
TOP, BOTTOM = 10.6, -9.86
STAINLESS = (.052, .051, .050)
SOOT = [((s * 11, y, 0), 8, .75) for s in (-1, 1) for y in (30, 42, 56)] + [((0, LENGTH, 0), 9, .8)]


def port(side, tip, rear, front, half):
    """A crescent swept through one wall. Its rear face scoops back toward the outside, its front face
    stays nearly square to the bore: steeper ends would fold over the outside when unwrapped."""
    rings = []
    for x, scoop, z in ((2, .50, .80), (6.6, .62, .88), (R + 1, 1, 1)):
        t = np.linspace(-1, 1, 11)
        back = [(tip - 1.8 - (rear - 1.8) * scoop * (1 - v * v) ** .55, v * half * z) for v in t]
        fore = [(tip - front * (1 - abs(v) ** 2.4), v * half * z) for v in t[::-1]]
        rings.append([(side * x, y, v + .35) for y, v in back + fore])
    return loft(rings)


if __name__ == '__main__':
    a = Attachment('m4_72', 1024, {
        'stainless': lambda inks: coated(STAINLESS, .50, STEEL, wear=.30, scuff=.45, grain=.45, thin=1.6, dust=.1, inks=inks, soot=SOOT, edge=.6),
    })
    solid = revolve([(0, 8.1), (0, 10.4), (.8, 11.4), (9.4, 11.4), (10.4, 10.4), (10.6, 9), (12, 9), (12.4, 10), (12.6, 11.6), (15.6, 11.6), (15.8, 10), (16.2, 9),
                     (18.2, 9), (18.6, 10.4), (19.6, R), (61.6, R), (LENGTH, 9.8), (LENGTH, 4.4), (62.6, 4.4), (62.6, 6.4), (20, 6.4), (19, 5.6), (14, 5.6), (14, 6.7), (5.4, 6.7), (5.4, 8.1)], 40, closed=True)
    # Wrench flats at the rear, and the body milled flat above and below.
    trim = [plate([(-20, low), (20, low), (20, high), (-20, high)], 17.4, LENGTH + 1, 'y') for low, high in ((-20, BOTTOM), (TOP, 20))]
    for turn in range(3):
        for side in (0, 180):
            trim.append(plate([(-20, 10.2), (20, 10.2), (20, 20), (-20, 20)], -1, 10.0, 'y').placed(rot=(0, turn * 60 + side, 0)))
    ports = [port(side, tip, 11.4, 2.3 if tip < 60 else .9, 8.3) for side in (-1, 1) for tip in (34.6, 46.8, 60.2)]
    a.add('Brake', carve(solid, *trim, *ports), 'stainless', .3)
    logo = Canvas(6, 6, 30)
    logo.frame(0, 0, 5, 5, .35)
    logo.text('PA', 0, 0, 2.6, 'oblique')
    a.art('Brake', logo, (0, 5, 10.2), UP, (0, 1, 0), CUT, depth=-1.4)
    a.text('Brake', 'M4-72  7.62', (0, 40, TOP), UP, (-1, 0, 0), 2.0, CUT)
    a.finish(SOCKET_mount=(0, 0, 0), SOCKET_muzzle=(0, LENGTH, 0))
    a.clear_bore(4.3, LENGTH)
