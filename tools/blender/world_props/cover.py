"""Barriers, blocks, tyres, pallets and masonry debris."""
from math import cos, hypot, pi, sin, tau
from random import Random

from mathutils import Vector

from containers import nails
from kit import Prop, boulder, convex
import mats as m

CONCRETE = m.concrete('a59b8a')
REBAR = m.rust(.15, .8)


def jersey():
    """Precast New Jersey barrier with faded hazard paint."""
    p = Prop('jersey', density=.7, cage=.02)
    outline = [(-.3, 0), (.3, 0), (.315, .02), (.315, .09), (.185, .34), (.125, .965), (.108, .985),
               (-.108, .985), (-.125, .965), (-.185, .34), (-.315, .09), (-.315, .02)]
    p.prism(outline, 1.93, CONCRETE, chamfer=.022, crease=35)
    red = m.concrete('a59b8a', paint='a8402c', cover=.53)
    pale = m.concrete('a59b8a', paint='ddd3bd', cover=.55)
    for s in (-1, 1):
        for i in range(7):
            y = (i - 3) * .272
            p.carve((.0016, .264, .3), (s * (.1475 + .0005), y, .74), red if i % 2 else pale,
                    (0, -s * .0957, 0))
        # Lifting slots at the foot and joint loops.
        for y in (-.55, .55):
            p.carve((.05, .24, .062), (s * .3, y, .031), m.void('171410'))
    for y in (-.6, .6):
        p.tube([(0, y - .06, .97), (0, y - .05, 1.03), (0, y + .05, 1.03), (0, y + .06, .97)], .009,
               REBAR, sides=4, share='loop')
    return p


def industrial_barrier():
    """Precast plant barrier; open fork pockets at x = +-0.65 and a flat 0.78 m vault top."""
    p = Prop('industrial_barrier', cage=.015, density=.55)
    ys = [(.267, 0), (.275, .012), (.275, .082), (.224, .235), (.205, .78)]
    cuts = [-1.2, -.76, -.54, .54, .76, 1.2]
    verts, index = [], {}

    def at(x, y, z):
        key = (round(x, 5), round(y, 5), round(z, 5))
        if key not in index:
            index[key] = len(verts)
            verts.append(key)
        return index[key]
    faces = []
    roof = .075
    for i in range(5):
        x0, x1 = cuts[i], cuts[i + 1]
        rows = ys if i % 2 == 0 else [(.275, roof), (.275, .082), *ys[3:]]
        for (a, za), (b, zb) in zip(rows, rows[1:]):
            for s in (-1, 1):
                quad = [at(x0, s * a, za), at(x1, s * a, za), at(x1, s * b, zb), at(x0, s * b, zb)]
                faces.append(quad if s < 0 else quad[::-1])
        z0 = rows[0][1]
        base = [at(x0, rows[0][0], z0), at(x1, rows[0][0], z0), at(x1, -rows[0][0], z0),
                at(x0, -rows[0][0], z0)]
        faces.append(base)
        faces.append([at(x0, -.205, .78), at(x1, -.205, .78), at(x1, .205, .78), at(x0, .205, .78)])
    ring = [(-y, z) for y, z in ys] + [(y, z) for y, z in reversed(ys)]
    faces.append([at(-1.2, y, z) for y, z in ring])
    faces.append([at(1.2, y, z) for y, z in reversed(ring)])
    for x, inward in ((-.76, 1), (-.54, -1), (.54, 1), (.76, -1)):
        side = [at(x, -.267, 0), at(x, -.275, .012), at(x, -.275, roof), at(x, .275, roof),
                at(x, .275, .012), at(x, .267, 0)]
        faces.append(side[::-1] if inward > 0 else side)
    # Split the skirt at the pocket roof where a neighbour needs the vertex.
    solid = []
    for f in faces:
        out = []
        for a, b in zip(f, f[1:] + f[:1]):
            out.append(a)
            va, vb = verts[a], verts[b]
            mid = [k for k, v in enumerate(verts) if k not in (a, b) and on_edge(v, va, vb)]
            out += sorted(mid, key=lambda k: (Vector(verts[k]) - Vector(va)).length)
        solid.append(out)
    p.solid(verts, solid, m.concrete('aaa294', chips=.4), crease=25)
    for s in (-1, 1):
        for x in (-.9, .9):
            p.carve((.34, .002, .1), (x, s * .2115, .62), m.concrete('aaa294', paint='c79a2f',
                                                                    cover=.55), (s * -.035, 0, 0))
    p.text('PB-24', .1, (0, -.3, .5), m.ink('4a443b'))
    p.text('2150 KG', .056, (0, -.3, .38), m.ink('4a443b'))
    return p


def on_edge(v, a, b):
    a, b, v = Vector(a), Vector(b), Vector(v)
    span = b - a
    t = (v - a).dot(span) / span.length_squared
    return 0 < t < 1 and (a + span * t - v).length < 1e-6


def broken_block(name, w, d, h, tone, seed, density):
    """Cast block with sheared corners and exposed reinforcement."""
    p, rng = Prop(name, density=density, cage=.05), Random(seed)
    pts = []
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (0, 1):
                c = rng.uniform(.03, .09) if sz else .02
                if (sx, sy, sz) == (1, -1, 1):
                    c = .34
                corner = Vector((sx * w / 2, sy * d / 2, sz * h))
                for k in range(3):
                    q = corner.copy()
                    q[k] -= (sx, sy, 1 if sz else -1)[k] * c * h * rng.uniform(.8, 1.3)
                    pts.append(tuple(q))
    p.solid(*convex(pts), m.concrete(tone, chips=.75, stain=.6), detail=5, rough=.018, freq=5)
    for k, (x, y, z, lean) in enumerate(((.33, -.36, .82, .5), (.36, -.26, .74, .25),
                                         (.26, -.4, .73, .75))):
        a = Vector((x * w, y * d, z * h))
        tip = a + Vector((.09 + lean * .06, -.09 - .05 * k, .07 - .06 * k)) * (h ** .5)
        p.tube([tuple(a), tuple(a.lerp(tip, .6) + Vector((0, 0, .02))), tuple(tip)], .008, REBAR,
               sides=4, steps=3, share='bar')
    return p


def block_big():
    return broken_block('block_big', 1.25, .85, 1.0, 'a39988', 3, .6)


def block_small():
    return broken_block('block_small', .56, .41, .46, '8d8577', 9, 1)


def tyre_at(name, r):
    p = Prop(name, cage=.02)
    k = r / .331
    prof = [(.331, .05), (.331, .137), (.312, .176), (.262, .187), (.2, .17), (.19, .152), (.262, .125),
            (.262, .062), (.19, .035), (.2, .017), (.262, 0), (.312, .011)]
    fine = [(.326, .046)] + [(.3315, .05 + i * .087 / 30) for i in range(31)] + [
        (.326, .141), (.3215, .158), (.3165, .172), (.308, .18), (.295, .1845), (.286, .1855),
        (.283, .1885), (.279, .1885), (.276, .1862), (.262, .187), (.246, .1855), (.232, .182),
        (.222, .1785), (.218, .1795), (.211, .177), (.2, .17), (.193, .162), (.19, .152), (.21, .142),
        (.262, .125), (.268, .094)]
    fine += [(a, .187 - z) for a, z in fine[-2:31:-1]]
    pitch = 54

    def tread(q, a):
        rr = hypot(q.x, q.y)
        z = q.z - .0935
        if rr > .327:
            cut = 0
            for g in (-.024, .024):
                cut = max(cut, 1 - abs(z - g) / .0035)
            phase = (a * pitch / tau + abs(z) * 14 * (1 if z > 0 else -1)) % 1
            if phase < .2 and abs(z) > .006:
                cut = max(cut, .9)
            if abs(z) < .004:
                cut = max(cut, .5)
            rr2 = rr - .0085 * min(1, max(0, cut) * 1.8)
            return Vector((q.x * rr2 / rr, q.y * rr2 / rr, q.z))
        if .298 < rr < .324 and (a * pitch / tau) % 1 < .24:
            return Vector((q.x * .986, q.y * .986, q.z))
        return q
    scale = lambda pts: [(a * k, z * k) for a, z in pts]
    # The relief works in full-size units.
    p.lathe(scale(prof), mat=m.rubber(), sides=15, hi=432, hi_profile=scale(fine), closed=True,
            repeat=3, crease=70, share=('tyre',),
            relief=lambda q, a: tread(q / k, a) * k)
    for e, z in ((1, .1868), (-1, .0002)):
        for i in range(3):
            a = i * tau / 3 + .52
            with p.at(rot=(0, 0, a)):
                with p.at((0, -.243 * k, z * k), (-pi / 2 if e > 0 else pi / 2, 0, 0)):
                    p.text('ROADKING', .026 * k, (0, 0, 0), m.ink('55524d', .5), face='square')
    return p


def tyre():
    return tyre_at('tyre', .331)


def tyre_small():
    return tyre_at('tyre_small', .261)


def wheel_flat():
    """Deflated tyre still on its burnt rim; axle along X, tread resting at -0.287."""
    p = Prop('wheel_flat', cage=.02)
    prof = [(.35, -.06), (.35, .06), (.32, .1), (.24, .098), (.2, .075), (.2, -.075), (.24, -.098),
            (.32, -.1)]
    with p.at(rot=(0, pi / 2, 0)):
        # Local X maps to -Z here, so the flat side is +X.
        flat = lambda q, a: Vector((min(q.x, .287 + max(0, q.x - .287) * .02), q.y,
                                    q.z * (1 + max(0, q.x - .2) * 1.0)))
        p.lathe(prof, mat=m.rubber(.7, '24211e'), sides=16, hi=96, closed=True, repeat=2, wobble=flat,
                crease=60)
        p.lathe([(.205, -.078), (.205, .078), (.18, .05), (.07, .04), (.055, .062), (0, .062)],
                mat=m.rust(.3, .8), sides=12, hi=64,
                hi_profile=[(.205, -.078), (.207, .078), (.2, .08), (.194, .07), (.186, .04), (.17, .03),
                            (.15, .046), (.11, .05), (.075, .036), (.06, .036), (.055, .06), (.05, .064),
                            (0, .064)])
        for i in range(8):
            a = tau * i / 8
            p.carve((.034, .034, .02), (.135 * cos(a), .135 * sin(a), .042), m.void(), (0, 0, a))
        for i in range(5):
            a = tau * i / 5
            p.stud((.052 * cos(a) * 1.3, .052 * sin(a) * 1.3, .037), .009, .012,
                   m.steel('6b6258', .6, .8), sides=6, dome=False)
    return p


def pallet():
    """Euro-style pallet: seven deck boards on three stringers."""
    p, rng = Prop('pallet'), Random(21)
    tones = [m.wood('8f744f', age=.8), m.wood('a18257', age=.6)]
    w, d = 1.16, .98
    for i in range(7):
        y = (i / 6 - .5) * (d - .1)
        wide = .1 if i % 3 else .115
        p.box((w, wide, .02), (0, y, .0865), tones[i % 2], (0, 0, rng.uniform(-.006, .006)),
              share=f'deck{i % 3}')
    for i in range(3):
        x = (i - 1) * (w / 2 - .055)
        p.box((.09, d, .078), (x, 0, .038), tones[1], share='stringer')
        nails(p, [(x + dx, (j / 6 - .5) * (d - .1), .0965) for j in range(7) for dx in (-.018, .018)],
              (0, 0, 1), .005)
    for i in range(3):
        p.box((w, .1, .018), (0, (i - 1) * (d / 2 - .052), -.008), tones[0], share='sole')
    return p


def cinder():
    """Hollow concrete block; two open cores."""
    p = Prop('cinder', cage=.006)
    mat = m.concrete('9c968b', chips=.6, bevel=.006)
    w, d, h, t = .44, .21, .21, .034
    for s in (-1, 1):
        p.box((w, t, h), (0, s * (d / 2 - t / 2), h / 2), mat, share='wall')
    for x in (-w / 2 + t / 2, 0, w / 2 - t / 2):
        p.box((t, d - 2 * t + .004, h - .002), (x, 0, h / 2), mat, share='web')
    return p


def lump(name, size, mat, seed, points, z, density):
    p = Prop(name, density=density, cage=.03)
    verts, faces = boulder(Random(seed), size, points, .72)
    p.solid(verts, faces, mat, (0, 0, z), detail=4, rough=.009, freq=16, crease=28)
    return p


def brick_piece(name, w, seed, lost):
    """Broken fired brick: two sound faces and a ragged end."""
    rng = Random(seed)
    p = Prop(name, cage=.02, density=1.3)
    d, h = .1, .066
    pts = [(-w / 2, y, z) for y in (-d / 2, d / 2) for z in (-h / 2, h / 2)]
    pts += [(w / 2 - rng.uniform(0, lost), y, z) for y in (-d / 2, d / 2) for z in (-h / 2, h / 2)]
    pts += [(w / 2, rng.uniform(-.02, .02), rng.uniform(-.01, .01))]
    p.solid(*convex(pts), m.brick(), detail=4, rough=.006, freq=22, crease=30)
    return p


def brick_a():
    return brick_piece('brick_a', .2, 4, .05)


def brick_b():
    return brick_piece('brick_b', .165, 8, .08)


def rock_a():
    return lump('rock_a', (.24, .21, .2), m.concrete('9d9282', chips=1), 5, 24, -.012, 1.5)


def rock_b():
    return lump('rock_b', (.15, .135, .13), m.concrete('857c6e', chips=1), 14, 20, -.008, 1.6)


def rubble_block():
    return lump('rubble_block', (.85, .5, .34), m.concrete('9a9080', chips=1), 31, 30, .12, .7)


def slab_shard():
    """Fractured floor slab with bent reinforcement."""
    p, rng = Prop('slab_shard', cage=.03), Random(17)
    n, pts = 7, []
    for i in range(n):
        a = tau * i / n + rng.uniform(-.2, .2)
        r = rng.uniform(.78, 1.08)
        pts.append((.37 * r * cos(a), .29 * r * sin(a)))
    verts = [(x * k, y * k, z) for z, k in ((-.05, .93), (0, 1), (.05, .95)) for x, y in pts]
    faces = [list(range(n))[::-1], [2 * n + i for i in range(n)]]
    faces += [[j * n + i, j * n + (i + 1) % n, (j + 1) * n + (i + 1) % n, (j + 1) * n + i]
              for j in range(2) for i in range(n)]
    p.solid(verts, faces, m.concrete('a49a8a', chips=.8), detail=4, rough=.012, freq=9, crease=30)
    for a, z in ((.4, .005), (2.9, .01), (4.3, 0)):
        c, s = cos(a), sin(a)
        p.tube([(c * .24, s * .2, z), (c * .38, s * .3, z + .01), (c * .46, s * .33, z + .07),
                (c * .47, s * .38, z + .13)], .0065, REBAR, sides=4, share='bar')
    return p


def rebar():
    """Loose reinforcement bars, along Y."""
    p, rng = Prop('rebar', cage=.006), Random(31)
    for i in range(6):
        length = rng.uniform(1.5, 2.44)
        x, y = (i - 2.5) * .034, rng.uniform(-.03, .03)
        turn = rng.uniform(-.045, .045)
        z = .012 + (.017 if i % 2 else 0)
        pts = [(x + turn * t * length, y + t * length, z + (.03 * max(0, abs(t) - .3)
                                                           if i % 3 == 0 else 0))
               for t in (-.5, -.17, .17, .5)]
        p.tube(pts, .0095, REBAR, sides=5, share='bar')
    return p


def plank_of(name, length, width, tone):
    p = Prop(name, cage=.025)
    p.box((length, width, .035), (0, 0, 0), m.wood(tone, age=.8), warp=.009)
    nails(p, [(s * (length / 2 - .06), y, .017) for s in (-1, 1) for y in (-width / 4, width / 4)],
          (0, 0, 1), .005)
    return p


def plank_a():
    return plank_of('plank_a', 2.02, .18, '94784f')


def plank_b():
    return plank_of('plank_b', 1.41, .15, '6f5941')


ALL = [jersey, industrial_barrier, block_big, block_small, tyre, tyre_small, wheel_flat, pallet, cinder,
       brick_a, brick_b, rock_a, rock_b, rubble_block, slab_shard, rebar, plank_a, plank_b]
