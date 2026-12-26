"""Daniel Defense vertical foregrip."""
from math import copysign, cos, sin, tau
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import DOWN, RIGHT, UP, Attachment, Canvas, block, clipped, loft
from common import ease
from prop_kit.shapes import carve, fillet
from weapon_kit.finishes import NYLON, moulded

# Sections of the moulded body, (z, half thickness, half width, squareness), read off the photograph.
SHOULDER = [(2.15, 15.7, 23.9, .46), (1.2, 16.8, 25.0, .46), (-1.6, 17.1, 25.2, .47), (-3.3, 16.9, 24.5, .47), (-4.6, 17.45, 25.4, .47), (-5.8, 17.45, 25.4, .47), (-8.8, 17.15, 25.1, .50), (-11.8, 17.25, 25.15, .51),
            (-14.3, 17.05, 23.95, .54), (-17.3, 16.0, 20.3, .61), (-20.0, 14.6, 17.4, .66), (-23.4, 13.0, 15.2, .69)]
HANDLE = [(-26.85, 12.6, 14.55, .70), (-34.85, 13.0, 14.75, .70), (-62.85, 14.1, 16.15, .72), (-89.85, 15.5, 17.45, .77), (-96, 16.0, 17.7, .83)]
COLLAR = [(-95.25, 16.0, 17.7), (-96.5, 16.7, 18.35), (-97.9, 17.1, 18.65), (-99.9, 17.0, 18.65), (-100.9, 16.4, 18.0)]
PANEL = -28.5, -90.4                # ends of the rubber panel
WIDTH = .715                        # half width of the panel over the handle's
LOGOS = -40.0, -52.2, -64.6, -77.0, -89.4  # heights of the nested arrows, pointing alternately forward and back


def section(z, x, y, square, n, bump=lambda t: 0):
    out = []
    for i in range(n):
        t = tau * i / n
        c, s = cos(t), sin(t)
        k = 1 - bump(t)
        out.append((k * x * copysign(abs(c) ** square, c), k * y * copysign(abs(s) ** square, s), z))
    return out


def handle(z):
    """(half thickness, half width, squareness) of the handle at a height."""
    a, b = next((a, b) for a, b in zip(HANDLE, HANDLE[1:]) if b[0] <= z <= a[0])
    t = (z - a[0]) / (b[0] - a[0])
    return tuple(v + (w - v) * t for v, w in zip(a[1:], b[1:]))


def skin(side, y, z, lift):
    """A point `lift` above the handle's flat side."""
    hx, hy, square = handle(max(HANDLE[-1][0], min(HANDLE[0][0], z)))
    return side * (hx * (1 - (abs(y) / hy) ** (2 / square)) ** (square / 2) + lift), side * y, z


def panel(side, grow, low, lift):
    """A curved patch on the handle, `grow` wider than the rubber, from `low` to `lift` above its skin."""
    top, bottom = PANEL[0] + grow, PANEL[1] - grow
    rings = []
    for z, narrow in ((top, 2.6), (top - .8, 1.1), (top - 2.6, 0), (-45, 0), (-60, 0), (-75, 0), (bottom + 2.6, 0), (bottom + .8, 1.1), (bottom, 2.6)):
        w = WIDTH * handle(z)[1] + grow - narrow
        rings.append([skin(side, w * k, z, lift - .5 * (abs(k) == 1)) for k in (-1, -.93, -.6, -.2, .2, .6, .93, 1)] + [skin(side, w, z, low), skin(side, -w, z, low)])
    return loft(rings)


def tread():
    """Outlines of the tyre-like blocks, (y, z): nested arrows between rows of slanted lugs, mirrored from row to row."""
    blocks = []
    for i, middle in enumerate(LOGOS):
        d = 1 if i % 2 else -1
        for a, b in ((-15, -8.9), (-8.1, -6.9), (-6.3, -5.3), (-4.7, -3.7), (-3.1, -1.9), (-1.1, 4.1), (4.9, 8.0), (8.8, 14)):
            for s in (-1, 1):
                blocks.append([(d * u, middle + s * v) for u, v in ((a, 3.1), (b, 3.1), (b + 2.9, 0), (a + 2.9, 0))])
        for low, high, shift in ((3.8, 5.9, 0), (6.6, 8.6, 1.6)):
            for k, (a, b) in enumerate(((-14, -7.6), (-6.8, -1.9), (-1.1, 1.8), (2.6, 7.0), (7.8, 14))):
                lean = .45 if k % 2 else -.45
                blocks.append([(d * (u + shift + .5 * v), middle + v + w) for u, v, w in ((a, low, 0), (b, low, lean), (b, high, lean), (a, high, 0))])
    return blocks


def emblem():
    """The shield's outline, and the stacked wordmark in it."""
    ink = Canvas(30, 17, 26)
    ink.text('D', -8.4, 3.3, 4.4, 'sans')
    ink.text('ANIEL', .9, 2.7, 3.0, 'sans', spacing=1.02)
    ink.text('D', -9.0, -1.3, 4.0, 'sans')
    ink.text('EFENSE', .9, -1.4, 3.0, 'sans', spacing=1.02)
    return fillet([(-12.6, 6.0), (-12.3, -1.6), (0, -6.6), (12.3, -1.6), (12.6, 6.0)], 1.0, 4), ink


if __name__ == '__main__':
    a = Attachment('dd_vertical', 1024, {
        'polymer': lambda inks: moulded(NYLON, .58, grain=.75, wear=.35, inks=inks),
        'rubber': lambda inks: moulded((.0100, .0102, .0107), .72, grain=.5, wear=.25, dust=.3, inks=inks),
        'groove': lambda inks: moulded((.0045, .0046, .0050), .8, wear=0, dust=.1),
    }, {'Panel': 1.35, 'Groove': .3, 'Body': 1.1})

    # The body, with a channel that seats its crown on the rail.
    a.add('Body', carve(loft([section(*ring, 28) for ring in (*SHOULDER, *HANDLE)]), block((-11, -30, .02), (11, 30, 5))), 'polymer')
    for side in (-1, 1):
        # A rubber panel in its groove; the tread only exists in the bake.
        out = (side, 0, 0)
        a.add(f'Groove {side}', panel(side, 1.0, -1.5, .12), 'groove')
        a.add(f'Panel {side}', panel(side, 0, -1.2, .85), 'groove', .3)
        edge = [(y, z) for z, k in ((PANEL[0] - .6, .7), (PANEL[0] - 1.6, .9), (PANEL[0] - 3, .95), (PANEL[1] + 3, .95), (PANEL[1] + 1.6, .9), (PANEL[1] + .6, .7))
                for y in (WIDTH * k * handle(z)[1],)]
        edge = [*[(-y, z) for y, z in edge], *edge[::-1]]
        for outline in tread():
            if sum(p[0] * q[1] - p[1] * q[0] for p, q in zip(outline, outline[1:] + outline[:1])) < 0:
                outline = outline[::-1]
            lug = clipped(outline, edge)
            if lug:
                shape = loft([[skin(side, y, z, lift) for y, z in lug] for lift in (.5, 1.2)])
                a.shop.twin_shape(a.parts[f'Panel {side}'], True, shape.verts, shape.faces, .16, 'rubber')
        shield, words = emblem()
        a.stamp('Body', (side * 17.3, 0, -8.6), out, UP, shield, .45, round=.15)
        a.art('Body', words, (side * 17.0, 0, -8.6), out, UP, None, depth=4)
        # Fine flutes down the edges of the handle.
        for i in range(-4, 5):
            rows = []
            for z, lift in ((-28.4, 0), (-29.4, .5), (-45, .5), (-62, .5), (-78, .5), (-89.4, .5), (-90.4, 0)):
                hx, hy, square = handle(z)
                rim = lambda x, d: (x * hx / 14, side * (hy * (1 - (abs(x) / 14) ** (2 / square)) ** (square / 2) + d), z)
                rows.append([rim(i * 1.62 + u, d) for u, d in ((-.55, -.8), (-.55, lift - .25), (-.3, lift), (.3, lift), (.55, lift - .25), (.55, -.8))])
            shape = loft(rows)
            a.shop.twin_shape(a.parts['Body'], True, shape.verts, shape.faces, .12)

    a.add('Collar', loft([section(z, x, y, .83, 28) for z, x, y in COLLAR]), 'polymer', .3)
    # Screw cap: eight rounded scallops, one of them notched.
    rings = []
    for z, x, y, depth in ((-100.7, 16.1, 17.6, 0), (-104.4, 16.1, 17.6, 0), (-105.3, 16.0, 17.5, .10), (-106.6, 15.9, 17.35, .15), (-110.9, 15.55, 16.95, .15),
                           (-112.15, 14.9, 16.2, .13), (-112.15, 12.2, 13.2, 0), (-110.6, 10.2, 11.2, 0)):
        rings.append(section(z, x, y, .87, 64, lambda t: depth * ease((cos(8 * t) - .05) / .8)))
    a.add('Cap', loft(rings), 'polymer', .25)
    for side in (-1, 1):
        a.stamp('Cap', (side * 15.7, 3.1, -109.6), (side, 0, 0), UP, [(-.35, -4), (.35, -4), (.35, 3), (-.35, 3)], .9)
    a.stamp('Cap', (0, 0, -110.6), DOWN, RIGHT, [(-.5, -7), (.5, -7), (.5, 7), (-.5, 7)], .7, dark=True)
    a.finish(SOCKET_mount=(0, 0, 0))
