"""Body under the clothes, and the draped combat uniform: one trunk from neck to boots plus sleeves."""
import numpy as np
from cloth import settle
from forms import Sculpt, Shape, ellipsoid, refine, tube
from player_arms.sculpt import MM, curve, fbm, noise, smoothstep
from rig import J, sleeve, trunk, unit
from surfaces import Dress, camouflage, outline, rounded

BOOT_TOP, WAIST, WRIST = .235, .995, .074
LEG = np.array([(.092, .945, 0), (.095, .80, .004), (.097, .66, .012), (.098, .52, .020), (.100, .44, .008), (.101, .36, -.008),
                (.102, .24, -.014), (.103, .10, -.020)])
LEG_R = [.088, .084, .071, .059, .055, .056, .046, .040]
TORSO = np.array([(0, .89, -.010), (0, .98, -.008), (0, 1.07, -.008), (0, 1.18, 0), (0, 1.29, .006), (0, 1.38, .001), (0, 1.445, -.006),
                  (0, 1.52, -.006)])
TORSO_W = [.138, .146, .137, .144, .160, .156, .105, .057]
TORSO_D = [.096, .102, .096, .102, .111, .103, .076, .057]


def _mirror(points, side):
    return np.asarray(points) * [side, 1, 1]


def arm_line(suffix):
    shoulder, elbow, hand = (J[b + suffix] for b in ('UpperArm', 'Forearm', 'Hand'))
    wrist = hand + unit(elbow - hand) * WRIST
    return shoulder, elbow, wrist


def _shapes(bulk, ease=0.):
    b = 1 + (bulk - 1) * .8
    out = [tube(TORSO, np.array(TORSO_W) * b + ease, np.array(TORSO_D) * b + ease, steps=2)]
    for side in (-1, 1):
        out += [tube(_mirror(LEG, side), np.array(LEG_R) * b + ease, steps=2),
                ellipsoid((side * .062, .900, -.042), np.array([.074, .082, .066]) * b + ease),
                ellipsoid((side * .160, 1.418, .002), np.array([.056, .056, .056]) * b + ease),
                tube([(side * .028, 1.505, -.014), (side * .085, 1.462, -.008), (side * .150, 1.430, 0)], np.array([.040, .040, .042]) * b + ease),
                ellipsoid((side * .070, 1.335, .062), np.array([.072, .056, .045]) * b + ease)]
    return out


def _wide(shape, margin):
    return Shape(shape.low - margin, shape.high + margin, shape.distance)


def body_field(bulk):
    """Collision body; distances stay valid well outside the skin."""
    return Sculpt.of([_wide(s, .07) for s in _shapes(bulk)], .009, .03, .06)


def clothed_form(bulk):
    return Sculpt.of([_wide(s, .05) for s in _shapes(bulk, .012)], .008, .035, .05)


def arm_field(suffix, bulk):
    shoulder, elbow, wrist = arm_line(suffix)
    points = np.array([shoulder, shoulder + (elbow - shoulder) * .5, elbow, elbow + (wrist - elbow) * .35, wrist, wrist + unit(wrist - elbow) * .05])
    return points, Sculpt.of([_wide(tube(points, np.array([.056, .050, .044, .044, .031, .029]) * bulk, steps=1), .07)], .005, .01, .06)


def _leg_frame(p):
    """Side sign, angle around the leg (0 forward, positive outwards) and arc length."""
    side = np.where(p[:, 0] < 0, -1., 1.)
    line = LEG[::-1]
    cx, cz = np.interp(p[:, 1], line[:, 1], line[:, 0]), np.interp(p[:, 1], line[:, 1], line[:, 2])
    r = np.interp(p[:, 1], line[:, 1], np.array(LEG_R)[::-1]) + .010
    angle = np.arctan2(p[:, 0] * side - cx, p[:, 2] - cz)
    return side, angle, r


def _collar(p):
    return (p[:, 1] > 1.47) & (np.hypot(p[:, 0], p[:, 2] + .008) < .072)


def drape_trunk(body, look, seed):
    bloused = look['bloused']
    start = Sculpt.of(_shapes(look['bulk'], .010), .0108, .035, .03).mesh(3, lambda v: (v[:, 1] > .17) & ~_collar(v))

    def slack(p):
        y = p[:, 1]
        legs = curve([(.20, .02), (.245, .20), (.31, .17), (.40, .05), (.47, .16), (.55, .15), (.64, .05), (.76, .04), (.86, .11), (.93, .08),
                      (.99, .02), (1.05, .10), (1.12, .04), (1.5, .02)], y)
        patch = .07 * noise(p, (.07, .10, .07), seed + 31)
        return np.maximum(legs + patch, 0), curve([(.2, .03), (.30, .07), (.5, .035), (.8, .05), (.99, .01), (1.5, .01)], y)

    def room(p):
        y = p[:, 1]
        cinch = curve([(.20, .003), (BOOT_TOP, .005), (.27, .036 if bloused else .022), (.33, .030), (.42, .022), (.55, .021), (.70, .020), (.85, .018),
                       (.93, .012), (WAIST, .004), (1.05, .013), (1.12, .009), (1.40, .008), (1.5, .003)], y)
        return cinch

    def pinned(p):
        return np.maximum(smoothstep(.225, .205, p[:, 1]), smoothstep(.092, .078, np.hypot(p[:, 0], p[:, 2] + .008)) * (p[:, 1] > 1.44))
    levels = [(110, .05, .010), (70, .06, .005), (26, .09, .0018)]
    return settle(start, body, lambda p: np.array([0, 1, 0]), slack, room, pinned, levels, seed)


def drape_sleeve(suffix, bulk, seed):
    points, body = arm_field(suffix, bulk)
    shoulder, elbow, wrist = arm_line(suffix)
    start = Sculpt.of([tube(points[:-1], (np.array([.068, .060, .056, .054, .040]) * bulk), steps=1)], .0088, .02, .03).mesh(
        3, lambda v: ((v - wrist) @ unit(wrist - elbow) < .004) | (np.linalg.norm(v - wrist, axis=1) > .10))  # The bent arm's shoulder is past this plane too.
    upper, fore = unit(elbow - shoulder), unit(wrist - elbow)
    crook = unit(upper + fore)

    def past(p):
        return (p - elbow) @ crook

    def axis(p):
        t = smoothstep(-.03, .03, past(p))[:, None]
        d = upper * (1 - t) + fore * t
        return d / np.linalg.norm(d, axis=1)[:, None]

    def slack(p):
        t = past(p)
        inner = (p - elbow) @ unit(shoulder + wrist - 2 * elbow)
        bend = .20 * np.exp(-(t / .075) ** 2) * smoothstep(-.05, .05, inner) + .06
        cuff = .12 * smoothstep(.07, .02, (wrist - p) @ fore)
        return np.maximum(bend + cuff + .06 * noise(p, .06, seed + 5), 0), np.full(len(p), .05)

    def room(p):
        return .006 + .014 * smoothstep(.01, .05, (wrist - p) @ fore) + .004 * smoothstep(0, .08, (p - shoulder) @ upper)

    def pinned(p):
        return np.maximum(smoothstep(.012, .002, (wrist - p) @ fore), smoothstep(.0, -.02, (p - shoulder) @ upper))
    levels = [(90, .05, .009), (60, .06, .004), (24, .09, .0015)]
    return settle(start, body, axis, slack, room, pinned, levels, seed)


THREAD = .8


def dress_trunk(surface, rest, look, seed):
    surface, rest = refine(surface, rest)
    y = rest[:, 1]
    print_ = camouflage(rest, look['trousers'], look.get('scale', 1.), seed)
    if look.get('shirt') is not None:
        upper = smoothstep(WAIST - .004, WAIST + .004, y)
        shirt = camouflage(rest, look['shirt'], look.get('scale', 1.), seed + 7) if np.ndim(look['shirt']) == 2 else look['shirt']
        print_ = print_ * (1 - upper)[:, None] + np.asarray(shirt) * upper[:, None]
    d = Dress(surface, print_, .90)
    thread = np.asarray(look['trousers'][0]) * THREAD
    side, angle, r = _leg_frame(rest)
    legs = smoothstep(.90, .86, y)
    # Felled outseam and inseam.
    for at, live in ((1.62, smoothstep(.97, .95, y)), (-1.75, legs)):
        gap = (angle - at) * r
        d.raise_(np.abs(gap) - .005, .9 * MM * live)
        d.sew(gap - .0035, y, thread, live)
        d.sew(gap + .0035, y, thread, live)
        d.h += .7 * MM * live * np.exp(-(gap / .011) ** 2) * noise(np.stack([gap * .4, y, gap * 0], 1), (.006, .008, 1), seed + 60)
    # Seat yoke.
    back = smoothstep(-.02, -.05, rest[:, 2]) * smoothstep(.98, .96, y) * smoothstep(.80, .82, y)
    gap = y - .915 - .10 * np.abs(rest[:, 0])
    d.raise_(gap * -1, .5 * MM * back)
    d.sew(gap - .004, rest[:, 0], thread, back)
    # Reinforced knee with a shaped top edge.
    front = angle * r
    knee = rounded(front, y - .505, .058, .105, .022)
    d.raise_(knee, 1.1 * MM * legs)
    d.sew(knee + .0045, outline(front, y - .505, .058, .105), thread, legs * (np.abs(angle) < 1.45))
    # Bellows cargo pocket on the outer thigh.
    u, v = (angle - 1.42) * (r + .006), y - .715
    pocket = rounded(u, v, .072, .088, .010)
    fill = (1 - .45 * (v / .09) ** 2) * (1 - .35 * (u / .08) ** 2)
    d.h += legs * smoothstep(.0035, -.0035, pocket) * (6.5 * MM * fill + 2.5 * MM * noise(np.stack([u, v, side * .1], 1), .034, seed + 61))
    d.groove(pocket - .001, 1.6 * MM * legs, .0022)
    for x0 in (-.026, .026):
        d.groove(np.where(pocket < -.004, u - x0, 1), 1.1 * MM * legs, .0016)
    d.sew(pocket + .0055, outline(u, v, .072, .088), thread, legs)
    flap = rounded(u, v - .064, .076, .031, .008)
    on = d.raise_(flap, 2.6 * MM * legs)
    d.groove(flap - .0008, 1.5 * MM * legs, .0016)
    d.sew(flap + .0050, outline(u, v - .064, .076, .031), thread, legs)
    for x0 in (-.048, .048):
        button = np.hypot(u - x0, v - .046) - .0065
        d.tint(d.raise_(button, 1.6 * MM * legs) * legs, (.05, .045, .032), .55)
        d.groove(np.hypot(u - x0, v - .046) - .0035, .8 * MM * legs, .0008)
    # Slash pocket at the hip.
    welt = np.where((y > .83) & (y < .955), (angle - (1.05 + (y - .83) * 1.6)) * r, 1)
    d.groove(welt, 1.6 * MM, .0016)
    d.sew(welt + .006, y, thread, smoothstep(.83, .84, y) * smoothstep(.955, .945, y))
    d.crumple(rest, (.022, .013, .022), 1.0 * MM, seed + 62)
    d.finish()
    d.wear(seed + 63, .40, .34, scale=.0012, rounds=24)
    # Knees and seat rub pale; boots grind dirt into the hems.
    rub = np.exp(-((front / .045) ** 2 + ((y - .505) / .07) ** 2)) * legs
    d.tint(np.clip(rub * (.45 + .5 * fbm(rest, .03, 3, seed + 64)), 0, .5), (.30, .235, .16))
    d.dust(seed + 65, look['dust'])

    def cut(p):
        s, a, _ = _leg_frame(p)
        lower = np.where(s < 0, 2, 0) + (np.abs(a - .06) < 1.68)
        return np.where(p[:, 1] < .905, lower, 4 + (p[:, 2] > -.004))
    return d.part('Trunk', trunk, 6200, pieces=cut, hide=lambda p: p[:, 1] < BOOT_TOP - .022)


def dress_sleeve(surface, rest, suffix, look, seed, armhole):
    surface, rest = refine(surface, rest)
    shirt = look['trousers'] if look.get('shirt') is None else look['shirt']
    print_ = camouflage(rest + [.31, .17, .23], shirt, look.get('scale', 1.), seed) if np.ndim(shirt) == 2 else np.ones((len(rest), 1)) * np.asarray(shirt)
    d = Dress(surface, print_, .90)
    thread = np.asarray(shirt[0] if np.ndim(shirt) == 2 else shirt) * THREAD
    shoulder, elbow, wrist = arm_line(suffix)
    upper, fore = unit(elbow - shoulder), unit(wrist - elbow)
    side = -1 if suffix == 'R' else 1
    late = (rest - elbow) @ unit(upper + fore) > 0
    axis = np.where(late[:, None], fore, upper)
    base = np.where(late[:, None], elbow, shoulder)
    t = np.sum((rest - base) * axis, 1)
    radial = rest - base - axis * t[:, None]
    outward = unit(np.array([side, 0, -.25]) - upper * (np.array([side, 0, -.25]) @ upper))
    # Shoulder pocket with a hook-and-loop field.
    across = unit(np.cross(upper, outward))
    u = np.arctan2(radial @ across, radial @ outward) * .066
    v = t - .118
    face = ~late & (np.abs(u) < .10)
    live = face.astype(np.float32)
    pocket = np.where(face, rounded(u, v, .050, .062, .007), 1)
    d.raise_(pocket, 2.4 * MM)
    d.groove(pocket - .001, 1.0 * MM, .0016)
    d.sew(pocket + .0045, outline(u, v, .050, .062), thread, live)
    loop = np.where(face, rounded(u, v - .004, .036, .038, .003), 1)
    on = d.raise_(loop, .8 * MM)
    d.h += on * .5 * MM * noise(rest, .0022, seed + 71)
    d.tint(on * .85, np.asarray(look['patch_field']), .97)
    badge = np.where(face, rounded(u, v + .008, .026, .017, .003), 1)
    on = d.raise_(badge, 1.3 * MM)
    bars = np.where(np.abs(v + .008) < .0055, 1., 0) if look['badge'] == 'bar' else smoothstep(.002, -.002, np.abs(u) + np.abs(v + .008) - .012)
    d.tint(on, np.asarray(look['badge_color']) * .45, .8)
    d.tint(on * bars, look['badge_color'], .8)
    # Elbow panel and forearm seam.
    back = unit(2 * elbow - shoulder - wrist)
    e = (rest - elbow) @ unit(fore - upper)
    w = (rest - elbow) @ np.cross(back, unit(fore - upper))
    behind = (rest - elbow) @ back > -.02
    panel = np.where(behind, rounded(w, e, .040, .072, .016), 1)
    d.raise_(panel, 1.2 * MM)
    d.sew(panel + .0045, outline(w, e, .040, .072), thread, behind.astype(np.float32))
    seam = np.where(late, radial @ unit(np.cross(fore, [0, 1, 0])), 1)
    d.sew(np.where((radial @ np.array([0, -1, 0])) > 0, seam, 1), t, thread)
    # Armhole seam where the sleeve leaves the trunk.
    gap = armhole(surface.v)
    d.groove(gap - .002, 1.4 * MM, .002)
    ring = np.arctan2((rest - shoulder) @ across, (rest - shoulder) @ outward) * .066
    d.sew(np.where(np.abs(gap - .008) < .004, gap - .008, 1), ring, thread, (rest - shoulder) @ outward > .02)
    d.crumple(rest, .017, .95 * MM, seed + 72)
    d.finish()
    d.wear(seed + 73, .40, .34, scale=.0011, rounds=24)
    d.dust(seed + 74, look['dust'])

    def cut(p):
        q = (p - elbow) @ unit(np.cross(upper, fore))
        return (q > 0).astype(int)
    return d.part('Sleeve' + suffix, sleeve(suffix, armhole), 1650, pieces=cut, hide=lambda p: armhole(p) < -.030)


def uniform(look, seed, body, form):
    """Jobs that each build one garment; `form` is the clothed body that gear sits on."""
    def lower():
        return dress_trunk(*drape_trunk(body, look, seed), look, seed)

    def arm(suffix, offset):
        surface, rest = drape_sleeve(suffix, look['bulk'], seed + 11 * offset)
        return dress_sleeve(surface, rest, suffix, look, seed + 13 * offset, form.sample)
    return [lower, lambda: arm('R', 1), lambda: arm('L', 2)]
