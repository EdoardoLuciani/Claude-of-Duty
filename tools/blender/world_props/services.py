"""Rooftop, street and facade equipment."""
from math import atan2, cos, pi, sin, tau

from mathutils import Vector

from kit import Prop, surface_high
import mats as m

BOLT = m.steel('7a766c', .5, .6)


def circle(r, z=0, n=32, start=0):
    return [(r * cos(start + tau * i / n), r * sin(start + tau * i / n), z) for i in range(n + 1)]


def ac_unit():
    """Split-system condenser on wall brackets; the wall is at y = +0.58."""
    p = Prop('ac_unit', cage=.016)
    shell = m.metal('c9c2b0', .42, .55, .45, gloss=.45)
    dark, wire = m.void(), m.metal('8c887c', .5, .6)
    w, h, d = .78, .55, .34
    p.box((w, d, h), (0, 0, 0), shell, chamfer=.016)
    front = -d / 2
    with p.at((-.1, front, 0), (pi / 2, 0, 0)):
        p.lathe([(.232, 0), (.232, .022), (.214, .03), (0, .03)], (0, 0, -.001), None, sides=16, hi=8)
        p.high.pop()
        p.add(None, (*disc(.216, .004), True), dark)
        p.bead(circle(.226, .014, 48), .012, shell)
        for k in range(5):
            a = k * tau / 5 + .3
            p.carve((.17, .085, .004), (.112 * cos(a), .112 * sin(a), .009), m.plastic('3f4140', .5),
                    (.42, 0, a))
        for r in (.045, .078, .111, .144, .177, .205):
            p.bead(circle(r, .024, 40), .0034, wire)
        for k in range(8):
            a = k * tau / 8
            p.bead([(.03 * cos(a), .03 * sin(a), .026), (.22 * cos(a), .22 * sin(a), .022)], .0034, wire)
        p.stud((0, 0, .024), .036, .008, shell)
    for i in range(8):
        p.carve((.16, .006, .012), (.27, front - .001, -.2 + i * .036), dark)
    p.carve((.004, .008, .5), (.165, front, 0), dark)
    p.text('KARIZ', .036, (.27, front - .02, .16), m.ink('3a5a78'))
    p.carve((.12, .003, .05), (.27, front - .0012, .225), m.steel('b0aca0', .4, .2))
    for s in (-1, 1):
        for i in range(9):
            p.carve((.006, .2, .012), (s * (w / 2 + .0005), .02, -.18 + i * .042), dark)
    for x, z in ((-.36, -.245), (.36, -.245), (-.36, .245), (.36, .245)):
        p.stud((x, front - .001, z), .007, .003, BOLT, (0, -1, 0))
    steel = m.metal('77746b', .7, .85)
    for s in (-1, 1):
        x = s * .31
        p.box((.036, .72, .036), (x, .22, -h / 2 - .016), steel, share='arm')
        p.box((.036, .026, .4), (x, .567, -h / 2 - .19), steel, share='wall')
        length = (.5 ** 2 + .33 ** 2) ** .5
        p.box((.026, length, .026), (x, .32, -h / 2 - .19), steel, (-atan2(.33, .5), 0, 0), share='brace')
    # Lagged refrigerant pair runs back to the wall, then the drain drops away.
    p.tube([(.3, .06, -.27), (.35, .06, -.31), (.35, .2, -.31), (.35, .5, -.3), (.35, .58, -.3)], .02,
           m.rubber(.4, '4a4844'), sides=5, steps=6)
    p.tube([(.33, .1, -.27), (.33, .1, -.55), (.33, .12, -.765)], .0095, m.plastic('b9b4a4', .6),
           sides=4)
    return p


def disc(r, z, n=48):
    ring = [(r, z - .001), (r, z), (0, z)]
    return surface_high(lambda i, j: Vector((ring[i][0] * cos(tau * j / n), ring[i][0] * sin(tau * j / n),
                                             ring[i][1])), ring, n, False)


def sat_dish():
    p = Prop('sat_dish', cage=.012)
    white, steel = m.metal('c4beae', .5, .6, .4), m.metal('6e6b63', .6, .8)
    p.box((.26, .26, .012), (0, .2, .006), steel)
    for x in (-.1, .1):
        for y in (.1, .3):
            p.stud((x, y, .012), .011, .008, BOLT, sides=6, dome=False)
    p.tube([(0, .2, .01), (0, .2, .4), (0, .17, .47)], .024, steel, sides=7)
    r = .32
    bowl = lambda t: .075 * t * t
    lo = [(0, 0), (r * .62, bowl(.62)), (r, bowl(1)), (r, bowl(1) + .008), (r * .55, bowl(.55) + .012),
          (0, .012)]
    with p.at((0, .1, .5), (pi / 2 - .5, 0, 0)):
        hi = [(r * t, bowl(t)) for t in (0, .2, .4, .6, .8, 1)] + [(r + .004, bowl(1) + .004)] + [
            (r * t, bowl(t) + .008) for t in (1, .8, .6, .4, .2, 0)]
        p.lathe(lo, mat=white, sides=14, hi=64, hi_profile=hi, crease=60)
        p.box((.12, .16, .05), (0, 0, -.026), steel)
        focus = (0, -.1, .33)
        p.tube([(0, -r + .03, .06), (0, -.25, .2), focus], .0095, steel, sides=4)
        for s in (-1, 1):
            p.tube([(s * .24, .15, .06), focus], .005, steel, sides=3, share='stay')
        p.cyl(.026, .075, focus, m.plastic('d1cab8'), (.32, 0, 0), sides=7, bevel=.006, round=True)
        p.cyl(.034, .03, (0, -.088, .295), m.plastic('4a4a48'), (.32, 0, 0), sides=7, bevel=.005)
        p.text('ORBISAT', .05, (0, .02, .1), m.ink('34587c'), (-pi / 2, 0, 0))
    p.tube([(.02, .12, .44), (.05, .26, .3), (.03, .24, .12), (.06, .33, .015)], .006, m.rubber(.3),
           sides=3, steps=5)
    return p


def water_tank():
    """Ribbed rooftop tank on a steel cradle."""
    p = Prop('water_tank', cage=.022, density=.8)
    skin = m.metal('66808a', .5, .5, .45, gloss=.5)
    r, base = .55, .09
    lo = [(r - .03, base), (r, base + .03), (r, .93), (r - .045, .985), (.24, 1.035), (.2, 1.04), (.2, 1.085),
          (0, 1.095)]
    hi = [(0, base), (r - .035, base), (r - .008, base + .012), (r - .004, base + .03)]
    for k in range(6):
        z = .2 + k * .125
        hi += [(r - .006, z - .03), (r - .001, z - .018), (r + .009, z - .008), (r + .009, z + .008),
               (r - .001, z + .018), (r - .006, z + .03)]
    hi += [(r - .004, .925), (r - .018, .96), (r - .05, .985), (.3, 1.024), (.215, 1.036), (.206, 1.04),
           (.206, 1.06), (.21, 1.062), (.21, 1.08), (.2, 1.088), (.06, 1.094), (0, 1.095)]
    p.lathe(lo, mat=skin, sides=18, hi=72, hi_profile=hi, repeat=2)
    for k in range(4):
        a = k * tau / 4 + .4
        p.carve((.05, .03, .03), (.21 * cos(a), .21 * sin(a), 1.062), BOLT, (0, 0, a))
    p.text('1000 L', .13, (0, -r, .53), m.ink('dcd6c2', .55))
    frame = m.metal('5c5a53', .7, .9)
    for s in (-1, 1):
        p.box((1.2, .07, .09), (0, s * .33, .045), frame, share='rail')
        p.box((.07, .59, .05), (s * .42, 0, .045), frame, share='cross')
    p.tube([(-.52, 0, .16), (-.59, 0, .16), (-.6, 0, .12), (-.6, 0, -.047)], .02, m.steel('8b877c', .5, .6),
           sides=6)
    p.cyl(.028, .05, (-.575, 0, .16), m.metal('8f2f24', .6, .5), (0, pi / 2, 0), sides=6)
    return p


def roof_vent():
    """Turbine ventilator on a flashed curb."""
    p = Prop('roof_vent', cage=.034)
    zinc = m.steel('97948b', .5, .6)
    p.box((.5, .5, .24), (0, 0, .12), m.concrete('9c9382'), taper=.94)
    p.box((.48, .48, .02), (0, 0, .25), zinc)
    p.cyl(.15, .17, (0, 0, .34), zinc, sides=12)
    p.stud((0, -.15, .33), .006, .004, BOLT, (0, -1, 0))
    lo = [(.15, .42), (.205, .46), (.225, .56), (.18, .68), (.1, .735), (0, .75)]
    hi = [(.15, .42)] + [(.04 + .185 * sin(a), .575 - .155 * cos(a)) for a in
                         [.5 + 2.3 * k / 14 for k in range(15)]] + [(.09, .728), (.09, .74), (0, .752)]

    def vanes(q, a):
        rr = (q.x * q.x + q.y * q.y) ** .5
        if .43 < q.z < .725 and rr > .1:
            wave = (a * 20 / tau + (q.z - .43) * 2.2) % 1
            k = 1 + (wave - .5) * .09
            return Vector((q.x * k, q.y * k, q.z))
        return q
    p.lathe(lo, mat=zinc, sides=14, hi=320, hi_profile=hi, relief=vanes, repeat=2, crease=60)
    p.cyl(.014, .03, (0, 0, .757), BOLT, sides=5)
    return p


def lamp_post():
    """Swan-neck street lamp; the lens socket sits at (0.88, 5.38)."""
    p = Prop('lamp_post', cage=.012, density=.8)
    coat = m.metal('3d4644', .55, .55)
    top = 5.4
    lo = [(.135, 0), (.135, .05), (.105, .08), (.105, .4), (.075, .46), (.05, top)]
    hi = [(.13, .002), (.138, .006), (.138, .045), (.112, .062), (.108, .08), (.108, .37), (.118, .382),
          (.118, .4), (.088, .425), (.078, .46), (.0725, 1.38), (.079, 1.39), (.079, 1.42), (.0715, 1.43),
          (.05, top)]
    p.lathe(lo, mat=coat, sides=10, hi=48, hi_profile=hi, repeat=2, crease=35)
    p.carve((.09, .006, .2), (0, -.106, .22), coat)
    p.stud((.028, -.109, .22), .008, .004, BOLT, (0, -1, 0))
    p.tube([(0, 0, top - .1), (.0, 0, top + .06), (.16, 0, top + .2), (.42, 0, top + .21), (.72, 0, top + .1)],
           [.05, .046, .042, .038, .036], coat, sides=7, steps=8)
    p.tube([(.04, 0, top - .7), (.52, 0, top + .19)], .016, coat, sides=5)
    p.box((.1, .13, .16), (.03, 0, top - .7), coat)
    with p.at((.86, 0, top + .06), (0, .16, 0)):
        p.solid([(-.25, -.13, -.05), (.25, -.13, -.05), (.25, .13, -.05), (-.25, .13, -.05),
                 (-.22, -.09, .045), (.2, -.08, .035), (.2, .08, .035), (-.22, .09, .045)],
                [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]], coat)
        p.box((.44, .23, .03), (.01, 0, -.063), m.steel('a29f94', .4, .3))
    return p


def fan():
    p = Prop('fan', cage=.008)
    cream, chrome = m.metal('9fb0a2', .4, .35, .25, gloss=.35), m.steel('a5a39a', .35, .4)
    p.lathe([(.18, 0), (.175, .02), (.05, .045), (0, .05)], mat=cream, sides=14)
    p.cyl(.012, .86, (0, 0, .47), chrome, sides=6)
    p.cyl(.02, .1, (0, 0, .62), cream, sides=6, bevel=.004)
    with p.at((0, 0, 1.02), (pi / 2, 0, 0)):
        p.lathe([(.03, -.1), (.055, -.07), (.055, .01), (.03, .04), (0, .045)], mat=cream, sides=9, crease=50)
        for k in range(4):
            with p.at(rot=(0, 0, k * pi / 2 + .3)):
                verts = [(-.02, .02, .062), (.02, .02, .05), (.075, .12, .046), (.05, .18, .056),
                         (-.03, .165, .082)]
                verts += [(x, y, z + .004) for x, y, z in verts]
                p.solid(verts, [[4, 3, 2, 1, 0], [5, 6, 7, 8, 9]] + [
                    [i, (i + 1) % 5, 5 + (i + 1) % 5, 5 + i] for i in range(5)], m.plastic('6f98a0', .35),
                    share='blade', crease=60)
        for r, z in ((.205, .02), (.205, .1)):
            p.tube([tuple(q) for q in circle(r, z, 18)[:-1]], .005, chrome, sides=3, loop=True, share='hoop')
        for z, deep in ((.112, 1), (.004, -1)):
            for k in range(8):
                a = k * tau / 8
                p.tube([(.03 * cos(a), .03 * sin(a), z + .012 * deep),
                        (.205 * cos(a), .205 * sin(a), z - .01 * deep)], .0025, chrome, sides=3, share='spoke')
        p.cyl(.032, .008, (0, 0, .124), cream, sides=8)
    return p


def conduit_box():
    p = Prop('conduit_box', cage=.012, density=1.2)
    coat = m.metal('8f958c', .5, .6)
    p.box((.196, .118, .256), (0, .0, 0), coat)
    p.box((.18, .016, .236), (0, -.066, 0), coat)
    p.stud((.07, -.074, 0), .011, .006, BOLT, (0, -1, 0), sides=6, dome=False)
    for z in (-.08, .08):
        p.carve((.012, .012, .03), (-.093, -.066, z), BOLT)
    p.line([(-.03, -.08, .035), (.03, -.08, .035), (0, -.08, .087), (-.03, -.08, .035)], .007,
           m.ink('c79a22', .6))
    p.text('!', .032, (0, -.08, .053), m.ink('26231f'))
    p.text('380 V', .026, (0, -.08, -.035), m.ink('26231f'))
    for x in (-.05, .05):
        p.stud((x, 0, -.128), .016, .008, BOLT, (0, 0, -1))
    return p


def sign_board():
    p = Prop('sign_board', cage=.012)
    blue, rim = m.metal('1f5f66', .45, .45, gloss=.42), m.wood('6b5138', paint='c3b48e', cover=.6)
    w, h = 1.6, .55
    p.box((w, .036, h), (0, 0, 0), blue)
    for s in (-1, 1):
        p.box((w + .05, .06, .04), (0, 0, s * (h / 2 + .003)), rim, share='rail')
        p.box((.04, .06, h - .03), (s * (w / 2 + .005), 0, 0), rim, share='stile')
        p.box((.03, .12, .22), (s * (w / 2 - .14), .08, 0), m.metal('4a4844', .7, .8), share='lug')
    cream = m.ink('e4d9b8', .56)
    p.text('PHARMACY', .165, (.13, -.03, .06), cream)
    p.text('AL-NOOR  OPEN DAILY', .068, (.12, -.03, -.15), cream)
    with p.at((-.62, -.0192, .0)):
        p.carve((.18, .002, .055), (0, 0, 0), m.ink('b8372a', .56))
        p.carve((.055, .002, .18), (0, 0, 0), m.ink('b8372a', .56))
    p.line([(-.76, -.03, -.235), (.76, -.03, -.235), (.76, -.03, .235), (-.76, -.03, .235),
            (-.76, -.03, -.235)], .008, cream)
    return p


def sign_hang():
    p = Prop('sign_hang', cage=.01)
    board = m.wood('5b412b', paint='7b2e25', cover=.6, age=.3)
    iron, cream = m.metal('3a3937', .6, .7), m.ink('ddc995', .57)
    w, h, z = .9, .6, -.43
    p.box((w, .032, h), (0, 0, z), board)
    for s in (-1, 1):
        p.box((w + .012, .042, .03), (0, 0, z + s * (h / 2 - .012)), iron, share='band')
        p.tube([(s * .36, 0, -.14), (s * .36, 0, 0)], .008, iron, sides=4, share='link')
    p.tube([(-.52, 0, 0), (.52, 0, 0)], .015, iron, sides=6)
    for k in range(2):
        with p.at(rot=(0, 0, k * pi)):
            p.text('TEA HOUSE', .11, (0, -.02, z + .13), cream)
            p.text('CAFE  SHISHA', .06, (0, -.02, z - .19), cream)
            # Tulip glass on a saucer.
            p.line([(-.05, -.02, z + .035), (-.035, -.02, z - .02), (-.045, -.02, z - .075),
                    (.045, -.02, z - .075), (.035, -.02, z - .02), (.05, -.02, z + .035),
                    (-.05, -.02, z + .035)], .009, cream)
            p.line([(-.09, -.02, z - .095), (.09, -.02, z - .095)], .01, cream)
            for s in (-1, 1):
                p.line([(s * .2 - .1, -.02, z - .03), (s * .2 + .1, -.02, z - .03)], .006, cream)
    return p


def lamp_glass():
    p = Prop('lamp_glass', raw=True)
    p.box((.4, .2, .05), (0, 0, 0), None, chamfer=.012)
    return p


ALL = [ac_unit, sat_dish, water_tank, roof_vent, lamp_post, fan, conduit_box, sign_board, sign_hang,
       lamp_glass]
