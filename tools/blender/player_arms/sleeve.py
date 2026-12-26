"""Dress the draped sleeve: hems, hook-and-loop cuff, felled seams, elbow panel and camouflage."""
import numpy as np
from drape import CUFF, CUFF_TOP, TOP, drape, resample, tube_faces
from glove import box, plateau
from sculpt import MM, Surface, fbm, lerp, noise, smoothstep, stitch

HEM, LINING = .0030, .024
SEAMS = (2.55, -1.05)


def hem_rows(outer, count=26):
    """Fold the first ring inwards: a rounded lip, then a lining that hides the wrist gap."""
    first = outer[0]
    out = first * [1, 1, 0] / np.linalg.norm(first[:, :2], axis=1)[:, None]
    lip = []
    turn = count // 2
    for i in range(turn):
        a = np.pi * (i + 1) / turn
        lip.append(first - out * (1 - np.cos(a)) * HEM / 2 - [0, 0, np.sin(a) * HEM * .55])
    for i in range(count - turn):
        lip.append(first - out * HEM + [0, 0, LINING * (i + 1) / (count - turn)])
    return np.stack(lip[::-1]).astype(np.float32)


def camouflage(p):
    """Original arid woodland blend: soft khaki ground, layered blots, thin twig accents."""
    q = p + np.stack([noise(p, .020, 201), noise(p, .020, 202), noise(p, .020, 203)], 1) * .006
    long = np.array([1.0, 1.0, 1.75])
    ground = smoothstep(-.35, .45, fbm(q, .075 * long, 2, 210))[:, None]
    color = lerp(np.array([.118, .094, .052]), np.array([.084, .086, .044]), ground)

    def blot(size, seed, threshold, soft, octaves=3):
        n = fbm(q, size * long, octaves, seed, .45)
        return smoothstep(threshold - soft, threshold + soft, n)[:, None]
    color = lerp(color, np.array([.050, .058, .027]), blot(.044, 221, .15, .020))
    color = lerp(color, np.array([.150, .122, .073]), blot(.036, 231, .24, .024))
    color = lerp(color, np.array([.060, .040, .021]), blot(.031, 241, .24, .014))
    color = lerp(color, np.array([.030, .034, .018]), blot(.024, 251, .33, .010))
    twig = np.abs(noise(q, .026 * long, 261)) + .22 * smoothstep(.0, -.5, noise(q, .030, 262))
    color = lerp(color, np.array([.024, .018, .011]), (smoothstep(.050, .034, twig) * smoothstep(.0, .25, noise(q, .034, 263)))[:, None])
    spark = np.abs(noise(q, .021 * long, 271)) + .25 * smoothstep(.05, -.4, noise(q, .025, 272))
    color = lerp(color, np.array([.205, .172, .110]), (smoothstep(.040, .026, spark) * smoothstep(.15, .35, noise(q, .030, 273)))[:, None])
    return color


def smooth(grid, rounds):
    """`Surface.smooth` for the tube, whose neighbours need no table."""
    degree = np.full((len(grid), 1, 1), 4, np.float32)
    degree[[0, -1]] = 3
    for _ in range(rounds):
        total = np.roll(grid, 1, 1) + np.roll(grid, -1, 1)
        total[1:] += grid[:-1]
        total[:-1] += grid[1:]
        grid = grid + .6 * (total / degree - grid)
    return grid.reshape(-1, 3)


def dress(rows=2200, columns=1024):
    outer = resample(drape(), rows, columns).astype(np.float32)
    hem = hem_rows(outer)
    n_hem = len(hem)
    v = np.concatenate([hem, outer])
    shape = v.shape[:2]
    surface = Surface(v.reshape(-1, 3), tube_faces(*shape))
    up = surface.normals()
    angle = np.tile(np.arange(columns) / columns * 2 * np.pi, shape[0])
    angle = np.where(angle > np.pi, angle - 2 * np.pi, angle).astype(np.float32)
    rest = np.linspace(CUFF, TOP, rows)
    z = np.repeat(np.concatenate([np.full(n_hem, CUFF), rest]), columns).astype(np.float32)
    out = np.repeat(np.arange(shape[0]) >= n_hem, columns)
    girth = np.repeat(np.concatenate([np.full(n_hem, .0335), np.interp(rest, [.034, .08, .2, .3, .64], [.0335, .0345, .0415, .0420, .0500])]), columns)
    around = (angle * girth).astype(np.float32)
    # Undeformed cloth coordinates carry print and noise, so folds never smear them.
    cloth = np.stack([np.sin(angle) * girth, np.cos(angle) * girth, z * 1.08], 1).astype(np.float32)
    h = np.zeros(len(z), np.float32)
    threads, holes = np.zeros_like(h), np.zeros_like(h)

    def sew(distance, along, live=1.0, pitch=.0034, radius=.00036):
        nonlocal h, threads, holes
        a, b = stitch(np.abs(distance), along, pitch, .72, radius)
        a, b = a * live * out, b * live * out
        pull = np.exp(-(distance / .0016) ** 2) * live * out
        h = h + (.34 * a - .30 * b - .22 * pull) * MM
        threads, holes = np.maximum(threads, a), np.maximum(holes, b)

    # Fine crumple the solver does not resolve, stronger in fold valleys.
    broad = smooth(v, 60)
    bend = np.sum((surface.v - broad) * up, 1)
    sleeve = smoothstep(CUFF_TOP - .002, CUFF_TOP + .006, z)
    crumple = fbm(cloth, (.010, .010, .0075), 4, 301)
    h += sleeve * crumple * (.32 + .30 * smoothstep(0, -.0004, bend)) * MM
    # Flat-felled seams, puckered by their two rows of thread.
    for a0 in SEAMS:
        d = (angle - a0) * girth + .0012 * noise(np.stack([z, z * 0, z * 0], 1), .06, 310)
        strip = np.abs(d) - .0043
        h += out * sleeve * (plateau(strip, .62 * MM, .0007) - .22 * MM * np.exp(-((d - .0047) / .0004) ** 2))
        pucker = np.exp(-(d / .0085) ** 2) * noise(np.stack([d * .35, z, z * 0], 1), (.004, .0042, 1), 311)
        h += out * sleeve * .40 * MM * pucker
        sew(d - .0031, z, sleeve)
        sew(d + .0031, z, sleeve)
    # Double-layer elbow panel.
    elbow_z = z - .312
    side = np.where(np.abs(angle) > np.pi / 2, (np.abs(angle) - np.pi) * np.sign(angle), 9) * girth
    panel = box(side * (1 + .9 * np.abs(elbow_z)), elbow_z, .047, .078, .020)
    h += out * plateau(panel, .75 * MM, .0008) - out * .25 * MM * np.exp(-((panel - .0003) / .0005) ** 2)
    run = np.where(np.abs(side) * .078 > np.abs(elbow_z) * .047, elbow_z, side)
    sew(panel + .0020, run)
    sew(panel + .0068, run)
    reinforced = smoothstep(.0002, -.0002, panel) * out

    # Cuff: doubled cloth, stitched at both edges, with a tab closing over loop pile.
    cuff = smoothstep(CUFF_TOP - .0002, CUFF_TOP - .0009, z)
    h += out * cuff * .85 * MM * smoothstep(CUFF - .001, CUFF + .0006, z)
    h -= out * .35 * MM * np.exp(-((z - CUFF_TOP) / .0005) ** 2)
    ripple = noise(np.stack([around, z * .6, z * 0], 1), (.0085, .016, 1), 320)
    h += out * cuff * .30 * MM * ripple
    for line in (CUFF + .0035, CUFF_TOP - .0030, CUFF_TOP - .0072):
        sew(z - line, around)
    tab_u, tab_z = around - .012, z - (CUFF + CUFF_TOP) / 2
    pile = box(tab_u - .024, tab_z, .022, .0135, .002)
    h += out * plateau(pile, .8 * MM, .0006) + out * smoothstep(.0002, -.0002, pile) * .22 * MM * noise(cloth, .0007, 321)
    sew(pile + .0016, np.where(np.abs(tab_u - .024) * .6 > np.abs(tab_z), tab_z, around))
    taper = 1 + .16 * smoothstep(-.026, .026, tab_u)
    tab = box(tab_u, tab_z * taper, .0275, .0150, .0055)
    on_tab = smoothstep(.0002, -.0002, tab) * out
    h = lerp(h, .85 * MM * cuff, on_tab)
    threads, holes = threads * (1 - on_tab), holes * (1 - on_tab)
    h += out * plateau(tab, 2.1 * MM, .0009) - out * .40 * MM * np.exp(-((tab - .0004) / .0006) ** 2)
    h += on_tab * .55 * MM * smoothstep(-.012, .030, tab_u)
    edge = np.where(np.abs(np.abs(tab_z * taper) - .0150) < np.abs(np.abs(tab_u) - .0275), tab_u, tab_z)
    sew(tab + .0022, edge)
    cross_u = tab_u + .0165
    bars = box(cross_u, tab_z, .0065, .0098, .0004)
    sew(np.where(np.abs(bars) < .0012, bars, 1), np.where(np.abs(np.abs(tab_z) - .0098) < .0008, tab_u, tab_z), pitch=.0029)
    cut = np.minimum(np.abs(cross_u * .0098 - tab_z * .0065), np.abs(cross_u * .0098 + tab_z * .0065)) / np.hypot(.0065, .0098)
    sew(np.where(bars < 0, cut, 1), tab_z * 1.2, pitch=.0029)

    surface.v = surface.v + up * h[:, None]

    # ---- material maps ---------------------------------------------------------
    color = camouflage(cloth)
    # Doubled pieces are cut from another part of the print.
    doubled = np.clip(reinforced + on_tab + cuff * (1 - on_tab), 0, 1)
    on = doubled > 0
    color[on] = lerp(color[on], camouflage(cloth[on] + [.21, .13, .37]), doubled[on, None])
    is_pile = smoothstep(.0002, -.0002, pile) * out * (1 - on_tab)
    color = lerp(color, np.array([.050, .052, .030]), is_pile[:, None])
    color = color * (1 - .10 * reinforced)[:, None]
    mid, tiny = fbm(cloth, .011, 4, 331), fbm(cloth, .0018, 3, 332)
    big = fbm(cloth, .060, 3, 333)
    color = color * (1 + .10 * mid + .06 * tiny + .08 * big)[:, None]
    color = lerp(color, np.array([.108, .098, .058]), np.clip(threads * 1.4, 0, 1)[:, None])
    color = color * (1 - .5 * np.clip(holes, 0, 1))[:, None]
    # Sun-bleached, abraded crests; sweat-dark valleys; pale dust caught on the weave.
    relief = np.sum((surface.v - smooth(surface.v.reshape(*shape, 3), 40)) * up, 1)
    crest, valley = smoothstep(.00008, .00065, relief), smoothstep(-.00005, -.0006, relief)
    fade = crest * (.30 + .5 * smoothstep(-.2, .5, mid))
    color = lerp(color, color * 1.32 + np.array([.016, .013, .009]), fade[:, None])
    color = color * (1 - .26 * valley)[:, None]
    dust = np.clip(.03 + .16 * smoothstep(.02, .6, big + .5 * mid) + .20 * smoothstep(.14, .02, z) * smoothstep(-.4, .5, mid), 0, .4)
    dust = dust + .25 * reinforced * smoothstep(-.1, .6, mid)
    color = lerp(color, np.array([.235, .175, .108]), np.clip(dust, 0, .45)[:, None])
    rough = .89 + .03 * mid - .05 * crest + .03 * dust
    rough = lerp(rough, .72, np.clip(threads, 0, 1))
    twill = np.clip(reinforced + on_tab + cuff * out, 0, 1)
    color = np.where(out[:, None], color, np.array([.045, .043, .028]) * (1 + .1 * tiny)[:, None])
    return surface, shape, n_hem, {
        'color': np.clip(color * .84, 0, 1).astype(np.float32),
        'surface': np.stack([np.clip(rough, .3, 1), twill], 1).astype(np.float32)}
