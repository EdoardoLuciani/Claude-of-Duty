"""Sculpt the gloved left hand: anatomy first, then sewn panels, moulded guards and creases."""
import numpy as np
from sculpt import (MM, Ellipsoid, Field, Limb, Nearest, Seam, Surface, fbm, lerp, ridge, smoothstep, stitch, surface_nets,
                    trace)
from skeleton import (LENGTHS, ROOTS_X, THUMB_AXIS, THUMB_LENGTHS, THUMB_NAIL, THUMB_ROOT, finger_axis, finger_root)

# Per-digit girth, index to little finger.
GIRTH = [1.03, 1.05, 1.02, .90]
# Fingertips stop short of the last joint length, where the weapon grips expect them.
FINGER_END = -.0052
# Centre line of the moulded guard across the knuckles.
KNUCKLE_Z = -.0860


def finger_limb(i):
    a, b, c = LENGTHS[i]
    pip, dip, tip = a, a + b, a + b + c + FINGER_END
    g = GIRTH[i]
    # The buried root starts thin so the smooth union leaves no ledge on the hand.
    width = [(-.022, .0050), (-.004, .0082), (.006, .0089), (a * .55, .0088), (pip - .004, .0091),
             (pip + .003, .0091), (pip + b * .5, .0085), (dip, .0084), (dip + c * .4, .0081), (tip, .0072)]
    dorsal = [(-.022, .0040), (-.008, .0092), (0, .0104), (.010, .0100), (a * .55, .0094), (pip - .003, .0106),
              (pip + .004, .0103), (pip + b * .55, .0088), (dip, .0085), (dip + c * .4, .0074), (tip, .0060)]
    palmar = [(-.022, .0040), (-.004, .0060), (.008, .0063), (a * .55, .0066), (pip, .0060), (pip + b * .5, .0063),
              (dip, .0054), (dip + c * .4, .0060), (tip, .0052)]
    scale = lambda keys: [(t, v * g) for t, v in keys]
    return Limb(finger_root(i), finger_axis(i), tip, scale(width), scale(dorsal), scale(palmar), cap=.0110 * g, tail=.022)


def thumb_limb():
    ip, tip = THUMB_LENGTHS[0], sum(THUMB_LENGTHS) - .0005
    return Limb(THUMB_ROOT, THUMB_AXIS, tip,
                [(-.026, .0050), (-.010, .0098), (.004, .0112), (.014, .0112), (.030, .0102), (ip - .003, .0106), (ip + .010, .0104), (ip + .022, .0098), (tip, .0084)],
                [(-.026, .0040), (-.012, .0082), (.002, .0098), (.012, .0104), (.030, .0098), (ip - .001, .0108), (ip + .012, .0090), (tip, .0074)],
                [(-.026, .0050), (-.010, .0080), (.012, .0092), (.030, .0088), (ip, .0085), (ip + .012, .0086), (tip, .0064)],
                cap=.0125, power=2.2, tail=.026, up=THUMB_NAIL)


def anatomy(step):
    """Base form without panels. Every weapon grip is fitted to these volumes, most tightly on the
    palmar side, so rerun each weapon's `check.py` after changing them."""
    field = Field((-.060, -.076, -.216), (.110, .040, .068), step)
    # Wrist and carpus thin out inside the palm.
    field.add(Limb((0, 0, .072), (0, 0, -1), .130,
                   [(0, .0345), (.020, .0325), (.050, .0308), (.072, .0308), (.092, .0350), (.130, .0330)],
                   [(0, .0290), (.020, .0268), (.050, .0240), (.072, .0226), (.092, .0208), (.130, .0140)],
                   [(0, .0290), (.020, .0262), (.050, .0212), (.072, .0188), (.092, .0174), (.130, .0140)],
                   cap=.030, power=2.15, tail=.002), .001)
    # Metacarpal rays carry the back of the hand; each ends in a knuckle head.
    for i in range(4):
        lift = [.0006, .0020, .0014, -.0014][i]
        head = finger_root(i) + np.array([0, lift, .002])
        base = np.array([ROOTS_X[i] * .76, -.0005, -.020])
        g = [1.05, 1.06, 1.03, .92][i]
        n = np.linalg.norm(head - base)
        field.add(Limb(base, head - base, n + .010,
                       [(-.018, .0050), (0, .0108), (n * .5, .0118 * g), (n, .0118 * g), (n + .01, .0098 * g)],
                       [(-.018, .0060), (0, .0176), (n * .45, .0172 * g), (n - .016, .0162 * g), (n - .003, .0182 * g), (n + .010, .0124 * g)],
                       [(-.018, .0060), (0, .0122), (n * .5, .0110 * g), (n, .0070 * g), (n + .01, .0058)], cap=.012, power=2.1, tail=.018), .007)
    # Palm padding: thenar and hypothenar eminences, distal pads.
    field.add(Ellipsoid((.0215, -.0070, -.036), (.0165, .0108, .0310), yaw=-.40, pitch=-.12), .010)
    field.add(Ellipsoid((-.0262, -.0020, -.046), (.0140, .0100, .0330), yaw=.05), .010)
    field.add(Ellipsoid((-.0070, -.0070, -.091), (.0205, .0060, .0120)), .008)
    # First dorsal interosseous: the fleshy web that fills the crook of the thumb.
    field.add(Ellipsoid((.0345, -.0030, -.0560), (.0120, .0100, .0230), yaw=-.35), .012)
    field.add(Ellipsoid((.0400, -.0130, -.0600), (.0100, .0085, .0170), yaw=-.35, pitch=-.45), .012)
    for i in range(3):
        mid = (finger_root(i) + finger_root(i + 1)) / 2
        field.add(Ellipsoid(mid + [0, .0010, -.0075], (.0085, .0045, .0105)), .006)
    palm = field.data.copy()
    field.add(thumb_limb(), .010, palm)
    for i in range(4):
        field.add(finger_limb(i), .0040, palm)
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
    """Which digit owns each vertex (-1 for the hand), and where on it the vertex sits."""

    def __init__(self, p):
        x, y, z = p.T
        self.digit = np.full(len(p), -1, np.int8)
        self.t, self.s, self.v, self.length = (np.zeros(len(p), np.float32) for _ in range(4))
        best = np.full(len(p), 1.35, np.float32)
        for i in range(5):
            limb = thumb_limb() if i == 4 else finger_limb(i)
            t, s, v = limb.local(x, y, z)
            q = np.hypot(s / .010, v / .011) + np.maximum(-t + (.010 if i == 4 else -.004), 0) / .004
            hit = q < best
            best = np.where(hit, q, best)
            self.digit[hit] = i
            self.t[hit], self.s[hit], self.v[hit] = t[hit], s[hit], v[hit]
            self.length[hit] = limb.length - .0025
        self.angle = np.arctan2(self.s, self.v)
        # Arc length around the digit from its dorsal ridge.
        self.around = self.angle * np.hypot(self.s, self.v)


CROOK = np.array([.052, -.012, -.075])
PALM_PATCH = [(-.030, -.020), (-.0335, -.046), (-.031, -.074), (-.022, -.083), (.018, -.084), (.026, -.077),
              (.022, -.066), (.006, -.056), (-.004, -.038), (-.006, -.018)]
THENAR_PATCH = [(.004, -.020), (.007, -.038), (.019, -.053), (.032, -.060), (.041, -.052), (.041, -.036), (.026, -.018)]
BACK_PANEL = [(-.013, -.014), (.013, -.014), (.0215, -.050), (.0245, -.073), (-.0245, -.073), (-.0215, -.050)]


def palm_line(x, z):
    """Height of the seam along the sides of the hand; it drops around the thumb."""
    return lerp(-.0050, -.0085, smoothstep(.030, .052, x) * smoothstep(-.105, -.090, z))


def seam_height(p):
    """Signed height over the seam line: along the hand's sides, then along the thumb's own."""
    x, y, z = p.T
    t, s, v = thumb_limb().local(x, y, z)
    return lerp(y - palm_line(x, z), v, smoothstep(-.004, .020, t) * smoothstep(.024, .015, np.hypot(s, v)))


def leather_field(p, r):
    """Zero contour is the seam between the leather palm and the knit back."""
    z = p[:, 2]
    crook = np.linalg.norm((p - CROOK) / [.020, .017, .017], axis=1)
    height = seam_height(p) - .020 * np.exp(-crook ** 4)
    wrap = np.where(r.digit == 4, .0165, .0125)
    tip = np.where(r.digit >= 0, r.length - wrap - .0022 * np.cos(r.angle) - r.t, .01)
    cuff = z + .004
    sides = np.minimum(height, tip)
    # Smooth intersection with the wrist seam.
    return np.maximum(np.minimum(sides, .008), np.minimum(cuff, .008))


def dress(base):
    """Add every sewn, moulded and worn detail. Returns the fine surface and its material maps."""
    r0 = Regions(base.v)
    n0 = base.normals()
    x, y, z = base.v.T
    leather0 = base.smooth(leather_field(base.v, r0), 3)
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
    dorsal, palmar = smoothstep(-.1, .35, ny), smoothstep(.1, -.35, ny)
    hand = smoothstep(.004, -.004, z)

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
    h = fold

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
    top = ny > .05
    front, side, back_edge = KNUCKLE_Z - .0055, KNUCKLE_Z + .0025, KNUCKLE_Z + .0070
    bar = polygon(x, z + .10 * np.abs(x) ** 1.2, [(-.0335, front), (-.0335, side), (-.028, back_edge), (.028, back_edge), (.0335, side), (.0335, front)], .0015)
    bar = np.where(top, bar, .02)
    guard = bar_rise = plateau(bar, 1.1 * MM, .0012)
    rubber = bar
    for i in range(4):
        u, w = x - ROOTS_X[i], z - KNUCKLE_Z
        taper = 1 - .10 * smoothstep(0, .010, w)
        shield = np.where(top, box(u / taper, w, .0070, .0088, .0034), .02)
        rise = plateau(shield, 2.1 * MM, .0019)
        inner = np.where(top, box(u / taper, w, .0042, .0062, .0020), .02)
        rise -= .75 * MM * smoothstep(.0004, -.0004, inner)
        ribs = np.abs(((w + .0062) / .0031) % 1 - .5) * .0031
        rise += .75 * MM * smoothstep(.0002, -.0005, inner) * smoothstep(.00115, .0007, ribs)
        guard = np.maximum(guard, rise + bar_rise * (shield < 0) * .35)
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
            plates = [(first * .53, first * .235, .0056 * g, .65), (first + second * .52, second * .235, .0053 * g, 1.2)]
        keep_h, keep_d = guard[on], rubber[on]
        for centre, half, wide, height in plates:
            u = t - centre
            shape = np.where(face, box(a * (1 + .18 * u / half), u, wide, half, .0026), .02)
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
    theta = np.arctan2(x, y)
    strap_z = z - .0130
    ribs = np.cos(theta * 58) * smoothstep(.026, .029, z)
    h += cuff * .30 * MM * ribs
    around = theta * .030
    band = np.abs(strap_z) - .0105
    lap = box(around - .004, strap_z, .0215, .0118, .0050)
    strap = np.minimum(band, lap)
    lift = plateau(band, 1.25 * MM, .0006)
    lift = np.maximum(lift, np.where(lap < 0, 1.25 * MM + plateau(lap, 1.5 * MM, .0007), 0))
    edge = smoothstep(.0002, -.0002, strap)
    h = lerp(h, 0, edge) + lift
    h -= .35 * MM * np.exp(-((strap - .0003) / .0005) ** 2)
    run = np.where(np.abs(lap + .0021) < .0012, np.abs(lap + .0021), 1)
    along = np.where(np.abs(np.abs(strap_z) - .0097) < .0012, around, z)
    thread_d, hole_d = stitch(run, along, .0030)
    bar_u = around - .0165
    cross = np.minimum(np.abs(np.abs(bar_u) - .0052) + np.where(np.abs(strap_z) < .0078, 0, 1),
                       np.abs(np.abs(strap_z) - .0072) + np.where(np.abs(bar_u) < .0056, 0, 1))
    thread_e, hole_e = stitch(cross, np.where(np.abs(np.abs(strap_z) - .0072) < .0006, bar_u, strap_z), .0026)
    thread_d, hole_d = np.maximum(thread_d, thread_e), np.maximum(hole_d, hole_e)
    h += (.32 * thread_d - .22 * hole_d) * MM
    # Moulded pull tab at the strap end.
    tab = box(around + .0135, strap_z, .0052, .0085, .0024)
    h += plateau(tab, 1.0 * MM, .0008) - .55 * MM * smoothstep(.0002, -.0004, box(around + .0135, strap_z, .0036, .0066, .0014)) \
        * smoothstep(.0006, .0002, np.abs((strap_z / .0030) % 1 - .5) * .0030)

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
                  'surface': np.stack([np.clip(rough, .3, 1), grain], 1).astype(np.float32)}
