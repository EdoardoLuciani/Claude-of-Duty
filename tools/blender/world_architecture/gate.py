"""The city gate closing the street. Drawn about its own centre, street side towards -Y; the
numbers follow GATE in worldgen/level/layout.ts, which collision, cover and routes rely on."""
import math


from kit import module

DEPTH, SPAN, HEIGHT, BODY = 3.2, 5.6, 4.9, 6.7
WEST, EAST = (-8.6, -2.8, 7.9), (2.8, 6.1, 9.5)
PROUD, TOWER = .55, 12.4
BACK, FRONT = DEPTH / 2, -DEPTH / 2


def arch(half, apex, steps, grow=0.):
    """A slightly pointed arch from the right springing over to the left, as (x, z)."""
    rise = half * 1.12
    radius = half * 1.12
    out = []
    for k in range(steps + 1):
        t = k / steps * 2 - 1
        side = 1 if t < 0 else -1
        c = half - radius  # each side is struck from a centre just past the middle
        top = math.acos(max(-1, min(1, -c / radius)))
        a = (1 - abs(t)) * top
        r = radius + grow
        out.append((side * (c + r * math.cos(a)), apex - radius * math.sin(top) + r * math.sin(a)))
    return out


def merlons(m, key, x0, x1, y, z, broken=()):
    """Stepped Islamic merlons on a solid blocking course. The course is tall enough to cross a
    whole-metre row of the baked light; thinner stones up here would come out black."""
    m.box(key, ((x0 + x1) / 2, y, z + .275), (x1 - x0 + .02, .42, .55), .03, solid=True, hide='z')
    m.moulding('limestone', [(y - .2, z - .02), (y - .3, z), (y - .33, z + .05), (y - .33, z + .1), (y - .2, z + .15)],
               x0 - .06, x1 + .06)
    z += .41
    n = max(1, round((x1 - x0) / 1.02))
    pitch = (x1 - x0) / n
    for k in range(n):
        cx = x0 + (k + .5) * pitch
        steps = [(.40, 0), (.40, .24), (.27, .24), (.27, .48), (.14, .48), (.14, .7)]
        if k in broken:
            steps = [(.40, 0), (.40, .20), (.22, .28), (.05, .42)]
        right = [(cx + a, z + .14 + b) for a, b in steps]
        left = [(cx - a, z + .14 + b * (.8 if k in broken else 1)) for a, b in steps]
        m.prism(key, right + left[::-1], y - .17, y + .17, .022, hide='')


def corbel_table(m, x0, x1, y, z):
    """A band of little pointed arches carrying the parapet."""
    n = round((x1 - x0) / .62)
    pitch = (x1 - x0) / n
    m.box('limestone', ((x0 + x1) / 2, y - .10, z + .31), (x1 - x0 + .2, .34, .14), .025, hide='Y')
    for k in range(n + 1):
        x = min(max(x0 + k * pitch, x0 + .08), x1 - .08)
        m.prism('limestone', [(x - .08, z + .25), (x - .08, z - .02), (x - .04, z - .22), (x + .04, z - .22),
                              (x + .08, z - .02), (x + .08, z + .25)], y - .2, y, .014)
    for k in range(n):
        cx, half = x0 + (k + .5) * pitch, pitch / 2 - .08
        over = [(cx + half * math.cos(a), z + .02 + .2 * math.sin(a) ** .8) for a in (math.pi * i / 6 for i in range(7))]
        m.prism('ashlar', [(cx + half, z + .25), (cx - half, z + .25)] + over[::-1], y - .13, y, 0)


def niche(m, cx, z, w, h, y, screen=True):
    """Arched window: dark backing, stone order, sill and an iron or lattice screen."""
    half = w / 2
    top = arch(half, z + h, 10)
    m.prism('window_void', [(half + cx, z)] + [(cx + x, zz) for x, zz in top] + [(cx - half, z)], y - .012, y + .05, 0)
    ring = arch(half, z + h, 9)
    outer = arch(half, z + h, 9, .2)
    for k in range(9):
        quad = [ring[k], outer[k], outer[k + 1], ring[k + 1]]
        m.prism('limestone' if k % 2 else 'ashlar', [(cx + x, zz) for x, zz in quad], y - .09 - .015 * (k % 2), y + .1, .012)
    spring = ring[0][1]
    for side in (-1, 1):
        m.box('limestone', (cx + side * (half + .1), y - .0, (z + spring) / 2), (.2, .2, spring - z), .014, hide='YzZ')
    m.box('limestone', (cx, y - .08, z - .08), (w + .62, .3, .16), .02, hide='Y')
    if screen:
        for k in range(4):
            x = cx - half + (k + 1) * w / 5
            m.tube('metal_dark', [(x, y - .02, z), (x, y - .02, z + h * .93)], .014, 4)
        for f in (.25, .55):
            m.box('metal_dark', (cx, y - .025, z + h * f), (w, .014, .035), 0)


def mass(m, key, x0, x1, z0, z1, y0):
    m.box(key, ((x0 + x1) / 2, (y0 + BACK) / 2, (z0 + z1) / 2), (x1 - x0, BACK - y0, z1 - z0), .035, solid=True)


def corner_stones(m, x, y, z0, z1, side):
    n = round((z1 - z0) / .52)
    step = (z1 - z0) / n
    for k in range(n):
        a, b = (.62, .4) if k % 2 else (.4, .62)
        m.box('limestone', (x - side * (a / 2 - .05), y + b / 2 - .05, z0 + (k + .5) * step), (a, b, step - .012), .03)


@module()
def city_gate(m):
    for x0, x1, top, y0 in ((*WEST, FRONT), (*EAST, FRONT - PROUD)):
        mass(m, 'ashlar', x0, x1, 0, top, y0)
        m.moulding('limestone', [(y0 + .05, 0), (y0 - .16, 0), (y0 - .13, .62), (y0 - .06, .78), (y0 + .05, .8)], x0 - .1, x1 + .1,
                   solid=True)
        for z in (top * .46,):
            m.moulding('limestone', [(y0 + .05, z - .1), (y0 - .06, z - .1), (y0 - .09, z), (y0 - .14, z + .04),
                                     (y0 - .14, z + .1), (y0 + .05, z + .15)], x0 - .06, x1 + .06)
        corbel_table(m, x0, x1, y0, top - .42)
        for x, side in ((x0, -1), (x1, 1)):
            corner_stones(m, x, y0, .8, top - .5, side)
    x0, x1, top = WEST
    merlons(m, 'ashlar', x0, x1, FRONT - .01, top, broken=(1, 4))
    for k in range(3):
        niche(m, (x0 + x1) / 2 + (k - 1) * 1.85, top * .56, .86, 1.75, FRONT)
    niche(m, (x0 + x1) / 2, 1.35, 1.1, 1.7, FRONT)
    # the tower over the east block
    x0, x1, top = EAST
    y0 = FRONT - PROUD
    cx, cy = (x0 + x1) / 2, (y0 + BACK) / 2
    niche(m, cx, top * .55, .95, 2.1, y0)
    niche(m, cx, 1.5, .8, 1.6, y0)
    merlons(m, 'ashlar', x0, x1, y0 - .01, top, broken=(0,))
    inset = .28
    mass(m, 'plaster_cream', x0 + inset, x1 - inset, top - .12, TOWER, y0 + .75)
    ty = y0 + .75
    for x, side in ((x0 + inset, -1), (x1 - inset, 1)):
        corner_stones(m, x, ty, top + .1, TOWER - .45, side)
    niche(m, cx, top + .55, 1.35, 1.55, ty, False)
    m.box('zellige', (cx, ty - .01, TOWER - .62), (x1 - x0 - 1.4, .06, .3), 0, hide='Y')
    corbel_table(m, x0 + inset, x1 - inset, ty, TOWER - .42)
    ty = (ty + BACK) / 2
    m.box('limestone', (cx, ty, TOWER + .07), (x1 - x0 - .2, BACK - y0 - .5, .16), .03, solid=True)
    m.lathe('plaster_white', [(1.12, TOWER + .14), (1.12, TOWER + .55), (1.2, TOWER + .6), (1.2, TOWER + .7)], 16, at=(cx, ty, 0), solid=True)
    dome = [(1.16 * math.cos(a) ** .82 + .05 * math.sin(2 * a), TOWER + .7 + 1.62 * math.sin(a)) for a in (math.pi / 2 * k / 11 for k in range(12))]
    m.lathe('zellige', dome, 24, at=(cx, ty, 0), solid=True, worn=0)
    m.lathe('metal_dark', [(.05, TOWER + 2.28), (.05, TOWER + 2.5), (.13, TOWER + 2.6), (.05, TOWER + 2.72), (.08, TOWER + 2.8), (.02, TOWER + 2.9), (.02, TOWER + 3.1)],
            7, at=(cx, ty, 0))
    moon = [(cx + .15 * math.cos(a), ty, TOWER + 3.24 + .15 * math.sin(a)) for a in (math.radians(120 + 300 * k / 12) for k in range(13))]
    m.tube('metal_dark', moon, [.004 + .026 * math.sin(math.pi * k / 12) for k in range(13)], 5)
    # the span: a wall with a real arch through it
    half = SPAN / 2
    # Facets coarse enough to survive collision simplification: the baked light is sampled on the
    # collision mesh, and drawn faces that stray from it go black. The voussoirs hide the silhouette.
    inner = arch(half, HEIGHT, 10)
    # split at the crown so each half is a simple polygon
    right = [(0, HEIGHT), (0, BODY), (half + .25, BODY), (half + .25, inner[0][1])] + inner[:6]
    right = right[:-1]
    m.prism('ashlar', right[::-1], FRONT, BACK, 0, hide='', solid=True)
    m.prism('ashlar', [(-x, z) for x, z in right], FRONT, BACK, 0, hide='', solid=True)
    stones = 21
    a, b = arch(half, HEIGHT, stones), arch(half, HEIGHT, stones, .62)
    lip = arch(half, HEIGHT, stones, .74)
    for k in range(stones):
        key = k == stones // 2
        out = FRONT - (.2 if key else .11)
        quad = [a[k], b[k], b[k + 1], a[k + 1]]
        if key:
            quad = [a[k], (b[k][0] * 1.1, b[k][1] + .2), (b[k + 1][0] * 1.1, b[k + 1][1] + .2), a[k + 1]]
        for front, back in ((out, FRONT + .5), (BACK - .5, BACK + .1)):
            m.prism('limestone' if k % 2 else 'brick_fine', quad, front, back, .025, hide='', solid=key)
        if not key:
            m.prism('limestone', [b[k], lip[k], lip[k + 1], b[k + 1]], FRONT - .17, FRONT + .1, 0)
    for side in (-1, 1):  # imposts, with the piers below them
        m.box('limestone', (side * (half - .02), 0, a[0][1] - .1), (.34, DEPTH + .3, .22), .03)
        m.box('limestone', (side * (half - .02), 0, .45), (.3, DEPTH + .24, .9), .03, solid=True)
    # tiled spandrels inside a square frame
    frame = BODY - .75
    for side in (-1, 1):
        corner = [(x, z) for x, z in lip if x * side >= .32 and z < frame]
        corner.sort(key=lambda p: p[0] * side)
        poly = [(side * .32, frame), (side * half, frame), (side * half, corner[-1][1])] + corner[::-1]
        m.prism('zellige', poly if side < 0 else poly[::-1], FRONT - .03, FRONT + .1, 0)
    m.moulding('limestone', [(FRONT + .05, frame), (FRONT - .08, frame), (FRONT - .12, frame + .07), (FRONT - .12, frame + .14),
                             (FRONT + .05, frame + .17)], -half - .1, half + .1)
    corbel_table(m, -half, half, FRONT, BODY - .42)
    # rampart: a ledge, a raised deck for the sandbags and the parapet in front of it
    m.box('roof_screed', (0, FRONT - .38 + .4, BODY + .11), (SPAN + 1.4, .82, .22), .02, solid=True)
    m.box('concrete', (0, FRONT + 1.675, BODY + .18), (SPAN + 1.2, 1.85, .36), .02, solid=True)
    merlons(m, 'ashlar', -half - .55, half + .55, FRONT - .01, BODY + .22, broken=(2, 5))
