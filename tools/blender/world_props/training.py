"""Training Grounds equipment."""
from math import cos, pi, sin, tau
from random import Random

from mathutils import Vector

from containers import planks
from kit import Prop, surface_high
import mats as m

OLIVE = '5b6650'


def training_tote():
    """Stackable equipment tote: ribbed body, clipped lid, a bail handle on each long side."""
    p = Prop('training_tote', cage=.014, density=.9)
    body, lid, steel = m.plastic('3f5f70', .5, .25, .5), m.plastic('2f3534', .5, .25, .5), m.steel('8f8d85')
    p.box((.49, .36, .256), (0, 0, .128), body)
    p.box((.53, .39, .034), (0, 0, .271), lid, chamfer=.008)
    p.carve((.42, .28, .006), (0, 0, .288), lid)
    for turn in (0, pi):
        with p.at(rot=(0, 0, turn)):
            for x in (-.18, -.09, 0, .09, .18):
                p.carve((.014, .008, .2), (x, -.181, .12), body)
            for y in (-.12, -.04, .04, .12):
                p.carve((.008, .014, .2), (.246, y, .12), body)
            for x in (-.15, .15):
                p.box((.05, .02, .07), (x, -.186, .236), steel, share='clip')
            p.carve((.16, .004, .07), (0, -.183, .11), m.paper())
            p.text('KIT 07', .036, (0, -.21, .112), m.ink())
            p.tube([(-.056, -.18, .2), (-.056, -.226, .2), (.056, -.226, .2), (.056, -.18, .2)], .009,
                   steel, sides=4, share='bail')
    return p


def training_reel():
    """Cable drum standing on one flange."""
    p = Prop('training_reel', cage=.022, density=.65)
    pine, steel = m.wood('a07f55', age=.6), m.steel('77736a', .5, .6)
    r = .544
    rim = [(r - .006, .002), (r, .008), (r, .108), (r - .006, .116)]
    for z0 in (.7, 0):
        with p.at((0, 0, z0)):
            p.lathe([(r, 0), (r, .118)], mat=None, sides=20, share='flange')
            p.high.pop()
            verts, faces, _ = surface_high(
                lambda i, j: Vector((rim[i][0] * cos(tau * j / 80), rim[i][0] * sin(tau * j / 80), rim[i][1])),
                rim, 80, False)
            p.add(None, (verts, faces, verts[:, [1, 0, 2]], False), pine)
            for k in range(8):
                x = (k - 3.5) * .118
                p.carve((.005, 2 * (r * r - x * x) ** .5 - .004, .1165), (x, 0, .059), m.void())
    coil = []
    for k in range(13):
        z = .125 + k * .0445
        coil += [(.352, z), (.366, z + .011), (.37, z + .022), (.366, z + .034), (.352, z + .044)]
    p.lathe([(.366, .118), (.366, .7)], mat=m.rubber(.3, '26282a'), sides=16, hi=48, hi_profile=coil, repeat=2)
    p.cyl(.082, .028, (0, 0, .83), steel, sides=10, bevel=.004)
    for k in range(4):
        a = k * pi / 2
        p.stud((.19 * cos(a), .19 * sin(a), .818), .025, .012, steel, sides=6, dome=False)
    p.text('50 M', .11, (0, -.36, .83), m.ink('3a2a1c'), (-pi / 2, 0, 0))
    return p


def training_flag_stand():
    """Weighted pole for the yard markers, 1.66 m tall."""
    p = Prop('training_flag_stand', cage=.01, density=.7)
    steel, dark = m.steel('8d8a81', .45, .4), m.metal('4a4f4c', .5, .5)
    p.lathe([(.25, 0), (.262, .02), (.215, .2), (.2, .218), (0, .222)], mat=m.concrete('a59c8c'), sides=12, hi=48,
            crease=45)
    p.cyl(.05, .06, (0, 0, .245), steel, sides=8, bevel=.006, round=True)
    p.cyl(.02, 1.44, (0, 0, .941), dark, sides=6)
    p.lathe([(.02, 1.66), (.028, 1.675), (.02, 1.7), (0, 1.706)], mat=steel, sides=6)
    for z in (1.311, 1.606):
        p.cyl(.027, .03, (0, 0, z), steel, sides=6, share='sleeve')
    return p


def flag(name, tone, trim, seed):
    p = Prop(name, cage=.01)

    def f(u, v):
        x, z = (u - .5) * .67, (v - .5) * .33
        k = u ** .8
        return Vector((x, -.028 * sin(u * 7 + seed + v) * k, z - .03 * k + .012 * sin(u * 5 + seed) * k))
    p.surf(f, 7, 2, m.cloth(tone, .3), hi=8, size=(.67, .33), crease=180)
    p.line([(-.33, -.06, -.12), (.33, -.06, -.12)], .03, m.cloth(trim, .3))
    p.line([(-.33, -.06, .11), (.33, -.06, .11)], .03, m.cloth(trim, .3))
    return p


def training_yard_flag():
    return flag('training_yard_flag', '3f7f82', 'd8cfb4', 3)


def training_bay_flag():
    return flag('training_bay_flag', '9f3c2f', 'd8cfb4', 11)


def training_cone():
    p = Prop('training_cone', cage=.022, density=1.1)
    red, black = m.plastic('c4482b', .55, .35, .6), m.rubber(.4)
    p.box((.315, .315, .04), (0, 0, .02), black, chamfer=.014)
    r = lambda z: .146 - (z - .04) / .414 * .106
    p.lathe([(r(.04), .04), (r(.454), .454)], mat=red, sides=18, hi=72,
            hi_profile=[(r(.04), .04), (r(.445), .445), (r(.454) - .006, .454),
                        (0, .454)])
    for z0, z1 in ((.2, .285), (.345, .385)):
        ring = [(r(z0) + .0005, z0), (r(z0) + .002, z0), (r(z1) + .002, z1), (r(z1) + .0005, z1)]
        p.add(None, (*surface_high(lambda i, j, g=ring: Vector((g[i][0] * cos(tau * j / 56), g[i][0] * sin(
            tau * j / 56), g[i][1])), ring, 56, True), True), m.plastic('ddd8c8', .4, .3, .4))
    return p


def training_counter():
    """Issue counter: public side faces -Y."""
    p, rng = Prop('training_counter', cage=.014, density=.65), Random(4)
    top, dark = m.wood('9b7a50', age=.3), m.metal('3a3f3d', .5, .4)
    blue = m.metal('3f6273', .4, .35, gloss=.42)
    p.hull((1.92, .72, .075), (0, 0, 1.04))
    planks(p, '+z', (1.92, .72), 'h', 1.0775, 4, top, .075, .003, rng)
    p.box((1.84, .65, .06), (0, 0, .966), dark)
    for s in (-1, 1):
        for e in (-1, 1):
            p.box((.063, .063, .93), (s * .84, e * .266, .48), dark, share='leg')
            p.box((.095, .095, .03), (s * .84, e * .266, .015), m.rubber(.4), share='pad')
        p.box((.054, .47, .054), (s * .84, 0, .22), dark, share='rung')
    p.box((1.63, .036, .49), (0, -.287, .665), blue)
    p.box((1.65, .5, .042), (0, .024, .245), m.wood('6f5438', age=.4))
    p.box((.52, .5, .276), (.52, .04, .806), dark)
    for z in (.758, .878):
        p.box((.484, .016, .107), (.52, .297, z), blue, (0, 0, pi), share='drawer')
        p.carve((.132, .03, .018), (.52, .306, z + .014), m.steel())
    cream = m.ink('eee6cd', .7)
    p.text('ISSUE COUNTER', .105, (-.12, -.32, .67), cream)
    for x in (-.7, -.49, -.28):
        p.carve((.16, .002, .045), (x, -.306, .83), m.ink('d8a83c', .65))
    p.carve((.278, .003, .31), (.59, -.306, .667), m.ink('1f2624', .8))
    p.carve((.18, .003, .23), (.59, -.308, .66), m.paper('ded8c6'))
    for k in range(4):
        p.carve((.12, .002, .01), (.59, -.31, .72 - k * .035), m.ink())
    # Sign-out sheet, pen and bell.
    p.box((.254, .329, .013), (-.3, -.084, 1.084), m.wood('5f4630'))
    p.carve((.225, .288, .002), (-.3, -.084, 1.0915), m.paper('e2ddcf'))
    for k in range(7):
        p.carve((.175, .003, .001), (-.3, -.2 + k * .033, 1.0928), m.ink())
    p.box((.105, .031, .013), (-.3, .052, 1.097), m.steel())
    p.lathe([(.063, 1.078), (.056, 1.1), (.034, 1.122), (.012, 1.126), (.012, 1.14), (0, 1.142)], (.61, -.17, 0),
            m.steel('b3a067', .3, .2), sides=10, hi=40)
    return p


def training_bench():
    """Repair bench with a pegboard; the wall side is +Y, the tools hang facing -Y."""
    p, rng = Prop('training_bench', cage=.014, density=.6), Random(6)
    oak, dark, blue = m.wood('8f6f48', age=.45), m.metal('3a3f3d', .5, .5), m.metal('3f6273', .5, .4)
    steel = m.steel('a3a199', .35, .35)
    p.hull((2.21, .67, .075), (0, 0, .932))
    planks(p, '+z', (2.21, .67), 'h', .9695, 5, oak, .075, .003, rng)
    p.box((2.11, .6, .065), (0, 0, .861), blue)
    p.box((2.04, .49, .048), (0, 0, .255), oak)
    for x in (-.99, .99):
        for y in (-.26, .26):
            p.box((.062, .062, .83), (x, y, .415), dark, share='leg')
    wall = .42
    for x in (-.89, .89):
        p.box((.055, .181, .81), (x, wall + .106, 1.513), oak, share='bracket')
    board = m.wood('b89a6c', age=.15)
    p.box((2.17, .034, .88), (0, wall, 1.513), board)
    for z in (1.058, 1.965):
        p.box((2.22, .063, .034), (0, wall - .016, z), blue, share='rail')
    for x in (-1.102, 1.102):
        p.box((.038, .063, .874), (x, wall - .016, 1.513), blue, share='stile')
    face = wall - .017
    for row in range(9):
        for col in range(23):
            p.stud((-.99 + col * .09, face - .0006, 1.15 + row * .09), .008, .0008, m.void(), (0, -1, 0), sides=8,
                   dome=False)
    y = face - .024
    with p.at((-.65, y, 1.57), (0, .16, 0)):
        p.box((.033, .031, .42), (0, 0, 0), oak)
        p.box((.189, .074, .081), (0, 0, .215), m.rubber(.2))
    # Combination spanner: jaw above, ring below.
    with p.at((-.12, y + .012, 1.543), (0, -.19, 0)):
        p.box((.032, .014, .25), (0, 0, 0), steel)
        jaw = [(-.05, -.02), (.05, -.02), (.055, .035), (.028, .06), (.022, .02), (-.022, .02), (-.028, .06),
               (-.055, .035)]
        p.prism(jaw, .018, steel, (0, 0, .14))
        p.cyl(.036, .018, (0, 0, -.14), steel, (pi / 2, 0, 0), sides=9)
        p.stud((0, -.0092, -.14), .018, .0008, m.void(), (0, -1, 0), dome=False)
    for x, z in ((.32, 1.61), (.55, 1.53)):
        p.cyl(.022, .135, (x, y, z), m.plastic('2f5f7a', .35), sides=8, bevel=.008, round=True, share='grip')
        p.box((.012, .012, .15), (x, y, z - .14), steel, share='shank')
    # Vice bolted to the left end.
    with p.at((.84, -.2, .9695)):
        cast = m.metal('4d6a4c', .6, .4)
        p.box((.13, .2, .03), (0, .03, .015), cast)
        p.box((.09, .1, .12), (0, .07, .085), cast, taper=.8)
        p.box((.14, .035, .06), (0, .035, .15), cast, share='jaw')
        p.box((.14, .035, .06), (0, -.045, .15), cast, share='jaw')
        p.box((.05, .16, .04), (0, -.04, .075), steel)
        p.tube([(-.08, -.13, .075), (.08, -.13, .075)], .007, steel, sides=4)
    return p


def unit_panel(name, mat, seams):
    """Unit cube the target layout stretches to size."""
    p = Prop(name, density=.6, cage=.01)
    p.box((1, 1, 1), (0, 0, 0), mat)
    if seams:
        for z in (-.25, .25):
            p.line([(-.5, -.52, z), (.5, -.52, z)], .006, m.ink('8d8672', 1))
    return p


def training_target_face():
    return unit_panel('training_target_face', m.wood('a98f6a', paint='e6dfc9', cover=.66, age=.3), True)


def training_target_backing():
    return unit_panel('training_target_backing', m.metal('56634b', .5, .45), False)


def training_post():
    """Square steel post of unit height; the layout scales Z."""
    p = Prop('training_post', cage=.008)
    p.box((.08, .08, 1), (0, 0, .5), m.metal('474c49', .5, .5))
    return p


def training_foot():
    p = Prop('training_foot', cage=.01)
    p.box((.23, .36, .1), (0, 0, .05), m.concrete('978e7f', chips=.7), chamfer=.012)
    return p


ALL = [training_tote, training_reel, training_flag_stand, training_yard_flag, training_bay_flag,
       training_cone, training_counter, training_bench, training_target_face, training_target_backing,
       training_post, training_foot]
