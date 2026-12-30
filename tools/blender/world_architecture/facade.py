"""Everything that hangs on a wall. Keys are world palette names; `frame`, `leaf` and `wall` are
slots the exporter fills in per building."""
import math

import bmesh
from mathutils import Matrix, Vector

from kit import module

STONE, IRON = 'limestone', 'metal_dark'
ALONG_X = Matrix.Rotation(math.pi / 2, 3, 'Z')  # turns a side profile drawn in (x, z) to face along x


def scroll(cx, cz, radius, turns, flip, y=0.):
    """Points of a spiral that opens out from its eye."""
    out = []
    for k in range(6):
        t = k / 5
        a = math.pi + turns * math.tau * t
        r = radius * (.28 + (1 - .28) * t)
        out.append((cx + flip * math.cos(a) * r, y, cz + math.sin(a) * r))
    return out


def jambs(m, w, z0, z1, proud=.04, courses=5, wide=(.13, .21)):
    """Long-and-short stones either side of an opening."""
    step = (z1 - z0) / courses
    for side in (-1, 1):
        for k in range(courses):
            span = wide[k % 2]
            x = side * (w / 2 - .012 + span / 2)
            out = proud + (.008 if k % 2 else 0)
            m.box(STONE, (x, (.05 - out) / 2, z0 + (k + .5) * step), (span, .05 + out, step - .004),
                  .012, hide='Y')


SILL = [(.10, -.17), (-.045, -.17), (-.055, -.14), (-.055, -.11), (-.12, -.085), (-.135, -.07),
        (-.135, -.03), (-.12, -.012), (.12, .004)]


def sill(m, w, z, over=.2):
    half = w / 2 + over
    m.moulding(STONE, [(y, z + dz) for y, dz in SILL], -half, half, solid=True)
    for side in (-1, 1):
        x = side * (half - .16)
        m.prism(STONE, [(.02, z - .17), (.02, z - .36), (-.02, z - .33), (-.05, z - .24), (-.09, z - .17)][::-1],
                -.05, .05, .006, hide='', at=(x, 0, 0), turn=ALONG_X)


@module((1.2, 1.55), wall=True)
def window_stone(m):
    """Long-and-short jambs, a flat arch with a proud keystone and a moulded sill."""
    w, h = 1.2, 1.55
    jambs(m, w, -h / 2, h / 2 - .012)
    stones, low, high = 7, h / 2 - .012, h / 2 + .23
    edge = [(-1 + 2 * k / stones) * (w / 2 + .2) for k in range(stones + 1)]
    for k in range(stones):
        a, b = edge[k], edge[k + 1]
        key = k == stones // 2
        top, out = high + (.05 if key else 0), .085 if key else .045
        splay = 1.16
        m.prism(STONE, [(a + .002, low - (.03 if key else 0)), (b - .002, low - (.03 if key else 0)),
                        (b * splay - .002, top), (a * splay + .002, top)], -out, .05, .012)
    sill(m, w, -h / 2)


@module((1.2, 1.55), wall=True)
def window_band(m):
    """A plain raised architrave with a little hood: the cheap version two doors down."""
    w, h, b = 1.2, 1.55, .12
    for side in (-1, 1):
        m.box(STONE, (side * (w / 2 + b / 2 - .012), .01, 0), (b, .08, h + .02), .012, hide='YzZ')
    m.box(STONE, (0, .01, h / 2 + b / 2 - .012), (w + 2 * b + .04, .09, b), .012, hide='Y')
    m.moulding(STONE, [(.03, h / 2 + .11), (-.05, h / 2 + .11), (-.09, h / 2 + .14), (-.12, h / 2 + .15),
                       (-.12, h / 2 + .185), (.03, h / 2 + .21)], -w / 2 - .2, w / 2 + .2)
    sill(m, w, -h / 2, .16)


ARCH = (1.35, 1.9)
SPRING = ARCH[1] / 2 - ARCH[0] / 2 * .62


def arch_curve(t):
    """Point and outward normal on the right half of the pointed arch the wall panel cuts
    (`holePath` in worldgen/util.ts), from the springing at 0 to the apex at 1."""
    half, top = ARCH[0] / 2, ARCH[1] / 2
    x = (1 - t) * (1 - t) * half + 2 * t * (1 - t) * half
    z = (1 - t) * (1 - t) * SPRING + (2 * t * (1 - t) + t * t) * top
    dx, dz = -t * half * 2, 2 * (1 - t) * (top - SPRING)
    n = math.hypot(dx, dz) or 1
    return x, z, dz / n, -dx / n


@module(ARCH, wall=True)
def window_arch(m):
    """Voussoirs round the arch."""
    w, h = ARCH
    top = h / 2
    jambs(m, w, -h / 2, SPRING, courses=6)
    stones = 5
    for side in (-1, 1):
        for k in range(stones):
            ends = [arch_curve((k + e) / stones * .93) for e in (0, .5, 1)]
            inner = [(x - nx * .012, z - nz * .012) for x, z, nx, nz in ends]
            outer = [(x + nx * (.2 if k % 2 else .24), z + nz * (.2 if k % 2 else .24)) for x, z, nx, nz in ends]
            loop = inner + outer[::-1]
            loop = [(side * x, z) for x, z in loop]
            m.prism(STONE, loop if side < 0 else loop[::-1], -.045 - .008 * (k % 2), .05, .012)
    m.prism(STONE, [(-.05, top - .05), (.05, top - .05), (.1, top + .3), (-.1, top + .3)], -.09, .05, .014)
    sill(m, w, -h / 2)


def frame(m, w, h, b=.06, d=.085):
    for side in (-1, 1):
        m.box('frame', (side * (w - b) / 2, 0, 0), (b, d, h - .004), .006, solid=True)
        m.box('frame', (0, 0, side * (h - b) / 2), (w - .004, d, b), .006, solid=True, hide='xX')


def leaf(m, x0, x1, z0, z1, bars):
    """A glazed sash: stiles, rails, glazing bars and one pane."""
    b, w, h, cx, cz = .05, x1 - x0, z1 - z0, (x0 + x1) / 2, (z0 + z1) / 2
    for x in (x0 + b / 2, x1 - b / 2):
        m.box('frame', (x, 0, cz), (b, .04, h), .004, solid=True, hide='zZ')
    for z in (z0 + b / 2, z1 - b / 2):
        m.box('frame', (cx, 0, z), (w - 2 * b, .04, b), .004, solid=True, hide='xX')
    for k in range(1, bars):
        m.box('frame', (cx, 0, z0 + h * k / bars), (w - 2 * b, .026, .024), 0, hide='xX')
    m.pane('window_glass', x0 + b, x1 - b, z0 + b, z1 - b, 0)


@module((1.2, 1.55))
def casement_glazed(m):
    w, h = 1.2, 1.55
    frame(m, w, h)
    light = h / 2 - .40
    m.box('frame', (0, 0, light), (w - .12, .07, .05), .005, solid=True, hide='xX')
    leaf(m, -w / 2 + .06, 0, -h / 2 + .06, light - .025, 3)
    leaf(m, 0, w / 2 - .06, -h / 2 + .06, light - .025, 3)
    leaf(m, -w / 2 + .06, w / 2 - .06, light + .025, h / 2 - .06, 1)


@module((1.2, 1.55))
def casement_frame(m):
    frame(m, 1.2, 1.55)


@module(ARCH)
def arch_frame(m):
    """A casement frame whose head follows the arch."""
    (w, h), b, d = ARCH, .06, .085
    for side in (-1, 1):
        m.box('frame', (side * (w - b) / 2, 0, (SPRING - h / 2) / 2), (b, d, SPRING + h / 2), .006, solid=True, hide='Z')
        steps = 6
        ends = [arch_curve(k / steps) for k in range(steps + 1)]
        inner = [(side * max(0, x - nx * b), z - nz * b) for x, z, nx, nz in ends]
        outer = [(side * x, z) for x, z, _, _ in ends]
        for k in range(steps):
            m.prism('frame', [inner[k], outer[k], outer[k + 1], inner[k + 1]], -d / 2, d / 2, 0, solid=True, hide='')
    m.box('frame', (0, 0, (b - h) / 2), (w - .004, d, b), .006, solid=True, hide='xX')


@module(ARCH)
def arch_glazed(m):
    """Two sashes under a fanlight."""
    w, h = ARCH
    arch_frame(m)
    m.box('frame', (0, 0, SPRING), (w - .12, .07, .05), .005, solid=True, hide='xX')
    leaf(m, -w / 2 + .06, 0, -h / 2 + .06, SPRING - .025, 3)
    leaf(m, 0, w / 2 - .06, -h / 2 + .06, SPRING - .025, 3)
    m.box('frame', (0, 0, (SPRING + h / 2) / 2), (.03, .03, h / 2 - SPRING - .06), 0, hide='zZ')
    # The corners of the pane stay inside the wall.
    m.pane('window_glass', -w / 2 + .03, w / 2 - .03, SPRING, h / 2 - .03, 0)


@module((.54, 1.43))
def sash(m):
    """One leaf of an open casement."""
    leaf(m, -.27, .27, -.715, .715, 3)


@module((.6, 1.55), wall=True)
def shutter(m):
    w, h, b = .6, 1.55, .055
    for side in (-1, 1):
        m.box('leaf', (side * (w - b) / 2, 0, 0), (b, .036, h), .005, solid=True)
    for z in (-(h - .08) / 2, -.1, (h - .08) / 2):
        m.box('leaf', (0, 0, z), (w - 2 * b, .034, .08), .004, solid=True, hide='xX')
    for z0, z1 in ((-h / 2 + .08, -.14), (-.06, h / 2 - .08)):
        count = round((z1 - z0) / .062)
        for k in range(count):
            m.box('leaf', (0, .002, z0 + (k + .5) * (z1 - z0) / count), (w - 2 * b, .008, .062), 0,
                  turn=Matrix.Rotation(-.62, 3, 'X'), hide='xX', solid=k % 3 == 1)
    for z in (-h * .32, h * .32):
        m.box('metal_dark', (-w / 2 + .1, -.022, z), (.2, .008, .035), 0, hide='Y')


@module((1.2, 1.6), wall=True)
def grille(m):
    """A bellied wrought-iron window guard with scrollwork over the bulge."""
    w, h, k = 1.2, 1.6, IRON
    bars = 9
    belly = [(-.03, h / 2), (-.03, .1), (-.11, -.16), (-.155, -.42), (-.03, -h / 2)]
    at = [-w / 2 + .05 + i * (w - .1) / (bars - 1) for i in range(bars)]
    for x in at:
        m.tube(k, [(x, y, z) for y, z in belly], .011, 3, solid=True)
    for y, z in ((-.03, h / 2 - .06), (-.03, .14), (-.155, -.42), (-.03, -h / 2 + .03)):
        m.box(k, (0, y, z), (w - .04, .012, .032), 0, solid=True, hide='Y')
        for side in (-1, 1):
            m.box(k, (side * (w / 2 - .01), y / 2 + .02, z), (.02, abs(y) + .06, .03), 0, hide='yY')
    for i in range(1, bars - 1, 2):
        for flip in (-1, 1):
            for z in (.29, .58):
                m.tube(k, scroll(at[i] + flip * .058, z, .052, 1.1, flip, y=-.032), .0065, 3)


def lattice(m, x0, x1, z0, z1, at=(0, 0, 0), turn=None):
    """Crossed diagonal laths clipped to a rectangle: front and edge faces only."""
    for lean in (-1, 1):
        bm = bmesh.new()
        reach = (x1 - x0) + (z1 - z0)
        step = .082 * math.sqrt(2)
        for k in range(1, int(reach / step) + 1):
            c = k * step
            # points on x + z = c inside the rectangle, measured from its lower corner
            a = (min(c, x1 - x0), max(0, c - (x1 - x0)))
            b = (max(0, c - (z1 - z0)), min(c, z1 - z0))
            if a[0] - b[0] < .03:
                continue
            (ax, az), (bx, bz) = a, b
            if lean < 0:
                ax, bx = (x1 - x0) - ax, (x1 - x0) - bx
            d = Vector((bx - ax, 0, bz - az)).normalized()
            side = Vector((d.z, 0, -d.x)) * .017 / 2
            y = -.012 if lean > 0 else 0
            p, q = Vector((x0 + ax, y, z0 + az)), Vector((x0 + bx, y, z0 + bz))
            back = Vector((0, .014, 0))
            ring = [bm.verts.new(v) for v in (p - side, q - side, q + side, p + side)]
            deep = [bm.verts.new(v.co + back) for v in ring]
            face = bm.faces.new(ring)
            face.normal_update()
            if face.normal.y > 0:
                face.normal_flip()
            for i, j in ((0, 1), (2, 3)):
                edge = bm.faces.new((ring[i], ring[j], deep[j], deep[i]))
                edge.normal_update()
                if edge.normal.dot(side * (-1 if i == 0 else 1)) < 0:
                    edge.normal_flip()
        m.add('leaf', bm, at=at, turn=turn)


@module(wall=True)
def mashrabiya(m):
    """Projecting oriel screened in turned laths, for watching the street unseen."""
    w, d, z0, z1 = 1.72, .56, -1.0, 1.02
    k = 'leaf'
    m.box(k, (0, -d / 2, z0), (w + .1, d + .06, .07), .012, solid=True, hide='Y')
    m.box(k, (0, -d / 2, z1), (w + .06, d + .04, .07), .012, solid=True, hide='Y')
    m.box('window_void', (0, -.03, 0), (w - .1, .02, z1 - z0), 0, hide='Y')
    posts = [(-w / 2, -d), (-w / 6, -d), (w / 6, -d), (w / 2, -d), (-w / 2, -.03), (w / 2, -.03)]
    for x, y in posts:
        m.box(k, (x, y, 0), (.075, .075, z1 - z0), .009, solid=True, hide='zZ')
    rails = (-.52, .62)
    for z in rails:
        m.box(k, (0, -d, z), (w - .07, .06, .055), .007, hide='xX', solid=True)
        for side in (-1, 1):
            m.box(k, (side * w / 2, -d / 2, z), (.06, d - .07, .055), .007, hide='yY')
    left, right = Matrix.Rotation(-math.pi / 2, 3, 'Z'), Matrix.Rotation(math.pi / 2, 3, 'Z')
    bays = [(-w / 2, -w / 6), (-w / 6, w / 6), (w / 6, w / 2)]
    for a, b in bays:
        cx, half = (a + b) / 2, (b - a) / 2 - .037
        lattice(m, -half, half, rails[0] + .027, rails[1] - .027, at=(cx, -d - .005, 0))
        m.box(k, (cx, -d + .01, (z0 + rails[0]) / 2), (2 * half, .03, rails[0] - z0 - .06), 0, solid=True, hide='xXzZ')
        m.box(k, (cx, -d - .012, (z0 + rails[0]) / 2), (2 * half - .11, .03, rails[0] - z0 - .17), .012, hide='Y')
        for s in range(5):
            x = cx - half + (s + .5) * 2 * half / 5
            m.lathe(k, [(.012, rails[1]), (.022, .72), (.011, .8), (.022, .88), (.012, .99)],
                    4, at=(x, -d, 0))
    for side, turn in ((-1, left), (1, right)):
        lattice(m, -d / 2 + .05, d / 2 - .05, rails[0] + .027, rails[1] - .027, at=(side * (w / 2 + .005), -d / 2, 0), turn=turn)
        m.box(k, (side * (w / 2 - .005), -d / 2, (z0 + rails[0]) / 2), (.03, d - .08, rails[0] - z0 - .06), 0, solid=True, hide='yYzZ')
        for s in range(3):
            m.lathe(k, [(.012, rails[1]), (.022, .72), (.011, .8), (.022, .88), (.012, .99)],
                    4, at=(side * w / 2, -d + (s + 1) * d / 4, 0))
    eaves = [(0, z1 + .03), (-.03, z1 + .03), (-.05, z1 + .08), (-.11, z1 + .10), (-.11, z1 + .14), (.6, z1 + .34)]
    m.moulding(k, [(y - d, z) for y, z in eaves], -w / 2 - .12, w / 2 + .12, solid=True)
    for s in range(12):
        m.box(k, (-w / 2 + (s + .5) * w / 12, -d - .045, z1 + .055), (.05, .05, .05), 0, hide='YZ')
    for x in (-w / 2 + .1, 0, w / 2 - .1):
        m.prism(k, [(.0, z0 - .5), (-.06, z0 - .47), (-.10, z0 - .36), (-.2, z0 - .26), (-.36, z0 - .20),
                    (-.46, z0 - .1), (-.5, z0 - .03), (0, z0 - .03)], -.045, .045, .008, hide='',
                at=(x, 0, 0), turn=ALONG_X, solid=True)


def studs(m, points, y):
    for x, z in points:
        m.lathe('metal_dark', [(.018, 0), (.0135, .009), (0, .0135)], 5, at=(x, y, z),
                turn=Matrix.Rotation(math.pi / 2, 3, 'X'), worn=.9)


@module((1.06, 2.1))
def door_plank(m):
    """Studded planks on iron straps."""
    w, h, n = 1.06, 2.1, 6
    for k in range(n):
        x = -w / 2 + (k + .5) * w / n
        m.box('leaf', (x, 0, 0), (w / n - .004, .046, h), .006, solid=True)
    for z in (-h * .36, 0, h * .36):
        m.box('metal_dark', (0, -.026, z), (w - .03, .01, .075), .003, hide='Y')
        studs(m, [(-w / 2 + .09 + i * (w - .18) / 6, z) for i in range(7)], -.03)
        m.box('leaf', (0, .036, z), (w - .06, .03, .12), .005, hide='y')
    # The exporter mirrors x, so -x is the free edge and +x the hinges.
    m.lathe('metal_dark', [(.045, 0), (.04, .012), (.012, .02), (0, .022)], 8, at=(.16 - w / 2, -.024, -.08),
            turn=Matrix.Rotation(math.pi / 2, 3, 'X'))
    ring = [(math.cos(a) * .055, 0, math.sin(a) * .055 - .055) for a in (math.tau * k / 10 for k in range(11))]
    m.tube('metal_dark', ring, .008, 4, at=(.16 - w / 2, -.052, -.08))


@module((1.06, 2.1))
def door_panel(m):
    """Joinery door: raised-and-fielded panels under a small light."""
    w, h, s = 1.06, 2.1, .11
    m.box('leaf', (0, 0, 0), (w, .03, h), 0, solid=True)
    for side in (-1, 1):
        m.box('leaf', (side * (w - s) / 2, 0, 0), (s, .05, h), .006)
    m.box('leaf', (0, 0, 0), (s * .8, .048, h), .005, hide='zZ')
    levels = [-h / 2, -h / 2 + .2, -.12, .02, .62, .74, h / 2 - .12, h / 2]
    for a, b in ((0, 1), (2, 3), (4, 5), (6, 7)):
        z0, z1 = levels[a], levels[b]
        m.box('leaf', (0, 0, (z0 + z1) / 2), (w - 2 * s, .05, z1 - z0), .006, hide='xX')
    for side in (-1, 1):
        cx, half = side * (w / 2 - s + s * .4) / 2, (w / 2 - s - s * .4) / 2 - .03
        for a, b in ((1, 2), (3, 4), (5, 6)):
            z0, z1 = levels[a] + .035, levels[b] - .035
            for y in (-.017, .017):
                m.box('leaf', (cx, y, (z0 + z1) / 2), (2 * half, .014, z1 - z0), .012, hide='Y' if y < 0 else 'y')
    x = .06 - w / 2  # the free edge: the exporter mirrors x
    for y in (-1, 1):
        m.box('metal_dark', (x, y * .03, -.05), (.045, .012, .2), .003, hide='Y' if y < 0 else 'y')
        m.tube('metal_dark', [(x, y * .035, -.02), (x, y * .075, -.02), (x + .11, y * .078, -.02)], .009, 5)


@module((1.12, 2.16), wall=True)
def door_stone(m):
    """A dressed doorcase: jamb stones on plinths, a tiled frieze and a bracketed hood."""
    w, h = 1.12, 2.16
    jambs(m, w, -h / 2 + .3, h / 2 - .012, .05, 6, (.16, .24))
    for side in (-1, 1):
        m.box(STONE, (side * (w / 2 + .125), -.02, -h / 2 + .15), (.27, .16, .3), .014, hide='Yz')
    top, half = h / 2 - .012, w / 2 + .26
    m.box(STONE, (0, -.005, top + .06), (2 * half, .13, .12), .012, hide='Y')
    m.box('zellige', (0, .0, top + .2), (2 * half - .2, .07, .15), 0, hide='YxXzZ')
    for side in (-1, 1):
        m.box(STONE, (side * (half - .055), -.005, top + .2), (.11, .13, .16), .01, hide='Y')
    m.moulding(STONE, [(.04, top + .28), (-.06, top + .28), (-.08, top + .31), (-.15, top + .335), (-.17, top + .35),
                       (-.17, top + .385), (.04, top + .43)], -half - .06, half + .06, solid=True)
    m.box(STONE, (0, .16, -h / 2 + .02), (w + .1, .4, .05), .012, solid=True, hide='z')


@module((3.1, 2.58), wall=True)
def shop(m):
    """Shopfront: panelled piers, a signboard between mouldings and the shutter's housing."""
    w, h = 3.1, 2.58
    pier = .2
    for side in (-1, 1):
        x = side * (w / 2 + pier / 2 - .012)
        m.box(STONE, (x, -.02, -.02), (pier, .16, h - .04), .014, hide='Yz')
        m.box('leaf', (x, -.105, .08), (pier - .08, .03, h - .75), .01, hide='Y')
        m.box(STONE, (x, -.035, -h / 2 + .16), (pier + .05, .2, .32), .014, hide='Yz')
        m.box(STONE, (x, -.04, h / 2 - .03), (pier + .06, .2, .1), .014, hide='Y')
    top, half = h / 2 + .02, w / 2 + pier + .02
    m.box('leaf', (0, -.03, top + .2), (2 * half, .14, .36), .01, hide='Y', solid=True)
    m.box('leaf', (0, -.105, top + .2), (2 * half - .22, .02, .24), .008, hide='Y')
    m.moulding(STONE, [(.04, top + .37), (-.11, top + .37), (-.13, top + .4), (-.2, top + .43), (-.22, top + .445),
                       (-.22, top + .485), (.04, top + .53)], -half - .05, half + .05, solid=True)
    m.box('metal_dark', (0, .10, h / 2 - .1), (w - .02, .24, .2), .014, solid=True)
    for side in (-1, 1):
        m.box('metal_dark', (side * (w / 2 - .03), .06, -.1), (.06, .07, h - .2), .004, solid=True, hide='zZ')


@module((3.0, .4))
def roller(m):
    """A metre-wide run of interlocking shutter slats, 0.4 m of drop."""
    w, slats, profile = 3.0, 5, []
    for k in range(slats):
        z = -.2 + k * .4 / slats
        profile += [(.0, z), (-.016, z + .012), (-.022, z + .04), (-.012, z + .068)]
    profile.append((.0, .2))
    m.moulding('leaf', profile, -w / 2, w / 2, solid=True, caps=False)
    m.moulding('leaf', [(y + .004, z) for y, z in profile[::-1]], -w / 2, w / 2, caps=False,
               turn=Matrix.Rotation(math.pi, 3, 'Z'))


@module((3.0, .1))
def roller_foot(m):
    m.box('metal_dark', (0, 0, 0), (3.0, .05, .1), .008, solid=True)
    for x in (-.6, .6):
        m.box('metal_dark', (x, -.035, 0), (.16, .03, .03), .004)


# ------------------------------------------------------------------------------- horizontals
# Runs are one metre long and repeat along x.

@module((1., .4), wall=True)
def cornice(m):
    """Crown moulding on dentils; z = 0 is the underside of its shadow line."""
    m.moulding(STONE, [(.04, -.14), (-.03, -.14), (-.045, -.1), (-.045, .0), (-.11, .01), (-.12, .04), (-.17, .07),
                       (-.20, .11), (-.20, .16), (-.18, .18), (.04, .21)], -.5, .5, caps=False)
    for k in range(5):
        m.box(STONE, (-.4 + k * .2, -.075, -.045), (.1, .07, .09), 0, hide='YZ')


@module((1., .2), wall=True)
def string(m):
    m.moulding(STONE, [(.04, -.08), (-.03, -.08), (-.05, -.045), (-.09, -.02), (-.10, .0), (-.10, .035),
                       (-.085, .055), (.04, .075)], -.5, .5, caps=False)


@module((1., .1))
def coping(m):
    """Weathered capstones, saddle-backed and never quite in line."""
    m.box(STONE, (0, 0, .05), (.994, .34, .1), .02, solid=True)


@module(wall=True)
def quoin(m):
    """Two courses of a corner running up from z = 0; the wall fills x > 0 and y > 0."""
    for k, (a, b) in enumerate(((.46, .27), (.27, .46))):
        m.box(STONE, (a / 2 - .028, b / 2 - .028, .155 + k * .31), (a, b, .304), .014, hide='XY')


@module((1., .9), wall=True)
def balustrade(m):
    """Blind arcading for a masonry balcony or parapet front, standing on z = 0."""
    m.box(STONE, (0, -.02, .05), (1., .05, .1), .01, hide='YxXz')
    m.box(STONE, (0, -.02, .72), (1., .05, .1), .01, hide='YxX')
    for x in (-.5, -.25, 0, .25):
        m.box(STONE, (x, -.018, .385), (.055, .04, .57), .01, hide='YzZ')
        cx = x + .125
        arc = [(cx + math.cos(a) * .0975, .56 + math.sin(a) * .0975) for a in (math.pi * k / 6 for k in range(7))]
        m.prism(STONE, [(cx + .0975, .67), (cx - .0975, .67)] + arc[::-1], -.032, .0, 0)


# --------------------------------------------------------------------------------- balconies

@module((2.6, 1.2), wall=True)
def balcony(m):
    """Slab on scrolled corbels; its size is width by depth. z = 0 is the floor of the slab's top."""
    w, d = 2.6, 1.2
    m.box('concrete', (0, -d / 2 + .02, -.06), (w - .06, d, .12), 0, solid=True, hide='Y')
    nose = [(.0, -.13), (-.02, -.13), (-.035, -.09), (-.06, -.07), (-.06, -.02), (-.045, .0), (.03, .004)]
    m.moulding(STONE, [(y - d + .02, z) for y, z in nose], -w / 2 - .03, w / 2 + .03)
    for side in (-1, 1):
        m.moulding(STONE, nose, -d / 2, d / 2 + .02, at=(side * (w / 2 - .03), -d / 2, 0),
                   turn=Matrix.Rotation(side * math.pi / 2, 3, 'Z'))
    for x in (-w / 2 + .22, 0, w / 2 - .22):
        m.prism(STONE, [(.0, -.62), (-.05, -.61), (-.09, -.55), (-.1, -.47), (-.16, -.42), (-.3, -.39), (-.42, -.35),
                        (-.5, -.27), (-.72, -.23), (-.82, -.18), (-.85, -.12), (0, -.12)], -.075, .075, .014, hide='',
                at=(x, 0, 0), turn=ALONG_X, solid=True)


@module((.5, 1.))
def railing(m):
    """Half a metre of wrought iron, floor to handrail."""
    k = IRON
    m.box(k, (0, 0, .985), (.5, .05, .03), 0, solid=True, hide='xX')
    m.box(k, (0, 0, .08), (.5, .022, .025), 0, solid=True, hide='xX')
    m.box(k, (0, 0, .84), (.5, .016, .02), 0, hide='xX')
    for x in (-.25, 0):
        m.tube(k, [(x, 0, 0), (x, 0, .97)], .011, 4, solid=True)
        m.tube(k, [(x + .125, 0, .08), (x + .125, 0, .84)], .009, 3, solid=True)
        for flip in (-1, 1):
            m.tube(k, scroll(x + .125 + flip * .047, .27, .046, .9, flip), .006, 3)
        # Flat edges up and down, touching both rails.
        ring = [(x + .125 + math.cos(a) * .066, 0, .91 + math.sin(a) * .066) for a in (math.tau * i / 6 for i in range(7))]
        m.tube(k, ring, .006, 3)


@module()
def newel(m):
    """Corner post with a ball finial."""
    m.box(IRON, (0, 0, .52), (.042, .042, 1.04), .005, solid=True, hide='z')
    m.lathe(IRON, [(.012, 1.04), (.03, 1.07), (.036, 1.10), (.024, 1.13), (0, 1.145)], 7)
