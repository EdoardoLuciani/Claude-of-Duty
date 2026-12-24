"""Crates, boxes, drums, bottles and sacks."""
from math import atan2, cos, hypot, pi, sin, tau
from random import Random

from mathutils import Vector, noise

from kit import Prop, sheet_high, surface_high
import mats as m

PINE = m.wood('a9824f', age=.35)
OLD = m.wood('7d6248', age=.75)
NAIL = m.steel('6b6660', .5, .8)


def planks(p, axis, span, run, face, n, mat, thick=.016, gap=.004, rng=None, at=(0, 0, 0)):
    """High-only boards covering one box face. `axis` is the outward normal ('-y', '+x', '+z'),
    `span` (along boards, across them), `run` 'h' or 'v' board direction."""
    sign, k = (1 if axis[0] == '+' else -1), 'xyz'.index(axis[1])
    u, v = {0: (1, 2), 1: (0, 2), 2: (0, 1)}[k]
    if run == 'v':
        u, v = v, u
    pitch = span[1] / n
    for i in range(n):
        size, loc = [0, 0, 0], list(at)
        size[u], size[v], size[k] = span[0], pitch - gap, thick
        jitter = rng.uniform(-.0022, .0008) if rng else 0
        loc[v] += -span[1] / 2 + (i + .5) * pitch
        loc[k] += sign * (face - thick / 2 + jitter)
        rot = [0, 0, 0]
        rot[k] = rng.uniform(-.004, .004) if rng else 0
        p.carve(size, loc, mat, tuple(rot))


def nails(p, points, normal, r=.0042, mat=None):
    for q in points:
        p.stud(q, r, .0022, mat or NAIL, normal, sides=10)


def crate_a():
    """Battened shipping crate with stencilled sides."""
    p, rng = Prop('crate_a'), Random(11)
    w, d, h, t = .664, .614, .565, .02
    iw, id_ = w - 2 * t, d - 2 * t
    p.hull((iw, id_, h - t), (0, 0, (h - t) / 2 + .001))
    p.carve((iw - .05, id_ - .05, h - .07), (0, 0, h / 2 - .01), m.void())
    for ax, span, face in (('-y', iw, id_ / 2), ('+y', iw, id_ / 2), ('-x', id_, iw / 2),
                           ('+x', id_, iw / 2)):
        planks(p, ax, (span, h - t), 'h', face, 4, PINE, rng=rng, at=(0, 0, (h - t) / 2))
    planks(p, '+z', (iw, id_), 'h', h - t, 5, PINE, rng=rng)
    b = .078
    for s in (-1, 1):
        for e in (-1, 1):
            # Mirrored frames keep each shared post's baked faces (+X, -Y) on the outside.
            with p.at(scale=(s, -e, 1)):
                p.box((b, t, h - .004), (iw / 2 - b / 2, -(d / 2 - t / 2), h / 2), PINE, share='post')
                p.box((t, b, h - .004), (w / 2 - t / 2, -(id_ / 2 - b / 2 + t * .98), h / 2), PINE,
                      share='post2')
            nails(p, [(s * (iw / 2 - b / 2) + x, e * d / 2, z) for x in (-.02, .02)
                      for z in (.07, .21, .35, .49)], (0, e, 0))
            nails(p, [(s * w / 2, e * (id_ / 2 - b / 2 + t) + y, z) for y in (-.02, .02)
                      for z in (.07, .21, .35, .49)], (s, 0, 0))
        p.box((b, id_, t), (s * (iw / 2 - b / 2 - .02), 0, h - t / 2), PINE, share='cleat')
        nails(p, [(s * (iw / 2 - b / 2 - .02) + x, y, h) for x in (-.02, .02)
                  for y in (-.22, -.11, 0, .11, .22)], (0, 0, 1))
    dark = m.ink('221d18')
    for e in (-1, 1):
        rot = (0, 0, 0 if e < 0 else pi)
        with p.at(rot=rot):
            p.text('THIS SIDE UP', .042, (0, -id_ / 2 - .0016, .43), dark)
            p.text('AL-MINA  C-14', .046, (0, -id_ / 2 - .0016, .3), dark)
            p.text('NET 48 KG', .036, (0, -id_ / 2 - .0016, .16), dark)
    return p


def crate_b():
    """Open slatted produce crate."""
    p, rng = Prop('crate_b'), Random(5)
    w, d, h = .508, .47, .429
    pale = m.wood('b99763', age=.25)
    p.hull((w - .012, d - .012, h - .004), (0, 0, h / 2))
    p.carve((w - .06, d - .06, h - .05), (0, 0, h / 2 - .01), m.void('1b140d'))
    # Slats with real gaps in the high mesh, over dark corner posts.
    for ax, span, face in (('-y', w - .012, d / 2 - .006), ('+y', w - .012, d / 2 - .006),
                           ('-x', d - .012, w / 2 - .006), ('+x', d - .012, w / 2 - .006)):
        planks(p, ax, (span, h - .01), 'h', face, 4, pale, .012, .024, rng, (0, 0, h / 2))
    planks(p, '+z', (w - .012, d - .012), 'h', h - .002, 5, pale, .012, .02, rng)
    for s in (-1, 1):
        for e in (-1, 1):
            p.box((.034, .034, h), (s * (w / 2 - .017), e * (d / 2 - .017), h / 2), pale,
                  share='post')
            nails(p, [(s * (w / 2 - .017), e * d / 2, z) for z in (.05, .16, .27, .38)], (0, e, 0),
                  .003)
            nails(p, [(s * w / 2, e * (d / 2 - .017), z) for z in (.05, .16, .27, .38)], (s, 0, 0),
                  .003)
    return p


def crate_c():
    """Heavy export crate: diagonal braces and iron corner plates."""
    p, rng = Prop('crate_c'), Random(3)
    w, d, h, t = .838, .772, .72, .026
    tone, iron = m.wood('7a5b3a', age=.45), m.metal('3b3d3c', .7, .7)
    iw, id_, ih = w - 2 * t, d - 2 * t, h - t
    p.hull((iw, id_, ih), (0, 0, ih / 2 + .001))
    p.carve((iw - .06, id_ - .06, ih - .06), (0, 0, ih / 2), m.void())
    b = .092
    for ax, span, face in (('-y', iw, id_ / 2), ('+y', iw, id_ / 2), ('-x', id_, iw / 2),
                           ('+x', id_, iw / 2)):
        planks(p, ax, (ih, span), 'v', face, 7, tone, rng=rng, at=(0, 0, ih / 2))
    planks(p, '+z', (iw, id_), 'h', ih, 6, tone, rng=rng)
    for k in range(4):
        across, depth = (iw, d) if k % 2 == 0 else (id_ + t * 1.9, w)
        with p.at(rot=(0, 0, k * pi / 2)):
            y = -depth / 2 + t / 2
            for z in (h - b / 2 - .002, b / 2):
                p.box((across, t, b), (0, y, z), tone, share=f'rail{k % 2}')
            for s in (-1, 1):
                p.box((b * .9, t * .98, h - 2 * b), (s * (across / 2 - b * .45), y, h / 2), tone,
                      share=f'stile{k % 2}')
                p.carve((.075, .003, .16), (s * (across / 2 - .037), y - t / 2 - .001, h - .08), iron)
                p.carve((.075, .003, .16), (s * (across / 2 - .037), y - t / 2 - .001, .08), iron)
                nails(p, [(s * (across / 2 - .037) + x, y - t / 2 - .002, z) for x in (-.02, .02)
                          for z in (.03, .07, .13, h - .03, h - .07, h - .13)], (0, -1, 0), .006)
            length = ((across - 1.8 * b) ** 2 + (h - 2 * b) ** 2) ** .5 - .05
            angle = -atan2(h - 2 * b, across - 1.8 * b)
            p.box((length, t * .8, .08), (0, y + .003, h / 2), tone, (0, angle, 0),
                  share=f'brace{k % 2}')
    for s in (-1, 1):
        p.box((b, id_ + .03, t), (s * iw * .3, 0, h - t / 2), tone, share='cleat')
    return p


def crate_flat():
    """Military ammunition chest: painted boards, steel corners, hasps and rope handles."""
    p = Prop('crate_flat')
    w, d, h = .55, .49, .466
    green = m.wood('8c7148', paint='4b5239', cover=.6, age=.3)
    iron = m.metal('3a3f33', .75, .55)
    lid = .095
    p.hull((w, d, h), (0, 0, h / 2))
    for i in range(3):
        z = (i + .5) * (h - lid) / 3
        p.carve((w, d, (h - lid) / 3 - .003), (0, 0, z), green)
    for i in range(4):
        p.carve((w, d / 4 - .003, lid - .005), (0, -d / 2 + (i + .5) * d / 4, h - lid / 2), green)
    p.carve((w - .02, d - .02, h - .02), (0, 0, h / 2), m.void())
    for s in (-1, 1):
        for e in (-1, 1):
            for z in (.03, h - .032):
                p.carve((.07, .0025, .055), (s * (w / 2 - .034), e * (d / 2 + .0008), z), iron)
                p.carve((.0025, .07, .055), (s * (w / 2 + .0008), e * (d / 2 - .034), z), iron)
                nails(p, [(s * (w / 2 - x), e * (d / 2 + .0015), z) for x in (.018, .05)],
                      (0, e, 0), .004)
            p.carve((.07, .07, .0025), (s * (w / 2 - .034), e * (d / 2 - .034), h + .0008), iron)
        # Hasp plates and rope handle.
        p.box((.05, .014, .1), (s * .15, -d / 2 - .006, h - lid - .005), iron, share='hasp')
        p.stud((s * .15, -d / 2 - .013, h - lid - .03), .012, .006, iron, (0, -1, 0))
        rope = [(s * (w / 2 + .002), y, z) for y, z in ((-.09, .3), (-.08, .24), (0, .215), (.08, .24),
                                                        (.09, .3))]
        p.tube([(x + s * (.018 if 0 < i < 4 else .002), y, z) for i, (x, y, z) in enumerate(rope)],
               .011, m.weave('a48a5e', .008), sides=5, steps=6, share='rope')
    white = m.ink('c9c2a4', .55)
    p.text('7.62 x 39', .05, (0, -d / 2 - .0006, .225), white)
    p.text('1440 RDS   LOT 27-88', .026, (0, -d / 2 - .0006, .165), white)
    with p.at(rot=(0, 0, pi)):
        p.text('7.62 x 39', .05, (0, -d / 2 - .0006, .225), white)
    return p


def carton(name, w, d, h, tone, label, flaps):
    p = Prop(name)
    board = m.card(tone)
    tape, dark = m.plastic('b59a66', .35, .15, .2), m.ink('3a2c1f')
    p.box((w, d, h), (0, 0, h / 2), board, warp=.012, taper=1.0)
    p.carve((.05, d + .001, .0008), (0, 0, h + .0006), tape, (0, 0, 0))
    for e in (-1, 1):
        p.carve((.05, .0008, .07), (0, e * (d / 2 + .0006), h - .035), tape)
    p.carve((w - .004, .0025, .003), (0, 0, h - .0004), m.void('2a1f12'))
    with p.at((0, -d / 2 - .0008, 0)):
        p.text(label, h * .1, (0, 0, h * .6), dark)
        p.text('KEEP DRY', h * .062, (-w * .2, 0, h * .24), dark)
        p.carve((w * .26, .001, h * .16), (w * .27, .0002, h * .24), m.paper())
        p.text('0132', h * .06, (w * .27, -.0006, h * .24), dark)
    if flaps:
        # One lifted flap breaks the box silhouette.
        p.box((w * .985, .006, .1), (0, -d / 2 - .036, h + .024), board, (-1.05, 0, 0))
    return p


def box_card_a():
    return carton('box_card_a', .45, .47, .54, 'b18a5a', 'SAMAR FOODS', True)


def box_card_b():
    return carton('box_card_b', .338, .338, .41, 'a37c4e', 'NOOR TEA', False)


def drum(name, paint, r, h, text=None):
    p = Prop(name, cage=.045)
    skin = m.metal(paint, .55, .6) if paint else m.rust(.3)
    third = h / 3
    wall = r - .012
    lo = [(r - .012, 0), (r, .008), (r, .018), (wall, .026)]
    hi = [(0, .012), (r - .03, .012), (r - .022, 0), (r - .004, 0), (r + .001, .006), (r + .001, .017),
          (wall - .001, .026)]
    for c in (third, 2 * third):
        lo += [(wall, c - .026), (r + .003, c - .007), (r + .003, c + .007), (wall, c + .026)]
        hi += [(wall - .001, c - .03), (wall + .003, c - .02), (r + .001, c - .01), (r + .004, c - .003),
               (r + .004, c + .003), (r + .001, c + .01), (wall + .003, c + .02), (wall - .001, c + .03)]
    lo += [(wall, h - .026), (r, h - .018), (r - .002, h), (r - .02, h), (r - .026, h - .016)]
    hi += [(wall - .001, h - .026), (r + .001, h - .017), (r + .001, h - .006), (r - .004, h), (r - .018, h),
           (r - .026, h - .016), (r * .6, h - .016), (r * .58, h - .012), (r * .5, h - .012),
           (r * .48, h - .016), (0, h - .016)]
    dents = Random(name)
    knocks = [(dents.uniform(0, tau), dents.uniform(.15, h - .15), dents.uniform(.01, .02))
              for _ in range(5)]

    def dent(q, a):
        for k, z, deep in knocks:
            near = max(0, 1 - ((cos(a - k) - 1) ** 2 * 40 + ((q.z - z) / .13) ** 2))
            q.xy *= 1 - near * deep / r
        return q
    p.lathe(lo, mat=skin, sides=20, hi=120, hi_profile=hi, wobble=dent, crease=50, repeat=2)
    for a, rr in ((.6, .032), (3.6, .018)):
        x, y = cos(a) * r * .74, sin(a) * r * .74
        p.stud((x, y, h - .014), rr + .01, .004, skin)
        p.stud((x, y, h - .011), rr, .012, m.steel('7d7768', .5, .7), dome=False, sides=8)
    if text:
        for k in range(2):
            with p.at(rot=(0, 0, k * pi + .4)):
                p.text(text, .07, (0, -r, h / 2), m.ink('d8cfb4', .55))
    return p


def barrel_rust():
    return drum('barrel_rust', None, .302, .898)


def barrel_blue():
    return drum('barrel_blue', '2f5876', .288, .917, text='DIESEL')


def barrel_wood():
    """Coopered cask with iron hoops."""
    p = Prop('barrel_wood', cage=.018)
    h, r = .798, .318
    bulge = lambda t: r - .058 * (2 * t - 1) ** 2
    oak, hoop = m.wood('86623c', age=.4), m.metal('4a4642', .8, .9)
    ts = [0, .1, .3, .5, .7, .9, 1]
    lo = [(bulge(t), t * h) for t in ts]
    p.lathe(lo, sides=18, mat=None, hi=4, repeat=3)
    p.high.pop()
    staves = 18
    for i in range(staves):
        a0, a1 = tau * i / staves, tau * (i + 1) / staves - .012

        def stave(u, v, a0=a0, a1=a1):
            a = a0 + (a1 - a0) * u
            rr = bulge(v) - .002 * (2 * u - 1) ** 4
            return (rr * cos(a), rr * sin(a), v * h)
        hv, hf, _ = sheet_high(stave, 4, 24, False, (False, False), None)
        coords = [(j // 5 / 24 * h, (j % 5) / 4 * .1, 0) for j in range(len(hv))]
        p.add(None, (hv, hf, coords, True), oak)
    p.carve((.36, .36, .7), (0, 0, h / 2), m.void('120c07'))
    for z in (.022, h - .022):
        # Round head cut from boards: a disc with dark joints between them.
        head = [(0, z - .006), (bulge(0) - .006, z - .006), (bulge(0) - .006, z + .006), (0, z + .006)]
        shape = lambda i, j, head=head: Vector((head[i][0] * cos(tau * j / 64),
                                                head[i][0] * sin(tau * j / 64), head[i][1]))
        p.add(None, (*surface_high(shape, head, 64, False), False), oak)
        for x in (-.15, -.05, .05, .15):
            reach = ((bulge(0) - .01) ** 2 - x * x) ** .5
            p.carve((.004, 2 * reach, .002), (x, 0, z + (.006 if z > .1 else -.006)),
                    m.void('120c07'))
    for t in (.06, .2, .8, .94):
        lo_z, half = t * h, .02
        ring = [(bulge(t - .025) + .001, lo_z - half), (bulge(t - .025) + .005, lo_z - half),
                (bulge(t + .025) + .005, lo_z + half), (bulge(t + .025) + .001, lo_z + half)]
        shape = lambda i, j, ring=ring: Vector((ring[i][0] * cos(tau * j / 96),
                                                ring[i][0] * sin(tau * j / 96), ring[i][1]))
        p.add(None, (*surface_high(shape, ring, 96, True), True), hoop)
        p.stud((-(bulge(t) + .005), 0, lo_z), .006, .004, hoop, (-1, 0, 0))
    return p


def gas_bottle():
    p = Prop('gas_bottle', cage=.022)
    coat, brass = m.metal('5d6f4c', .5, .5, gloss=.42), m.steel('a3854a', .4, .4)
    r = .154
    lo = [(.11, 0), (.112, .04), (r, .085), (r, .46), (.128, .53), (.05, .565), (.05, .6)]
    hi = [(.1, .02), (.104, 0), (.114, 0), (.114, .035), (.125, .045), (.146, .06), (r, .085), (r, .268),
          (r + .003, .272), (r + .003, .284), (r, .288), (r, .46), (.146, .497), (.128, .525), (.1, .546),
          (.05, .562), (.046, .6)]
    p.lathe(lo, mat=coat, sides=14, hi=64, hi_profile=hi, density=1.2)
    p.cyl(.026, .07, (0, 0, .632), brass, sides=8, round=True, bevel=.004)
    p.cyl(.03, .02, (0, 0, .69), m.plastic('8a2b20'), sides=8, bevel=.004)
    p.tube([(0, 0, .64), (0, -.06, .64)], .013, brass, sides=6)
    # Welded collar with two hand openings, built as three bent plates.
    for k in range(3):
        a0 = k * tau / 3 + .3

        def plate(u, v, a0=a0):
            a = a0 + u * tau / 3 * .78
            return (.1 * cos(a), .1 * sin(a), .54 + v * .19)
        points = [(.1 * cos(a0 + u * 1.63), .1 * sin(a0 + u * 1.63)) for u in (0, .33, .67, 1)]
        ring_plate(p, points, .545, .738, .006, coat, 'collar')
    p.text('LPG 12.5', .045, (0, -r - .0004, .36), m.ink('d9d2b8', .55))
    return p


def ring_plate(p, points, z0, z1, thick, mat, share=None):
    """Closed bent plate through plan points, standing from z0 to z1."""
    n = len(points)
    out = []
    for i, (x, y) in enumerate(points):
        r = hypot(x, y)
        out.append((x, y, x * (1 - thick / r), y * (1 - thick / r)))
    verts = []
    for z in (z0, z1):
        verts += [(a, b, z) for a, b, _, _ in out] + [(c, d, z) for _, _, c, d in out]
    o0, i0, o1, i1 = 0, n, 2 * n, 3 * n
    faces = []
    for i in range(n - 1):
        faces += [[o0 + i, o0 + i + 1, o1 + i + 1, o1 + i], [i0 + i + 1, i0 + i, i1 + i, i1 + i + 1],
                  [o1 + i, o1 + i + 1, i1 + i + 1, i1 + i], [o0 + i + 1, o0 + i, i0 + i, i0 + i + 1]]
    faces += [[i0, o0, o1, i1], [o0 + n - 1, i0 + n - 1, i1 + n - 1, o1 + n - 1]]
    p.solid(verts, faces, mat, share=share, crease=50)


def bucket():
    p = Prop('bucket', cage=.012)
    zinc = m.steel('8f8d86', .5, .65, axis='z')
    lo = [(.115, 0), (.168, .27), (.176, .275), (.176, .288), (.162, .288), (.112, .02), (0, .02)]
    hi = [(.105, .012), (.107, 0), (.117, 0), (.122, .03), (.139, .115), (.143, .12), (.139, .127), (.166, .262),
          (.171, .268), (.178, .272), (.178, .285), (.17, .288), (.163, .284), (.16, .265), (.11, .02), (0, .018)]
    p.lathe([(0, 0)] + lo, mat=zinc, sides=12, hi=64, hi_profile=[(0, .012)] + hi, crease=50)
    for turn in (0, pi):
        p.box((.012, .04, .045), (.172 * cos(turn), 0, .25), zinc, (0, 0, turn), share='ear')
    arc = [(.178 * cos(a), -.03 - .15 * sin(a), .252 - .03 * sin(a)) for a in (0, .6, 1.2, 1.94, 2.54, pi)]
    p.tube(arc, .0045, zinc, sides=4, steps=8)
    return p


def jerry_can():
    p = Prop('jerry_can', density=1.3, cage=.01)
    coat = m.metal('4d5638', .6, .45)
    _w, d = .34, .166
    outline = [(-.155, 0), (.155, 0), (.17, .02), (.17, .385), (.11, .445), (-.14, .445), (-.17, .415),
               (-.17, .02)]
    p.prism(outline, d, coat, chamfer=.022)
    # Pressed X panel and centre seam, high only.
    for e in (-1, 1):
        for a in (.86, -.86):
            p.carve((.36, .006, .022), (0, e * (d / 2 + .0006), .205), coat, (0, a, 0))
        for size, loc in (((.27, .005, .012), (0, .045)), ((.27, .005, .012), (0, .365)),
                          ((.012, .005, .32), (-.135, .205)), ((.012, .005, .32), (.135, .205))):
            p.carve(size, (loc[0], e * (d / 2 + .0004), loc[1]), coat)
    p.carve((.336, .005, .43), (0, 0, .22), coat)
    for y in (-.05, 0, .05):
        p.box((.15, .016, .014), (-.03, y, .487), coat, share='bar')
    for x in (-.098, .038):
        p.box((.016, .118, .05), (x, 0, .462), coat, share='lug')
    p.cyl(.027, .04, (.132, 0, .452), m.steel('77736a', .5, .5), (0, .75, 0), sides=8, bevel=.004)
    p.text('20 L', .06, (0, -d / 2 - .003, .21), m.ink('c8bf9c', .55))
    return p


def pillow(length, width, height, squash, bend, seed):
    """Filled bag lying on z = 0; u wraps the girth, v runs along the length."""
    def f(u, v):
        t = 2 * v - 1
        end = max(0, 1 - abs(t) ** 5) ** .6
        c, s = (abs(k) ** .62 * (1 if k > 0 else -1) for k in (cos(tau * u), sin(tau * u)))
        n = noise.noise(Vector((t * 1.6 + seed, c * .8, s * .8)))
        y = c * width / 2 * (.62 + .38 * end) * (1 + n * .1) + bend * (t * t - .4)
        rise = height * (.24 + .76 * end) * (1 + squash * noise.noise(
            Vector((t * 1.4 + seed * 2, y * 5, 4))))
        return Vector((t * length / 2, y, height * .2 * (1 - end) + rise * (s + 1) / 2))
    return f


def stack_bag(name, length, width, height, bend, seed):
    p = Prop(name, cage=.045)
    def folds(q, u, v):
        t = abs(2 * v - 1)
        gather = max(0, t - .72) / .28 * (t < .99)
        a = tau * u
        q.z += (sin(a * 9 + seed) * .006 + sin(a * 17) * .003) * gather
        q += Vector((0, cos(a), sin(a))) * noise.fractal(q * 9 + Vector((seed, 0, 0)), .8, 2, 4) * .005 * (t < .99)
        return q
    f = pillow(length, width, height, .3, bend, seed)
    cloth = m.weave('a98f66', .0125, .4)
    p.surf(f, 8, 7, cloth, hi=9, close_u=True, caps=(True, True), size=(width * 2.3, length),
           share=('sandbag',), detail=folds, crease=80, density=1.25)
    # Folded-over seam with its stitching at one end.
    for k in range(9):
        a = tau * k / 9
        q = f(k / 9, .955)
        p.stud(tuple(q), .004, .003, m.weave('d2c19a', .006), (0, cos(a), sin(a) + .01), sides=8)
    return p


def sandbag_a():
    return stack_bag('sandbag_a', .5, .35, .185, .012, 1.3)


def sandbag_b():
    return stack_bag('sandbag_b', .49, .385, .175, -.02, 4.1)


def sandbag_c():
    return stack_bag('sandbag_c', .475, .305, .16, .022, 7.7)


def sack():
    """Standing grain sack, neck gathered and tied."""
    p = Prop('sack', cage=.035)
    prof = [(0, .185, .15), (.05, .222, .178), (.16, .232, .186), (.28, .214, .17), (.37, .168, .136),
            (.44, .092, .078), (.475, .05, .046), (.52, .076, .066), (.565, .098, .08), (.6, .09, .07)]

    def f(u, v):
        k = v * (len(prof) - 1)
        i = min(int(k), len(prof) - 2)
        t = k - i
        z, rx, ry = ((1 - t) * a + t * b for a, b in zip(prof[i], prof[i + 1]))
        a = tau * u
        n = noise.noise(Vector((cos(a) * 1.1 + 5, sin(a) * 1.1, z * 4)))
        lean = z * .05 + max(0, z - .47) * .35
        return Vector((rx * cos(a) * (1 + n * .16) + lean, ry * sin(a) * (1 + n * .16), z))

    def folds(q, u, v):
        z = q.z
        a = tau * u
        pull = max(0, 1 - abs(z - .47) / .2)
        k = 1 + (sin(a * 9) * .1 + sin(a * 14 + 1) * .06) * pull
        n = noise.fractal(q * 8, .8, 2, 4) * .008
        return Vector((q.x * k + cos(a) * n, q.y * k + sin(a) * n, z))
    p.surf(f, 12, 9, m.weave('b09a70', .012, .3), hi=9, close_u=True, caps=(True, True),
           size=(1.3, .7), detail=folds, crease=80, split=1, density=.95)
    twine = [((.056 + .004 * (k % 2)) * cos(a) + .024, .052 * sin(a), .474 + .004 * sin(a * 2))
             for k, a in ((k, tau * k / 10) for k in range(10))]
    p.tube(twine, .007, m.weave('8b7146', .006), sides=4, loop=True)
    p.text('BASMATI', .06, (0, -.19, .2), m.ink('54402b', .6))
    p.text('25 KG', .045, (0, -.185, .115), m.ink('7c2c1f', .6))
    return p


ALL = [crate_a, crate_b, crate_c, crate_flat, box_card_a, box_card_b, barrel_rust, barrel_blue,
       barrel_wood, gas_bottle, bucket, jerry_can, sandbag_a, sandbag_b, sandbag_c, sack]
