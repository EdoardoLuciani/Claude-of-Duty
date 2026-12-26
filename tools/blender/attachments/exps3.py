"""EOTECH EXPS3-0 holographic sight with its quick-detach mount."""
from math import cos, pi, sin, tau
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import BACK, FORWARD, LEFT, RIGHT, UP, Attachment, Canvas, block, plate, rail, revolve
from prop_kit.shapes import carve, circle, fillet, rect, spline, stack, sweep
from weapon_kit.finishes import BLACK, NYLON, PHOSPHATE, STEEL, coated, moulded, painted, rubber
from weapon_kit.shapes import eased

AXIS = 43.4                 # height of the line of sight
WINDOW = 30.2, 22.2, 5.5    # just outside the game's reticle window
SHEET = 2.3
WELLS = (-13.4, 23.2), (20.4, 14.2)       # windage and elevation screws, (y, z)
TUBE_Y, TUBE_Z, TUBE_R = 47.5, 14.8, 13.2
WHITE, YELLOW = (.62, .62, .58), (.80, .55, .02)
# Side outline of the hood, (y, z), read off both profile photographs: its rear edge, then its front.
REAR = eased([(-35.6, 16), (-35, 26), (-32.6, 31.4), (-28.6, 36), (-26.4, 42), (-25.6, 50), (-25.0, 64.5)], 2)
FRONT = eased([(20.4, 64.5), (21.4, 54), (23.6, 42), (27.6, 32.4), (32.6, 26), (34.2, 20), (34.2, 8)], 2)


def logo(canvas, x, y, w):
    """The stepped E in its rounded frame, with the wordmark below."""
    h, bar = w * .80, w * .095
    canvas.triangles(fan(rect(w, h, w * .17, 5, x, y)))
    canvas.triangles(fan(rect(w - bar * 2, h - bar * 2, w * .08, 4, x, y)), 0)
    canvas.rect(x - w * .17, y, bar * 1.1, h - bar)
    for k in (-1, 0, 1):
        canvas.rect(x + w * .15, y + k * h * .225, w * .60, bar)
    canvas.text('EOTECH', x, y - h * .5 - w * .25, w * .185, 'square', spacing=1.12)
    return canvas


def fan(outline):
    return [(outline[0], b, c) for b, c in zip(outline[1:], outline[2:])]


def ring_marks():
    """Twenty dots round an adjuster, with the turning arrow on the left."""
    canvas = Canvas(34, 34, 20)
    for i in range(20):
        canvas.disc(11.9 * cos(tau * i / 20), 11.9 * sin(tau * i / 20), .33)
    for i in range(10):
        a, b = (pi * (.98 + .017 * k) for k in (i, i + 1))
        canvas.polygon([(r * cos(t), r * sin(t)) for r, t in ((13.9, a), (14.5, a), (14.5, b), (13.9, b))])
    tip = pi * .98
    canvas.polygon([(r * cos(t), r * sin(t)) for r, t in ((13.2, tip), (14.2, tip - .13), (15.2, tip))])
    return canvas


def label():
    """The laser safety sticker."""
    ground, ink = Canvas(22, 9.6, 36), Canvas(22, 9.6, 36)
    ground.rect(0, 0, 21.4, 9.0)
    for r, value in ((3.9, 1), (3.1, 0)):
        ink.polygon([(-7.2 + r * cos(t), -.6 + r * sin(t)) for t in (pi / 2, pi * 7 / 6, pi * 11 / 6)], value)
    for i in range(12):
        t = tau * i / 12
        ink.polygon([(-7.2 + .16 * sin(t), -.9 - .16 * cos(t)), (-7.2 + 1.5 * cos(t), -.9 + 1.5 * sin(t)), (-7.2 - .16 * sin(t), -.9 + .16 * cos(t))])
    ink.lines([('CLASS 1 LASER PRODUCT', 1.8, 3.2, .80), ('This product complies with', 2.0, 1.6, .62), ('21 CFR, Part 1040.10,', 2.0, .3, .62),
               ('1040.11 and', 2.0, -1.0, .62), ('IEC60825-1:2014', 2.0, -2.3, .62)], 'sans')
    ink.rect(8.7, 0, .16, 8.4)
    ink.rect(9.6, -.5, .5, 5.4)
    ink.polygon([(8.95, 2.2), (10.25, 2.2), (9.6, 3.9)])
    return ground, ink


def hood_section():
    """The folded cover seen from behind: narrow round the window, stepping out below it."""
    right = [(26.6, -3.2), (26.6, 34.4), (26.0, 37.0), (24.4, 40.0), (23.7, 43.0)] + fillet([(23.7, 43), (23.7, 63.4), (-23.7, 63.4)], 7.0, 5, False)[1:-1]
    outer = right + [(-x, z) for x, z in right[::-1]]
    t = SHEET
    right = [(26.6 - t, -3.2), (26.6 - t, 34.0), (26.0 - t, 36.2), (24.4 - t, 39.2), (23.7 - t, 42.4)] + \
        fillet([(23.7 - t, 43), (23.7 - t, 63.4 - t), (t - 23.7, 63.4 - t)], 5.0, 5, False)[1:-1]
    return outer + [(x, z) for x, z in [(-x, z) for x, z in right] + right[::-1]]


if __name__ == '__main__':
    worn = [((s * 25, y, z), 8, .7) for s in (-1, 1) for y, z in ((-25, 62), (21, 62), (-35, 5), (33, 4))]
    a = Attachment('exps3', 2048, {
        'hood': lambda inks: coated(BLACK, .52, wear=.34, scuff=.4, grain=.4, thin=1.9, dust=.16, inks=inks, knocks=worn),
        'body': lambda inks: coated((.0125, .0130, .0138), .55, wear=.2, scuff=.25, grain=.4, dust=.18, inks=inks, edge=.6),
        'polymer': lambda inks: moulded(NYLON, .6, wear=.3, inks=inks),
        'steel': lambda inks: coated(PHOSPHATE, .40, STEEL, wear=.35, grain=.2, dust=.1, inks=inks),
        'mount': lambda inks: coated(BLACK, .44, wear=.45, scuff=.5, grain=.25, thin=1.9, dust=.16, inks=inks, knocks=[((-27, -30, 0), 8, .8)]),
        'rubber': lambda inks: rubber(dust=.2),
        'hologram': lambda inks: painted((.085, .004, .006), .12),
        'dark': lambda inks: coated((.006, .006, .007), .35, wear=0, scuff=0, dust=0),
        'wire': lambda inks: coated((.03, .031, .032), .5, STEEL, wear=.5, dust=0),
    }, {'Hood': 1.35, 'Rear plate': 1.3, 'Battery cap': 1.3, 'Window frame': 1.3, 'Button': 1.5, 'Adjuster': 1.4, 'Lanyard': 2, 'Hologram': 1.5})

    # Hood: one folded sheet trimmed to its side outline, with the adjusters' wells on the right.
    before = plate([(-60, -10), (-36, -10), *[(y, z) for y, z in REAR], (-60, 70)], -40, 40, 'x')
    beyond = plate([(60, -10), (60, 70), *[(y, z) for y, z in FRONT], (33.4, 4.4), (31.4, 2.0), (31, -10)], -40, 40, 'x')
    below = plate([(-60, -10), (34, -10), (34, 2.4), (-4.5, 2.4), (-9.5, -1.6), (-33.8, -1.6), (-60, 0)], -40, 40, 'x')
    wells = [revolve([(23, 9.6), (25.4, 9.8), (27.4, 10.9)], 28, 'x', (0, *well)) for well in WELLS]
    a.add('Hood', carve(plate(hood_section(), -37, 36, 'y'), before, beyond, below, *wells), 'hood', .4)
    for i, (y, z) in enumerate(WELLS):
        a.add(f'Adjuster {i}', revolve([(22.6, 9.9), (23.2, 9.9), (23.2, 7.0), (23.9, 6.6), (23.9, 4.5), (25.9, 4.5), (26.3, 4.1)], 28, 'x', (0, y, z)), 'body')
        a.stamp(f'Adjuster {i}', (26.3, y, z), RIGHT, (0, .5, 1), rect(1.5, 12), 1.5, dark=True)
        for k in range(12):
            t = tau * k / 12
            a.screw(f'Adjuster {i}', (23.9, y + 5.6 * cos(t), z + 5.6 * sin(t)), RIGHT, .32, 'pin', sunk=.35)

    # Housing: the window tunnel stands on the electronics body.
    w, h, r = WINDOW
    tunnel = [[(x, y, z) for x, z in rect(ww, hh, rr, 4, 0, AXIS + up)]
              for y, ww, hh, rr, up in ((-24.6, w, h, r, 0), (-22.6, w + .6, h + .6, r, 0), (16.4, w + 1.6, h + 1.4, r, 0), (17.6, w + .8, h + .8, r, 0),
                                        (17.6, w + 5.6, h + 5.4, r + 2, 0), (-23.4, w + 5.6, h + 5.4, r + 2, 0), (-24.6, w + 4.6, h + 4.4, r + 1.6, 0))]
    a.add('Window frame', stack(tunnel, loop=True, axis=FORWARD).outward(), 'body', .4)
    floor = AXIS - h / 2
    a.add('Body', plate([(-32.4, 3.0), (33.0, 3.0), (33.0, 24), (27, 28.6), (17.4, 29.6), (-22, 29.6), (-25.4, floor - .7), (-28.6, 29.4), (-32.4, 27.4)],
                        -22.2, 22.2, 'x'), 'body', 1.0)
    a.add('Hologram strip', block((-11.5, 4, floor - 1.4), (11.5, 15.8, floor - .45)), 'hologram')
    a.add('Rear plate', plate(fillet([(-21.0, 3.4), (-17, .6), (17, .6), (21.0, 3.4), (21.0, 26.4), (14, 26.4), (12.6, 25.0), (-12.6, 25.0), (-14, 26.4), (-21.0, 26.4)],
                                     1.0, 2), -35.2, -32.2, 'y'), 'polymer', .5)
    for x in (-16.5, 16.5):
        a.screw('Rear plate', (x, -35.2, 22.6), BACK, 2.3, 'slot', finish='steel', sunk=.5)
        a.screw('Rear plate', (x, -35.2, 22.6), BACK, 2.3, 'slot', finish='steel', sunk=.5, up=RIGHT)
        a.add(f'Foot screw {x}', revolve([(33, 3.3), (35.2, 3.3), (35.77, 2.8)], 16, BACK, (x * .86, 0, 2.2)), 'steel')
        a.screw(f'Foot screw {x}', (x * .86, -35.77, 2.2), BACK, 2.0, 'torx', sunk=-.1)
    a.art('Rear plate', logo(Canvas(16, 16, 24), 0, 1.5, 10.5), (0, -35.2, 14.6), BACK, UP, None, depth=2.2)

    # Transverse battery tube, its coin-slot cap and the lanyard.
    tube = [(TUBE_Y + TUBE_R * cos(t), TUBE_Z + TUBE_R * sin(t)) for t in (pi * (-.5 + i / 14) for i in range(15))] + [(31.5, 28.0), (31.5, 3.2)]
    a.add('Battery tube', plate(tube, -24.6, 19.6, 'x'), 'body', 1.0)
    cap = revolve([(19.4, 11.4), (20.4, 11.4), (20.4, 12.2), (26.4, 12.2), (27.2, 11.5)], 36, 'x', (0, TUBE_Y, TUBE_Z))
    a.add('Battery cap', carve(cap, block((25.4, TUBE_Y - 20, TUBE_Z - 1.6), (30, TUBE_Y + 20, TUBE_Z + .7))), 'body')
    a.knurl('Battery cap', 20.8, 26.2, 12.2, 44, .75, 'x', (0, TUBE_Y, TUBE_Z))
    for size in ((4.6, 1.3), (1.3, 4.6)):
        a.stamp('Battery cap', (27.2, TUBE_Y, TUBE_Z + 5.2), RIGHT, UP, rect(*size, .4, 2), .5, dark=True)
    wire = spline([(26.4, 25.4, 32.0), (27.6, 28.6, 34.4), (28.4, 33, 36.2), (28.0, 39.5, 35.2), (25.4, 44.4, 31.6), (23.2, 45.6, 27.4)], 14)
    a.add('Lanyard', sweep(wire, circle(.42, 5)), 'wire')
    for i, (at, along) in enumerate((((27.7, 29.0, 34.6), (.3, 1, .6)), ((23.4, 45.5, 28.2), (-.4, .25, -1)))):
        a.add(f'Lanyard crimp {i}', revolve([(-1.7, .9), (1.7, .9)], 8, along, at), 'wire', .2)

    # Buttons on the left, sunk in their pads.
    a.stamp('Hood', (-26.6, -23.6, 27.4), LEFT, UP, circle(7.0, 32), .5, round=.5)
    a.add('Button NV', revolve([(25.4, 5.0), (27.2, 5.0), (27.7, 4.4)], 24, LEFT, (0, -23.6, 27.4)), 'rubber')
    a.art('Button NV', Canvas(8, 5, 30).lines([('NV', 0, 0, 3.0, 'sans')]), (-27.7, -23.6, 27.4), LEFT, UP, None, depth=2.4)
    a.stamp('Hood', (-26.6, -18.7, 13.6), LEFT, UP, rect(26, 11.4, 2, 5), .5, round=.4)
    for y, sign in ((-12.6, -1), (-24.8, 1)):
        name = f'Button {"up" if sign > 0 else "down"}'
        a.add(name, plate(rect(10.6, 8.0, .8, 2, y, 13.6), -27.6, -25.5, 'x'), 'rubber', .4)
        arrow = [(-1.0, -2.4), (1.0, -2.4), (1.0, .2), (2.5, .2), (0, 2.7), (-2.5, .2), (-1.0, .2)]
        a.stamp(name, (-27.6, y, 13.6), LEFT, (0, 0, sign), arrow, .35, raised=True)
    # Mount: saddle, cross bolt and the quick-detach lever.
    saddle = carve(plate([(-20.6, -4.8), (20.9, -4.8), (22.4, -3.2), (22.4, 3.4), (-20.6, 3.4)], -9.6, 31.4, 'y'), rail(-20, 40))
    a.add('Mount', saddle, 'mount', .5)
    a.stamp('Mount', (22.4, 10.9, -.3), RIGHT, UP, rect(31, 5.4, 2.69, 5), 1.1, round=.3)
    a.add('Cross bolt', revolve([(20.8, 3.6), (26.4, 3.6), (27.2, 2.9)], 20, 'x', (0, 10.0, -1.2)), 'steel')
    a.screw('Cross bolt', (27.2, 10.0, -1.2), RIGHT, 2.4, 'slot', sunk=0)
    a.add('Lever pivot', block((-26.4, 21.6, -9.8), (-20.8, 29.8, 1.6)), 'mount', .7)
    lever = [(20.6, -7.6), (20.6, .8), (12.0, .8), (7.4, -1.6), (-33.4, -1.8), (-34.4, -2.8), (-34.4, -7.0), (-33.4, -7.9)]
    a.add('Lever', plate(lever[::-1], -28.4, -22.8, 'x'), 'mount', .7)
    a.rows('Lever', (-28.4, -28.6, -4.8), LEFT, UP, 6, 1.5, (.65, 4.6), .5)
    a.add('Lever roller', revolve([(23.0, 3.2), (27.8, 3.2)], 16, LEFT, (0, 14.0, -3.4)), 'steel', .2)

    # Markings and screws on the hood.
    for side in (-1, 1):
        a.art('Hood', logo(Canvas(16, 16, 30), 0, 1.5, 9.6), (side * 23.7, -1.6, 52.4), (side, 0, 0), UP, WHITE, depth=.1, worn=.12)
    for (y, z), word in zip(WELLS, ('DOWN', 'RIGHT')):
        a.art('Hood', ring_marks(), (26.6, y, z), RIGHT, UP, WHITE, depth=.1, worn=.1)
        a.text('Hood', word, (26.6, y - 14.4 * cos(.62), z + 14.4 * sin(.62)), RIGHT, (0, -cos(.62), sin(.62)), 1.9, WHITE, .1, face='sans')
    a.screw('Hood', (26.6, -30.6, 3.2), RIGHT, 2.7, 'torx', finish='steel', sunk=0)
    for y in (26.4, 1.6):
        a.screw('Hood', (-26.6, y, 7.4), LEFT, 2.7, 'torx', finish='steel', sunk=0)
    ground, ink = label()
    a.art('Hood', ground, (-26.6, .4, 26.6), LEFT, UP, YELLOW, depth=.15, worn=0, rough=.35)
    a.art('Hood', ink, (-26.6, .4, 26.6), LEFT, UP, (.01, .01, .01), depth=.02, worn=0, rough=.35)

    for y, grow in ((-22.0, .4), (15.6, 1.4)):
        outline = [(x, y, z) for x, z in rect(w + grow, h + grow, r, 4, 0, AXIS)]
        a.glass('coated window', stack([outline, [(0, y, AXIS)] * len(outline)], (False, False)), '10', (.03, .055, .10))
    a.finish(MOUNT_base=(0, 0, 0), SOCKET_mount=(0, 0, 0), SOCKET_sight=(0, -23.1, AXIS))
