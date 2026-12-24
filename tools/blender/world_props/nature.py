"""Palms, shrubs, planters, street litter and contact dust."""
from math import cos, hypot, pi, sin, tau
from random import Random

from mathutils import Quaternion, Vector, noise

from kit import Mesh, Prop, surface_high
import mats as m
import numpy as np

UP = Vector((0, 0, 1))


def palm_trunk():
    """Date palm trunk: ring scars below, cut frond boots under the crown."""
    p, rng = Prop('palm_trunk', cage=.05, density=.6), Random(12)
    h = 5.2
    radius = lambda z: .125 + .075 * max(0, 1 - z / .5) ** 2 + .015 * (1 - z / h)
    drift = lambda z: Vector((sin(z / h * 2.2) * .09, sin(z / h * 1.4 + .5) * .05 - .024, 0))

    def f(u, v):
        z, a = v * h, tau * u
        return drift(z) + Vector((cos(a) * radius(z), sin(a) * radius(z), z))

    def scars(q, u, v):
        z, a = v * h, tau * u
        ring = (z / .095 + sin(a * 2 + z * 3) * .22) % 1
        k = radius(z) + .016 * max(0, 1 - ring * 1.7) + noise.noise(Vector((cos(a) * 3, sin(a) * 3, z * 9))) * .008
        return drift(z) + Vector((cos(a) * k, sin(a) * k, z))
    p.surf(f, 9, 10, m.bark(), hi=20, close_u=True, caps=(True, True), detail=scars, crease=80)
    for i in range(26):
        z = 4.32 + i * .034
        a = i * 2.39996
        c = drift(z) + Vector((cos(a) * (radius(z) - .02), sin(a) * (radius(z) - .02), z))
        out = Vector((cos(a), sin(a), 0))
        side = Vector((-sin(a), cos(a), 0))
        reach, wide = rng.uniform(.1, .15), rng.uniform(.05, .062)
        tip = c + out * reach + UP * (.11 + .05 * i / 26)
        verts = [c - side * wide - UP * .05, c + side * wide - UP * .05, c + out * .05 - UP * .045,
                 tip - side * wide * .55, tip + side * wide * .55, tip + out * .02 - UP * .02]
        p.solid([tuple(v) for v in verts], [[0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5], [3, 4, 5], [2, 1, 0]],
                m.bark(), share='boot', crease=50)
    return p


def palm_frond():
    """One arching frond along +X with opaque leaflet blades."""
    p, rng = Prop('palm_frond', density=1), Random(5)
    length, rise, sag = 2.7, .28, .62

    def spine(t):
        return Vector((t * length, 0, length * (rise * t - sag * t * t)))

    def frame(t):
        run = Vector((1, 0, rise - 2 * sag * t)).normalized()
        return run, Vector((-run.z, 0, run.x))
    green = m.leaf()
    n = 34
    for i in range(n):
        u = i / (n - 1)
        t = .13 + u * .85
        run, up = frame(t)
        reach = (.24 + sin(pi * u ** .72) * .5) * rng.uniform(.9, 1.1)
        for s in (-1, 1):
            sweep, lift = .5 + u * .55 + rng.uniform(-.09, .09), .5 - u * .4 + rng.uniform(-.1, .1)
            d = (Vector((0, s * cos(sweep), 0)) + run * sin(sweep)) * cos(lift) + up * sin(lift)
            d.normalize()
            root = spine(t)
            tip = root + d * reach - UP * reach * rng.uniform(.12, .26)
            across = (run - d * run.dot(d)).normalized()
            across.rotate(Quaternion(d, s * .45))
            p.blade(root, tip, across * s, .062 + .02 * sin(pi * u), green, f'leaf{(i + (s > 0)) % 3}',
                    droop=.07)
    ts = (-.04, .12, .3, .5, .7, .86, 1)
    p.tube([tuple(spine(t)) for t in ts], [.03, .022, .017, .013, .009, .006, .003],
           m.leaf('8a8a4c', '9a8a50', '9a9a58'), sides=3, share='rib')
    return p


def grow(r, start, heading, length, segments, bend, rise):
    """A gently wandering centreline that keeps turning towards the light."""
    points, d = [start.copy()], heading.normalized()
    for _ in range(segments):
        d = (d + Vector((r.gauss(0, 1), r.gauss(0, 1), r.gauss(0, 1))) * bend + UP * rise).normalized()
        points.append(points[-1] + d * (length / segments))
    return points


def along(points, t):
    k = min(len(points) - 2, int(t * (len(points) - 1)))
    f = t * (len(points) - 1) - k
    return points[k].lerp(points[k + 1], f), (points[k + 1] - points[k]).normalized()


def shrub():
    """Rooted desert shrub: a vase of slender stems with spiral sage leaves."""
    r = Random(1082)
    p = Prop('shrub', cage=.006, density=1.3)
    bark = m.wood('8d8072', age=.8)
    sage = m.leaf('7f8a66', '9a9468', 'b7b998')
    p.tube([(0, 0, -.25), (0, 0, .015)], [.008, .013], bark, sides=4)

    def foliate(points, first, count, size):
        spin = r.uniform(0, tau)
        for k in range(count + 2):
            tip = k >= count
            q, run = along(points, 1 if tip else first + (1 - first) * (k / count) ** .8)
            u = run.cross(UP if abs(run.z) < .95 else Vector((1, 0, 0))).normalized()
            out = u * cos(spin) + run.cross(u) * sin(spin)
            spin += 2.4
            lean = .35 if tip else .95 - .4 * k / count + r.uniform(-.14, .14)
            d = (run * cos(lean) + out * sin(lean) + UP * .15).normalized()
            reach = size * (.6 if tip else 1.05 - .3 * k / count) * r.uniform(.85, 1.15)
            side = d.cross(UP).normalized()
            side.rotate(Quaternion(d, r.uniform(-.35, .35)))
            p.blade(q - d * reach * .06, q + d * reach - UP * reach * r.uniform(.05, .25), side,
                    reach * .42, sage, f'leaf{k % 2}', widest=.42, droop=.05, lift=.16)
    for i in range(6):
        a = i * tau / 5 + r.uniform(-.3, .3)
        tilt = r.uniform(.45, .72) if i else .12
        main = grow(r, Vector((cos(a), sin(a), 0)) * .004 - UP * .01,
                    Vector((cos(a) * sin(tilt), sin(a) * sin(tilt), cos(tilt))),
                    r.uniform(.38, .48) if i else .4, 4, .1, .06)
        base = r.uniform(.006, .0075)
        p.tube([tuple(q) for q in main], [base * k for k in (1, .85, .65, .45, .2)], bark, sides=3,
               share='stem')
        foliate(main, .35, 7, .1)
        for t in (.3, .5, .7)[:3 if i else 2]:
            q, run = along(main, t + r.uniform(-.05, .05))
            out = Vector((r.gauss(0, 1), r.gauss(0, 1), r.uniform(0, .6))) + Vector((q.x, q.y, 0)) * 3
            twig = grow(r, q, run + out.normalized() * r.uniform(.7, 1) + UP * .4,
                        r.uniform(.15, .21) * (1.15 - t * .5), 2, .14, .08)
            p.tube([tuple(v) for v in twig], [base * .6, base * .4, base * .15], bark, sides=3, share='twig')
            foliate(twig, .15, 4, .09)
    return p


def weeds():
    p, r = Prop('weeds', density=1.4), Random(40)
    dry = m.leaf('8c8a4a', 'b59f62', 'b5ab72')
    for i in range(15):
        a = i * 2.4 + r.uniform(-.3, .3)
        out = Vector((cos(a), sin(a), 0))
        root = out * r.uniform(0, .025) - UP * .012
        reach = r.uniform(.11, .21)
        lean = r.uniform(.15, .95)
        tip = root + (out * sin(lean) + UP * cos(lean)) * reach
        p.blade(root, tip, Vector((-sin(a), cos(a), 0)), r.uniform(.011, .018), dry, f'leaf{i % 2}',
                widest=.4, droop=.08 * lean)
    return p


def planter():
    """Cast concrete street planter filled with dry soil."""
    p = Prop('planter', cage=.016)
    cast = m.concrete('b0a48f', chips=.6)
    lo = [(.27, 0), (.33, .37), (.352, .38), (.352, .445), (.3, .445), (.295, .405), (0, .42)]
    hi = [(0, .004), (.262, .004), (.272, .012), (.3, .2), (.307, .205), (.307, .225), (.303, .23),
          (.328, .368), (.35, .38), (.354, .39), (.354, .437), (.346, .445), (.306, .445), (.3, .437),
          (.297, .4), (0, .4)]
    p.lathe(lo, mat=cast, sides=14, hi=72, hi_profile=hi, repeat=2, crease=40)
    earth = [(.299, .395), (.29, .407), (.2, .416), (.1, .425), (0, .42)]

    def shape(i, j):
        a = tau * j / 60
        rr, z = earth[i]
        q = Vector((rr * cos(a), rr * sin(a), z))
        q.z += noise.noise(q * 14) * .014 * (rr < .28)
        return q
    p.add(None, (*surface_high(shape, earth, 60, False), True), m.soil())
    return p


def litter():
    """Crumpled newspaper sheet, seen from above."""
    p = Prop('litter', cage=.02, density=1.2)
    crumple = lambda x, y: noise.noise(Vector((x * 13, y * 13, 3))) * .02

    def f(u, v):
        x, y = (u - .5) * .19, (v - .5) * .2
        return Vector((x, y, .006 + crumple(x, y)))
    p.surf(f, 2, 2, m.paper(), hi=10,
           detail=lambda q, u, v: q + UP * noise.fractal(q * 24, .8, 2, 3) * .006)
    ink = m.ink('4a463f', .6)

    with p.at(rot=(-pi / 2, 0, 0)):
        p.text('AL-YAWM', .024, (0, -.05, .074), ink, face='sans')
        p.line([(-.078, -.05, .012), (-.006, -.05, .012)], .056, m.ink('6d675c', .6))
        for k in range(8):
            p.line([(.008, -.05, .04 - k * .009), (.082, -.05, .04 - k * .009)], .0035, ink)
        for k in range(6):
            p.line([(-.08, -.05, -.036 - k * .009), (.082, -.05, -.036 - k * .009)], .0035, ink)
    return p


def can():
    """Crushed drinks can lying on its side."""
    p = Prop('can', cage=.006, density=2)
    prof = [(.026, -.058), (.033, -.05), (.033, .05), (.026, .058)]
    hi = [(0, -.05), (.02, -.052), (.023, -.058), (.026, -.058), (.032, -.05), (.033, -.046), (.033, .044),
          (.031, .05), (.026, .056), (.0265, .058), (.024, .058), (.022, .053), (0, .053)]

    def crush(q, a):
        k = 1 - .42 * max(0, 1 - ((q.z - .008) / .03) ** 2) * max(0, cos(a - 1.1))
        return Vector((q.x * k, q.y * k, q.z + .012 * cos(a) * (q.z > 0)))
    with p.at((0, 0, .031), (0, pi / 2 - .1, .2)):
        p.lathe([prof[0], prof[1], (.033, -.01), (.033, .02), prof[2], prof[3]], mat=m.metal(
            'a62f27', .35, .12, .2, gloss=.3), sides=9, hi=48, hi_profile=hi[:6] + [
                (.033, -.046 + k * .009) for k in range(1, 10)] + hi[6:], wobble=crush, crease=60)
        p.text('KOLA', .03, (0, -.03, 0), m.ink('e8e0cc'), (0, pi / 2, 0), 'oblique')
        p.text('KOLA', .03, (0, .03, 0), m.ink('e8e0cc'), (0, pi / 2, pi), 'oblique')
        p.stud((0, 0, .052), .02, .002, m.steel('b5b3ac', .35, .1), dome=False)
    return p


def bottle():
    p = Prop('bottle', raw=True)
    p.lathe([(.034, 0), (.037, .01), (.037, .14), (.014, .185), (.013, .228), (.016, .231), (.016, .24)],
            sides=9, crease=50)
    return p


def glass_shards():
    """Fan of broken pane pieces."""
    p, r = Prop('glass_shards', raw=True), Random(77)
    for _ in range(13):
        s = r.uniform(.025, .07)
        a0 = r.uniform(0, tau)
        outline = [(s * r.uniform(.6, 1.2) * cos(a0 + k * 2.1), s * r.uniform(.6, 1.2) * sin(a0 + k * 2.1))
                   for k in range(3)]
        x, y = r.gauss(0, .2), r.gauss(0, .15)
        x, y = max(-.46, min(.46, x)), max(-.36, min(.36, y))
        with p.at((x, y, .003), (-pi / 2 + r.uniform(-.05, .05), 0, 0)):
            p.prism(outline, .004)
    return p


def dust_skirt():
    """Unit-radius contact fillet: steep at the object, feathered at a ragged rim."""
    def f(u, v):
        d, a = 1 - v, tau * u
        ragged = .86 + .3 * (noise.noise(Vector((cos(a) * 2.2, sin(a) * 2.2, 3.1))) * .5 + .5)
        t = max(0, 1 - d * ragged)
        return Vector((cos(a) * d * ragged, sin(a) * d * ragged, t * t * .021))

    def masks(q, n):
        t = max(0, 1 - hypot(q[0], q[1]))
        return .05, .35 + .6 * t, .3 + .55 * t
    p = Prop('dust_skirt', raw=True, masks=masks)
    p.surf(f, 18, 3, close_u=True, crease=180)
    return p


def pock():
    """Impact crater proud of the wall it scars; faces -Y."""
    r, rng, n, base = .032, Random(9), 7, []
    for k, (rf, zf) in enumerate(((.8, .075), (1, .004))):
        for s in range(n):
            a = tau * s / n
            j = 1 + rng.uniform(-.21, .21)
            base.append((cos(a) * rf * r * j, -zf * r * (rng.uniform(.62, 1.38) if k == 0 else 1),
                         sin(a) * rf * r * j))

    def masks(q, _):
        t = min(1, hypot(q[0], q[2]) / (r * .8))
        return .9 - .35 * t, .62 - .3 * t, .9 - .55 * t
    p = Prop('pock', raw=True, masks=masks)
    verts = np.array([(0, -.01 * r, 0), *base])
    faces = [[0, 1 + s, 1 + (s + 1) % n] for s in range(n)]
    faces += [[1 + s, 1 + n + s, 1 + n + (s + 1) % n, 1 + (s + 1) % n] for s in range(n)]
    p.add(Mesh(verts, faces, [[(verts[i][0], verts[i][2]) for i in f] for f in faces], [0] * len(faces), 180),
          None, None)
    return p


ALL = [palm_trunk, palm_frond, shrub, weeds, planter, litter, can, bottle, glass_shards, dust_skirt, pock]
