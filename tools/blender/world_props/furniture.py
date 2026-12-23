"""Household and market furniture."""
from math import cos, pi, sin, tau
from random import Random

from mathutils import Vector

from containers import nails, planks
from kit import Prop
import mats as m


def table_of(name, w, d, h, tone, paint=None):
    p, rng = Prop(name), Random(name)
    mat = m.wood(tone, paint=paint, age=.45)
    top = .036
    p.hull((w, d, top), (0, 0, h - top / 2))
    planks(p, '+z', (w, d), 'h', h, 5, mat, top, .003, rng)
    lx, ly = w / 2 - .075, d / 2 - .075
    for s in (-1, 1):
        for e in (-1, 1):
            p.box((.066, .066, h - top), (s * lx, e * ly, (h - top) / 2), mat, share='leg', taper=1)
        p.box((2 * lx, .022, .085), (0, s * (ly + .012), h - top - .043), mat, share='apron')
        p.box((.022, 2 * ly, .085), (s * (lx + .012), 0, h - top - .043), mat, share='apron2')
        p.box((.03, 2 * ly, .04), (s * lx, 0, .16), mat, share='rung')
    p.box((2 * lx, .04, .03), (0, 0, .16), mat, share='rail')
    nails(p, [(s * lx + x, y, h) for s in (-1, 1) for x in (0,) for y in
              [(i - 2) * d / 5 for i in range(5)]], (0, 0, 1), .004)
    return p


def table():
    return table_of('table', 1.5, .8, .7825, '6d4f34')


def table_small():
    return table_of('table_small', .9, .7, .7225, '8a6a45', '6f8a83')


def stall():
    """Market stall: plank counter with a boarded front, goods shelf and canopy frame."""
    p, rng = Prop('stall', density=.7), Random(8)
    w, d, h = 2.3, 1.05, .865
    raw, painted = m.wood('7f6243', age=.65), m.wood('7f6243', paint='4f7a74', cover=.56, age=.6)
    p.hull((w, d, .05), (0, 0, h - .025))
    planks(p, '+z', (w, d), 'h', h, 7, raw, .05, .005, rng)
    p.hull((w - .16, .024, .5), (0, -d / 2 + .085, h - .3))
    planks(p, '-y', (.5, w - .16), 'v', d / 2 - .073, 15, painted, .024, .006, rng, (0, 0, h - .3))
    for s in (-1, 1):
        for e in (-1, 1):
            x, y = s * (w / 2 - .045), e * (d / 2 - .045)
            p.box((.06, .06, 1.98), (x, y, .99), raw, share='post')
        p.box((.05, d - .14, .09), (s * (w / 2 - .045), 0, h - .095), raw, share='side')
        p.box((.05, d - .06, .05), (s * (w / 2 - .045), 0, 1.985), raw, share='top')
        p.box((w, .06, .06), (0, s * (d / 2 - .045), 1.98), raw, share='rail')
        # Knee braces keep the frame square.
        for e in (-1, 1):
            p.box((.38, .035, .04), (s * (w / 2 - .19), e * (d / 2 - .045), 1.83), raw,
                  (0, s * .78, 0), share='knee')
    p.hull((w - .24, d - .24, .024), (0, 0, .243))
    planks(p, '+z', (w - .24, d - .24), 'h', .255, 6, raw, .024, .008, rng)
    p.box((w - .1, .04, .06), (0, d / 2 - .06, .2), raw, share='foot')
    p.box((w - .1, .04, .06), (0, -d / 2 + .06, .2), raw, share='foot')
    return p


def shelf():
    p, _rng = Prop('shelf', density=.8), Random(6)
    w, h, d = 1.1, 1.9, .35
    mat = m.wood('6a4f36', paint='8d8b78', cover=.52, age=.5)
    for s in (-1, 1):
        p.box((.036, d, h), (s * (w / 2 - .018), 0, h / 2), mat, share='side')
    for i in range(4):
        z = .22 + i / 3 * (h - .4)
        p.box((w - .07, d - .012, .03), (0, 0, z), mat, share=f'board{i % 2}')
        for s in (-1, 1):
            p.carve((.002, .2, .02), (s * w / 2, 0, z), m.void('2a2118'))
    p.box((w - .072, .014, .16), (0, d / 2 - .008, h - .09), mat, share='back')
    p.box((w - .072, .014, .1), (0, d / 2 - .008, .06), mat)
    # A single diagonal strap stops it racking.
    p.box((1.6, .012, .034), (0, d / 2 - .004, h / 2), mat, (0, .98, 0))
    return p


def mattress():
    p = Prop('mattress', cage=.055, density=.9)
    w, d, h = 1.85, .85, .16

    def f(u, v):
        # Rows bunch towards the ends, where the corners round off.
        k = 2 * v - 1
        t, a = (1 - (1 - abs(k)) ** 4) * (1 if k > 0 else -1), tau * u
        c, s = (abs(k) ** .28 * (1 if k > 0 else -1) for k in (cos(a), sin(a)))
        end = (1 - max(0, (abs(t) - .93) / .07) ** 2 * .22)
        x, y = t * w / 2, c * d / 2 * end
        sag = .03 * cos(t * pi / 2) * cos(c * pi / 2)
        return Vector((x, y, h / 2 + s * h / 2 * end * (1 if s < 0 else 1 - sag / h * 2)))

    def quilt(q, u, v):
        gx, gy = (q.x + .925) / .231, (q.y + .425) / .2125
        dx, dy = (gx % 1) - .5, (gy % 1) - .5
        tuft = max(0, 1 - (dx * dx + dy * dy) ** .5 / .5)
        top = abs(q.z - h / 2) > h * .3
        if top:
            q = Vector((q.x, q.y, q.z + (-.022 * tuft ** 2 + .004) * (1 if q.z > h / 2 else -1)))
        return q
    p.surf(f, 12, 4, m.ticking(), hi=14, close_u=True, caps=(True, True),
           detail=quilt, crease=80, split=2)
    piping = m.cloth('7e6a4d')
    for z in (.022, h - .022):
        loop = [(sx * (w / 2 - .004), sy * (d / 2 - .012), z) for sx, sy in
                ((-1, -1), (1, -1), (1, 1), (-1, 1), (-1, -1))]
        p.bead(loop, .007, piping)
    return p


def chair():
    """Bent-back kitchen chair with a woven seat."""
    p = Prop('chair')
    mat = m.wood('7c5733', age=.3)
    sh = .46
    for s in (-1, 1):
        p.box((.036, .036, sh), (s * .18, -.17, sh / 2), mat, share='leg')
        p.tube([(s * .18, .165, 0), (s * .18, .165, sh), (s * .175, .185, .74), (s * .17, .215, .97)], .019,
               mat, sides=6, share='stile')
        p.box((.022, .33, .026), (s * .18, 0, .2), mat, share='rung')
        p.box((.024, .33, .045), (s * .18, 0, sh - .03), mat, share='rail')
    p.box((.35, .022, .026), (0, -.17, .27), mat, share='front')
    p.box((.35, .024, .045), (0, -.17, sh - .03), mat, share='front2')
    p.box((.35, .024, .045), (0, .165, sh - .03), mat, share='front2')
    p.box((.4, .38, .03), (0, -.005, sh + .005), m.weave('b0914f', .02, .25, .2), share='seat')
    for z, y in ((.62, .174), (.76, .188)):
        p.box((.335, .014, .05), (0, y, z), mat, (-.1, 0, 0), share='slat')
    p.box((.36, .02, .1), (0, .208, .92), mat, (-.13, 0, 0))
    return p


def stool():
    """Moulded plastic stool, splayed legs."""
    p = Prop('stool', cage=.01)
    mat = m.plastic('9a3a2c', .5, .4, .6)
    p.box((.3, .3, .036), (0, 0, .422), mat, chamfer=.014)
    p.carve((.05, .05, .003), (0, 0, .44), m.void('3b1712'))
    for k in range(4):
        with p.at(rot=(0, 0, k * pi / 2)):
            p.carve((.2, .008, .002), (0, .1, .4405), mat)
            verts = []
            for z, x, half in ((0, .15, .02), (.41, .118, .03)):
                verts += [(x - half, -x + half * .0 - .012, z), (x + .014, -x - .014, z),
                          (x + .012, -x + half, z), (x - .004, -x + .004, z)]
            p.solid(verts, [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6],
                            [3, 0, 4, 7]], mat, share='leg')
            p.box((.24, .006, .05), (0, -.128, .385), mat, share='skirt')
            p.box((.255, .01, .018), (0, -.137, .16), mat, share='rung')
    return p


def cabinet():
    p, rng = Prop('cabinet', density=.85), Random(4)
    w, h, d = .9, 1.15, .44
    paint = m.wood('6d5236', paint='6b8b86', cover=.6, age=.4)
    raw = m.wood('5e4630', age=.4)
    p.box((w, d, h - .06), (0, 0, h / 2 + .03), paint)
    p.box((w - .06, d - .05, .06), (0, .012, .03), raw)
    p.box((w + .04, d + .04, .036), (0, -.002, h + .02), raw)
    for s in (-1, 1):
        x = s * w / 4
        p.box((w / 2 - .02, .02, h - .1), (x, -d / 2 - .009, h / 2 + .028), paint, share='door')
        for z, tall in ((.36, .42), (.86, .4)):
            p.carve((w / 2 - .14, .004, tall), (x, -d / 2 - .0195, z), raw)
            p.carve((w / 2 - .17, .008, tall - .03), (x, -d / 2 - .0205, z), paint)
        p.cyl(.013, .03, (s * .05, -d / 2 - .034, h * .55), m.steel('a88f52', .4, .5), (pi / 2, 0, 0),
              sides=6, share='knob')
        for z in (.2, 1.0):
            p.carve((.012, .006, .07), (s * (w / 2 - .008), -d / 2 - .02, z), m.steel('77684a', .5, .7))
        planks(p, ('-x', '+x')[s > 0], (h - .1, d), 'v', w / 2 + .0006, 3, paint, .01, .004, rng,
               (0, 0, h / 2 + .02))
    return p


def tray():
    p = Prop('tray', cage=.008)
    mat = m.wood('a78658', age=.45)
    p.hull((.6, .42, .02), (0, 0, .01))
    planks(p, '+z', (.6, .42), 'h', .02, 4, mat, .018, .012, Random(2))
    p.carve((.6, .42, .008), (0, 0, .004), mat)
    for s in (-1, 1):
        p.box((.6, .018, .08), (0, s * .201, .06), mat, share='side')
        p.box((.018, .386, .08), (s * .291, 0, .06), mat, share='end')
    return p


def produce():
    """Heap of oranges and aubergines for a market tray."""
    p, rng = Prop('produce', cage=.008), Random(19)
    kinds = [m.fruit(), m.fruit('d08a2c', 'b3541c'), m.fruit('8f9b3a', '5f6d24')]
    spots = [(x * .078 + (y % 2) * .034 - .16, y * .071 - .108, 0) for y in range(4) for x in range(5)]
    spots += [(x * .08 - .12, y * .074 - .072, .052) for y in range(3) for x in range(4)]
    # The first of each kind is the one that bakes, so keep those apart.
    spots = [spots[0], spots[17], spots[4], *spots[1:4], *spots[5:17], *spots[18:]]
    for i, (x, y, z) in enumerate(spots):
        if abs(x) > .2:
            continue
        r = rng.uniform(.034, .039)
        # Circumscribed, so the baked sphere stays inside the coarse shell.
        prof = [(.74, -.74), (1.1, -.1), (.86, .68), (0, 1.06)]
        ball = [(sin(a), -cos(a)) for a in [pi * k / 14 for k in range(15)]]
        ball[0] = (0, -1)
        ball[-1] = (0, 1)
        p.lathe([(a * r, b * r) for a, b in prof], (x + rng.uniform(-.004, .004), y, z + r + .001),
                kinds[i % 7 % 3], (rng.uniform(-.4, .4), rng.uniform(-.4, .4), i), sides=6, hi=24,
                hi_profile=[(a * r, b * r) for a, b in ball], crease=90, share=f'fruit{i % 7 % 3}')
        if i > 2:
            p.high.pop()  # touching neighbours would bake dark contact spots
    return p


ALL = [table, table_small, stall, shelf, mattress, chair, stool, cabinet, tray, produce]
