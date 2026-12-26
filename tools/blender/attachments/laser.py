"""Steiner TOR Mini green laser, hanging from a Picatinny rail."""
from math import cos, radians, sin
from pathlib import Path
import sys

from mathutils import Matrix

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import BACK, DOWN, FORWARD, LEFT, RIGHT, UP, Attachment, Canvas, block, clipped, loft, plate, rail, revolve
from prop_kit.shapes import carve, circle, rect
from weapon_kit.finishes import BLACK, bright, coated, lens, rubber

BEAM = -10.5                    # height of the bore
SCREWS = .6, 19.6
PITCH = 2.7                     # of the pads' diamond tread
WHITE = (.60, .60, .57)
SLANT = (cos(radians(-49.7)), 0, sin(radians(-49.7)))    # the front housing's flanks


def under_rail(low, high):
    """The swept rail, turned over: this module hangs below it."""
    return rail(-high, -low).moved(Matrix.Diagonal((1, -1, -1, 1)))


def flanks():
    """Front housing: a wedge from the clamp's full width down to the round barrel."""
    low = [(5.6 * cos(radians(a)), BEAM + 5.6 * sin(radians(a))) for a in (-49.7 - 80.6 * i / 6 for i in range(7))]
    return [(12.3, -.35), (12.3, -7.2), *low, (-12.3, -7.2), (-12.3, -.35)][::-1]


def wordmark():
    """The condensed wordmark and its pennant; drawn wide, then squeezed."""
    k = .62
    canvas = Canvas(17.4 / k, 4.6, 34)
    for bold in (-.16, 0, .16):
        canvas.text('STEINER', (bold - 2.45) / k, 0, 3.45, 'sans', spacing=1.02)
    canvas.rect(6.0 / k, 0, 4.4 / k, 3.45)
    canvas.polygon([(4.25 / k, 1.1), (7.75 / k, 1.1), (6.0 / k, -1.05)], 0)
    canvas.w *= k
    return canvas


def battery():
    canvas = Canvas(4, 5.4, 40)
    canvas.frame(0, -.25, 2.3, 4.0, .28)
    canvas.rect(0, 1.95, 1.1, .5)
    canvas.rect(0, .75, .26, .9)
    canvas.rect(0, -1.2, 1.1, .26)
    canvas.rect(0, -1.2, .26, 1.1)
    return canvas


if __name__ == '__main__':
    worn = [((s * 14, y, z), 6, .8) for s in (-1, 1) for y, z in ((25, 3), (2, 5.5), (24, 6))] + [((0, 24.5, -15.6), 6, .7)]
    a = Attachment('laser', 1024, {
        'housing': lambda inks: coated(BLACK, .44, wear=.36, scuff=.4, grain=.45, thin=1.9, dust=.18, inks=inks, knocks=worn),
        'clamp': lambda inks: coated((.0105, .0108, .0115), .36, wear=.4, scuff=.45, grain=.3, thin=2, dust=.16, inks=inks, knocks=worn),
        'steel': lambda inks: bright((.40, .385, .35), .32, dust=.12, inks=inks),
        'cap': lambda inks: coated((.010, .0095, .0095), .42, wear=.35, dust=.15, inks=inks),
        'boot': lambda inks: rubber((.0165, .0170, .0178), .66, dust=.22),
        'pad': lambda inks: rubber((.0095, .0097, .0102), .78, dust=.3),
        'lens': lambda inks: lens((.020, .060, .030)),
    }, {'Pressure pad': 1.3, 'Pod': 1.35, 'Battery cap': 1.2, 'Lens': 2, 'Bezel': 1.4, 'Clamp screw': 1.4, 'Jaw': .9})

    # The machined body: front wedge, the pod that swells out behind it and the leg beside the battery cap.
    a.add('Wedge', plate(flanks(), -8.6, 24.1, 'y'), 'housing', .5)
    pod = [(-11.2, -2.5), (-11.2, -24.0), (-5.7, -24.0), (-5.7, -18.8), (10.4, -18.8), (12.6, -17.9), (13.8, -15.7), (13.4, -14.9), (-6.4, -7.4), (-7.5, -2.5)]
    nose = [plate([(s * 13.5, 8.2), (s * 13.5, 20), (s * 4, 20), (s * 4, 15.4)][::s], -30, 0, 'z') for s in (-1, 1)]
    a.add('Pod', carve(plate(pod, -12.9, 12.9, 'x'), *nose), 'housing', .8)

    # Clamp: a fixed jaw on the right and a bar held by two screws on the left, over a floor with bright pads.
    jaw = [(8.9, 3.1), (8.9, 3.6), (11.6, 6.35), (12.6, 6.35), (14.6, 3.7), (14.6, -6.6), (13.9, -7.3), (7.2, -7.3), (7.2, 0)][::-1]
    behind = plate([(-20, -2.4), (-7.7, -2.4), (.7, 6.36), (.7, 20), (-20, 20)][::-1], -40, 40, 'x')
    ahead = [(24.2, 20), (24.2, 6.36), (26.6, 3.7), (26.6, 1.8), (24.12, -.7), (24.12, -20), (40, -20), (40, 20)]
    saddle = under_rail(-60, 60)
    a.add('Jaw', carve(plate(jaw, -7.7, 27, 'y'), behind, plate(ahead[::-1], -40, 40, 'x'), saddle), 'clamp', .25)
    a.add('Jaw heel', carve(plate([(-x, z) for x, z in jaw[::-1]], -7.7, -4.35, 'y'), behind, saddle), 'clamp', .25)
    bar = [(-14.7, 3.7), (-12.6, 6.35), (-11.6, 6.35), (-8.9, 3.6), (-8.9, 3.1), (-10.7, 1.3), (-10.7, -6.2), (-14.7, -6.2)]
    a.add('Clamp bar', carve(plate(bar, -4.2, 27, 'y'), plate([(-20, 1.9), (-4.2, 1.9), (.2, 6.36), (.2, 20), (-20, 20)][::-1], -40, 40, 'x'),
                             plate(ahead[::-1], -40, 40, 'x'), saddle), 'clamp', .25)
    for i, y in enumerate((-5.3, 15.0)):
        a.add(f'Bed pad {i}', plate(rect(7, 5.6 + i, 1, 2, 0, y), -.6, 0, 'z'), 'steel', .12)
    a.stamp('Wedge', (0, 5.0, -.35), UP, FORWARD, rect(7.4, 9.0, 2, 5), 1.4, dark=True)
    a.add('Rail key', block((-2.6, -2.1, -1.2), (2.6, 2.1, 2.4)), 'clamp', .2)
    for i in range(7):
        a.stamp('Jaw', (8.9, 2.6 + 3.3 * i, 3.4), LEFT, UP, circle(.8, 14), 1.5, dark=True)
    for i, y in enumerate(SCREWS):
        if i:
            a.repeat('Clamp screw 1', 'Clamp screw 0', (0, SCREWS[1] - SCREWS[0], 0))
        else:
            a.add('Clamp screw 0', revolve([(14.6, 2.6), (14.95, 2.6), (14.95, 3.0), (15.95, 3.0), (16.3, 2.65)], 20, LEFT, (0, y, -2.6)), 'steel')
            a.stamp('Clamp screw 0', (-16.3, y, -2.6), LEFT, UP, rect(6.4, .75), .8, dark=True)
    a.stamp('Wedge', (8.75, 7.9, -10.2), SLANT, UP, circle(2.0, 28), 1.3, dark=True)
    a.screw('Wedge', (8.75, 7.9, -10.2), SLANT, 1.4, 'hex', finish='cap', sunk=.8)

    # Bezel and lens. The coated lens stays unlit; the game draws its own dot.
    a.add('Bezel', revolve([(23.8, 5.0), (24.4, 5.0), (25.15, 3.7), (25.15, 2.7), (24.3, 2.35), (23.8, 2.35)], 28, 'y', (0, 0, BEAM), closed=True), 'housing')
    a.add('Lens', revolve([(23.9, 2.5), (24.45, 2.5)], 16, 'y', (0, 0, BEAM)), 'lens')

    # Scalloped cap of the battery compartment.
    grip = lambda t, r, z: r - (.75 * max(0, cos(12 * t)) if r > 5.2 else 0)
    a.add('Battery cap', revolve([(18.7, 5.0), (19.2, 5.0), (19.2, 5.95), (23.6, 5.95), (24.0, 5.1)], 48, DOWN, (0, .25, 0), turn=grip), 'cap', .15)
    a.stamp('Battery cap', (0, .25, -24.0), DOWN, FORWARD, rect(1.3, 7.4, .5, 3), .8, dark=True)

    # Rubber boot: it flares into two ears either side of a deep thumb relief.
    rings = [(-11.35, 12.9, -23.9, -2.6, 3.4), (-14.2, 14.0, -24.0, -2.7, 4.2), (-18.5, 15.4, -23.7, -3.2, 5), (-22.8, 15.7, -22.9, -4.4, 5.4),
             (-25.6, 14.8, -21.6, -6.0, 5), (-26.6, 13.4, -20.4, -7.4, 4)]
    boot = loft([[(x, y, z) for x, z in rect(2 * w, high - low, r, 4, 0, (low + high) / 2)] for y, w, low, high, r in rings])
    relief = plate(rect(14.8, 24, 3.4, 4, 0, -29.6), -40, 10, 'z')
    a.add('Boot', carve(boot, relief), 'boot', 1.1)
    for side in (-1, 1):
        out = (side, 0, 0)
        a.stamp('Boot', (side * 14.6, -20.4, -13.4), out, UP, rect(12.6, 17.2, 3, 6), .8, raised=True, round=.6)
    a.add('Pressure pad 1', plate(rect(10.9, 15.0, 2.6, 4, -20.6, -13.4), 14.2, 16.05, 'x'), 'pad', .45)
    a.repeat('Pressure pad -1', 'Pressure pad 1', (0, -41.2, 0), (0, 0, 180))
    edge = rect(10.3, 14.4, 2.3, 4)
    for i in range(-5, 6):
        for j in range(-5, 6):
            y, z = (i - j) * PITCH / 1.36, (i + j) * PITCH / 1.36 * 1.12
            tile = clipped([(y + k * 1.5 * dy, z + k * 1.5 * dz) for k, dy, dz in ((1, 1, 0), (1, 0, 1.12), (-1, 1, 0), (-1, 0, 1.12))], edge)
            if tile:
                a.stamp('Pressure pad 1', (16.05, -20.6 + y, -13.4 + z), RIGHT, UP, [(u - y, v - z) for u, v in tile], .5, raised=True, round=.14)
    for x, z in ((-5.2, -17.2), (5.2, -17.2), (5.2, -7.6)):
        a.screw('Boot', (x, -17.6, z), BACK, 1.0, 'hex', finish='steel', sunk=.1)

    for side in (-1, 1):
        a.art('Pod', wordmark(), (side * 12.9, 0, -16.35), (side, 0, 0), UP, WHITE, depth=.1, worn=.15)
    a.art('Pod', battery(), (-12.9, -8.4, -21.0), LEFT, UP, WHITE, depth=.1, worn=.15)
    a.finish(SOCKET_mount=(0, 0, 0), SOCKET_laser=(0, 25.18, BEAM))
