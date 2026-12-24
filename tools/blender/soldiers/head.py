"""Heads: sculpted face, wraps, balaclava, helmets, eyewear and headsets."""
import numpy as np
from forms import Sculpt, Shape, box, ellipsoid, refine, spline, tube
from player_arms.sculpt import MM, fbm, noise, smoothstep
from rig import chain, rigid, unit
from surfaces import Dress, camouflage, rounded

EYE = np.array([.0315, 1.668, .0715])
RUBBER = (.018, .018, .019)


def _both(shape, *args, **kwargs):
    """The same form on both sides of the face."""
    def flip(v):
        v = np.array(v, float)
        v[..., 0] *= -1
        return v
    return [shape(args[0], *args[1:], **kwargs), shape(flip(args[0]), *args[1:], **kwargs)]


def skull():
    field = Sculpt(np.array([-.13, 1.42, -.15]), np.array([.13, 1.86, .16]), .0022)
    field.data += .2
    groups = [([ellipsoid((0, 1.700, -.010), (.077, .097, .097)), ellipsoid((0, 1.642, .026), (.062, .078, .060))], .030),
              ([tube([(-.057, 1.632, -.004), (-.046, 1.588, .036), (0, 1.572, .064), (.046, 1.588, .036), (.057, 1.632, -.004)], .017, steps=3)], .022),
              ([tube([(0, 1.40, -.020), (0, 1.50, -.014), (0, 1.60, -.014)], [.066, .056, .056], steps=2)], .020),
              (_both(tube, [(.020, 1.47, .030), (.044, 1.54, .010), (.060, 1.615, -.018)], .012), .012),
              (_both(ellipsoid, (.043, 1.643, .058), (.022, .014, .021)), .016),
              ([tube([(-.050, 1.688, .058), (-.022, 1.690, .081), (.022, 1.690, .081), (.050, 1.688, .058)], .0085, steps=3)], .014),
              ([ellipsoid((0, 1.607, .078), (.029, .021, .017)), ellipsoid((0, 1.574, .078), (.019, .013, .014))], .012),
              ([tube([(0, 1.682, .086), (0, 1.660, .098), (0, 1.642, .1075)], [.0075, .0085, .0105], steps=2)], .009),
              (_both(ellipsoid, (.0115, 1.636, .0945), (.0078, .0070, .0100)), .005),
              ([tube([(-.024, 1.608, .086), (-.009, 1.6125, .0965), (.009, 1.6125, .0965), (.024, 1.608, .086)], .0042, steps=3),
                tube([(-.022, 1.606, .086), (0, 1.6015, .0965), (.022, 1.606, .086)], .0050, steps=4)], .0035),
              (_both(tube, [(.075, 1.672, .004), (.086, 1.690, -.012), (.089, 1.672, -.024), (.083, 1.645, -.014), (.076, 1.632, .002)], [.0055, .0060, .0062, .0058, .0065], steps=3), .005),
              (_both(ellipsoid, (.079, 1.660, -.006), (.006, .020, .013)), .006)]
    for shapes, blend in groups:
        for shape in shapes:
            field.add(shape, blend)
    for shape in _both(ellipsoid, (.0320, 1.6685, .0960), (.0165, .0095, .0140)):
        field.cut(shape, .010)
    for shape in _both(ellipsoid, EYE, (.0152, .0150, .0152)):
        field.add(shape, .0045)
    for shape in _both(ellipsoid, EYE + [0, -.0014, .0135], (.0126, .0039, .0080)):
        field.cut(shape, .0015)
    for shape in _both(ellipsoid, (.0055, 1.6325, .0985), (.0038, .0026, .0060)):
        field.cut(shape, .002)
    return field


def face(look, field, seed, triangles=1500):
    s, = refine(field.mesh(1, lambda v: v[:, 1] > 1.47))
    p = s.v.copy()
    x, y, z = p.T
    ax = np.abs(x)
    d = Dress(s, look['skin'], .52)
    blush = np.exp(-(((ax - .042) / .020) ** 2 + ((y - 1.640) / .018) ** 2)) + np.exp(-((x / .014) ** 2 + ((y - 1.643) / .014) ** 2)) * (z > .08)
    d.color = d.color * (1 + blush[:, None] * [.10, -.12, -.10])
    socket = np.exp(-(((ax - .031) / .020) ** 2 + ((y - 1.664) / .013) ** 2)) * (z > .04)
    d.color = d.color * (1 - .30 * socket)[:, None]
    lips = np.exp(-(((y - 1.6065) / .0060) ** 2)) * smoothstep(.026, .018, ax) * (z > .075)
    d.tint(lips * .55, np.asarray(look['skin']) * [.80, .52, .50], .42)
    # Jaw stubble, brows and the hairline are short dark strokes over the skin.
    strands = noise(p, (.0011, .0045, .0011), seed + 3) * .5 + .5
    jaw = smoothstep(1.632, 1.612, y + .10 * np.maximum(.05 - z, 0)) * smoothstep(1.545, 1.560, y) * (1 - lips)
    d.tint(jaw * (.35 + .5 * strands) * look['beard'], look['hair'], .75)
    d.h += jaw * strands * look['beard'] ** 2 * 3.5 * MM
    brow = np.exp(-(((y - 1.6885 - .10 * (ax - .030) * (ax < .042)) / .0042) ** 2)) * smoothstep(.010, .016, ax) * smoothstep(.054, .046, ax) * (z > .05)
    d.tint(np.clip(brow * (.55 + .8 * strands), 0, .92), look['hair'], .7)
    d.h += brow * strands * 1.2 * MM
    hair = smoothstep(.0, .008, (y - 1.735) + .55 * (.045 - z)) * (1 - np.exp(-((ax - .083) / .010) ** 2) * (y < 1.70))
    d.tint(np.clip(hair * (.5 + .6 * strands), 0, .95), look['hair'], .75)
    # Creases: nasolabial, forehead, crow's feet.
    fold = np.where(z > .05, ax - (.020 + .55 * np.clip(1.634 - y, 0, .04)), 1)
    d.groove(np.where((y < 1.636) & (y > 1.596), fold, 1), .8 * MM, .0018)
    for k in range(3):
        d.groove(np.where((z > .05) & (ax < .036), y - 1.712 - k * .010 - .002 * np.cos(x * 90), 1), .45 * MM, .0014)
    d.h += .16 * MM * noise(p, .0016, seed + 4) + .30 * MM * fbm(p, .010, 3, seed + 5)
    d.color = d.color * (1 + .09 * fbm(p, .012, 3, seed + 6) + .05 * noise(p, .0022, seed + 7))[:, None]
    grime = smoothstep(-.1, .5, fbm(p, .035, 3, seed + 8)) * .22
    d.tint(grime, (.16, .11, .07), .7)
    d.finish()
    d.rough = np.clip(d.rough + .10 * noise(p, .006, seed + 9) - .08 * (np.exp(-(x / .012) ** 2) * (z > .08)), .3, 1)
    weights = lambda q: chain(q, ['Spine2', 'Neck', 'Head'], (.02, .030))
    return weights, d, triangles


def eyes(look, seed):
    parts = []
    s = Sculpt.of([ellipsoid(EYE, (.0128,) * 3)], .0011, .001, .004).mesh(2)
    d = Dress(s, (.62, .56, .50), .12)
    gaze = unit([-.06, -.02, 1])
    q = (s.v - EYE) / .0128
    r = np.linalg.norm(q - gaze * (q @ gaze)[:, None], axis=1) + 2 * (q @ gaze < 0)
    d.tint(smoothstep(.50, .44, r), look['iris'], .06)
    d.tint(smoothstep(.53, .47, r) * smoothstep(.40, .46, r), (.02, .015, .01), .06)
    d.tint(smoothstep(.21, .17, r), (.003, .003, .003), .05)
    d.color = d.color * (1 - .35 * smoothstep(.55, 1., r))[:, None]
    parts.append(d.part('Eye', rigid('Head'), 60, mirrored=True, hide=lambda p: p[:, 2] < EYE[2] + .003))
    return parts


def _follow(field, offset, half, region, low, high):
    """A layer over the head `field` between offsets, limited by `region`."""
    def distance(x, y, z):
        x, y, z = np.broadcast_arrays(x, y, z)
        d = np.abs(field.sample(np.stack([x.ravel(), y.ravel(), z.ravel()], 1)).reshape(x.shape) - offset) - half
        return np.maximum(d, region(x, y, z))
    return Shape(low, high, distance)


def _ring(centre, rx, rz, r, tilt=0., roll=0., seed=0, flat=1.):
    """A slack roll of cloth around the neck or head."""
    a = np.linspace(0, 2 * np.pi, 25)
    wobble = .0035 * np.sin(a * 3 + seed) + .0025 * np.sin(a * 5 + seed * 2.3)
    p = np.stack([np.sin(a) * (rx + wobble), np.cos(a) * tilt + np.sin(a) * roll + .004 * np.sin(a * 2 + seed), np.cos(a) * (rz + wobble)], 1)
    girth = r * (1 + .22 * np.sin(a * 2 + seed * 1.7))
    return tube(p + centre, girth * flat, girth, side=(0, 1, 0), near=.03)


def scarf(look, field, seed, cover):
    """Shemagh wrapped around the neck; `cover` pulls it over nose and mouth."""
    rings = [_ring((0, 1.492, -.004), .088, .086, .021, -.012, .004, seed + 1, 1.2), _ring((0, 1.520, .002), .079, .083, .019, -.010, -.006, seed + 2, 1.15),
             _ring((0, 1.545, .008), .070, .078, .017, -.006, .006, seed + 3, 1.1)]
    out = Sculpt(np.array([-.15, 1.42, -.14]), np.array([.15, 1.70, .17]), .0024)
    for ring in rings:
        out.add(ring, .010)
    if cover:
        top = lambda x, y, z: y - (1.650 - .55 * np.maximum(.045 - z, 0) * (z > -.04) - .040 * (z <= -.04)) + .10 * np.abs(x) * (z > .05)
        out.add(_follow(field, .0055, .0035, lambda x, y, z: np.maximum(top(x, y, z), 1.50 - y), (-.11, 1.48, -.13), (.11, 1.67, .13)), .012)
        for k, (y0, r) in enumerate(((1.585, .0085), (1.612, .0070))):
            line = [(-.080, y0 + .022, -.03), (-.070, y0 + .010, .035), (-.036, y0 - .002, .080), (0, y0, .100), (.036, y0 + .005, .080), (.070, y0 + .014, .035), (.080, y0 + .018, -.03)]
            out.add(tube(field.seat(spline(np.array(line), 4), .008), r * 1.6, r * .8, side=(0, 1, 0), near=.03), .010)
    # Loose end tucked over the collar.
    out.add(tube([(.040, 1.512, .070), (.052, 1.478, .098), (.058, 1.445, .110), (.060, 1.425, .112)], [.022, .030, .032, .026], [.013, .011, .009, .006], steps=3, near=.03), .012)
    s, = refine(out.mesh(3))
    p = s.v.copy()
    d = Dress(s, look['scarf'], .93)
    around = np.arctan2(p[:, 0], p[:, 2])
    flow = np.stack([around * .085, p[:, 1] + .012 * np.sin(around * 2 + seed), np.hypot(p[:, 0], p[:, 2])], 1)
    folds = noise(flow, (.050, .0085, .03), seed + 5) + .55 * noise(flow, (.030, .0045, .03), seed + 6)
    d.h += 2.6 * MM * folds
    d.crumple(p, .012, 1.0 * MM, seed + 7)
    if look.get('weave') is not None:
        # Woven check, printed on the cloth's own coordinates.
        u, v = flow[:, 0] / .0125, (flow[:, 1] + .3 * flow[:, 2]) / .0125
        check = ((np.floor(u) + np.floor(v)) % 2) * smoothstep(.10, .25, np.minimum(np.abs(u % 1 - .5), np.abs(v % 1 - .5)) + .12)
        d.tint(check * .75, look['weave'])
    d.finish().wear(seed + 8, .35, .42, scale=.0013, rounds=18).dust(seed + 9, look['dust'] * .8, low=0)
    weights = lambda q: chain(q, ['Spine2', 'Neck', 'Head'], (.022, .030))
    return [d.part('Scarf', weights, 1100, hide=lambda q: field.sample(q) < .0005)]


def headwrap(look, field, seed):
    """Cloth wound around the skull with a knot and tail at the back."""
    out = Sculpt(np.array([-.14, 1.55, -.20]), np.array([.14, 1.85, .14]), .0024)
    out.add(_follow(field, .009, .0050, lambda x, y, z: 1.705 - .10 * (z < 0) * .2 - y, (-.11, 1.68, -.13), (.11, 1.83, .12)), .004)
    for i, (y0, r, tilt, roll, grow) in enumerate(((1.712, .0125, .010, .012, .0), (1.722, .0120, .016, -.014, .002), (1.738, .0125, .010, .018, .000), (1.752, .0120, .020, -.010, -.006))):
        out.add(_ring((0, y0, -.009), .086 + grow, .100 + grow, r, tilt, roll, seed + i * 1.3, 1.45), .006)
    out.add(ellipsoid((.028, 1.700, -.118), (.021, .018, .016)), .008)
    out.add(tube([(.030, 1.695, -.122), (.042, 1.655, -.140), (.050, 1.605, -.142), (.046, 1.565, -.138)], [.012, .024, .030, .026], [.009, .007, .006, .0045], steps=3, near=.03), .006)
    out.add(tube([(.022, 1.692, -.124), (.010, 1.650, -.138), (.004, 1.612, -.136)], [.011, .021, .022], [.008, .006, .0045], steps=3, near=.03), .006)
    s, = refine(out.mesh(3))
    p = s.v.copy()
    d = Dress(s, look['wrap'], .93)
    around = np.arctan2(p[:, 0], p[:, 2] + .009)
    flow = np.stack([around * .095, p[:, 1] + .016 * np.sin(around + 1.2), np.hypot(p[:, 0], p[:, 2])], 1)
    d.h += 2.3 * MM * noise(flow, (.055, .0080, .04), seed + 5) + 1.3 * MM * noise(flow, (.035, .0042, .04), seed + 6)
    d.crumple(p, .012, .9 * MM, seed + 7)
    d.finish().wear(seed + 8, .35, .42, scale=.0013, rounds=18).dust(seed + 9, look['dust'] * .6, low=0)
    return [d.part('Headwrap', rigid('Head'), 1000, hide=lambda q: field.sample(q) < .001)]


def balaclava(look, field, seed):
    """Tight knit hood with an eye opening."""
    def region(x, y, z):
        eye = rounded(x, y - 1.672, .056, .0165, .014)
        return np.maximum(np.where(z > .02, .004 - eye, -1), 1.47 - y)
    out = Sculpt(np.array([-.13, 1.44, -.14]), np.array([.13, 1.83, .14]), .0024)
    out.add(_follow(field, .0030, .0026, region, (-.12, 1.45, -.13), (.12, 1.82, .13)), .001)
    out.add(_ring((0, 1.500, -.008), .072, .070, .015, -.006, .002, seed, 1.5), .010)
    out.add(_ring((0, 1.527, -.006), .066, .066, .012, -.004, -.004, seed + 1, 1.4), .010)
    s, = refine(out.mesh(3))
    p = s.v.copy()
    d = Dress(s, look['scarf'], .94)
    edge = np.where(p[:, 2] > .02, rounded(p[:, 0], p[:, 1] - 1.672, .056, .0165, .014) - .004, 1)
    d.h += 1.6 * MM * np.exp(-((edge - .003) / .003) ** 2)
    d.sew(edge - .0075, p[:, 0], np.asarray(look['scarf']) * 1.6)
    d.sew(np.where(p[:, 2] < 0, p[:, 0], 1), p[:, 1], np.asarray(look['scarf']) * 1.6)
    low = smoothstep(1.60, 1.53, p[:, 1])
    d.h += low * 2. * MM * noise(np.stack([np.arctan2(p[:, 0], p[:, 2]) * .07, p[:, 1], p[:, 2] * 0], 1), (.045, .007, 1), seed + 4)
    d.crumple(p, .014, .8 * MM, seed + 5)
    d.finish().wear(seed + 6, .3, .35, rounds=14).dust(seed + 7, look['dust'] * .5, low=0)
    weights = lambda q: chain(q, ['Spine2', 'Neck', 'Head'], (.02, .030))
    return [d.part('Balaclava', weights, 1100, pieces=lambda q: (q[:, 2] > -.005) * 1, hide=lambda q: field.sample(q) < .0008)]


def half_mask(look, field, seed):
    """Moulded ballistic mask over the jaw with louvred vents."""
    def region(x, y, z):
        top = 1.640 + .012 * np.exp(-(x / .02) ** 2) - .35 * np.maximum(.050 - z, 0)
        return np.maximum(np.maximum(y - top, 1.566 - .3 * np.maximum(.06 - z, 0) - y), -.004 - z)
    out = Sculpt(np.array([-.12, 1.53, -.03]), np.array([.12, 1.68, .15]), .0018)
    out.add(_follow(field, .0125, .0030, region, (-.11, 1.54, -.02), (.11, 1.67, .14)), .001)
    out.add(tube([(0, 1.644, .116), (0, 1.612, .1165), (0, 1.578, .102)], [.013, .017, .013], [.006, .0085, .008], steps=3), .012)
    for shape in _both(tube, [(.074, 1.632, .020), (.058, 1.606, .064), (.026, 1.590, .098)], .0055, steps=3, near=.03):
        out.add(shape, .010)
    s, = refine(out.mesh(2))
    p = s.v.copy()
    ax, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    d = Dress(s, look['hard'], .42)
    for k in range(4):
        slot = rounded(ax - .036 - k * .0088, y - 1.606 - k * .0035, .0024, .0125 - k * .0012, .002)
        cut = smoothstep(.0006, -.0006, slot) * (z > .02)
        d.h -= cut * 2.6 * MM
        d.color = d.color * (1 - .7 * cut)[:, None]
    for k in range(3):
        d.groove(np.where(ax < .012, y - 1.590 - k * .0085, 1), 1.2 * MM, .0014)
    bolt = np.where(z > 0, np.hypot(z - .030, y - 1.618) - .0050, 1)
    d.raise_(bolt, 1.4 * MM)
    d.groove(bolt + .003, .8 * MM, .0008)
    d.finish().wear(seed, .9, .3, scale=.0006, bleach=(.10, .10, .10), rounds=8).dust(seed + 1, look['dust'] * .7, low=0)
    return [d.part('Mask', rigid('Head'), 560, density=1.4, hide=lambda q: field.sample(q) < .006)]


SHELL, SHELL_AT = np.array([.1110, .1080, .1240]), np.array([0, 1.7130, -.0080])


def _rim(x, y, z):
    """High-cut edge: brow, over the ears, down to the nape. Positive below it."""
    ear = smoothstep(.062, .040, z) * smoothstep(-.082, -.052, z)
    return 1.7080 + .0320 * ear - .044 * smoothstep(-.050, -.085, z) * .82 - y


def helmet(look, seed):
    """High-cut ballistic helmet: shell, cover or paint, rails, shroud and hook-and-loop."""
    field = Sculpt(np.array([-.14, 1.64, -.155]), np.array([.14, 1.85, .15]), .0023)
    outer = ellipsoid(SHELL_AT, SHELL)
    field.add(Shape(outer.low, outer.high, lambda x, y, z: np.maximum(outer.distance(x, y, z), _rim(x, y, z))), .003)
    # Rolled edge trim.
    a = np.linspace(0, 2 * np.pi, 73)
    direction = np.stack([np.sin(a), np.zeros(73), np.cos(a)], 1)
    rim = SHELL_AT + direction * SHELL * .97
    for _ in range(12):
        level = _rim(rim[:, 0], 0, rim[:, 2])
        scale = np.sqrt(np.clip(1 - ((level - SHELL_AT[1]) / SHELL[1]) ** 2, .1, 1))
        rim = SHELL_AT + direction * SHELL * scale[:, None]
        rim[:, 1] = level
    field.add(tube(rim, .0042, near=.02), .003)
    field.cut(Shape(outer.low, outer.high, lambda x, y, z: outer.distance(x, y, z) + .0105), .003)
    s, = refine(field.mesh(2))
    p = s.v.copy()
    x, y, z = p.T
    ax = np.abs(x)
    inside = outer.distance(x, y, z) < -.0075
    covered = look['helmet'] == 'cover'
    color = camouflage(p * 1.0 + [.4, 0, .1], look['trousers'], 1.0, seed) if covered else np.ones((len(p), 1)) * np.asarray(look['shell'])
    d = Dress(s, color, .92 if covered else .62)
    edge = -_rim(x, y, z)
    arc = np.arctan2(x, z) * .115
    if covered:
        tone = np.asarray(look['trousers'][0]) * .8
        d.sew(edge - .010, arc, tone)
        for x0 in (.045,):
            seam = np.where(~inside, ax - x0 - .10 * np.maximum(y - 1.76, 0), 1)
            d.raise_(np.abs(seam) - .0035, .8 * MM)
            d.sew(seam - .003, z, tone)
        d.crumple(p, (.020, .014, .020), 1.5 * MM, seed + 1)
        d.crumple(p, .009, .7 * MM, seed + 2)
    else:
        for z0 in (-.075, .052):
            bolt = np.where(~inside, np.hypot(z - z0, y - 1.7475 - .012 * (z0 > 0)) - .0055, 1)
            d.tint(d.raise_(bolt, 1.6 * MM), (.05, .05, .052), .4, .6)
            d.groove(bolt + .0035, .9 * MM, .001)
        d.crumple(p, .004, .12 * MM, seed + 1)
        vent = np.where(ax < .05, np.minimum(np.abs(ax - .030) - .0025, 1) + (np.abs(z + .02) > .055), 1)
        d.h += smoothstep(.001, -.001, vent) * (y > 1.77) * 1.2 * MM
    # Hook-and-loop fields on crown and sides.
    loops = np.minimum(np.where(y > 1.775, rounded(x, z + .050, .024, .034, .006), 1), np.where((y < 1.80) & ~inside, rounded(z + .015, y - 1.775, .034, .013, .005), 1))
    pile = d.raise_(loops, 1.1 * MM)
    d.h += pile * .6 * MM * noise(p, .0022, seed + 3)
    d.tint(pile, np.asarray(look['patch_field']) * (1 if covered else .8), .97, 0)
    trim = smoothstep(.0065, .0045, np.abs(edge) * 1.)
    d.tint(trim * (0 if covered else 1), RUBBER, .75)
    d.tint(inside * 1., (.020, .019, .017), .95)
    d.finish()
    d.wear(seed + 4, .40 if covered else 1.0, .34, scale=.0011 if covered else .0006, bleach=(.03, .026, .02) if covered else (.12, .12, .12), rounds=20 if covered else 8)
    if not covered:
        scratch = smoothstep(.965, .995, 1 - np.abs(noise(p, (.030, .012, .050), seed + 6))) * smoothstep(.1, .4, noise(p, .025, seed + 7))
        d.tint(scratch * .8, (.20, .20, .19), .5)
    d.dust(seed + 5, look['dust'] * .8, low=0)
    parts = [d.part('Helmet', rigid('Head'), 1150, density=1.15,
                    pieces=lambda q: np.where(outer.distance(*q.T) < -.0075, 9, np.where(q[:, 1] > 1.785, 0, 1 + (q[:, 2] > -.008) + 2 * (q[:, 0] > 0))),
                    hide=lambda q: (outer.distance(*q.T) < -.006) & (q[:, 1] > 1.765))]
    # Rails, shroud, rear battery box and strobe.
    kit = Sculpt(np.array([-.14, 1.64, -.17]), np.array([.14, 1.85, .155]), .0019)
    for side in (-1, 1):
        rail = Shape((-.13, 1.72, -.09), (.13, 1.775, .06), lambda x, y, z, s=side: np.maximum(np.maximum(np.abs(outer.distance(x, y, z) - .0030) - .0050, rounded(z + .016, y - 1.7475 + .10 * (z + .016), .052, .0088, .004)), -x * s))
        kit.add(rail, .001)
    kit.add(Shape((-.03, 1.74, .08), (.03, 1.81, .14), lambda x, y, z: np.maximum(np.abs(outer.distance(x, y, z) - .0028) - .0045, rounded(np.broadcast_to(x, np.broadcast_shapes(x.shape, y.shape, z.shape)), y - 1.767, .0185, .0195, .004))), .001)
    kit.add(box((0, 1.766, .1080), (.0105, .0130, .0065), .002, np.array([[1, 0, 0], [0, .90, -.43], [0, .43, .90]])), .001)
    kit.add(box((0, 1.728, -.1395), (.034, .0185, .0115), .005, np.array([[1, 0, 0], [0, .98, .18], [0, -.18, .98]])), .002)
    kit.add(box((.030, 1.8165, .012), (.011, .0065, .018), .004), .002)
    cable = [(.030, 1.735, -.138), (.052, 1.768, -.112), (.056, 1.795, -.065), (.040, 1.813, -.012)]
    kit.add(tube(cable, .0024, steps=5, near=.01), .001)
    s, = refine(kit.mesh(1))
    x, y, z = s.v.T.copy()
    d = Dress(s, look['hard'], .5)
    for k in range(5):
        d.groove(np.where((np.abs(x) > .09), z + .054 - k * .019, 1), 1.0 * MM, .0018)
    d.groove(np.where(np.abs(x) > .09, y - 1.7475 + .10 * (z + .016), 1), 1.3 * MM, .0020)
    d.finish().wear(seed + 8, .8, .3, scale=.0005, bleach=(.09, .09, .085), rounds=8).dust(seed + 9, look['dust'] * .6, low=0)
    parts.append(d.part('HelmetKit', rigid('Head'), 520, hide=lambda q: outer.distance(*q.T) < -.001))
    return parts


def chin_strap(look, field, seed, offset):
    parts = []
    lines = [[(.094, 1.722, .030), (.082, 1.672, .036), (.070, 1.618, .040), (.044, 1.580, .056), (0, 1.560, .072)],
             [(.092, 1.712, -.058), (.084, 1.668, -.022), (.073, 1.622, .030)]]
    shapes = []
    for line in lines:
        points = field.seat(spline(np.array(line), 5), offset, 3)
        points[0] = line[0]
        normal, tangent = field.gradient(points), np.gradient(points, axis=0)
        for side in (1, -1):
            flip = np.array([side, 1, 1])
            shapes.append(tube(points * flip, .0085, .0018, side=np.cross(tangent, normal) * flip, power=3, near=.01))
    shapes.append(ellipsoid(field.seat([(0, 1.560, .072)], offset)[0], (.022, .0125, .0065)))
    s, = refine(Sculpt.of(shapes, .0020, .001, .01).mesh(2))
    d = Dress(s, np.asarray(look['gear']) * .7, .88)
    d.finish().wear(seed, .3, .3).dust(seed + 1, look['dust'] * .5, low=0)
    return [d.part('ChinStrap', rigid('Head'), 420)]


def headset(look, seed):
    """Over-ear hearing protection with a boom microphone; the cups are mirrored."""
    c = np.array([.0935, 1.656, -.012])
    axes = np.array([[0, .10, 1.], [0, 1, -.10], [-1, 0, 0]])
    s, = refine(Sculpt.of([box(c, (.0275, .0365, .0130), .011, axes), box(c - [.012, 0, 0], (.0310, .0400, .0070), .006, axes), box(c + [.0115, .004, 0], (.0150, .0220, .0035), .003, axes),
                           tube([c + [.004, .034, 0], c + [.004, .066, -.004]], .0055, .0030, side=(0, 0, 1))], .0018, .003).mesh(2))
    d = Dress(s, look['headset'], .55)
    q = s.v - c
    d.tint(smoothstep(-.004, -.008, q[:, 0]), RUBBER, .85)
    d.groove(q[:, 0] + .005, 1.1 * MM, .0013)
    d.groove(np.where(q[:, 0] > .008, rounded(q[:, 2], q[:, 1] - .004, .011, .017, .003), 1), .8 * MM, .001)
    d.finish().wear(seed, .6, .3, scale=.0006, rounds=8).dust(seed + 1, look['dust'] * .5, low=0)
    parts = [d.part('EarCup', rigid('Head'), 230, mirrored=True)]
    boom = [(.106, 1.636, .006), (.101, 1.612, .040), (.080, 1.596, .080), (.048, 1.596, .110)]
    s = Sculpt.of([tube(boom, .0023, steps=5, near=.01), ellipsoid(np.array(boom[-1]) + [-.004, 0, .001], (.0105, .0065, .0065))], .0013, .002).mesh(1)
    d = Dress(s, RUBBER, .8).finish()
    return parts + [d.part('Microphone', rigid('Head'), 90)]


def goggles(look, seed, parked):
    """Ballistic goggles: worn over the eyes or parked on the helmet."""
    tilt = .52 if parked else .03
    c = np.array([0, 1.752, .1235]) if parked else np.array([0, 1.671, .1010])
    axes = np.array([[1, 0, 0], [0, np.cos(tilt), -np.sin(tilt)], [0, np.sin(tilt), np.cos(tilt)]])
    bow = 5.2
    frame = Sculpt.of([box(c, (.079, .0365, .0170), .014, axes, bow=bow)], .0019, .004)
    if not parked:
        frame.cut(ellipsoid((0, 1.632, .098), (.019, .021, .035)), .006)
    frame.cut(box(c + axes[2] * .017, (.0675, .0265, .0100), .009, axes, bow=bow), .002)
    s, = refine(frame.mesh(2))
    d = Dress(s, look['frame'], .55)
    u, v, w = ((s.v - c) @ axes.T).T
    w = w + bow * u * u
    d.groove(np.where(w < .010, w + .003, 1), 1.0 * MM, .0014)
    d.groove(w + .010, 1.2 * MM, .0018)
    for k in range(-4, 5):
        d.groove(np.where((np.abs(v) > .031) & (np.abs(w) < .008), u - k * .014, 1), 1.2 * MM, .0024)
    d.tint(smoothstep(-.009, -.012, w), RUBBER, .95)
    d.finish().wear(seed, .5, .3, scale=.0006, rounds=8).dust(seed + 1, look['dust'] * .7, low=0)
    parts = [d.part('Goggles', rigid('Head'), 520)]
    s, = refine(Sculpt.of([box(c + axes[2] * .0085, (.0690, .0280, .0022), .002, axes, bow=bow)], .0019, .001).mesh(3))
    d = Dress(s, look['lens'], .07)
    p = s.v
    smear = smoothstep(.05, .5, fbm(p, (.020, .012, .02), 3, seed + 2))
    d.rough = d.rough + .16 * smear
    d.tint(.10 * smear + .22 * smoothstep(.045, .068, np.abs((p - c) @ axes[0])), (.30, .23, .15))
    d.finish()
    parts.append(d.part('GoggleLens', rigid('Head'), 150))
    # Elastic strap follows the helmet, or the head when there is none.
    outer = ellipsoid(SHELL_AT, SHELL + .003)
    a = np.linspace(.62, 2 * np.pi - .62, 40)
    height = np.interp(np.abs(a - np.pi), [0, 1.2, 2.55], [1.716, 1.744 if parked else 1.728, c[1] + (.004 if parked else .006)])
    scale = np.sqrt(np.clip(1 - ((height - SHELL_AT[1]) / SHELL[1]) ** 2, .1, 1))
    line = np.stack([np.sin(a) * (SHELL[0] + .003) * scale, height, SHELL_AT[2] + np.cos(a) * (SHELL[2] + .003) * scale], 1)
    ends = c + axes[0] * np.array([[.076], [-.076]]) - axes[2] * bow * .076 ** 2
    line = np.concatenate([ends[:1], line, ends[1:]])
    s, = refine(Sculpt.of([tube(line, .0125, .0018, side=(0, 1, 0), power=3, near=.012)], .0022, .001).mesh(2))
    d = Dress(s, np.asarray(look['gear']) * .55, .9)
    d.finish().wear(seed + 3, .3, .3).dust(seed + 4, look['dust'] * .5, low=0)
    return parts + [d.part('GoggleStrap', rigid('Head'), 330)]


def shades(look, seed):
    """Wrap-around shooting glasses."""
    bow = 6.0

    def ahead(x, y, z):
        return z - .1130 + bow * x * x + 7 * (y - 1.6720) ** 2

    def lenses(x, y, z):
        """Two swept lenses that meet over the nose, domed both ways."""
        across, down = (np.abs(x) - .0350) / .0330, (y - 1.6690 - .10 * (np.abs(x) - .035)) / .0205
        shape = ((np.abs(across) ** 2.7 + np.abs(down) ** 2.7) ** (1 / 2.7) - 1) * .0205
        bridge = rounded(x, y - 1.6800, .0200, .0062, .004)
        return np.maximum(np.minimum(shape, bridge), np.abs(ahead(x, y, z)) - .0022)
    s, = refine(Sculpt.of([Shape((-.075, 1.640, .070), (.075, 1.700, .122), lenses)], .0013, .001).mesh(3))
    d = Dress(s, look['lens'], .06)
    smear = smoothstep(.05, .5, fbm(s.v, .014, 3, seed + 2))
    d.rough = d.rough + .14 * smear
    d.finish()
    parts = [d.part('Lens', rigid('Head'), 190, hide=lambda q: ahead(*q.T) < -.0005)]
    temple = [(.0655, 1.681, .0865), (.0785, 1.681, .056), (.0835, 1.677, .010), (.0850, 1.668, -.022)]
    brow = [(x, 1.6885, .1135 - bow * x * x) for x in np.linspace(-.066, .066, 9)]
    s = Sculpt.of([*_both(tube, temple, .0050, .0022, side=(0, 1, 0), steps=3, near=.01), tube(brow, .0036, .0030, side=(0, 1, 0), near=.01), ellipsoid((0, 1.660, .1065), (.009, .008, .006))], .0014, .002).mesh(1)
    d = Dress(s, RUBBER, .5).finish().wear(seed, .4, .2, scale=.0005)
    return parts + [d.part('Frame', rigid('Head'), 210)]


def head(style, look, seed):
    """Jobs for one variant's head, sharing its anatomy."""
    field = skull()
    buried = {'vanguard': lambda q: (field.sample(q) > -9) & ((q[:, 1] < 1.632) | (q[:, 1] > 1.735) | ((np.abs(q[:, 0]) < .062) & (q[:, 2] > .055))),
              'breacher': lambda q: ~((np.abs(q[:, 0]) < .064) & (np.abs(q[:, 1] - 1.672) < .026) & (q[:, 2] > .02)),
              'irregular': lambda q: (q[:, 1] > 1.722) | (q[:, 1] < 1.50)}[style]

    def skin():
        weights, d, triangles = face(look, field, seed, {'vanguard': 420, 'breacher': 700, 'irregular': 1500}[style])
        return d.part('Face', weights, triangles, density=1.35, pieces=lambda q: (q[:, 2] > -.004) * 1, hide=buried)
    jobs = [skin]
    if style == 'vanguard':
        jobs += [lambda: scarf(look, field, seed + 20, True), lambda: helmet(look, seed + 40), lambda: headset(look, seed + 60), lambda: goggles(look, seed + 80, False),
                 lambda: chin_strap(look, field, seed + 90, .0135)]
    elif style == 'breacher':
        jobs += [lambda: eyes(look, seed + 10), lambda: balaclava(look, field, seed + 20), lambda: half_mask(look, field, seed + 30), lambda: helmet(look, seed + 40),
                 lambda: headset(look, seed + 60), lambda: goggles(look, seed + 80, True), lambda: chin_strap(look, field, seed + 90, .0165)]
    else:
        jobs += [lambda: scarf(look, field, seed + 20, False), lambda: headwrap(look, field, seed + 40), lambda: shades(look, seed + 60)]
    return jobs
