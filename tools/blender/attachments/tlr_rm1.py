"""Streamlight TLR RM 1 Laser-G light and laser, hanging from a Picatinny rail."""
from math import cos, radians, sin, tau
from pathlib import Path
import sys

from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import BACK, FORWARD, LEFT, RIGHT, UP, Attachment, Canvas, block, plate, rail, revolve
from prop_kit.shapes import carve, circle, fillet, inset, rect, stack
from weapon_kit.finishes import BLACK, NYLON, STEEL, bright, coated, lens, moulded

LAMP, FRONT = -16.15, 44.83        # height of the light's axis, station of its bezel
BEAM = -5, 34.9, -32.6             # laser aperture
WHITE = (.60, .60, .57)
HALF, FLOOR = 13.8, 12.2           # half widths of the receiver and of its recessed panels
# Receiver seen from the front, (x, z): its left wall rises into the fixed jaw.
SECTION = [(-7.5, -37.9), (7.5, -37.9), (11.9, -35.6), (HALF, -31.5), (HALF, -2.6), (11.4, -.02), (-8.9, -.02), (-8.9, 3.0), (-9.8, 3.6),
           (-12.4, 3.6), (-HALF, 1.4), (-HALF, -31.5), (-11.9, -35.6)]
SELECTOR = -11.6, -15.55           # centre of the mode selector's index arc, (y, z)
MODES = -10.3, -17.0, -22.6        # heights of the three mode icons


def panel(outline, side):
    """Cutter for a recessed side panel with sloping walls."""
    outline = fillet(outline, [0, 3.0, 2.4, 1.6, 1.2, 2.4, 0], 3)
    rings = [[(side * x, y, z) for y, z in inset(outline, grow)] for x, grow in ((FLOOR, 0), (HALF + .1, -1.5), (HALF + 3, -1.5))]
    return stack(rings).outward()


def stroke(canvas, points, width):
    """A polyline with round joints."""
    for a, b in zip(points, points[1:]):
        a, b = Vector(a), Vector(b)
        across = (b - a).orthogonal().normalized() * width / 2
        canvas.polygon([a - across, b - across, b + across, a + across])
    for x, y in points:
        canvas.disc(x, y, width / 2)


def arc(x, y, r, start, end, n=10):
    return [(x + r * cos(radians(start + (end - start) * i / n)), y + r * sin(radians(start + (end - start) * i / n))) for i in range(n + 1)]


def brand():
    """The maker's rounded monoline wordmark."""
    letters = [
        (1, [[(1, 1), (.23, 1), (.045, .89), (0, .75), (.15, .54), (.77, .54), (.98, .41), (.98, .16), (.82, 0), (0, 0)]]),
        (1, [[(0, 1), (1, 1)], [(.55, 1), (.55, 0)]]),
        (1, [[(0, 0), (0, 1), (.82, 1), (1, .85), (1, .68), (.82, .55), (.06, .55)], [(.68, .55), (.91, .39), (1, 0)]]),
        (1, [[(1, 1), (.23, 1), (0, .82), (0, .20), (.21, 0), (1, 0)], [(0, .53), (.92, .53)]]),
        (1, [[(0, 0), (0, .56), (.13, .78), (.50, 1), (.88, .79), (1, .57), (1, 0)], [(.47, .38), (.53, .38)]]),
        (1.27, [[(0, 0), (0, .82), (.19, 1), (.40, 1), (.59, .83), (.59, .29), (.59, .81), (.77, 1), (1.03, 1), (1.26, .81), (1.26, 0)]]),
        (.81, [[(0, 1), (0, .20), (.21, 0), (.81, 0)]]),
        (.18, [[(.10, 1), (.10, 0)]]),
        (1, [[(1, 1), (.22, 1), (0, .80), (0, .20), (.20, 0), (.82, 0), (1, .18), (1, .54), (.56, .54)]]),
        (1, [[(0, 0), (0, 1)], [(0, .52), (1, .52)], [(1, 0), (1, 1)]]),
        (1, [[(0, 1), (1, 1)], [(.49, 1), (.49, 0)]])]
    canvas, x = Canvas(27, 7.6, 40), -12.4
    for advance, paths in letters:
        for path in paths:
            stroke(canvas, [(x + u * 1.94, .2 + v * 2.15) for u, v in path], .5)
        x += advance * 1.94 + .42
    canvas.text('®', x + .1, .5, .8)
    canvas.text('Patented', 0, -1.6, 1.25)
    return canvas


def model():
    """TLR RM 1 / LASER-G with the elevation screw's legend."""
    canvas = Canvas(27, 12.4, 40)
    for x, path in ((-12.6, [(0, 1), (3.3, 1), (3.3, .70), (2.1, .70), (2.1, 0), (1.2, 0), (1.2, .70), (0, .70), (0, 1)]),
                    (-8.8, [(0, 1), (.9, 1), (.9, .28), (2.7, .28), (2.7, 0), (0, 0), (0, 1)]),
                    (-5.6, [(0, 0), (0, 1), (2.6, 1), (3.1, .85), (3.1, .45), (2.5, .36), (3.2, 0), (2.1, 0), (1.5, .32), (.9, .32), (.9, 0), (0, 0)]),
                    (-5.6, [(.9, .55), (2.2, .55), (2.2, .76), (.9, .76), (.9, .55)])):
        stroke(canvas, [(x + u, 2.6 + v * 2.9) for u, v in path], .2)
    canvas.text('®', -1.6, 5.0, 1.0)
    canvas.text('RM 1', 6.7, 4.05, 2.9, 'square', spacing=1.02)
    canvas.text('LASER-G', 6.7, .5, 2.15, 'oblique', spacing=1.04)
    canvas.lines([('D', -3.9, -1.1, 1.1), ('U', -1.6, -3.0, 1.1)])
    stroke(canvas, arc(-4.1, -3.9, 2.7, 68, 26), .2)
    return canvas


def power():
    """Battery outline and serial number either side of the clamp screw."""
    canvas = Canvas(30, 5.4, 40)
    canvas.frame(-10.3, .1, 4.4, 2.6, .2)
    canvas.rect(-7.9, .1, .5, 1.2)
    canvas.rect(-11.7, .1, .2, .9)
    canvas.rect(-9.0, .1, .9, .2)
    canvas.rect(-9.0, .1, .2, .9)
    return canvas.lines([('S/N 151515', 10.4, .8, 1.25), ('0121', 10.4, -1.1, 1.25)])


def turn_legend():
    canvas = Canvas(7, 7, 40)
    canvas.lines([('R', 2.3, .5, 1.0), ('L', 0, -2.6, 1.0)])
    stroke(canvas, arc(0, 0, 2.0, -15, -65), .2)
    return canvas


def modes():
    """CE mark, then light with laser, light, and laser."""
    canvas, top = Canvas(5, 25, 32), -3.4
    centre = -13.2
    canvas.text('CE', .5, top - centre, 2.0)
    for z in MODES[:2]:
        y = z - centre
        stroke(canvas, [(-1.0, y - .6), (-.1, y - .6), (.9, y - 1.6), (.9, y + 1.6), (-.1, y + .6), (-1.0, y + .6), (-1.0, y - .6)], .2)
    stroke(canvas, [(-1.0, MODES[0] - centre), (.9, MODES[0] - centre)], .22)
    canvas.disc(.1, MODES[0] - centre, .4)
    for i in range(16):
        a, r = tau * i / 16, (1.6, 1.0)[i % 2]
        stroke(canvas, [(0, MODES[2] - centre), (r * cos(a), MODES[2] - centre + r * sin(a))], .15)
    return canvas


def shield():
    """The S in its rounded shield, moulded into the rear button."""
    canvas = Canvas(12, 12, 30)
    outline = fillet([(-4.4, 3.4), (4.4, 3.4), (3.6, -1.8), (0, -4.6), (-3.6, -1.8)][::-1], 1.6, 5)
    stroke(canvas, [*outline, outline[0]], .5)
    stroke(canvas, fillet([(2.4, 1.9), (-2.3, 1.9), (-2.3, .1), (1.9, .1), (1.4, -1.8), (-1.2, -1.8)], .8, 4, False), .7)
    return canvas


if __name__ == '__main__':
    worn = [((s * 13, y, z), 7, .8) for s in (-1, 1) for y, z in ((33, -2), (8, 3.4), (28, 3.5), (34, -36))] + [((0, 45, LAMP + s * 13), 7, .7) for s in (-1, 1)]
    a = Attachment('tlr_rm1', 1536, {
        'receiver': lambda inks: coated((.0118, .0120, .0126), .46, wear=.36, scuff=.35, grain=.5, thin=1.9, dust=.16, inks=inks, knocks=worn),
        'clamp': lambda inks: coated(BLACK, .40, wear=.45, scuff=.4, grain=.35, thin=1.9, dust=.16, inks=inks, knocks=worn),
        'bezel': lambda inks: coated((.0100, .0102, .0108), .36, wear=.34, scuff=.4, grain=.2, thin=1.9, dust=.1, inks=inks, knocks=worn),
        'polymer': lambda inks: moulded(NYLON, .56, wear=.35, inks=inks),
        'rubber': lambda inks: moulded((.0105, .0107, .0112), .74, grain=.9, wear=.2, inks=inks),
        'steel': lambda inks: coated((.022, .022, .023), .34, STEEL, wear=.5, grain=.25, dust=.1, inks=inks),
        'silver': lambda inks: bright((.62, .61, .59), .24, dust=.03),
        'mirror': lambda inks: bright((.80, .80, .80), .13, dust=0),
        'emitter': lambda inks: lens((.30, .28, .16)),
        'laser': lambda inks: lens((.020, .060, .030)),
    }, {'Receiver': 1.25, 'Reflector': .9, 'Laser': 1.6, 'Clamp screw': 1.3, 'Selector': 1.2, 'Tail button': 1.2, 'Lower': .7})

    saddle = rail(-60, 60).moved(Matrix.Diagonal((1, -1, -1, 1)))
    # Receiver: the machined head with recessed panels, an integral left jaw and a clamp plate on the right.
    ends = [plate([(36, -2.4), (34.9, -2.4), (30.4, 3.61), (30.4, 9), (36, 9)][::-1], -30, 30, 'x'),
            plate([(0, -2.9), (1.0, -2.9), (6.8, 3.61), (6.8, 9), (0, 9)], -30, 30, 'x')]
    left = panel([(38, -12.6), (5.2, -12.6), (5.2, -24.9), (10.6, -36.4), (20.6, -36.4), (23.2, -28.8), (38, -28.8)], -1)
    right = panel([(38, -12.0), (4.9, -12.0), (4.9, -28.0), (11.2, -36.8), (14.4, -36.8), (16.4, -30.2), (38, -30.2)], 1)
    a.add('Receiver', carve(plate(SECTION, 1.0, 34.9, 'y'), *ends, saddle, left, right), 'receiver', .4)
    lip = [(8.9, .3), (8.9, 3.0), (9.8, 3.7), (13.5, 3.7), (14.7, 2.8), (14.7, -7.8), (12.4, -7.8), (12.4, .3)]
    corners = [plate([(y, -9), (y, -5.8), (y + s * 2, -7.81), (y + s * 2, -9)][::-s], 0, 30, 'x') for y, s in ((6.9, 1), (28.7, -1))]
    a.add('Clamp plate', carve(plate(lip[::-1], 6.9, 28.7, 'y'), saddle, *corners), 'clamp', .3)
    a.stamp('Clamp plate', (14.7, 17.8, -4.0), RIGHT, UP, circle(2.7, 32), 1.0, dark=True)
    a.screw('Clamp plate', (14.7, 17.8, -4.0), RIGHT, 1.5, 'hex', finish='steel', sunk=.4)
    head = revolve([(13.7, 5.5), (14.75, 5.5), (15.0, 5.2)], 32, LEFT, (0, 18.4, -3.9))
    a.add('Clamp screw', carve(head, block((-16, 17.4, -8.2), (-14.3, 19.4, .4))), 'steel')
    a.knurl('Clamp screw', 13.8, 14.6, 5.5, 48, .3, LEFT, (0, 18.4, -3.9))
    for y, z, r in ((24.8, -23.4, 1.75), (18.3, -32.7, 1.25)):
        a.stamp('Receiver', (-FLOOR, y, z), LEFT, UP, circle(r, 28), 1.7, dark=True)
        a.screw('Receiver', (-FLOOR, y, z), LEFT, r * .72, 'hex', finish='steel', sunk=1.2)

    # Laser barrel under the light.
    x, y, z = BEAM
    a.stamp('Receiver', BEAM, FORWARD, UP, circle(3.1, 32), 1.4, dark=True)
    a.add('Laser collar', revolve([(y - .5, 2.7), (y + .13, 2.7), (y + .13, 1.7), (y - .3, 1.5), (y - .5, 1.5)], 20, 'y', (x, 0, z), closed=True), 'steel')
    a.add('Laser lens', revolve([(y - .45, 1.6), (y - .2, 1.6)], 12, 'y', (x, 0, z)), 'laser')

    # Light: throat, silver band, bezel, and a faceted reflector round the emitter.
    lamp = (0, 0, LAMP)
    a.add('Throat', revolve([(33, 12.1), (37.0, 12.1), (37.25, 12.5)], 40, 'y', lamp), 'bezel')
    a.add('Silver band', revolve([(37.15, 12.0), (37.15, 12.75), (37.95, 12.75), (37.95, 12.0)], 40, 'y', lamp, closed=True), 'silver')
    a.add('Bezel', revolve([(37.9, 11), (37.9, 12.97), (44.1, 12.97), (FRONT, 12.3), (FRONT, 10.9), (43.2, 10.3), (42.4, 10.3)], 48, 'y', lamp, closed=True), 'bezel')
    for angle in (40, 140, 220, 320):
        out = (cos(radians(angle)), 0, sin(radians(angle)))
        a.stamp('Bezel', (12.97 * out[0], 40.4, LAMP + 12.97 * out[2]), out, FORWARD, rect(.55, 5.0, .27, 3), .45, dark=True)
    bowl = [(43.0, 10.32), (40.6, 9.3), (38.2, 7.6), (36.2, 5.2), (35.2, 3.0), (34.9, .01), (34.4, .01), (34.4, 11.1), (43.0, 11.1)]
    a.add('Reflector', revolve(bowl, 24, 'y', lamp, closed=True), 'mirror')
    a.add('Emitter', revolve([(34.8, 2.6), (36.4, 2.6), (37.6, 1.9), (38.0, .01)], 14, 'y', lamp), 'emitter')

    # Polymer switch housing behind the receiver.
    a.add('Collar', plate([(x * .985, min(z, -2.8)) for x, z in SECTION[:5]] + [(11.6, -2.7), (-11.6, -2.7)] + [(x * .985, z) for x, z in ((-HALF, -4.6), *SECTION[-2:])],
                          -6.3, .93, 'y'), 'polymer', .4)
    tail = [(-6, -7.6), (-27.8, -7.6), (-27.8, -11.9), (-42, -12.8), (-46.7, -14.3), (-46.7, -17.8), (-45.7, -19.0), (-33.9, -21.2), (-14.6, -29.4), (-6, -29.4)]
    a.add('Tail', plate(tail, -13.1, 13.1, 'x'), 'polymer', 1.0)
    a.add('Tail deck', plate([(-12.6, -8.0), (12.6, -8.0), (11.2, -2.2), (-11.2, -2.2)], -28.2, -8.9, 'y'), 'polymer', .7)
    a.add('Tail step', plate([(-9.6, -8.0), (9.6, -8.0), (9.6, -2.75), (-9.6, -2.75)], -9.5, -6, 'y'), 'polymer')
    a.add('Lower guard', plate([(-6, -29), (-14.7, -29), (-14.7, -32.4), (-6, -37.7)], -9.4, 9.4, 'x'), 'polymer', .9)
    for side in (-1, 1):
        for k, z in enumerate((-5.1, -31.7)):
            name = f'Tail screw {side} {k}'
            if side < 0 and not k:
                a.add(name, revolve([(6.2, 1.8), (8.4, 1.8), (8.75, 1.45)], 12, BACK, (-11.2, 0, z)), 'steel')
                a.screw(name, (-11.2, -8.75, z), BACK, 1.3, 'torx', sunk=-.1)
            else:
                a.repeat(name, 'Tail screw -1 0', (0 if side < 0 else 22.4, 0, z + 5.1))
    # Rear button and the paddle underneath, both rubber.
    button = [(-28.9, -11.6), (-28.9, -8.7), (-41.7, -7.5), (-40.6, -1.0), (-44.1, -1.0), (-44.9, -1.9), (-47.67, -1.9), (-47.67, -15.4), (-40, -12.9)]
    a.add('Tail button', plate(button, -12.9, 12.9, 'x'), 'rubber', .9)
    a.add('Tail button top', plate([(-42.4, -11), (-28.6, -11), (-28.6, -2.9), (-29.3, -2.25), (-42.4, -2.25)], -11.5, 11.5, 'x'), 'rubber', .7)
    a.stamp('Tail button top', (0, -36.4, -2.25), UP, FORWARD, rect(10, 5.0, .8, 3), 1.2, dark=True)
    a.art('Tail button', shield(), (0, -47.67, -8.4), BACK, UP, None, depth=2.4)
    ribs = [(-18.9 - 10.7 * t + .55 * k, -31.9 + 6.3 * t + .85 * k) for i in range(9) for t, k in ((i / 9, 0), ((i + .5) / 9, 0), ((i + .62) / 9, 1), ((i + .88) / 9, 1))]
    a.add('Paddle', plate([(-14.9, -28), (-14.9, -30.6), (-16.4, -31.8), *ribs, (-29.9, -25.4), (-30.8, -23.6), (-30.4, -21.4)], -10.6, 10.6, 'x'), 'rubber')

    # Mode selector on the right: an index arc with three stops and its lever.
    y, z = SELECTOR
    a.add('Selector arc', plate(arc(y, z, 11.4, 52, -64, 9) + arc(y, z, 9.8, -64, 52, 9), 12.6, 13.75, 'x'), 'polymer', .3)
    for angle, mode in zip((28, -7, -39), MODES):
        a.stamp('Selector arc', (13.75, y + 10.6 * cos(radians(angle)), z + 10.6 * sin(radians(angle))), RIGHT,
                (0, cos(radians(angle)), sin(radians(angle))), rect(.5, 3), .5, dark=True)
    lever = [*arc(-17.6, -11.7, 2.95, 78, 262, 8), (-4.8, -17.1), (-3.6, -16.4), (-3.4, -14.0), (-4.4, -13.1)]
    a.add('Selector lever', plate(lever, 12.6, 14.7, 'x'), 'polymer', .7)
    a.rows('Selector lever', (14.7, -10.6, -13.6), RIGHT, (0, 1, -.22), 5, .75, (.35, 10.5), .3)

    # Pad printing.
    a.art('Receiver', model(), (-FLOOR, 20.4, -19.2), LEFT, UP, WHITE, depth=.1, worn=.1)
    a.art('Receiver', power(), (-HALF, 17.9, -4.9), LEFT, UP, WHITE, depth=.1, worn=.1)
    a.art('Receiver', turn_legend(), (-FLOOR, 18.3, -32.7), LEFT, UP, WHITE, depth=.1, worn=.1)
    a.art('Receiver', brand(), (FLOOR, 20.4, -17.4), RIGHT, UP, WHITE, depth=.1, worn=.1)
    a.art('Receiver', modes(), (HALF, 2.9, -13.2), RIGHT, UP, WHITE, depth=.1, worn=.1)
    lock = Canvas(11, 3, 40)
    lock.disc(4.0, 0, .75)
    lock.disc(4.0, 0, .42, 0)
    lock.disc(-4.0, 0, .75)
    stroke(lock, [(-2.6, 0), (2.6, 0)], .22)
    for s in (-1, 1):
        lock.polygon([(s * 2.0, -.6), (s * 2.0, .6), (s * 3.1, 0)])
    a.wrap('Throat', lock, (0, 35.9, LAMP), LEFT, FORWARD, 12.1, WHITE, depth=.1, worn=.1)
    a.finish(SOCKET_mount=(0, 0, 0), SOCKET_flashlight=(0, FRONT + .2, LAMP), SOCKET_laser=(BEAM[0], BEAM[1] + .3, BEAM[2]))
