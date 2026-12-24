"""Burnt-out saloon; front faces -Y, wheels belong at (+-0.86, +-1.35, 0.18)."""
from math import cos, pi, sin, tau

from kit import Prop
import mats as m


def wreck():
    p = Prop('wreck', cage=.055, density=.5)
    burnt = m.metal('8f8a80', .8, .8, .5, soot=.8, bevel=.01)
    char, bare = m.rust(.4, .55, soot=.8), m.rust(.35, .9, soot=.45)
    # y, half width, sill height, belt height, tub/bonnet height at the centre, open cabin
    rows = [(-2.17, .72, .4, .66, .7, 0), (-2.1, .83, .3, .78, .82, 0), (-1.77, .87, .24, .84, .89, 0),
            (-1.7, .875, .42, .85, .9, 0), (-1.53, .88, .6, .87, .92, 0), (-1.35, .88, .65, .885, .935, 0),
            (-1.17, .88, .6, .9, .95, 0), (-1., .88, .42, .91, .96, 0), (-.93, .88, .22, .915, .965, 0),
            (-.62, .88, .2, .94, .98, 0), (-.6, .88, .2, .94, .44, 1), (.2, .89, .2, .95, .4, 1),
            (.88, .885, .2, .955, .5, 1), (.9, .885, .22, .955, .98, 0), (1., .885, .42, .955, .985, 0),
            (1.17, .885, .6, .95, .985, 0), (1.35, .88, .65, .945, .98, 0), (1.53, .875, .6, .935, .97, 0),
            (1.7, .87, .42, .925, .96, 0), (1.77, .865, .26, .92, .955, 0), (2.1, .83, .3, .9, .93, 0),
            (2.18, .76, .4, .8, .82, 0)]
    verts, faces, groups = [], [], []
    for y, w, sill, belt, mid, tub in rows:
        half = [(.6, .22), (w - .04, sill), (w, max(sill + .02, .66)), (w - .045, belt),
                (w - .1, belt + (.005 if tub else .02)), ((w - .125) if tub else .42, mid)]
        verts += [(x, y, z) for x, z in half] + [(-x, y, z) for x, z in reversed(half)]
    n = 12
    for i in range(len(rows) - 1):
        for j in range(n):
            faces.append([i * n + j, i * n + (j + 1) % n, (i + 1) * n + (j + 1) % n, (i + 1) * n + j])
            tub = rows[i][5] or rows[i + 1][5]
            groups.append(1 if tub and j in (4, 5, 6) else 2 if j in (0, 10, 11) else 0)
    faces += [list(range(n))[::-1], [(len(rows) - 1) * n + j for j in range(n)]]
    groups += [0, 0]
    # Wind outward: +X side rows run front to back.
    faces = [f[::-1] for f in faces]
    p.solid(verts, faces, burnt, detail=3, rough=.012, freq=3.2, crease=38, groups=groups)
    seam = m.ink('0c0a09', 1)
    for s in (-1, 1):
        inward = (-s, 0, 0)
        x = s * .95
        for y in (-.62, .2, .92):
            p.line([(x, y, .3), (x, y, .92)], .012, seam, inward)
        p.line([(x, -.62, .3), (x, .84, .3)], .012, seam, inward)
        p.line([(x, -2.0, .7), (x, 2.05, .74)], .016, char, inward)
        for y in (.02, .72):
            p.carve((.018, .13, .022), (s * .888, y, .84), bare)
        for y in (-1.35, 1.35):
            p.cyl(.135, .1, (s * .72, y, .2), bare, (0, pi / 2, 0), sides=10, bevel=.01, share='drum')
            for k in range(5):
                a = k * tau / 5
                p.stud((s * .771, y + .055 * cos(a), .2 + .055 * sin(a)), .01, .014, bare, (s, 0, 0), sides=6)
        p.tube([(s * .79, -.64, .93), (s * .64, -.14, 1.36)], .032, burnt, sides=4, share='a')
        p.tube([(s * .82, .22, .93), (s * .66, .24, 1.36)], .034, burnt, sides=4, share='b')
        p.tube([(s * .8, 1.0, .95), (s * .655, .68, 1.35)], [.06, .05], burnt, sides=4, share='c')

    # Heat-sagged roof skin.
    nx, ny, top, under = 4, 4, [], []
    for j in range(ny + 1):
        for i in range(nx + 1):
            u, v = i / nx * 2 - 1, j / ny
            x, y = u * (.7 - .03 * abs(v - .5)), -.2 + v * .96
            sag = .11 * (1 - u * u) * sin(pi * v) * (1.2 - .4 * v)
            z = 1.4 - .03 * u * u - sag - .03 * (v - .4) ** 2
            top.append((x, y, z))
            under.append((x * .985, y, z - .028))
    c, count = nx + 1, (nx + 1) * (ny + 1)
    faces = []
    for j in range(ny):
        for i in range(nx):
            a = j * c + i
            faces += [[a, a + 1, a + c + 1, a + c], [count + a + c, count + a + c + 1, count + a + 1, count + a]]
    rim = [i for i in range(c)] + [j * c + nx for j in range(1, c)] + [ny * c + i for i in range(nx - 1, -1, -1)
                                                                       ] + [j * c for j in range(ny - 1, 0, -1)]
    faces += [[b, a, count + a, count + b] for a, b in zip(rim, rim[1:] + rim[:1])]
    p.solid(top + under, faces, burnt, detail=3, rough=.012, freq=4, crease=60)

    # Buckled bonnet, sprung off its catch.
    p.box((1.42, 1.16, .022), (0, -1.33, 1.0), burnt, (-.07, .015, 0), warp=.05)
    for e, y in ((-1, -2.2), (1, 2.19)):
        p.box((1.66, .1, .17), (0, y, .47), char, (0, 0 if e < 0 else .045, 0), chamfer=.03)
    for s in (-1, 1):
        for r, mat in ((.1, bare), (.082, m.void())):
            p.stud((s * .56, -2.165, .67), r, .012 if r == .1 else .014, mat, (0, -1, .1), dome=False, sides=24)
        p.carve((.3, .02, .13), (s * .58, 2.19, .72), m.void())
        p.carve((.32, .014, .15), (s * .58, 2.186, .72), bare)
    for k in range(5):
        p.carve((.78, .02, .012), (0, -2.17, .61 + k * .028), bare)
    p.carve((.42, .012, .1), (0, 2.21, .6), m.metal('b9b3a0', .7, .7, soot=.4))
    # Gutted cabin: dash, seat frames and wheel.
    p.box((1.5, .24, .24), (0, -.5, .8), char)
    for x in (-.38, .38):
        p.box((.5, .5, .1), (x, .12, .56), char, share='squab')
        p.box((.48, .09, .56), (x, .4, .84), char, (-.22, 0, 0), share='seat')
        for k in range(5):
            p.carve((.44, .012, .016), (x, .345 + k * .02, .66 + k * .09), bare, (-.22, 0, 0))
    p.box((1.4, .1, .5), (0, .84, .78), char, (-.2, 0, 0))
    ring = [(-.38 + .18 * cos(a), -.27 + .07 * sin(a), .94 + .165 * sin(a)) for a in
            [tau * k / 9 for k in range(9)]]
    p.tube(ring, .012, bare, sides=3, loop=True)
    p.tube([(-.38, -.27, .94), (-.38, -.45, .84)], .018, bare, sides=4)
    return p


ALL = [wreck]
