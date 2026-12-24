"""Shop and workshop furniture, wall and street fixtures, and soft furnishings."""
from math import cos, pi, sin, tau
from random import Random

from mathutils import Vector, noise

from containers import nails, planks
from kit import Prop, extrude, spin
import mats as m

BOLT = m.steel('7a766c', .5, .6)


# --------------------------------------------------------------- street covers
def manhole_cover():
    """Cast cover in its frame, 0.72 m across."""
    p = Prop('manhole_cover', density=.9)
    iron = m.metal('4b4a46', .8, .5, .45, gloss=.5)
    p.lathe([(.36, 0), (.36, .034), (.35, .04)], mat=None, sides=20, crease=30)
    p.add(None, (*spin([(.36, 0), (.36, .034), (.352, .04), (.318, .04), (.314, .03), (.309, .03),
                        (.305, .039), (0, .039)], 72), False), iron)
    # Raised treads, clear of the name band.
    for i in range(-5, 6):
        for j in range(-5, 6):
            x, y = i * .052, j * .052
            if (x * x + y * y) ** .5 < .275 and abs(y) > .06:
                p.carve((.036, .012, .005), (x, y, .0405), iron, (0, 0, pi / 4 * (1 if (i + j) % 2 else -1)))
    for y in (-.052, .052):
        p.carve((.5, .006, .005), (0, y, .0405), iron)
    p.text('AL-MINA', .06, (0, 0, .08), m.ink('8a867c', .7), (-pi / 2, 0, 0))
    for x in (-.25, .25):
        p.carve((.05, .022, .004), (x, 0, .0385), m.void())
    return p


def gully_grate():
    """Hinged gutter grating; the slots run across the kerb line."""
    p = Prop('gully_grate')
    iron, w, d = m.metal('4b4a46', .8, .6, .5, gloss=.5), .42, .62
    p.hull((w, d, .05), (0, 0, .025))
    p.carve((w - .06, d - .06, .004), (0, 0, .034), m.void())
    for s in (-1, 1):
        p.carve((.034, d, .05), (s * (w / 2 - .017), 0, .025), iron)
        p.carve((w - .068, .034, .05), (0, s * (d / 2 - .017), .025), iron)
    for k in range(9):
        p.carve((w - .05, .028, .02), (0, (k - 4) * .0605, .038), iron)
    p.carve((.024, d - .05, .02), (0, 0, .039), iron)
    for s in (-1, 1):
        p.cyl(.011, .05, (w / 2 - .006, s * .2, .044), iron, (pi / 2, 0, 0), sides=6, share='hinge')
    return p


# --------------------------------------------------------------------- lights
def bulb_cord():
    """Ceiling rose and twisted flex hanging one metre from z = 0; the level scales its drop."""
    p = Prop('bulb_cord', cage=.006)
    p.lathe([(.016, -.058), (.044, -.042), (.05, 0)], mat=m.plastic('d6cdb4', .5), sides=8)
    p.lathe([(.006, -1), (.006, -.05)], mat=m.cloth('5b4630', .2), sides=4)
    return p


def bulb_holder():
    """Bakelite lamp holder; the flex enters at the top."""
    p = Prop('bulb_holder', cage=.006, density=1.4)
    bakelite, brass = m.plastic('2b1d15', .35, .2), m.steel('a88f52', .4, .5)
    p.lathe([(.019, -.05), (.023, -.018), (.018, .018), (.006, .036)], mat=bakelite, sides=8,
            hi_profile=[(.019, -.05), (.02, -.032), (.024, -.03), (.024, -.016), (.02, -.014),
                        (.019, .012), (.012, .028), (.006, .036)])
    p.add(None, (*spin([(.0195, -.05), (.0215, -.048), (.0215, -.036), (.0195, -.034)], 32, True), True),
          brass)
    return p


def bulb_glass():
    p = Prop('bulb_glass', raw=True)
    p.lathe([(0, -.056), (.026, -.045), (.04, -.014), (.032, .008), (.015, .024), (.014, .04)], sides=10, crease=80)
    return p


def work_light():
    """Weatherproof batten light, mounted by its top face; the lens is a separate prop."""
    p = Prop('work_light', cage=.012, density=.8)
    coat, dark = m.metal('7d8683', .5, .45, .35, gloss=.45), m.void()
    w, d, h = .98, .2, .085
    p.box((w, d, h), (0, 0, -.025 - h / 2), coat, chamfer=.016)
    for s in (-1, 1):
        p.box((.05, .11, .026), (s * .33, 0, -.013), m.steel('7d7a70'), share='foot')
        p.box((.014, d + .014, h + .012), (s * (w / 2 - .06), 0, -.028 - h / 2), m.steel('8b887d'),
              share='clip')
    for y in (-1, 1):
        p.carve((w - .16, .004, .006), (0, y * d / 2, -.05), dark)
    p.cyl(.013, .05, (w / 2 + .02, 0, -.065), m.rubber(.2), (0, pi / 2, 0), sides=6)
    return p


def work_light_lens():
    p = Prop('work_light_lens', raw=True)
    p.box((.84, .16, .045), (0, 0, -.13), chamfer=.012)
    return p


# -------------------------------------------------------------- roofs and walls
def aerial_mast():
    """Mast of unit height; the level scales Z."""
    p = Prop('aerial_mast', cage=.006, density=.7)
    steel = m.metal('77746b', .7, .9)
    p.lathe([(.075, 0), (.075, .006), (.024, .02), (.017, .05), (.016, 1)], mat=steel, sides=6, crease=50)
    return p


def aerial_head():
    """Eight-element TV aerial; the boom runs along X and clamps to the mast at the origin."""
    p = Prop('aerial_head', cage=.006, density=.8)
    alloy = m.steel('a09d94', .45, .6)
    p.box((.98, .018, .018), (.05, 0, .02), alloy)
    p.box((.06, .06, .07), (0, 0, .005), m.metal('6d6a62', .6, .9))
    for k in range(6):
        half = .23 - k * .017
        x = -.1 + k * .125
        p.tube([(x, -half, .032), (x, half, .032)], .0045, alloy, sides=3, share='rod' if k else None)
    # Folded dipole with its junction box, then the split reflector.
    p.tube([(-.2, -.24, .034), (-.2, .24, .034)], .006, alloy, sides=3)
    p.tube([(-.2, -.24, .064), (-.2, .24, .064)], .006, alloy, sides=3, share='dipole')
    p.box((.05, .06, .05), (-.2, 0, .045), m.plastic('3a3a38', .5))
    for z in (-.09, .13):
        p.tube([(-.42, -.27, z), (-.42, .27, z)], .0055, alloy, sides=3, share='reflector')
    p.box((.014, .014, .25), (-.42, 0, .02), alloy)
    p.tube([(-.2, .01, .02), (-.1, .03, -.05), (-.01, .02, -.12)], .005, m.rubber(.3), sides=3)
    return p


def insulator():
    """Porcelain line insulator under a short bracket arm."""
    p = Prop('insulator', cage=.01)
    p.box((.25, .03, .026), (0, 0, .067), m.metal('6b685f', .7, .9))
    glaze = m.plastic('d8d0bd', .28, .45, .3)
    p.lathe([(.024, -.08), (.051, -.068), (.028, -.036), (.05, -.016), (.028, .01), (.045, .028), (.02, .056)],
            mat=glaze, sides=8, hi=40,
            hi_profile=[(.022, -.08), (.048, -.072), (.05, -.062), (.026, -.046), (.026, -.03),
                        (.047, -.022), (.049, -.01), (.026, .006), (.026, .014), (.042, .022), (.044, .032),
                        (.02, .046), (.02, .056)], crease=60)
    return p


# ------------------------------------------------------------------- furniture
def wall_shelf():
    """Plank on two angle brackets; the origin is the board centre and the wall is at +Y."""
    p, rng = Prop('wall_shelf', cage=.01, density=.8), Random(12)
    board, iron = m.wood('6f543a', paint='8f9483', cover=.5, age=.6), m.metal('4f4d47', .7, .8)
    p.box((1.4, .28, .035), (0, 0, 0), board, warp=.004)
    for s in (-1, 1):
        x = s * .56
        p.box((.03, .006, .2), (x, .146, -.117), iron, share='plate')
        p.box((.03, .24, .006), (x, .02, -.0205), iron, share='arm')
        p.box((.018, .24, .008), (x, .045, -.105), iron, (-.75, 0, 0), share='brace')
        p.stud((x, .142, -.19), .007, .004, BOLT, (0, -1, 0))
        nails(p, [(x, y, .0175) for y in (-.07, .06)], (0, 0, 1), .005)
    return p


def workbench():
    """Workshop bench with drawers and a tool shelf, 2.2 m long."""
    p, rng = Prop('workbench', cage=.016, density=.6), Random(9)
    w, d, h = 2.2, .72, .865
    oak, frame = m.wood('80603d', age=.6), m.wood('5c4530', paint='54685f', cover=.55, age=.4)
    p.hull((w, d, .08), (0, 0, h - .04))
    planks(p, '+z', (w, d), 'h', h, 4, oak, .08, .004, rng)
    for s in (-1, 1):
        p.carve((.004, d - .02, .07), (s * w / 2, 0, h - .04), oak)
        for e in (-1, 1):
            p.box((.095, .095, h - .08), (s * (w / 2 - .12), e * (d / 2 - .09), (h - .08) / 2), frame,
                  share='leg')
            p.stud((s * (w / 2 - .12), e * (d / 2 - .0425), .7), .012, .006, BOLT, (0, e, 0), sides=6,
                   dome=False)
        p.box((.05, d - .28, .09), (s * (w / 2 - .12), 0, .2), frame, share='rung')
    p.box((w - .34, .03, .13), (0, d / 2 - .07, h - .145), frame)
    p.box((w - .34, .05, .16), (0, -d / 2 + .09, h - .16), frame)
    for k in (-1, 0, 1):
        x = k * .6
        p.box((.54, .02, .12), (x, -d / 2 + .058, h - .16), oak, share='drawer')
        p.box((.12, .022, .02), (x, -d / 2 + .038, h - .155), m.steel('77736a', .5, .7), share='pull')
    p.hull((w - .16, d - .16, .03), (0, 0, .25))
    planks(p, '+z', (w - .16, d - .16), 'h', .265, 4, oak, .03, .008, rng)
    # Paint spills and saw cuts along the working edge.
    for x, y, r, tone in ((-.5, .12, .055, '9c3a2a'), (.62, -.08, .04, '3f6f7f'), (.7, -.02, .02, '3f6f7f')):
        p.stud((x, y, h + .0005), r, .0008, m.ink(tone, .56), sides=20)
    for x in (-.3, -.26, .14, .5):
        p.carve((.003, .07, .003), (x, -d / 2 + .035, h - .0005), m.void('2a1d12'), (0, 0, rng.uniform(-.2, .2)))
    return p


def shop_counter():
    """Panelled serving counter, 2.1 m long. Customers stand at -Y; the back is open shelving."""
    p, rng = Prop('shop_counter', cage=.016, density=.6), Random(14)
    w, d, h = 2.1, .74, .93
    top, paint = m.wood('8a6640', age=.35), m.wood('6d5236', paint='7d3f32', cover=.6, age=.4)
    trim = m.wood('6d5236', paint='c9b98f', cover=.6, age=.4)
    p.hull((w, d, .05), (0, 0, h - .025))
    planks(p, '+z', (w, d), 'h', h, 4, top, .05, .002, rng)
    p.box((w, .012, .05), (0, -d / 2 - .004, h - .025), m.steel('a5894e', .45, .4))
    front = -d / 2 + .05
    p.box((w - .06, .03, h - .05), (0, front, (h - .05) / 2), paint)
    p.box((w - .05, .05, .1), (0, front - .008, .05), trim)
    p.box((w - .05, .045, .07), (0, front - .006, h - .086), trim)
    for k in range(5):
        p.box((.07, .042, h - .22), ((k - 2) * (w - .13) / 4, front - .005, h / 2 - .01), trim, share='stile')
    for k in range(4):
        x = (k - 1.5) * (w - .13) / 4
        p.carve((.3, .012, .5), (x, front - .016, h / 2), paint)
        p.carve((.24, .012, .44), (x, front - .02, h / 2), paint)
    for s in (-1, 1):
        p.box((.03, d - .1, h - .05), (s * (w / 2 - .045), .03, (h - .05) / 2), paint, share='end')
    p.box((w - .12, d - .16, .03), (0, .03, .3), top)
    p.box((.026, d - .2, .32), (0, .03, .11 + .015), paint)
    return p


# ------------------------------------------------------------ leaning materials
def sheet_tin():
    """Corrugated roofing sheet, centred, 0.75 x 1.5 m."""
    p = Prop('sheet_tin', cage=.012, density=.5)
    w, h, waves = .75, 1.5, 7

    def outline(n):
        xs = [w * (i / n - .5) for i in range(n + 1)]
        curve = lambda x: .009 * cos(tau * waves * x / w)
        return [(x, -curve(x) - .002) for x in xs] + [(x, -curve(x) + .002) for x in reversed(xs)]
    low = extrude(outline(waves * 2), h, 80, 0)
    fine = extrude(outline(waves * 12), h, 80, 0)
    p.add(low, (fine.verts, fine.faces, fine.verts[:, [1, 0, 2]], True),
          m.metal('8f9693', .4, 1.0, .35), rot=(pi / 2, 0, 0))
    return p


def sheet_ply():
    p = Prop('sheet_ply', cage=.01, density=.5)
    ply = m.wood('b99a68', age=.35)
    with p.at(rot=(0, pi / 2, 0)):
        p.box((1.5, .02, .75), (0, 0, 0), ply)
    for z in (-.0035, .0035):
        for s in (-1, 1):
            p.carve((.002, .0025, 1.5), (s * .375, z, 0), m.wood('6b5234'))
    p.text('MR 18 MM', .05, (-.17, -.03, .6), m.ink('5a2a22', .58))
    return p


def sheet_boards():
    """Ledged board panel, once a door or a shutter."""
    p, rng = Prop('sheet_boards', cage=.012, density=.55), Random(23)
    old = m.wood('6b5038', paint='587a78', cover=.5, age=.7)
    p.hull((.75, .02, 1.5))
    planks(p, '-y', (1.5, .75), 'v', .01, 5, old, .02, .006, rng)
    for z in (-.52, .52):
        p.box((.69, .022, .11), (0, -.02, z), old, share='ledge')
        nails(p, [(x + dx, -.031, z + dy) for x in (-.3, -.15, 0, .15, .3)
                  for dx, dy in ((-.02, .025), (.02, -.025))], (0, -1, 0), .005)
    p.box((1.12, .02, .09), (0, -.019, 0), old, (0, 1.03, 0))
    return p


# ------------------------------------------------------------- soft furnishings
def cushion(name, tone, trim):
    """Floor cushion with a buttoned middle and pinched corners."""
    p = Prop(name, cage=.035, density=.9)
    half, h = .215, .13
    cover, piping = m.weave(tone, .008, .3, .35), m.cloth(trim, .25)

    def side(s):
        def f(u, v):
            x, y = 2 * u - 1, 2 * v - 1
            pull = lambda a, b: a * (1 - .07 * (1 - b * b))
            puff = ((1 - abs(x) ** 3) * (1 - abs(y) ** 3)) ** .6
            return Vector((s * half * pull(x, y), half * pull(y, x), h / 2 + s * puff * h / 2))
        return f

    def crumple(q, u, v):
        r = ((u - .5) ** 2 + (v - .5) ** 2) ** .5
        q = q.copy()
        q.z += (.006 * noise.noise(Vector((u * 5, v * 5, len(name)))) - .018 * max(0, 1 - r / .16)) * (
            1 if q.z > h / 2 else -1) * min(1, 12 * min(u, 1 - u, v, 1 - v))
        return q
    for s in (1, -1):
        p.surf(side(s), 4, 4, cover, hi=8, share='face', detail=crumple, size=(.43, .43), crease=80)
    rim = [side(1)(u, v) for u, v in [(i / 8, 0) for i in range(8)] + [(1, i / 8) for i in range(8)]
           + [(1 - i / 8, 1) for i in range(8)] + [(0, 1 - i / 8) for i in range(9)]]
    p.bead(rim, .005, piping)
    return p


def cushion_red():
    return cushion('cushion_red', '8f3f31', 'c9b98f')


def cushion_teal():
    return cushion('cushion_teal', '3f7472', 'c9b98f')


def cushion_cream():
    return cushion('cushion_cream', 'b9a883', '7a3b2e')


def rug(name, field, border, accent):
    """Kilim with a slack weave, 2.3 x 1.5 m. Its two halves share one bake."""
    p = Prop(name, cage=.012, density=.34)
    w, d = 2.3, 1.5

    def f(u, v):
        x, y = w / 2 * u, d * (v - .5)
        rim = min(1, 14 * min(1 - u, v, 1 - v))
        wave = .5 + .5 * sin(x * 7 + 2 * cos(y * 3)) * (1 - (1 - u) ** 8)
        return Vector((x, y, -.004 + rim * (.012 + .01 * wave * u)))
    for turn in (0, pi):
        with p.at(rot=(0, 0, turn)):
            p.surf(f, 6, 6, m.kilim(field, border, accent, w / 2, d), hi=8, size=(w / 2, d), share='half', crease=80)
    return p


def rug_red():
    return rug('rug_red', '8a3528', '2f3d4a', 'd2bd8c')


def rug_teal():
    return rug('rug_teal', '39686a', '6f2f26', 'd2bd8c')


def rug_cream():
    return rug('rug_cream', 'b3a07a', '7a3529', '3b4f5c')


def blanket():
    """Folded wool blanket."""
    p = Prop('blanket', cage=.02, density=.7)
    w, d = .62, .44
    for k in range(3):
        z0, t = k * .034, .036

        def f(u, v, z0=z0, k=k):
            a = tau * u
            c, s = cos(a), sin(a)
            x = (v - .5) * (w - k * .012)
            y = (abs(c) ** .3 * (1 if c > 0 else -1)) * (d / 2 - .006 * k)
            sag = .004 * k * sin(x * 9)
            return Vector((x, y, z0 + t / 2 + sag + abs(s) ** .7 * (1 if s > 0 else -1) * t / 2))
        p.surf(f, 10, 3, m.weave('6d7f78' if k % 2 else '5f726c', .006, .25, .5), hi=6, close_u=True,
               caps=(True, True), size=(1, w), crease=70)
    for x in (-.24, -.2, .2, .24):
        p.line([(x, -.2, .16), (x, .2, .16)], .018, m.cloth('c9b98f', .25), (0, 0, -1))
    return p


ALL = [manhole_cover, gully_grate, bulb_cord, bulb_holder, bulb_glass, work_light, work_light_lens,
       aerial_mast, aerial_head, insulator, wall_shelf, workbench, shop_counter, sheet_tin, sheet_ply,
       sheet_boards, cushion_red, cushion_teal, cushion_cream, rug_red, rug_teal, rug_cream, blanket]
