"""Schmidt & Bender 5-25x56 PM II LP on a one-piece Accuracy International style mount."""
from math import cos, pi, sin, tau
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import BACK, FORWARD, LEFT, RIGHT, UP, Attachment, Canvas, block, plate, rail, revolve
from prop_kit.shapes import carve, fillet, rect
from weapon_kit.finishes import BLACK, PHOSPHATE, STEEL, coated, lens, rubber

AXIS, REAR = 38.5, -176.45
TURRETS = 14.5                      # station of the three turrets
RINGS = -33, 58
WHITE, YELLOW = (.62, .62, .58), (.72, .50, .015)
CENTRE = (0, TURRETS, AXIS)


def dial(r, height, ticks, tick, marks, low):
    """A turret scale: `ticks` round the whole drum from its lower edge, every fifth and tenth longer, and
    (label, turn in ticks) marks."""
    canvas = Canvas(tau * r, height, 24)
    step = tau * r / ticks
    for i in range(ticks):
        x = (i - ticks // 2) * step
        size = tick * (1.7 if i % 10 == ticks // 2 % 10 else 1.35 if i % 5 == ticks // 2 % 5 else 1)
        canvas.rect(x, low + size / 2, .16, size)
    for label, at, y, cap in marks:
        canvas.text(label, -((at + ticks / 2) % ticks - ticks / 2) * step, y, cap, 'sans')
    return canvas


def target(canvas, r=4.6):
    """The maker's ring and dot."""
    canvas.disc(0, 0, r)
    canvas.disc(0, 0, r * .90, 0)
    canvas.disc(0, 0, r * .11)
    return canvas


def around(canvas, label, r, cap, start, step):
    """Letter along an arc, clockwise from `start` degrees."""
    for i, letter in enumerate(label):
        t = start - i * step
        if letter != ' ':
            canvas.text(letter, r * cos(t * pi / 180), r * sin(t * pi / 180), cap, 'sans', turn=t - 90)
    return canvas


def maker():
    canvas = Canvas(48, 6, 24)
    canvas.text('SCHMIDT', -12.6, 0, 2.9, 'sans', spacing=1.12)
    canvas.disc(0, 0, 2.1)
    canvas.disc(0, 0, 1.75, 0)
    canvas.disc(0, 0, .4)
    canvas.text('BENDER', 11.6, 0, 2.9, 'sans', spacing=1.12)
    return canvas


def scallops(t, r, y):
    """Sixteen thumb cuts round the zoom ring, deepest at its front."""
    wave = max(0, cos(t * 16)) ** .6
    return r - (1.7 * wave if r > 21.8 else 0)


if __name__ == '__main__':
    worn = [((s * 20, y, z), 9, .6) for s in (-1, 1) for y, z in ((238, 60), (-80, 8), (86, 8))] + [((0, 238, 69), 9, .7), ((0, -170, 59), 8, .5)]
    a = Attachment('scope', 2048, {
        'tube': lambda inks: coated((.0135, .0138, .0145), .44, wear=.25, scuff=.4, grain=.35, thin=1.8, dust=.14, inks=inks, knocks=worn),
        'turret': lambda inks: coated((.0110, .0113, .0120), .40, wear=.3, scuff=.25, grain=.2, thin=1.9, dust=.12, inks=inks, edge=.6),
        'lamp': lambda inks: coated((.0110, .0113, .0120), .40, wear=.3, scuff=.25, grain=.2, thin=1.9, dust=.12, inks=inks, edge=.6),
        'mount': lambda inks: coated(BLACK, .52, wear=.42, scuff=.5, grain=.4, thin=1.9, dust=.18, inks=inks, knocks=worn),
        'steel': lambda inks: coated(PHOSPHATE, .42, STEEL, wear=.4, grain=.3, dust=.1, inks=inks),
        'rubber': lambda inks: rubber(dust=.15),
        'inside': lambda inks: coated((.004, .004, .005), .8, wear=0, scuff=0, dust=0),
        'objective': lambda inks: lens((.040, .020, .050)),
        'eyepiece': lambda inks: lens((.022, .040, .045)),
    }, {'Elevation': 2.0, 'Windage': 1.9, 'Parallax': 1.7, 'Illumination': 1.9, 'Ocular': 1.6, 'Zoom': 1.5, 'Eyepiece': 1.4,
        'Objective': .75, 'Taper': .5, 'Inner': .15, 'Mount base': .8})
    tube = lambda profile, n=48, **how: revolve(profile, n, 'y', (0, 0, AXIS), **how)

    # Eyepiece to objective, along the maker's dimension drawing.
    a.add('Eyepiece ring', tube([(REAR + .6, 20.9), (REAR, 19.8), (REAR + .2, 18.2), (REAR + 1.4, 17.4), (-168, 17.4), (-167.4, 20), (-168.4, 21.5), (REAR + 2, 21.5)], closed=True), 'rubber')
    a.add('Inner eyepiece', tube([(-172, 17.6), (-163.6, 17.2), (-163.6, 14.6)], 32, caps=(False, False)), 'inside')
    a.add('Lens eyepiece', tube([(-161.5, 15.6), (-163.2, 12), (-164.4, 6.4), (-164.8, 0)], 32, caps=(False, False)), 'eyepiece')
    a.add('Ocular', tube([(-167.8, 19), (-167.4, 20.7), (-165.8, 21.3), (-118.4, 21.3), (-118.0, 20.9), (-118, 17), (-167.8, 17)], closed=True), 'tube')
    a.add('Zoom scale', tube([(-117.8, 18), (-117.8, 21.0), (-117.4, 21.4), (-108.0, 21.4), (-107.6, 18)], closed=True), 'turret')
    a.add('Zoom ring', tube([(-107.4, 18), (-107.4, 21.6), (-106.8, 22.2), (-91.2, 23.4), (-89.4, 22.8), (-88.6, 21.4), (-88.6, 17)], 64, closed=True, turn=scallops), 'turret')
    a.add('Main tube', tube([(-89, 18.4), (-59, 18.4), (-58, 17), (74, 17), (79, 17.3), (166, 30.6), (171, 31), (172, 30.6), (172, 27)], caps=(False, False)), 'tube')
    a.add('Objective bell', tube([(171.6, 29), (171.6, 31), (231.4, 31), (231.4, 30.7), (232, 30.7), (232, 31), (239.4, 31), (REAR + 417.9, 30.4), (REAR + 417.9, 29.2), (239.6, 28.6),
                                  (228, 28.2), (228, 27)], closed=True), 'tube')
    a.sleeve('Objective bell', [(y, r) for i in range(6) for y, r in ((229.2 + i * 1.6, 27.9), (230 + i * 1.6, 28.25))] + [(238.8, 28.9), (229.2, 28.9)], 96)
    a.add('Lens objective', tube([(223.8, 28.4), (226.6, 21), (228.4, 11), (229, 0)], 40, caps=(False, False)), 'objective')

    # Saddle for the turrets: a swelling in the tube with three short necks.
    a.add('Saddle', tube([(-8.6, 16.8), (-6.4, 18), (-3.6, 20.4), (0, 21.8), (29, 21.8), (32.6, 20.4), (35.4, 18), (37.6, 16.8)], caps=(False, False)), 'tube')
    for name, axis in (('up', UP), ('left', LEFT), ('right', RIGHT)):
        a.add(f'Neck {name}', revolve([(13, 22.4), (17.4, 21.0), (20, 19.8), (22.4, 19.4)], 40, axis, CENTRE, caps=(False, True)), 'tube')
    a.stamp('Neck up', (0, TURRETS - 19.4, AXIS + 21.6), (0, -1, .4), UP, [(-.9, -1.4), (.9, -1.4), (0, .6)], .3, finish='turret')

    # Elevation: white first turn, yellow second.
    z = AXIS + 22.8
    a.add('Elevation drum', revolve([(z, 18.4), (z + 19.6, 18.4)], 48, 'z', CENTRE[:2] + (0,), caps=(False, False)), 'turret')
    marks = [(str(n), n * 10, -4.6, 3.0) for n in range(14)]
    a.wrap('Elevation drum', dial(18.4, 18, 140, 1.5, marks, -8.8), (0, TURRETS, z + 9.4), BACK, UP, 18.4, WHITE, depth=-.3, worn=.05)
    second = Canvas(tau * 18.4, 18, 24)
    step = tau * 18.4 / 140
    for n in range(14, 27):
        second.text(str(n), -((n * 10 + 70) % 140 - 70) * step, 2.6, 3.0, 'sans')
    for i in range(27):
        x = -((i * 5 + 70) % 140 - 70) * step
        second.rect(x, 6.4 if i % 2 == 0 else 6.9, .3, 3.0 if i % 2 == 0 else 2.0)
    for p, q in (((3.2, 4.2), (3.2, 1.4)), ((3.2, 1.4), (6.6, 1.4)), ((6.6, 1.4), (3.2, 4.2))):
        nx, ny = (p[1] - q[1]), (q[0] - p[0])
        k = .16 / (nx * nx + ny * ny) ** .5
        second.polygon([(p[0] - nx * k, p[1] - ny * k), (q[0] - nx * k, q[1] - ny * k), (q[0] + nx * k, q[1] + ny * k), (p[0] + nx * k, p[1] + ny * k)])
    a.wrap('Elevation drum', second, (0, TURRETS, z + 9.4), BACK, UP, 18.4, YELLOW, depth=-.3, worn=.05)
    a.add('Elevation grip', revolve([(z + 19.3, 18), (z + 19.5, 20), (z + 20.1, 20.5), (z + 25.4, 20.5), (z + 26.2, 19.8), (z + 26.2, 14)], 48, 'z', (0, TURRETS, 0), caps=(False, False)), 'turret')
    a.knurl('Elevation grip', z + 20.2, z + 25.2, 20.5, 110, .3, 'z', (0, TURRETS, 0))
    a.add('Elevation cap', revolve([(z + 25, 14.6), (z + 31.6, 14.6), (z + 32.2, 14.1)], 40, 'z', (0, TURRETS, 0)), 'turret')
    for i in range(12):
        t = tau * i / 12
        a.stamp('Elevation cap', (14.6 * cos(t), TURRETS + 14.6 * sin(t), z + 28.1), (cos(t), sin(t), 0), UP, rect(4.2, 2.8), 1.6)
    a.art('Elevation cap', around(target(Canvas(28, 28, 24), 6.6), '1 CLICK = 0.1 MRAD', 9.6, 2.0, 166, 9), (0, TURRETS, z + 32.2), UP, FORWARD, WHITE, depth=.1, worn=.1)

    # Windage on the right, parallax on the left and the illumination control on the neck behind it.
    a.add('Windage drum', revolve([(22.6, 17.4), (32.6, 17.4), (32.9, 18.6), (33.4, 19), (39.4, 19), (40, 18.5)], 40, RIGHT, CENTRE, caps=(False, True)), 'turret')
    a.knurl('Windage drum', 33.6, 39.2, 19, 100, .3, RIGHT, CENTRE)
    canvas = Canvas(tau * 17.4, 9.4, 24)
    step = tau * 17.4 / 140
    for i in range(-62, 63):
        size = 2.6 if i % 10 == 0 else 1.9 if i % 5 == 0 else 1.4
        canvas.rect(i * step, -4.5 + size / 2, .16, size)
        if i % 10 == 0:
            canvas.text(str(abs(i) // 10), i * step, 0, 2.6, 'sans', turn=90)
    for sign, letter in ((-1, 'L'), (1, 'R')):
        canvas.text(letter, sign * 15 * step, 2.9, 2.2, 'sans', turn=90)
        canvas.rect(sign * 25 * step, 2.9, 3.4, .22)
        canvas.polygon([(sign * 29 * step, 2.3), (sign * 29 * step, 3.5), (sign * 32 * step, 2.9)][::sign])
    a.wrap('Windage drum', canvas, (27.5, TURRETS, AXIS), BACK, RIGHT, 17.4, WHITE, depth=-.3, worn=.05)
    a.art('Windage drum', around(target(Canvas(34, 34, 24), 6.2), '1 CLICK = 0.1 MRAD', 12.4, 2.3, 158, 8), (40, TURRETS, AXIS), RIGHT, UP, WHITE, depth=.1, worn=.1)
    a.add('Parallax knob', revolve([(22.6, 18.6), (33.6, 18.6), (33.9, 19.4), (39.4, 19.4), (40, 18.9)], 40, LEFT, CENTRE, caps=(False, True)), 'turret')
    a.knurl('Parallax knob', 34.1, 39.2, 19.4, 100, .3, LEFT, CENTRE)
    canvas = Canvas(tau * 18.6, 9.4, 24)
    for i, label in enumerate(('10', '15', '20', '30', '50', '100', '200', '500', '∞')):
        canvas.text(label if label != '∞' else 'INF', (i - 4) * 9.2, 0, 2.7, 'sans', turn=90)
    a.wrap('Parallax knob', canvas, (-28, TURRETS, AXIS), BACK, RIGHT, 18.6, WHITE, depth=-.3, worn=.05)
    a.art('Parallax knob', target(Canvas(16, 16, 24), 5.6), (-40, TURRETS, AXIS), LEFT, UP, WHITE, depth=.1, worn=.1)
    for name, x, r in (('Windage drum', 36.4, 19), ('Parallax knob', -36.6, 19.4)):
        for t in (pi * .75, pi * 1.42):
            a.screw(name, (x, TURRETS + r * cos(t), AXIS + r * sin(t)), (0, cos(t), sin(t)), 1.3, 'hex', sunk=.3)
    lamp = (0, -74, AXIS)
    a.add('Illumination neck', revolve([(12, 13.4), (18.4, 12.6), (21, 12.4)], 32, LEFT, lamp, caps=(False, False)), 'tube')
    a.add('Illumination knob', revolve([(20.8, 12.9), (30.4, 12.9), (30.7, 13.6), (37.6, 13.6), (38.2, 13.1)], 36, LEFT, lamp), 'lamp')
    a.knurl('Illumination knob', 31, 37.2, 13.6, 76, .3, LEFT, lamp)
    canvas = Canvas(tau * 12.9, 8.6, 24)
    for n in range(12):
        canvas.text(str(n), (n - 5.5) * 6.6, 0, 2.6, 'sans', turn=90)
    a.wrap('Illumination knob', canvas, (-25.6, -74, AXIS), BACK, RIGHT, 12.9, WHITE, depth=-.3, worn=.05)
    a.art('Illumination knob', target(Canvas(14, 14, 24), 4.4), (-38.2, -74, AXIS), LEFT, UP, WHITE, depth=.1, worn=.1)

    # Lettering on the eyepiece, read from behind; magnifications round the zoom ring.
    canvas = Canvas(30, 34, 24).lines([('5-25x56', 0, 11, 2.7), ('PM II', 0, 5.8, 3.4), ('Made in Germany', 0, -5, 2.5), ('+   0   -', 0, -13, 2.6)], 'sans', 1.12)
    a.art('Ocular', canvas, (0, -143, AXIS + 21.3), UP, FORWARD, WHITE, depth=-.2, worn=.05, reach=8)
    for side in (LEFT, RIGHT):
        a.art('Ocular', maker(), (side[0] * 21.3, -142, AXIS), side, UP, WHITE, depth=-.2, worn=.05)
    canvas = Canvas(tau * 21.4, 9, 24)
    for i, label in enumerate(('5', '6', '7', '8', '10', '12', '16', '20', '25')):
        canvas.text(label, (i - 4) * 8.6, .8, 2.9, 'sans')
    canvas.disc(0, -3, .5)
    a.wrap('Zoom scale', canvas, (0, -112.7, AXIS), UP, FORWARD, 21.4, WHITE, depth=-.2, worn=.05)

    # One-piece mount: long rail base, two pedestals and angular ring caps.
    foot = plate([(-17, -4.5), (17, -4.5), (18, -3.4), (18, 6), (14.4, 9.6), (-14.4, 9.6), (-18, 6), (-18, -3.4)], -88.5, 88.5, 'y')
    relief = [plate(fillet([(-7, 12), (-7, 4.6), (7, 4.6), (7, 12)], 1, 1), low, high, 'y') for low, high in ((-80, -46), (-18, 43), (71, 81))]
    waist = [block((s * 14.6 - 6, -48 + 0, -9) if s < 0 else (13.0, -48, -9), (-13.0, 48, 2.2) if s < 0 else (24, 48, 2.2)) for s in (-1, 1)]
    a.add('Mount base', carve(foot, rail(-100, 100), *relief, *waist), 'mount', .5)
    for i, y in enumerate(RINGS):
        half = [(17.6, 9.0), (19, 20), (23.8, 30), (23.8, 45), (15.4, 56.4), (9, 59.6)]
        ring = plate(half + [(-x, z) for x, z in half[::-1]], y - 9.5, y + 9.5, 'y')
        a.add(f'Mount ring {i}', carve(ring, revolve([(-120, 17.04), (120, 17.04)], 48, 'y', (0, 0, AXIS))), 'mount', .8)
        for side in (LEFT, RIGHT):
            s = side[0]
            a.stamp(f'Mount ring {i}', (s * 23.8, y, AXIS), side, UP, rect(24, .35), 1.0, round=.1)
            for k in (-1, 1):
                a.screw(f'Mount ring {i}', (s * 20.2, y + k * 4.7, 49.9), (11.4 * s, 0, 8.4), 2.4, 'torx', finish='steel', sunk=.6)
                a.screw(f'Mount ring {i}', (s * 23.8, y + k * 4.7, 33.6), side, 2.0, 'torx', finish='steel', sunk=.5)
    for y in (-65, 65):
        a.add(f'Clamp nut {y}', revolve([(17.6, 5.4), (22.4, 5.4), (23, 4.9)], 6, LEFT, (0, y, 1.4)), 'steel', .3)
        a.add(f'Clamp stud {y}', revolve([(22.8, 2.6), (24.6, 2.6)], 14, LEFT, (0, y, 1.4)), 'steel', .3)
        a.screw('Mount base', (18, y, 1.4), RIGHT, 3.2, 'torx', finish='steel', sunk=.1)
    a.text('Mount base', 'A-40   MIL-STD-1913', (18, 10, 2.6), RIGHT, UP, 2.2, None, -1.2)
    a.finish(MOUNT_base=(0, 0, 0), SOCKET_sight=(0, -176, AXIS))
