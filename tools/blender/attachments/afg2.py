"""Magpul AFG-2 angled foregrip."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import LEFT, RIGHT, UP, Attachment, block, loft, plate, revolve
from prop_kit.shapes import carve, circle, fillet, inset, rect
from weapon_kit.finishes import NYLON, PHOSPHATE, STEEL, coated, moulded

HALF = 15.6
# Side outlines, (y, z), registered to the side photograph and to the hand poses fitted on them.
OUTLINE = [(-60.2, -3.4), (54.0, -3.4), (58.3, -4.6), (58.3, -9), (57.6, -13.1), (55.8, -19.3), (53.2, -22.9), (48.7, -23.3), (46.1, -21.1),
           (44.3, -17.6), (43.4, -12.7), (41.6, -12.0), (21.3, -12.0), (16.8, -12.5), (8.0, -16.5), (2.7, -20.4), (-6.2, -25.8), (-18.6, -33.2),
           (-34.6, -43.0), (-36.3, -45.2), (-36.8, -50.3), (-38.1, -53.9), (-41.6, -55.4), (-45.2, -54.4), (-48.7, -48.6), (-51.4, -40.6),
           (-58.5, -16.7), (-61.0, -12)]
OUTLINE = fillet(OUTLINE, [2.5 if z < -51 or y > 46 and z < -20 else 0 for y, z in OUTLINE], 2)[::-1]
THROAT = [(-45.6, -11.9), (-22.1, -11.9), (-20.1, -13.1), (-20.6, -15.4), (-37.1, -28.4), (-40.0, -29.9), (-42.7, -28.1), (-46.2, -14.6)]
SHOULDER = [(-47.8, -8.4), (-12.1, -8.4), (-7.2, -10.3), (-8.3, -20.7), (-40.1, -40.2), (-43.9, -39.7), (-46.7, -33.4), (-48.3, -16.2)]
RAMP = [(-37.0, -43.4), (-35.0, -44.1), (-31.9, -42.6), (-15.9, -33.2), (-9.4, -29.3)]
LANDING = [(12.4, -14.5), (14.2, -14.3), (21.3, -12.9), (39.0, -13.0), (41.6, -12.6)]
NUB = [(-9.3, -29.0), (-7.4, -28.0), (-4.9, -27.3), (-2.4, -27.0), (-.8, -27.1), (.7, -27.8), (1.9, -28.7), (2.7, -29.1), (3.4, -28.9), (3.8, -28.0),
       (3.9, -25.5), (4.3, -23.3), (5.1, -21.5), (6.4, -19.7), (8.4, -18.0), (10.6, -16.7), (11.8, -15.7)]
SCREWS = [(-51.8, -14.3, 3.1), (-42.9, -43.7, 3.0), (52.8, -14.3, 2.8)]
BOLT = .5, -10


def ribbed(path, count, start, end, depth=.5):
    """The path with `count` transverse ribs cut between two stations along it."""
    def height(y):
        a, b = next((a, b) for a, b in zip(path, path[1:]) if a[0] <= y <= b[0])
        return a[1] + (b[1] - a[1]) * (y - a[0]) / (b[0] - a[0])
    pitch = (end - start) / count
    points = [p for p in path if not start < p[0] < end]
    for i in range(count):
        points += [(start + pitch * (i + k), height(start + pitch * (i + k)) + up) for k, up in ((.06, depth), (.3, 0), (.72, 0), (.94, depth))]
    return sorted(points)


def pad(path, half):
    """A grip pad across the underside, its edges rolled up into the shell."""
    back = [(path[-1][0], path[-1][1] + 5), (path[0][0], path[0][1] + 5)]
    return loft([[(x, y, z + (up if i < len(path) else 0)) for i, (y, z) in enumerate([*path, *back])]
                 for x, up in ((-half, 1.7), (-half + 1.1, .6), (-half + 3.6, .1), (half - 3.6, .1), (half - 1.1, .6), (half, 1.7))])


if __name__ == '__main__':
    a = Attachment('afg2', 1024, {
        'polymer': lambda inks: moulded(NYLON, .58, grain=.85, wear=.4, inks=inks),
        'pad': lambda inks: moulded((.0110, .0112, .0118), .64, grain=.4, wear=.35, dust=.3, inks=inks),
        'steel': lambda inks: coated(PHOSPHATE, .40, STEEL, wear=.35, grain=.2, dust=.1, inks=inks),
    }, {'Deck': .6, 'Bolt': 1.4, 'Pad': 1.2})

    # One shell, rounded over its cheeks and opened by the drafted triangular web.
    skins = [(-HALF, 2.7), (-HALF + .75, 1.1), (-HALF + 2.6, .02)]
    skins += [(-x, c) for x, c in skins[::-1]]
    shell = loft([[(x, y, z) for y, z in inset(OUTLINE, c)] for x, c in skins])
    draft = [(6.2, 0), (7.4, .085), (14.2, .82), (15.0, .95), (17, 1)]
    rounds = [2, 1.4, 1.4, 1.2, 2.2, 1.6, 2.4, 3], [4, 4, 5, 6, 5, 5, 5, 6]
    throat, shoulder = (fillet(o, r, 3) for o, r in zip((THROAT, SHOULDER), rounds))
    web = loft([[(x, u + (p - u) * t, v + (q - v) * t) for (u, v), (p, q) in zip(throat, shoulder)]
                for x, t in [(-x, t) for x, t in draft[::-1]] + draft])
    a.add('Shell', carve(shell, web), 'polymer', .5)
    for name, path, half in (('ramp', ribbed(RAMP, 13, -35.2, -11), 13.7), ('landing', ribbed(LANDING, 13, 14.4, 40.2), 13.9),
                             ('nub', ribbed(NUB, 3, 6.9, 11.4), 9.4)):
        a.add(f'Pad {name}', pad(path, half), 'pad')

    # Rail bed between two lips, which are relieved where the clamp passes.
    a.add('Deck', block((-13.4, -60.2, -4.6), (13.4, 57.4, .02)), 'polymer')
    for i, (low, high) in enumerate(((-60.2, -35.4), (-27.5, 24.8), (33.7, 51.4))):
        for side in (-1, 1):
            a.add(f'Lip {i} {side}', block((min(side * 10.9, side * 13.5), low, -.8), (max(side * 10.9, side * 13.5), high, .98)), 'polymer', .35)
    for side in (-1, 1):
        a.add(f'Brow {side}', plate(fillet([(-60.4, -3.3), (-60.4, -8.2), (57.6, -8.2), (57.6, -3.3)], .8, 2), *sorted((side * 9, side * 15.2)), 'x'), 'polymer', .8)

    # Fasteners and the clamp bolt.
    for side in (-1, 1):
        out = (side, 0, 0)
        for y, z, r in SCREWS:
            a.stamp('Shell', (side * HALF, y, z), out, UP, circle(r, 28), 1.2, dark=True, round=.35)
            a.screw('Shell', (side * HALF, y, z), out, r * .8, 'hex', finish='steel', sunk=.6)
        y, z = BOLT
        a.add(f'Bolt {side}', revolve([(12, 4.75), (15.95, 4.75), (16.35, 4.4)], 24 if side > 0 else 6, 'x' if side > 0 else LEFT, (0, y, z), start=.3), 'steel')
    a.stamp('Bolt 1', (16.35, *BOLT), RIGHT, (0, .87, .5), rect(1.3, 10), 1.0, dark=True)
    a.screw('Bolt -1', (-16.35, *BOLT), LEFT, 2.4, 'pin', sunk=.1)
    a.text('Shell', 'MAGPUL', (HALF, 27.5, -5.9), RIGHT, UP, 1.9, None, 2.0, face='square')
    a.finish(SOCKET_mount=(0, 0, 0))
