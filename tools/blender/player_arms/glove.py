"""Sculpt the gloved left hand: anatomy first, then sewn panels, moulded guards and creases."""
import numpy as np
from sculpt import (MM, Ellipsoid, Field, Limb, Nearest, Seam, Surface, fbm, lerp, noise, ridge, smoothstep, stitch,
                    surface_nets, trace)
from skeleton import (LENGTHS, ROOTS_X, THUMB_AXIS, THUMB_LENGTHS, THUMB_ROOT, finger_axis, finger_root)

# Per-digit girth, index to little finger.
GIRTH = [1.0, 1.03, .99, .90]
CUFF_END = .062


def finger_limb(i):
    a, b, c = LENGTHS[i]
    pip, dip, tip = a, a + b, a + b + c + .0025
    g = GIRTH[i]
    # The buried root starts thin so the smooth union leaves no ledge on the hand.
    width = [(-.022, .0050), (-.004, .0084), (.006, .0091), (a * .55, .0086), (pip - .004, .0089),
             (pip + .003, .0090), (pip + b * .5, .0081), (dip, .0083), (dip + c * .5, .0079), (tip, .0072)]
    dorsal = [(-.022, .0040), (-.008, .0092), (0, .0104), (.010, .0096), (a * .55, .0086), (pip - .003, .0095),
              (pip + .004, .0092), (pip + b * .55, .0077), (dip, .0081), (dip + c * .45, .0074), (tip, .0062)]
    palmar = [(-.022, .0040), (-.004, .0082), (.008, .0092), (a * .55, .0088), (pip, .0074), (pip + b * .5, .0079),
              (dip, .0066), (dip + c * .5, .0070), (tip, .0058)]
    scale = lambda keys: [(t, v * g) for t, v in keys]
    return Limb(finger_root(i), finger_axis(i), tip, scale(width), scale(dorsal), scale(palmar), cap=.0115 * g, tail=.022)


def thumb_limb():
    ip, tip = THUMB_LENGTHS[0], sum(THUMB_LENGTHS) + .0025
    return Limb(THUMB_ROOT, THUMB_AXIS, tip,
                [(-.026, .0040), (-.010, .0105), (.004, .0122), (.014, .0119), (.030, .0101), (ip - .003, .0109), (ip + .010, .0107), (ip + .022, .0103), (tip, .0085)],
                [(-.026, .0030), (-.012, .0095), (.002, .0112), (.012, .0118), (.030, .0094), (ip - .001, .0104), (ip + .012, .0083), (tip, .0068)],
                [(-.026, .0040), (-.010, .0115), (.012, .0118), (.030, .0098), (ip, .0088), (ip + .012, .0094), (tip, .0070)],
                cap=.0135, power=2.2, tail=.026)


def anatomy(step=.0005):
    """Base form without panels: volumes match the contact radii used to fit every weapon grip."""
    field = Field((-.060, -.040, -.216), (.122, .036, .068), step)
    # Wrist and carpus thin out inside the palm.
    field.add(Limb((0, 0, .072), (0, 0, -1), .130,
                   [(0, .0345), (.020, .0325), (.050, .0298), (.072, .0288), (.092, .0320), (.130, .0300)],
                   [(0, .0290), (.020, .0268), (.050, .0232), (.072, .0208), (.092, .0184), (.130, .0120)],
                   [(0, .0290), (.020, .0268), (.050, .0228), (.072, .0208), (.092, .0190), (.130, .0120)],
                   cap=.030, power=2.15, tail=.002), .001)
    # Metacarpal rays carry the back of the hand; each ends in a knuckle head.
    for i in range(4):
        lift = [.0002, .0014, .0008, -.0012][i]
        head = finger_root(i) + np.array([0, lift, .002])
        base = np.array([ROOTS_X[i] * .70, -.0005, -.020])
        g = [1, 1.03, 1, .93][i]
        n = np.linalg.norm(head - base)
        field.add(Limb(base, head - base, n + .010,
                       [(-.018, .0050), (0, .0100), (n * .5, .0108 * g), (n, .0110 * g), (n + .01, .0090 * g)],
                       [(-.018, .0060), (0, .0152), (n * .45, .0146 * g), (n - .016, .0138 * g), (n - .003, .0166 * g), (n + .010, .0110 * g)],
                       [(-.018, .0060), (0, .0160), (n * .5, .0140 * g), (n, .0118 * g), (n + .01, .0100)], cap=.012, power=2.1, tail=.018), .007)
    # Palm padding: thenar and hypothenar eminences, distal pads.
    field.add(Ellipsoid((.0205, -.0125, -.037), (.0165, .0125, .0320), yaw=-.36), .012)
    field.add(Ellipsoid((-.0275, -.0095, -.046), (.0125, .0125, .0340), yaw=.05), .014)
    field.add(Ellipsoid((.0000, -.0098, -.090), (.0360, .0085, .0110)), .012)
    # First dorsal interosseous: the fleshy web that fills the crook of the thumb.
    field.add(Ellipsoid((.0385, -.0055, -.0560), (.0150, .0088, .0260), yaw=-.62), .014)
    for i in range(3):
        mid = (finger_root(i) + finger_root(i + 1)) / 2
        field.add(Ellipsoid(mid + [0, .0000, -.0085], (.0085, .0060, .0115)), .006)
    palm = field.data.copy()
    field.add(thumb_limb(), .018, palm)
    for i in range(4):
        field.add(finger_limb(i), .0050, palm)
    field.data[:, :, -1] = field.step  # Close the wrist, so the form is a solid.
    base = Surface(*surface_nets(field))
    base.relax(6)
    return base


def box(u, v, half_u, half_v, radius):
    """2D rounded-box distance (negative inside)."""
    a, b = np.abs(u) - half_u + radius, np.abs(v) - half_v + radius
    return np.hypot(np.maximum(a, 0), np.maximum(b, 0)) + np.minimum(np.maximum(a, b), 0) - radius


def polygon(x, z, points, radius=0):
    """2D polygon distance (negative inside), optionally rounded outwards."""
    points = np.asarray(points, float)
    best, inside = np.full(x.shape, 1e9), np.zeros(x.shape, bool)
    for (ax, az), (bx, bz) in zip(points, np.roll(points, -1, 0)):
        ex, ez, px, pz = bx - ax, bz - az, x - ax, z - az
        u = np.clip((px * ex + pz * ez) / (ex * ex + ez * ez), 0, 1)
        best = np.minimum(best, np.hypot(px - u * ex, pz - u * ez))
        inside ^= ((az > z) != (bz > z)) & (px * ez * np.sign(ez) < pz * ex * np.sign(ez))
    return np.where(inside, -best, best) - radius


def plateau(d, height, edge):
    """Moulded slab profile from a 2D distance: rounded shoulder of width `edge`."""
    u = np.clip(-d / edge, 0, 1)
    return height * np.sqrt(1 - (1 - u) ** 2)


class Regions:
    """Surface coordinates of every vertex: per-digit axes plus dorsal/palmar flags."""

    def __init__(self, p):
        self.p = p
        x, y, z = p.T
        self.digit = np.full(len(p), -1, np.int8)
        self.t, self.s, self.v = (np.zeros(len(p), np.float32) for _ in range(3))
        best = np.full(len(p), 1.35, np.float32)
        for i in range(5):
            limb = thumb_limb() if i == 4 else finger_limb(i)
            t, s, v = limb.local(x, y, z)
            q = np.hypot(s / .010, v / .011) + np.maximum(-t + (.010 if i == 4 else -.004), 0) / .004
            hit = q < best
            best = np.where(hit, q, best)
            self.digit[hit] = i
            self.t[hit], self.s[hit], self.v[hit] = t[hit], s[hit], v[hit]
        self.length = np.array([sum(l) for l in LENGTHS] + [sum(THUMB_LENGTHS), 0], np.float32)[self.digit]
        self.angle = np.arctan2(self.s, self.v)
        # Arc length around the digit from its dorsal ridge.
        self.around = self.angle * np.hypot(self.s, self.v)
        self.theta = np.arctan2(x, y)


CROOK = np.array([.060, -.006, -.077])
PALM_PATCH = [(-.030, -.020), (-.0335, -.046), (-.031, -.074), (-.022, -.083), (.018, -.084), (.026, -.077),
              (.022, -.066), (.006, -.056), (-.004, -.038), (-.006, -.018)]
THENAR_PATCH = [(.004, -.020), (.007, -.038), (.019, -.053), (.034, -.062), (.047, -.063), (.060, -.066),
                (.066, -.058), (.045, -.036), (.026, -.018)]
BACK_PANEL = [(-.013, -.014), (.013, -.014), (.0215, -.050), (.0245, -.073), (-.0245, -.073), (-.0215, -.050)]


def leather_field(p, r):
    """Zero contour is the seam between the leather palm and the knit back."""
    x, y, z = p.T
    thumb = smoothstep(.030, .052, x) * smoothstep(-.105, -.090, z)
    side = lerp(-.0050, -.0085, thumb)
    crook = np.linalg.norm((p - CROOK) / [.020, .017, .017], axis=1)
    side = side + .020 * np.exp(-crook ** 4)
    wrap = np.where(r.digit == 4, .0165, .0125)
    tip = np.where(r.digit >= 0, r.length - wrap - .0022 * np.cos(r.angle) - r.t, .01)
    cuff = z + .004
    sides = np.minimum(y - side, tip + .0)
    # Smooth intersection with the wrist seam.
    return np.maximum(np.minimum(sides, .008), np.minimum(cuff, .008))


def dress(base):
    """Add every sewn, moulded and worn detail. Returns the fine surface and its material maps."""
    r0 = Regions(base.v)
    n0 = base.normals()
    x, y, z = base.v.T
    leather0 = base.smooth(leather_field(base.v, r0), 3)
    palm_side = smoothstep(.15, -.15, n0[:, 1])
    patch0 = np.where(n0[:, 1] < .1, -np.minimum(polygon(x, z, PALM_PATCH, .002), polygon(x, z, THENAR_PATCH, .002)), -.004)
    back0 = np.where(n0[:, 1] > -.1, -polygon(x, z, BACK_PANEL, .003), -.004)
    main = Seam(trace(base, leather0))
    patch = Seam(trace(base, base.smooth(patch0, 2)))
    back = Seam(trace(base, base.smooth(back0, 2)))
    normal0 = base.smooth(n0, 6)

    fine, (leather, patch_in, back_in, up, ny) = base.subdivide(leather0, patch0, back0, normal0, normal0[:, 1])
    fine, (leather, patch_in, back_in, up, ny) = fine.subdivide(leather, patch_in, back_in, up, ny)
    up /= np.linalg.norm(up, axis=1)[:, None]
    p = fine.v.copy()
    r = Regions(p)
    x, y, z = p.T
    h = np.zeros(len(p), np.float32)
    dorsal, palmar = smoothstep(-.1, .35, ny), smoothstep(.1, -.35, ny)
    hand = smoothstep(.004, -.004, z)
    finger = (r.digit >= 0) & (r.digit < 4)

    # ---- creases -------------------------------------------------------------
    warp = fbm(p, .009, 3, 3) * .0022
    fold = np.zeros(len(p), np.float32)
    for i in range(5):
        on = r.digit == i
        t, a = r.t[on] + warp[on], r.angle[on]
        top, under = smoothstep(-.2, .5, np.cos(a)), smoothstep(.1, -.6, np.cos(a))
        joints = [THUMB_LENGTHS[0]] if i == 4 else [LENGTHS[i][0], LENGTHS[i][0] + LENGTHS[i][1]]
        out = np.zeros(len(t), np.float32)
        for n, joint in enumerate(joints):
            size = [1, .75][n] if i < 4 else 1.15
            # Stretch fabric stacks into a few shallow arcs over a straight knuckle...
            for k, (o, depth) in enumerate([(-.0052, .30), (-.0021, .46), (.0010, .50), (.0043, .34)]):
                bow = .0016 * (1 - np.cos(a)) * (1 if o > 0 else -1)
                out -= top * depth * size * MM * np.exp(-((t - joint - o * size - bow) / (.00072 * size)) ** 2)
                out += top * depth * size * MM * .55 * np.exp(-((t - joint - o * size - bow - .0016) / (.0011 * size)) ** 2)
            # ...and closes into two hard creases on the grip side.
            for o, depth in [(-.0014, .85), (.0022, .60)]:
                out -= under * depth * size * MM * np.exp(-((t - joint - o * size) / (.00085 * size)) ** 2)
            out += under * .42 * size * MM * np.exp(-((t - joint + .0050) / .0024) ** 2)
        if i < 4:
            for o, depth in [(.014, .55), (.0185, .35)]:
                out -= under * depth * MM * np.exp(-((t - o) / .0011) ** 2)
        fold[on] = out
    # Palm lines and the pull of the thumb across the web.
    lines = [[(.034, -.079), (.018, -.069), (-.004, -.066), (-.031, -.072)],
             [(.036, -.073), (.018, -.062), (-.006, -.053), (-.028, -.050)],
             [(.033, -.071), (.014, -.058), (.003, -.040), (.003, -.018)]]
    for n, keys in enumerate(lines):
        # One cubic through the four keys, spaced by chord length.
        chord = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(keys, axis=0), axis=1))])
        path = np.stack([np.polyval(np.polyfit(chord / chord[-1], c, 3), np.linspace(0, 1, 300)) for c in np.transpose(keys)], 1)
        d, at = Nearest(path).query(np.stack([x + warp * 1.2, z + warp], 1), .006)
        d = np.minimum(d, .006)
        fade = np.sin(np.pi * np.clip(at / 300, .03, .97)) ** .5
        fold += palmar * hand * fade * MM * (-.75 * np.exp(-(d / .0011) ** 2) + .30 * np.exp(-((d - .0030) / .0016) ** 2))
    web = np.exp(-(np.linalg.norm((p - CROOK + [.012, 0, -.004]) / [.024, .03, .022], axis=1)) ** 2)
    ray = np.arctan2(x - .030, -(z + .036))
    radius = np.hypot(x - .030, z + .036)
    pull = ridge(np.stack([ray * .03 + warp, radius * .12, y * .1], 1), .0034, 11, 3)
    fold += web * .85 * MM * (pull - .35)
    # Loose knit gathers across the back of the hand and bunches before the strap.
    back_noise = ridge(np.stack([x * .42 + warp, y * .3, z + warp * 1.6], 1), .0062, 21, 2.4)
    fold += dorsal * hand * smoothstep(-.078, -.055, z) * .42 * MM * (back_noise - .4)
    gather = ridge(np.stack([x * .30 + warp, y * .30, z * 1.25 + warp], 1), .0050, 31, 2.2)
    fold += np.exp(-((z + .009) / .010) ** 2) * .95 * MM * (gather - .35)
    fold += .16 * MM * fbm(p, .0050, 3, 41) * hand
    h += fold

    # ---- leather, seams and thread -------------------------------------------
    inside = leather < 0
    d, s = main.query(p)
    signed = np.where(inside, d, -d)
    h += .42 * MM * smoothstep(-.00012, .00030, signed) * (d < .007) + .42 * MM * (inside & (d >= .007))
    h -= .50 * MM * np.exp(-((signed + .00022) / .00034) ** 2)
    h += .22 * MM * np.exp(-((signed - .0009) / .0008) ** 2)
    thread_a, hole_a = stitch(np.abs(signed - .0019), s)
    pucker = np.exp(-((signed - .0019) / .0011) ** 2) * (.5 + .5 * np.cos(s / .0031 * 2 * np.pi))
    h += (.30 * thread_a - .26 * hole_a - .10 * pucker) * MM

    dp, sp = patch.query(p)
    on_patch = (patch_in > 0) & (ny < .2)
    ps = np.where(on_patch, dp, -dp)
    live = smoothstep(.2, .0, ny)
    h += live * (.55 * MM * smoothstep(-.0001, .00028, ps))
    h -= live * .30 * MM * np.exp(-((ps + .0002) / .0003) ** 2)
    thread_b = hole_b = 0
    for offset in (.0014, .0033):
        thread, hole = stitch(np.abs(ps - offset), sp)
        thread_b, hole_b = np.maximum(thread_b, thread * live), np.maximum(hole_b, hole * live)
    h += (.30 * thread_b - .24 * hole_b) * MM

    db, sb = back.query(p)
    on_back = (back_in > 0) & (ny > 0)
    bs = np.where(on_back, db, -db)
    live = smoothstep(.0, .2, ny)
    # Padded back panel, quilted along shallow chevrons.
    h += live * .85 * MM * smoothstep(0, .0045, bs)
    h -= live * .40 * MM * np.exp(-(bs / .0004) ** 2)
    chevron = (z + .55 * np.abs(x)) / .0092
    groove = np.abs(chevron - np.round(chevron)) * .0092
    quilt = live * smoothstep(.0030, .0055, bs)
    h -= quilt * .62 * MM * np.exp(-(groove / .00065) ** 2)
    thread_c, hole_c = stitch(np.abs(bs + .0016), sb)
    thread_c, hole_c = thread_c * live, hole_c * live
    h += (.28 * thread_c - .22 * hole_c) * MM

    # ---- moulded rubber: knuckle guard and finger plates ----------------------
    rubber = np.full(len(p), .02, np.float32)
    guard = np.zeros(len(p), np.float32)
    top = ny > .05
    bar = polygon(x, z + .10 * np.abs(x) ** 1.2, [(-.0365, -.0985), (-.0365, -.0880), (-.030, -.0835), (.030, -.0835), (.0365, -.0880), (.0365, -.0985)], .0015)
    bar = np.where(top, bar, .02)
    guard = np.maximum(guard, plateau(bar, 1.1 * MM, .0012))
    rubber = np.minimum(rubber, bar)
    for i in range(4):
        cx = ROOTS_X[i] * 1.0
        u, w = x - cx, z + .0925
        taper = 1 - .10 * smoothstep(0, .010, w)
        shield = np.where(top, box(u / taper, w, .0074, .0098, .0034), .02)
        rise = plateau(shield, 2.1 * MM, .0019)
        inner = np.where(top, box(u / taper, w, .0042, .0062, .0020), .02)
        rise -= .75 * MM * smoothstep(.0004, -.0004, inner)
        ribs = np.abs(((w + .0062) / .0031) % 1 - .5) * .0031
        rise += .75 * MM * smoothstep(.0002, -.0005, inner) * smoothstep(.00115, .0007, ribs)
        guard = np.maximum(guard, rise + plateau(bar, 1.1 * MM, .0012) * (shield < 0) * .35)
        rubber = np.minimum(rubber, shield)
    for i in range(5):
        on = r.digit == i
        t, a = r.t[on], r.around[on]
        face = np.cos(r.angle[on]) > .15
        if i == 4:
            plates = [(.0275, .0095, .0056, 1.35)]
        else:
            g = GIRTH[i]
            first, second = LENGTHS[i][0], LENGTHS[i][1]
            plates = [(first * .53, first * .235, .0059 * g, 1.45), (first + second * .52, second * .235, .0053 * g, 1.2)]
        keep_h, keep_d = guard[on], rubber[on]
        for centre, half, wide, height in plates:
            u = t - centre
            shape = np.where(face, box((a + (.0030 if i == 4 else 0)) * (1 + .18 * u / half), u, wide, half, .0026), .02)
            rise = plateau(shape, height * MM, .0014)
            # Two flex cuts and a bevelled spine keep the plate from reading as a blob.
            for cut in (-.33, .33):
                rise -= .85 * height * MM * np.exp(-((u - cut * half * 2 * .55 + .22 * np.abs(a)) / .00052) ** 2) * (shape < 0)
            keep_h, keep_d = np.maximum(keep_h, rise), np.minimum(keep_d, shape)
        guard[on], rubber[on] = keep_h, keep_d
    # Rubber bridges the creases beneath it and presses a lip into the fabric.
    cover = smoothstep(.0004, -.0010, rubber)
    h = lerp(h, .10 * MM, cover) + guard
    h -= .28 * MM * np.exp(-((rubber - .0004) / .0005) ** 2)

    # ---- cuff: ribbed neoprene, binding and hook-and-loop strap ---------------
    cuff = smoothstep(-.0045, -.0035, z)
    theta = r.theta
    ribs = np.cos(theta * 58) * smoothstep(.026, .029, z)
    h += cuff * .30 * MM * ribs
    around = theta * .030
    band = np.maximum(np.abs(z - .0130) - .0105, -.02)
    lap = box(around - .004, z - .0130, .0215, .0118, .0050)
    strap = np.minimum(band, lap)
    lift = plateau(band, 1.25 * MM, .0006)
    lift = np.maximum(lift, np.where(lap < 0, 1.25 * MM + plateau(lap, 1.5 * MM, .0007), 0))
    edge = smoothstep(.0002, -.0002, strap)
    h = lerp(h, 0, edge) + lift
    h -= .35 * MM * np.exp(-((strap - .0003) / .0005) ** 2)
    run = np.where(np.abs(lap + .0021) < .0012, np.abs(lap + .0021), 1)
    along = np.where(np.abs(np.abs(z - .0130) - .0097) < .0012, around, z)
    thread_d, hole_d = stitch(run, along, .0030)
    bar_u, bar_z = around - .0165, z - .0130
    cross = np.minimum(np.abs(np.abs(bar_u) - .0052 * np.sign(1)) + np.where(np.abs(bar_z) < .0078, 0, 1),
                       np.abs(np.abs(bar_z) - .0072) + np.where(np.abs(bar_u) < .0056, 0, 1))
    thread_e, hole_e = stitch(cross, np.where(np.abs(np.abs(bar_z) - .0072) < .0006, bar_u, bar_z), .0026)
    thread_d, hole_d = np.maximum(thread_d, thread_e), np.maximum(hole_d, hole_e)
    h += (.32 * thread_d - .22 * hole_d) * MM
    # Moulded pull tab at the strap end.
    tab = box(around + .0135, z - .0130, .0052, .0085, .0024)
    h += plateau(tab, 1.0 * MM, .0008) - .55 * MM * smoothstep(.0002, -.0004, box(around + .0135, z - .0130, .0036, .0066, .0014)) \
        * smoothstep(.0006, .0002, np.abs(((z - .0130) / .0030) % 1 - .5) * .0030)

    fine.v = p + up * h[:, None]

    # ---- material maps ---------------------------------------------------------
    thread = np.maximum.reduce([thread_a * (d < .004), thread_b, thread_c]) * (1 - cover) * (1 - edge) * hand
    is_leather = smoothstep(-.0001, .0002, np.where(d < .007, signed, np.where(inside, .01, -.01))) * (1 - cover) * (1 - edge)
    is_rubber = np.maximum(smoothstep(.0002, -.0002, rubber), smoothstep(.0002, -.0002, tab))
    is_strap = edge * (1 - is_rubber)
    broad, mid, tiny = fbm(p, .030, 3, 51), fbm(p, .0070, 4, 52), fbm(p, .0016, 3, 53)

    knit = np.array([.0235, .0245, .0262]) * (1 + .16 * broad + .12 * mid)[:, None]
    hide = np.array([.066, .046, .028]) * (1 + .20 * broad + .16 * mid + .06 * tiny)[:, None]
    double = smoothstep(-.0001, .0002, ps) * is_leather
    hide = hide * (1 - .20 * double)[:, None]
    tpr = np.array([.0130, .0134, .0142]) * (1 + .10 * mid)[:, None]
    webbing = np.array([.0190, .0195, .0200]) * (1 + .08 * np.sin(z / .0011 * 2 * np.pi) + .10 * mid)[:, None]
    color = knit
    color = lerp(color, hide, is_leather[:, None])
    color = lerp(color, webbing, is_strap[:, None])
    color = lerp(color, tpr, is_rubber[:, None])
    contrast = np.array([.105, .078, .048])
    color = lerp(color, contrast, np.clip(thread * 1.4, 0, 1)[:, None])
    color = lerp(color, np.array([.040, .041, .043]), np.clip(thread_d * 1.4, 0, 1)[:, None])
    holes = np.maximum.reduce([hole_a, hole_b, hole_c, hole_d])
    color = color * (1 - .45 * np.clip(holes, 0, 1))[:, None]

    rough = .90 - .02 * mid
    rough = lerp(rough, .70 + .07 * mid + .05 * tiny, is_leather)
    rough = lerp(rough, .84, is_strap)
    rough = lerp(rough, .52 + .05 * mid, is_rubber)
    rough = lerp(rough, .62, np.clip(thread, 0, 1))

    # Wear: polished, darkened grip faces and pale scuffs on every raised edge.
    relief = h - fine.smooth(h, 24, .6)
    raised, sunk = smoothstep(.00004, .00022, relief), smoothstep(-.00003, -.00026, relief)
    pad = np.where(r.digit >= 0, smoothstep(.0, .6, -np.cos(r.angle)), smoothstep(-.074, -.082, z) * palmar)
    grime = is_leather * np.clip(.55 * pad + .35 * smoothstep(-.1, .5, broad), 0, 1)
    color = color * (1 - .34 * grime)[:, None]
    rough = rough - .12 * grime
    scuff = raised * smoothstep(-.05, .45, fbm(p, .0040, 4, 61))
    color = lerp(color, color * 1.55 + np.array([.016, .012, .008]), (scuff * lerp(.35, .75, np.maximum(is_leather, is_rubber)))[:, None])
    # Sand settles into seams, cuts and creases.
    sand = np.array([.250, .180, .110])
    settle = np.clip(sunk * (.35 + .4 * smoothstep(-.3, .4, mid)), 0, 1) * .32 + .045 * smoothstep(.0, .5, broad) + .02
    color = lerp(color, sand, np.clip(settle, 0, .5)[:, None])
    rough = lerp(rough, .93, np.clip(settle * 1.2, 0, 1))
    # Detail selector: 1 leather/rubber grain, 0 knit or webbing.
    grain = np.clip(np.maximum(is_leather, is_rubber), 0, 1)
    return fine, {'color': np.clip(color, 0, 1).astype(np.float32),
                  'surface': np.stack([np.clip(rough, .3, 1), grain, np.ones_like(grain)], 1).astype(np.float32)}
