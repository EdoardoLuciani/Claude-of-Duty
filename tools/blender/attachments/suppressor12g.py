"""JK Armament 195 SGX modular shotgun can: screw-together baffles behind a slotted end cap."""
from math import cos, pi, sin, tau
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import FORWARD, Attachment, Canvas, revolve
from prop_kit.shapes import flats
from weapon_kit.finishes import CARBON, coated

LENGTH, BORE, R = 220, 10.6, 25.4
BLACK = (.0120, .0124, .0135)
LASER = (.30, .29, .27)
RUBBED = [((x, y, z), 10, .75) for x, y, z in ((-18, 214, 14), (20, 210, -10), (-23, 40, 8), (22, 130, 10), (-14, 160, 20))]
FIRST, PITCH, MODULES = 74, 17.6, 8


def shield():
    """The maker's shield beside its lasered data, read along the bore."""
    canvas = Canvas(34, 13, 24)
    outline = [(-13.2, 4.6), (-8.4, 5.6), (-3.6, 4.6), (-4.0, -.6), (-8.4, -5.6), (-12.8, -.6)]
    canvas.polygon(outline[::-1])
    canvas.polygon([(-8.4 + (x + 8.4) * .84, y * .84) for x, y in outline[::-1]], 0)
    canvas.polygon([(-10.8, 2.6), (-6.0, 2.6), (-7.2, .8), (-9.6, .8)])
    canvas.polygon([(-8.9, 1.2), (-7.9, 1.2), (-7.9, -3.2), (-8.9, -3.2)])
    for i, row in enumerate(('JK 195 SGX', '12 GAUGE', 'SGX2047')):
        canvas.text(row, -1.6, 3.4 - i * 3.4, 2.0, 'square', 'LEFT', 1.05)
    return canvas


if __name__ == '__main__':
    a = Attachment('suppressor12g', 1024, {
        'black': lambda inks: coated(BLACK, .50, wear=.42, scuff=.5, grain=.35, thin=2.0, dust=.18, inks=inks, knocks=RUBBED,
                                     soot=[((0, LENGTH, 0), 16, .7)]),
        'bore': lambda inks: coated(CARBON, .8, dust=0),
    }, {'Blast baffle': .2, 'Blast liner': .2})
    faceted = flats(6, R - 1.7, R - 2.6)    # broad flats milled over a ring
    a.add('Neck', revolve([(0, 9.7), (0, 14.2), (.4, 14.6), (4, 14.6), (5, 20.4), (6, 21.4), (10, 21.4), (10, 9.7)], 40, closed=True), 'black')
    # Blast chamber: milled rings at both ends, plain and lasered in the middle.
    a.add('Blast chamber', revolve([(9.6, 18), (9.6, 22.4), (11.4, R), (22, R), (23, 24.2), (60, 24.2), (61, R), (71.4, R), (73, 23.0), (73, 18)],
                                   36, closed=True, turn=faceted), 'black')
    # One module bakes for all of them: flats in turn with three milled ribs.
    y = FIRST
    a.add('Module 0', revolve([(y - 1, 22.6), (y + .4, 22.6), (y + 2, R), (y + 14.6, R), (y + 16.2, 22.6), (y + 16.6, 22.6)], 36, turn=faceted, caps=(False, False)), 'black')
    a.bands('Module 0', (0, y + 8.3, 0), R, 1.5, 1.25, 3, 3.6, round=.2)    # deeper than the ring, shallower than the flats
    for i in range(1, MODULES):
        a.repeat(f'Module {i}', 'Module 0', (0, i * PITCH, 0), (0, i * 40, 0))
    front = FIRST + MODULES * PITCH
    # The modules are only skins; without this wall the bore looks out through them.
    a.add('Blast liner', revolve([(72.5, 21.3), (72.5, 21.8), (front - .3, 21.8), (front - .3, 21.3)], 36, closed=True), 'bore')
    a.add('End cap', revolve([(front - .6, 20), (front - .6, 23.2), (front + .2, 24.6), (LENGTH - 1.4, 24.6), (LENGTH, 23.2), (LENGTH, BORE + 1), (LENGTH - 1, BORE),
                              (front - 1, BORE), (front - 1, 20)], 48, closed=True), 'black')
    a.sleeve('End cap', [(LENGTH - .5, 20.4), (LENGTH + 1, 20.4), (LENGTH + 1, 20.9), (LENGTH - .5, 20.9)], 96, cut=True)
    for i in range(3):    # tapering radial grooves for the spanner
        t = tau * i / 3 + pi / 2
        a.stamp('End cap', (cos(t) * 14.5, LENGTH, sin(t) * 14.5), FORWARD, (cos(t), 0, sin(t)), [(-1.5, -4.2), (1.5, -4.2), (.25, 4.4), (-.25, 4.4)], 1.4)
    a.add('Blast baffle', revolve([(front - 16, 21), (front - 3, 11), (front - 1.8, 11), (front - 14, 21.4)], 24, closed=True), 'bore')
    for side in (-1, 1):
        a.art('Blast chamber', shield(), (side * 23, 41, 9), (side, 0, .45), (0, 0, 1), LASER, depth=-.3, worn=.2, reach=9)
    a.finish(SOCKET_mount=(0, 0, 0), SOCKET_muzzle=(0, LENGTH, 0))
    a.clear_bore(9.3, LENGTH)
