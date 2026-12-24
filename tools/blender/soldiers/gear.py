"""Load-bearing kit: carriers, chest rigs, pouches, belts, pads and holsters."""
import numpy as np
from forms import Sculpt, Shape, box, cylinder, ellipsoid, refine, spline, tube
from player_arms.sculpt import MM, noise, smoothstep
from rig import J, NAMES, chain, rigid, sleeve, spine, unit
from surfaces import Dress, outline, rounded

THREAD = 1.25


def shell(form, offset, half, region, low, high):
    """A layer that follows the clothed body at `offset`, bounded by the `region` distance."""
    def distance(x, y, z):
        x, y, z = np.broadcast_arrays(x, y, z)
        r = region(x, y, z)
        out = np.full(x.shape, .05, np.float32)
        near = r < .02
        if near.any():
            d = np.abs(form.sample(np.stack([x[near], y[near], z[near]], 1)) - offset) - half
            q = np.stack([d + .002, r[near] + .002])
            out[near] = np.linalg.norm(np.maximum(q, 0), axis=0) + np.minimum(q.max(0), 0) - .002
        return out
    return Shape(low, high, distance)


def at_centre(weights, centre):
    """Move as one solid, with the weights of a single point."""
    row = weights(np.asarray(centre, float)[None])
    return lambda p: np.repeat(row, len(p), 0)


def yaw(angle, pitch=0.):
    """Axes rows of a frame facing `angle` around the body, tilted by `pitch`."""
    out = np.array([np.sin(angle) * np.cos(pitch), np.sin(pitch), np.cos(angle) * np.cos(pitch)])
    side = np.array([np.cos(angle), 0, -np.sin(angle)])
    return np.stack([side, np.cross(out, side), out])


def molle(d, u, v, live, pitch=.038):
    """Rows of webbing with bar tacks, on fabric coordinates."""
    row = np.abs((v / pitch) % 1 - .5) * pitch - .0125
    on = smoothstep(.0012, -.0012, row) * live
    tack = np.abs((u / pitch) % 1 - .5) * pitch
    d.h += on * (2.0 * MM - 1.5 * MM * smoothstep(.0042, .0022, tack))
    d.groove(row - .001, .8 * MM * live, .0012)
    d.color = d.color * (1 - .10 * on)[:, None]
    return on


def pouch(name, centre, half, look, seed, axes=np.eye(3), style='flap', weights=spine, triangles=120, color=None, inserts=0):
    """One sewn pouch. Styles: `flap` closes with a strap, `open` shows magazines, `zip` has a zipper."""
    centre, half = np.asarray(centre, float), np.asarray(half, float)

    def at(u, v, w):
        return centre + np.array([u, v, w]) @ axes
    shapes = [box(centre, half, .007, axes)]
    if style == 'flap':
        shapes.append(box(at(0, half[1] * .62, .0016), half * [1.02, .40, 1] + [.001, .002, .0022], .006, axes))
    field = Sculpt.of(shapes, .0024, .0015, .012)
    field.add(ellipsoid(at(0, -half[1] * .15, half[2] * .55), half * [.88, .74, .62], axes), .010)
    s, = refine(field.mesh(2))
    local = (s.v - centre) @ axes.T
    u, v, w = local.T
    base = np.asarray(look['gear'] if color is None else color)
    d = Dress(s, base, .86)
    thread = base * THREAD
    front = smoothstep(.0, .004, w - half[2] * .35)
    around = np.where(np.abs(u) > half[0] * .9, w, u)
    if style == 'flap':
        lip = half[1] * .22
        d.groove(v - lip + .001, 1.8 * MM * (w > -half[2] * .8), .0022)
        d.sew(v - lip - .006, around, thread)
        strap = np.abs(u) - .0125
        d.raise_(np.maximum(strap, -v - half[1] * .55), 1.6 * MM * front)
        d.sew(np.where(v < lip, strap + .003, 1), v, thread, front)
        d.tint(smoothstep(.001, -.001, np.maximum(strap, np.abs(v + half[1] * .30) - .008)) * front, base * .55, .9)
    elif style == 'open':
        rim = half[1] - .010
        d.sew(v - rim, around, thread)
        d.sew(v - rim + .008, around, thread)
        molle(d, u, v + half[1] * .1, front * smoothstep(half[0] - .002, half[0] - .006, np.abs(u)) * (v < half[1] * .45))
        d.groove(np.where(front > .5, u, 1), .5 * MM, .001)
    else:
        rail = np.abs(v - half[1] * .55)
        d.h += (rail < .0045) * .9 * MM * np.abs(np.sin(around / .0022 * np.pi)) - .6 * MM * np.exp(-((rail - .0055) / .001) ** 2)
        d.tint(smoothstep(.005, .004, rail), base * .35, .5)
        edge = rounded(u, v + half[1] * .22, half[0] * .82, half[1] * .55, .006)
        d.raise_(edge, 1.6 * MM * front)
        d.sew(edge + .004, outline(u, v + half[1] * .22, half[0] * .82, half[1] * .55), thread, front)
    side = np.abs(np.abs(u) - half[0]) < .004
    d.sew(np.where(side, w + half[2] * .55, 1), v, thread)
    d.crumple(s.v, .013, 1.0 * MM, seed)
    d.crumple(s.v, .040, 2.2 * MM, seed + 1)
    d.finish().wear(seed + 2, .45, .32, scale=.0010, rounds=14).dust(seed + 3, look['dust'])
    parts = [d.part(name, at_centre(weights, centre), triangles)]
    for i in range(inserts):
        parts.append(magazine_top(f'{name}_mag{i}', at(0, half[1] + .010, (i - (inserts - 1) / 2) * .024), axes, look, seed + 5 + i, at_centre(weights, centre)))
    return parts


def magazine_top(name, centre, axes, look, seed, weights):
    steel = look['weapon'] == 'ak'
    field = Sculpt.of([box(centre, (.0290, .030, .0105), .003, axes), box(np.asarray(centre) + axes[1] * .028, (.0310, .005, .0125), .002, axes)], .0014, .001)
    s = field.mesh(1)
    u, v, w = ((s.v - centre) @ axes.T).T
    d = Dress(s, (.030, .031, .033) if steel else (.040, .038, .034), .42 if steel else .55, .9 if steel else 0)
    for x0 in (-.013, 0, .013):
        d.groove(np.where(v < .02, u - x0, 1), .9 * MM, .0018)
    d.finish().wear(seed, .22, .2, scale=.0005, bare=(.30, .29, .27) if steel else None)
    return d.part(name, weights, 44)


def carrier(look, form, seed):
    """Plate carrier: curved plate bags, elastic cummerbund, padded shoulders, webbing and a drag handle."""
    bow, heavy = .8, look['heavy']
    grow = .006 if heavy else 0
    front, back = np.array([0, 1.268, .146]), np.array([0, 1.272, -.137])

    def corners(shape, sign):
        """Shooter's cut: slanted upper corners."""
        def distance(x, y, z):
            return np.maximum(shape.distance(x, y, z), (np.abs(x) * .80 + (y - 1.268) * .60 - .165) * .95)
        return Shape(shape.low, shape.high, distance)
    height = .158 + grow
    shapes = [corners(box(front, (.138, height, .0165 + grow / 2), .009, bow=bow), 1),
              corners(box(back, (.138, height, .0165 + grow / 2), .009, axes=np.diag([-1, 1, -1]), bow=bow), -1),
              shell(form, .013, .0065, lambda x, y, z: np.abs(y - 1.178) - (.062 if heavy else .052), (-.24, 1.09, -.2), (.24, 1.26, .2))]
    for side in (-1, 1):
        shapes.append(shell(form, .009, .008, lambda x, y, z, s=side: np.maximum(np.abs(x * s - .088) - .027 - .25 * np.abs(z) * (np.abs(z) < .1), 1.34 - y),
                            (-.15, 1.32, -.17), (.15, 1.56, .17)))
    field = Sculpt.of(shapes, .0027, .006, .015)
    handle = [(-.034, 1.405, -.150), (-.026, 1.428, -.166), (.026, 1.428, -.166), (.034, 1.405, -.150)]
    field.add(tube(handle, .0125, .0030, side=(0, 1, .5), steps=4, power=3), .002)
    s, = refine(field.mesh(2))
    p = s.v.copy()
    base = np.asarray(look['gear'])
    d = Dress(s, base, .87)
    x, y, z = p.T
    facing = np.abs(d.up[:, 2])
    plate = rounded(x, y - 1.268, .138, height, .012)
    panel = smoothstep(.55, .8, facing) * (np.abs(z) > .105) * smoothstep(.001, -.002, plate + .004)
    slant = np.abs(x) * .80 + (y - 1.268) * .60 - .165
    # Front admin field, then webbing rows down to the hem.
    loop = np.where(z > 0, rounded(x, y - 1.372, .080, .030, .003), 1)
    on = d.raise_(np.where(panel > .5, loop, 1), 1.0 * MM)
    d.h += on * .5 * MM * noise(p, .0024, seed + 1)
    d.tint(on, base * .72, .97)
    rows = panel * smoothstep(-.004, -.010, slant) * ((y < 1.335) | (z < 0))
    molle(d, x, y - 1.128, rows)
    d.sew(np.where(panel > .1, plate + .0055, 1), outline(x, y - 1.268, .138, height), base * THREAD)
    d.sew(np.where(panel > .1, slant + .005, 1), y, base * THREAD)
    # Cummerbund webbing runs around the ribs.
    ribs = smoothstep(.12, .135, np.abs(x)) * (np.abs(y - 1.178) < .050) * (np.abs(z) < .115)
    molle(d, z, y - 1.128, ribs)
    # Shoulder pads: stitched binding and a tunnel for hose and cable.
    top = smoothstep(1.435, 1.455, y) * (np.abs(x) > .05)
    d.sew(np.abs(np.abs(x) - .088) - .021, z, base * THREAD, top)
    d.h += top * 1.8 * MM * np.cos(np.clip(z / .036, -1.5, 1.5) * 3) * smoothstep(.024, .016, np.abs(np.abs(x) - .088))
    d.crumple(p, .016, .8 * MM, seed + 2)
    d.crumple(p, .055, 2.4 * MM, seed + 3)
    d.finish().wear(seed + 4, .45, .34, scale=.0011, rounds=16).dust(seed + 5, look['dust'])
    inside = lambda q: form.sample(q) < .004
    part = d.part('Carrier', spine, 1500, hide=inside)
    parts = [part]
    # Patch over the admin field.
    patch = Sculpt.of([box((-.030, 1.372, .166 + grow), (.032, .016, .0022), .002, bow=bow)], .0011, .001).mesh(1)
    e = Dress(patch, (.055, .055, .05), .85)
    u, v = patch.v[:, 0] + .030, patch.v[:, 1] - 1.372
    mark = np.minimum(np.abs(np.abs(u) * .7 - v - .001) - .0022, np.hypot(u, v + .008) - .003)
    e.tint(e.raise_(np.where(np.abs(u) < .012, mark, 1), .5 * MM), look['badge_color'], .8)
    e.sew(rounded(u, v, .032, .016, .002) + .002, outline(u, v, .032, .016), (.09, .09, .08))
    e.finish()
    return parts + [e.part('Patch', at_centre(spine, (0, 1.37, .16)), 24)]


def chest_rig(look, form, seed):
    """Low chest rig: a quilted panel on an H harness, for a lighter silhouette."""
    shapes = [shell(form, .010, .0055, lambda x, y, z: np.maximum(np.abs(y - 1.215) - .078, .02 - z + .35 * np.abs(x) * 0), (-.22, 1.12, 0), (.22, 1.31, .2)),
              shell(form, .009, .0035, lambda x, y, z: np.abs(y - 1.170 + .03 * (z < 0)) - .017, (-.24, 1.09, -.2), (.24, 1.22, .2))]
    for side in (-1, 1):
        def strap(x, y, z, s=side):
            lean = .098 - .028 * smoothstep(.02, -.13, z)
            return np.maximum(np.abs(x * s - lean) - .019, 1.17 - y)
        shapes.append(shell(form, .009, .0045, strap, (-.16, 1.15, -.19), (.16, 1.55, .19)))
    field = Sculpt.of(shapes, .0026, .003, .012)
    s, = refine(field.mesh(2))
    p = s.v.copy()
    x, y, z = p.T
    base = np.asarray(look['gear'])
    d = Dress(s, base, .88)
    front = (z > .06) & (y < 1.29) & (y > 1.14)
    arc = np.arctan2(x, z) * .14
    quilt = np.minimum(np.abs((arc / .038 + .5) % 1 - .5), 1) * .038
    d.groove(np.where(front, quilt, 1), 1.1 * MM, .002)
    d.sew(np.where(front, np.abs(y - 1.215) - .073, 1), arc, base * THREAD)
    straps = (y > 1.29) | (z < 0)
    lean = .098 - .028 * smoothstep(.02, -.13, z)
    d.sew(np.where(straps & (y > 1.2), np.abs(np.abs(x) - lean) - .0145, 1), z + y, base * THREAD)
    d.crumple(p, .015, 1.0 * MM, seed + 1)
    d.crumple(p, .05, 2.6 * MM, seed + 2)
    d.finish().wear(seed + 3, .5, .36, scale=.0011, rounds=16).dust(seed + 4, look['dust'])
    return [d.part('Rig', spine, 1000, hide=lambda q: form.sample(q) < .003)]


def belt(look, form, seed):
    s, = refine(Sculpt.of([shell(form, .0, .0050, lambda x, y, z: np.abs(y - .985) - .024, (-.24, .93, -.2), (.24, 1.04, .2)),
                           box((0, .985, .124), (.024, .021, .008), .004)], .0026, .001, .01).mesh(2))
    p = s.v.copy()
    base = np.asarray(look['gear']) * .82
    d = Dress(s, base, .86)
    arc = np.arctan2(p[:, 0], p[:, 2]) * .15
    strap = (np.abs(arc) > .03).astype(np.float32)
    molle(d, arc, p[:, 1] - .966, strap)
    d.sew(np.abs(p[:, 1] - .985) - .021, arc, base * THREAD, strap)
    buckle = smoothstep(.002, -.001, rounded(p[:, 0], p[:, 1] - .985, .023, .020, .003)) * (p[:, 2] > .116)
    d.tint(buckle, (.035, .034, .032), .45)
    d.groove(np.where(buckle > .5, np.abs(p[:, 0]) - .009, 1), 1.4 * MM, .0016)
    d.crumple(p, .02, .8 * MM, seed)
    d.finish().wear(seed + 1, .4, .32).dust(seed + 2, look['dust'])
    return [d.part('Belt', spine, 420, hide=lambda q: form.sample(q) < -.003)]


def knee_pad(look, form, seed):
    """Left pad; the right one mirrors it. Shell over foam, two webbing straps."""
    c = J['LegL']
    knee = lambda q: chain(q, ['UpLegL', 'LegL'], (.055,))
    cap = [ellipsoid(c + [0, .012, .071], (.056, .062, .030)), ellipsoid(c + [0, -.036, .063], (.047, .052, .027))]
    leg = lambda x, y, z: np.maximum(np.minimum(np.abs(y - c[1] - .052), np.abs(y - c[1] + .058)) - .0105, .012 - x)
    strap = shell(form, -.001, .0030, leg, (.01, .42, -.09), (.20, .58, .12))
    foam = shell(form, .004, .0075, lambda x, y, z: np.maximum(rounded(x - c[0], y - c[1] + .006, .064, .086, .02), .04 - z), (.02, .40, .03), (.18, .61, .14))
    soft, = refine(Sculpt.of([strap, foam], .0026, .003, .012).mesh(2))
    d = Dress(soft, np.asarray(look['gear']) * .7, .9)
    d.crumple(soft.v, .012, .9 * MM, seed)
    d.finish().wear(seed + 1, .4, .3).dust(seed + 2, look['dust'] * 1.3)
    parts = [d.part('KneeStrap', knee, 330, mirrored=True, hide=lambda q: form.sample(q) < -.004)]
    field = Sculpt.of(cap, .0018, .014)
    field.cut(box(c + [0, 0, .031], (.09, .13, .030), .001), .002)
    hard, = refine(field.mesh(2))
    d = Dress(hard, look['hard'], .55)
    u, v = hard.v[:, 0] - c[0], hard.v[:, 1] - c[1]
    ring = rounded(u, v - .010, .034, .034, .012)
    d.raise_(ring, 1.8 * MM)
    d.groove(ring, 1.3 * MM, .0016)
    for k in range(4):
        d.groove(np.where(np.abs(u) < .032, v + .036 + k * .0095 - np.abs(u) * .25, 1), 1.5 * MM, .0018)
    d.finish().wear(seed + 3, .7, .3, scale=.0008, bleach=(.05, .045, .035)).dust(seed + 4, look['dust'] * 1.6)
    d.color = d.color * (1 - .25 * smoothstep(.0, .5, noise(hard.v, (.004, .03, .01), seed + 5)))[:, None]
    parts.append(d.part('KneeCap', knee, 240, mirrored=True))
    return parts


def holster(look, form, seed):
    """Drop-leg holster with a slide-heavy pistol, on the right thigh."""
    axes = np.array([[.10, 0, 1.], [0, 1, 0], [-1, 0, .10]])
    axes = np.stack([unit(a) for a in axes])
    c = np.array([-.207, .775, .012])

    def at(u, v, w):
        return c + np.array([u, v, w]) @ axes
    body = Sculpt.of([box(at(0, 0, 0), (.026, .066, .0155), .006, axes), box(at(-.004, -.075, 0), (.018, .026, .013), .005, axes),
                      box(at(-.01, .02, -.012), (.050, .060, .004), .003, axes)], .0020, .003)
    s, = refine(body.mesh(2))
    d = Dress(s, look['hard'], .6)
    u, v, w = ((s.v - c) @ axes.T).T
    d.groove(np.abs(u - .004) - .017, 1.0 * MM, .0015)
    for y0 in (-.05, .03):
        d.raise_(np.hypot(u + .015, v - y0) - .0042, 1.2 * MM * (w > .01))
    d.finish().wear(seed, .6, .3, scale=.0007).dust(seed + 1, look['dust'])
    legs = lambda p: chain(p, ['UpLegR', 'LegR'], (.03,))
    parts = [d.part('Holster', at_centre(legs, c), 230)]
    grip = Sculpt.of([box(at(-.006, .088, 0), (.030, .013, .0125), .003, axes), box(at(-.030, .108, 0), (.015, .036, .0125), .005, np.array([[.94, .34, 0], [-.34, .94, 0], [0, 0, 1]]) @ axes)], .0016, .002)
    s = grip.mesh(1)
    d = Dress(s, (.028, .029, .031), .48)
    u, v, w = ((s.v - c) @ axes.T).T
    d.h += .5 * MM * (v > .1) * noise(s.v, .0025, seed + 2)
    d.finish().wear(seed + 3, .3, .2, scale=.0005)
    parts.append(d.part('Pistol', at_centre(legs, c), 90))
    band = shell(form, .001, .0030, lambda x, y, z: np.maximum(np.minimum(np.abs(y - .735), np.abs(y - .80)) - .0125, x + .012), (-.22, .70, -.12), (0, .83, .13))
    drop = tube(form.seat([(-.150, .965, .01), (-.172, .90, .012), (-.178, .84, .012)], .012), .018, .0030, side=(0, 0, 1), power=3)
    s, = refine(Sculpt.of([band, drop], .0026, .002, .012).mesh(2))
    d = Dress(s, np.asarray(look['gear']) * .8, .88)
    d.crumple(s.v, .015, .8 * MM, seed + 4)
    d.finish().wear(seed + 5, .4, .3).dust(seed + 6, look['dust'])
    parts.append(d.part('LegStrap', legs, 260, hide=lambda q: form.sample(q) < -.002))
    return parts


def radio(look, seed, centre, axes):
    """Handheld in its pouch: display head, knobs, whip antenna and a coiled lead to the shoulder."""
    centre = np.asarray(centre, float)
    parts = pouch('RadioPouch', centre, (.031, .058, .020), look, seed, axes, 'open', triangles=130)

    def at(u, v, w):
        return centre + np.array([u, v, w]) @ axes
    shapes = [box(at(0, .072, 0), (.026, .026, .015), .003, axes), cylinder(at(-.013, .096, 0), at(-.013, .112, 0), .0062),
              cylinder(at(.013, .096, 0), at(.013, .108, 0), .0055)]
    whip = [at(-.013, .110, 0), at(-.014, .17, -.004), at(-.017, .235, -.016), at(-.022, .29, -.040)]
    shapes.append(tube(whip, [.0045, .0040, .0032, .0030], steps=3, near=.012))
    s = Sculpt.of(shapes, .0014, .001).mesh(1)
    d = Dress(s, (.030, .031, .030), .55)
    u, v, w = ((s.v - centre) @ axes.T).T
    d.groove(np.where(w > .01, rounded(u, v - .076, .017, .010, .002), 1), 1.0 * MM, .0010)
    d.tint(smoothstep(.001, -.001, np.where(w > .01, rounded(u, v - .076, .015, .008, .001), 1)), (.045, .055, .035), .25)
    d.finish().wear(seed + 4, .3, .2, scale=.0005)
    return parts + [d.part('Radio', at_centre(spine, centre), 190)]


def ptt(look, form, seed, side=1):
    """Push-to-talk on the shoulder strap with its cable."""
    line = form.seat([(side * .150, 1.25, .11), (side * .128, 1.31, .11), (side * .100, 1.36, .10), (side * .092, 1.405, .085)], .032)
    c = line[-1] + [0, .012, .006]
    s = Sculpt.of([tube(line, .0034, steps=5, near=.012), box(c, (.016, .026, .009), .004, yaw(side * .15, .5)), cylinder(c + [0, 0, .004], c + [0, .006, .016], .009)], .0014, .002).mesh(1)
    d = Dress(s, (.028, .028, .028), .6).finish().wear(seed, .3, .2, scale=.0005)
    return [d.part('Ptt', spine, 150)]


def shoulder_pad(look, form, seed):
    """Left deltoid guard for the heavy carrier; mirrored. Follows the upper arm."""
    a, b = J['UpperArmL'], J['ForearmL']
    axis = unit(b - a)
    out = unit(np.array([1, .15, -.1]) - axis * (np.array([1, .15, -.1]) @ axis))
    side = np.cross(axis, out)
    c = a + axis * .052 + out * .022
    field = Sculpt.of([ellipsoid(c, (.082, .092, .068), np.stack([side, axis, out]))], .0026, .001)
    hollow = ellipsoid(c - out * .012, (.075, .110, .066), np.stack([side, axis, out]))
    field.cut(hollow, .002)
    field.cut(box(c - out * .050, (.12, .14, .052), .001, np.stack([side, axis, out])), .003)
    s, = refine(field.mesh(2))
    base = np.asarray(look['gear'])
    d = Dress(s, base, .88)
    q = s.v - c
    u, v, w = q @ side, q @ axis, q @ out
    molle(d, u, v + .02, (d.up @ out > .5) * smoothstep(.062, .056, np.abs(u)) * (np.abs(v) < .066))
    d.crumple(s.v, .02, 1. * MM, seed)
    d.finish().wear(seed + 1, .45, .3, rounds=16).dust(seed + 2, look['dust'])
    return [d.part('ShoulderPad', sleeve('L', form.sample), 420, mirrored=True, hide=lambda p: hollow.distance(*p.T) < .0012)]


def groin_flap(look, form, seed):
    region = lambda x, y, z: np.maximum(rounded(x * (1 + 1.2 * np.maximum(.96 - y, 0)), y - .895, .088, .090, .02), .03 - z)
    s, = refine(Sculpt.of([shell(form, .016, .0075, region, (-.12, .78, .02), (.12, 1.0, .2))], .0026, .002, .012).mesh(3))
    base = np.asarray(look['gear'])
    d = Dress(s, base, .88)
    x, y = s.v[:, 0], s.v[:, 1]
    edge = rounded(x * (1 + 1.2 * np.maximum(.96 - y, 0)), y - .895, .088, .090, .02)
    d.sew(edge + .008, outline(x, y - .895, .088, .09), base * THREAD)
    molle(d, x, y - .83, smoothstep(-.012, -.016, edge))
    d.crumple(s.v, .03, 2. * MM, seed)
    d.finish().wear(seed + 1, .45, .32, rounds=16).dust(seed + 2, look['dust'])

    def weights(p):
        hips = rigid('Hips')(p)
        fold = smoothstep(.94, .82, p[:, 1]) * .30
        for side, suffix in ((-1, 'R'), (1, 'L')):
            hips[:, NAMES.index('UpLeg' + suffix)] = fold * smoothstep(-.05, .05, p[:, 0] * side)
        hips[:, 0] = 1 - hips.sum(1) + hips[:, 0]
        return hips
    return [d.part('GroinFlap', weights, 260)]


def sling(look, form, seed, side=-1):
    """Two-point sling across the chest and back."""
    line = [(side * -.105, 1.485, .0), (side * -.085, 1.44, .09), (side * -.02, 1.33, .14), (side * .06, 1.22, .15), (side * .135, 1.13, .10),
            (side * .165, 1.10, 0), (side * .12, 1.16, -.12), (0, 1.32, -.14), (side * -.08, 1.45, -.09), (side * -.105, 1.485, .0)]
    points = spline(np.array(line), 6)
    points = form.seat(points, look['sling'])
    normal = form.gradient(points)
    tangent = np.gradient(points, axis=0)
    s, = refine(Sculpt.of([tube(points, .0125, .0020, side=np.cross(tangent, normal), power=3, near=.012)], .0022, .001).mesh(2))
    base = np.asarray(look['gear']) * .75
    d = Dress(s, base, .85)
    d.crumple(s.v, .02, .7 * MM, seed)
    d.finish().wear(seed + 1, .4, .3).dust(seed + 2, look['dust'])
    return [d.part('Sling', spine, 420)]
