"""The world's tiling surfaces. Each layer sculpts a height field first, then paints from it: dirt
settles in gaps, edges bleach and wear. Albedo is linear and, where the palette tints it, neutral."""
import numpy as np

import tile
from tile import (blur, cavity, courses, cracks, grid, mix, noise, occlusion, per, scatter, step,
                  tint, unit, voronoi, warp)

LAYERS = {}


def layer(metres, color=1, relief=2):
    """Register a layer covering `metres` per tile, whose maps store every `color`-th and
    `relief`-th sculpted texel."""
    def register(make):
        LAYERS[make.__name__] = (metres, color, relief, make)
        return make
    return register


def surface(height, albedo, rough, ao=None, metal=None, metres=2., strength=1.):
    ao = occlusion(height, metres, strength) if ao is None else ao
    return dict(height=height, albedo=np.clip(albedo, .004, .92), rough=np.clip(rough, .04, 1),
                mask=ao if metal is None else metal)


# ------------------------------------------------------------------------------ masonry
@layer(2.6)
def plaster(m):
    """Lime render: trowel passes, sandy grain, crazing, and flakes gone down to the base coat."""
    a, b = noise(1, 1, 7, .8), noise(2, 1, 7, .8)
    sweep = warp(noise(3, 3, 120, 1.1, (1, 5)), a * .02, b * .03)
    swirl = warp(noise(4, 3, 90, 1.1, (4, 1)), b * .03, a * .02)
    blend = step(-.5, .5, noise(5, 1, 5, 1))
    trowel = mix(sweep, swirl, blend)
    h = noise(6, 1, 6, 1.2) * .0022 + trowel * .0007 + noise(7, 60, 700, .1) * .00022
    border, ident, *_ = voronoi(9, 8, 1, noise(9, 3, 80, .8) * .012, noise(10, 3, 80, .8) * .012)
    gone = step(.80, .84, unit(noise(11, 2, 40, .9) + per(ident, 12, -.7, .7)))
    lip = blur(gone, 2.5)
    base = noise(13, 30, 500, .35)
    h = mix(h, h - .0042 + base * .00055, lip)
    crack = cracks(14, 6, .016, .3) * step(-.4, 1.2, noise(24, 1, 6, 1))
    craze = cracks(17, 26, .006, .25)
    pits = step(.965, .985, unit(noise(20, 90, 420, 0)))
    h = h - crack * .0022 - craze * .0006 - pits * .0016
    wash = noise(21, 1, 10, 1)
    speck = noise(22, 120, 800, 0)
    c = tint(unit(wash + trowel * .35), (0, '#cbc4b8'), (.45, '#dfdad0'), (1, '#efece5'))
    c = c * (1 + speck * .028 + trowel * .035)[..., None]
    raw = tint(unit(base + noise(23, 2, 60, .8)), (0, '#8d7f6b'), (.5, '#a89a84'), (1, '#c4b8a2'))
    c = mix(c, raw, gone)
    c = mix(c, tint(wash, (0, '#6e6557'), (1, '#6e6557')), np.clip(crack * .8 + craze * .35 + pits * .5, 0, 1))
    rim = np.clip(cavity(lip, m, .008) * 2.2, 0, 1) * (1 - gone)
    c = mix(c, 1.0, rim * .25)
    return surface(h, c, .86 + trowel * .025 + gone * .08 - unit(wash) * .05, metres=m, strength=1.2)


@layer(1.6)
def brick(m):
    """Thin fired bricks in thick lime mortar: what the render hides."""
    rows = [1 + .1 * s for s in tile.rng(30).uniform(-1, 1, 20)]
    d, ident, lx, ly = courses(rows, [6 + (k * 7 % 3 == 0) for k in range(20)], 31, .010, .0032, .9)
    d = d * m + noise(32, 12, 220, .7) * .0011
    face = step(0, .007, d)
    tilt = per(ident, 33, -1, 1) * lx * .0022 + per(ident, 34, -1, 1) * ly * .0016
    broken = step(.86, .9, per(ident, 35))
    rough = noise(36, 20, 600, .5)
    chips = step(.9, .97, unit(noise(37, 10, 160, .4) + (1 - step(0, .02, d)) * 1.3))
    h = face * (.012 + per(ident, 38, -.0035, .0035) + tilt) + rough * .00075 * (.5 + face)
    h = h - broken * face * (.009 + noise(39, 6, 90, .7) * .0025) - chips * face * .004
    squeeze = (1 - face) * step(.4, .8, unit(noise(40, 5, 70, .8)))
    h = h + squeeze * .0055
    hue = per(ident, 41)
    c = tint(hue, (0, '#80573f'), (.35, '#9b7050'), (.7, '#b08a66'), (.9, '#c4a582'), (1, '#6f4f3d'))
    c = c * (1 + rough * .07 + noise(42, 3, 40, .7) * .08)[..., None]
    c = mix(c, tint(hue, (0, '#b48a68'), (1, '#c2a07c')), np.clip(chips + broken, 0, 1) * .55)
    mortar = tint(unit(rough + noise(43, 3, 50, .8)), (0, '#8c8171'), (.6, '#b3a78f'), (1, '#cbc1aa'))
    c = mix(mortar, c, face)
    smear = step(.68, .95, unit(noise(44, 3, 60, .8)))
    c = mix(c, tint(smear, (0, '#c9bfa8'), (1, '#c9bfa8')), smear * .45)
    dusty = step(-.2, 1.8, noise(45, 1, 40, .9) + rough * .4)
    c = mix(c, tint(hue, (0, '#b8a383'), (1, '#b8a383')), dusty * .5)
    return surface(h, c, .9 + rough * .02 - face * .04, metres=m, strength=.8)


@layer(2.4)
def ashlar(m):
    """Dressed limestone courses with soft, broken arrises and tooling still in the faces."""
    d, ident, lx, ly = courses([1, .86, 1.1, .92, 1.08, .9], [4, 3, 4, 3, 5, 3], 50, .0035, .0011, .45)
    d = d * m + noise(51, 6, 200, .8) * .0022
    face = step(0, .006, d)
    dome = step(0, .05, d)
    bite = step(.80, .93, unit(noise(52, 5, 90, .7) + (1 - dome) * 1.5))
    grain = noise(53, 30, 800, .35)
    angle = per(ident, 54, -.6, .6)
    u, v = grid()
    chisel = np.sin((u * np.cos(angle) + v * np.sin(angle)) * 2 * np.pi * 150 + noise(55, 4, 40, .8) * 1.5)
    tooled = step(.45, .7, per(ident, 56)) * step(-.4, .6, noise(57, 2, 12, .8))
    pits = step(.93, .975, unit(noise(58, 40, 260, .1))) * step(-.2, 1, noise(59, 1, 8, 1))
    h = face * .010 + dome * .0045 + per(ident, 60, -.003, .003) * face
    h = h + (per(ident, 61, -1, 1) * lx + per(ident, 62, -1, 1) * ly) * .0016 * face
    h = h + grain * .00042 + noise(63, 3, 30, .8) * .0008 + chisel * tooled * .0005 * face
    h = h - bite * face * .0065 - pits * .0032 * face
    crack = cracks(64, 4, .02, .2) * face
    h = h - crack * .003
    hue = per(ident, 66)
    c = tint(hue, (0, '#b59f7c'), (.3, '#cdbb99'), (.6, '#d8caae'), (.85, '#c4a983'), (1, '#e0d6bf'))
    bed = noise(67, 2, 60, .9, (6, 1))
    c = c * (1 + bed * .05 + grain * .045)[..., None]
    c = mix(c, tint(hue, (0, '#dccfb4'), (1, '#e6dcc6')), bite * .55)
    lichen = step(.88, .97, unit(noise(68, 8, 200, .5) + noise(69, 1, 5, 1) * .8))
    c = mix(c, tint(hue, (0, '#6f695c'), (1, '#7d7767')), np.clip(lichen * .5 + crack * .7 + pits * .4, 0, 1))
    joint = tint(unit(grain), (0, '#756a58'), (1, '#a39780'))
    c = mix(joint, c, face)
    return surface(h, c, .84 + grain * .02 + (1 - face) * .1 - tooled * .03, metres=m, strength=.8)


@layer(2.5)
def concrete(m):
    """Site-cast concrete: board lifts, bug holes, pour lines, stains and aggregate at the breaks."""
    _, v = grid()
    boards = 10
    k = np.floor(v * boards).astype(np.int32)
    edge = np.minimum(v * boards % 1, 1 - v * boards % 1) / boards * m
    lift = tile.rng(70).uniform(-1, 1, boards).astype(np.float32)[k]
    seam = step(.006, .001, edge + noise(71, 4, 60, .8) * .0012) * step(-.7, .5, noise(72, 1, 6, 1))
    grainy = noise(73, 4, 300, .5, (14, 1))
    fine = noise(74, 60, 900, .1)
    h = lift * .0009 + seam * .0013 + grainy * .00022 + fine * .00018 + noise(75, 1, 8, 1.2) * .0018
    holes = step(.968, .985, unit(noise(76, 50, 230, 0) + noise(77, 2, 10, 1) * .5))
    spall = step(.93, .945, unit(noise(78, 2, 50, .9)))
    lip = blur(spall, 2)
    stones, ids = scatter(np.zeros_like(h), 79, 9000, (.005, .016), m, (0, .3))
    h = mix(h - holes * .003, h - .009 + stones * .8 + noise(80, 40, 500, .3) * .0006, lip)
    crack = cracks(81, 3, .03, .35)
    h = h - crack * .0035
    wash = noise(82, 1, 14, 1)
    c = tint(unit(wash + lift * .5), (0, '#8f8b83'), (.5, '#aaa69c'), (1, '#c1bdb2'))
    c = c * (1 + fine * .035 + grainy * .03)[..., None]
    gravel = np.where(ids >= 0, per(np.maximum(ids, 0), 83), .5)
    c = mix(c, tint(gravel, (0, '#6d675d'), (.5, '#98907f'), (1, '#bdb29c')), spall)
    streak = step(.72, .98, unit(warp(noise(84, 2, 90, .7, (1, 12)), wash * .01, 0)))
    c = c * (1 - streak * .2 * (1 - spall) - holes * .35 - crack * .5 - seam * .06)[..., None]
    return surface(h, c, .82 + fine * .02 + spall * .12 - streak * .04, metres=m)


# ------------------------------------------------------------------------------ ground
@layer(2.4)
def paving(m):
    """Worn limestone flags with sand-packed joints."""
    d, ident, lx, ly = courses([1.1, .8, 1, .7, 1.2], [4, 5, 4, 6, 3], 100, .009, .0018, .7)
    d = d * m + noise(101, 5, 160, .8) * .003
    face = step(0, .012, d)
    worn = step(0, .09, d)
    grain = noise(102, 40, 800, .3)
    h = face * .011 + worn * .003 + per(ident, 103, -.0045, .0045) * face
    h = h + (per(ident, 104, -1, 1) * lx + per(ident, 105, -1, 1) * ly) * .003 * face
    h = h + noise(106, 2, 40, .9) * .0009 + grain * .00025
    chips = step(.86, .95, unit(noise(107, 6, 110, .6) + (1 - worn) * 1.2)) * face
    split = cracks(108, 3, .025, .5) * step(.55, .6, per(ident, 111)) * face
    h = h - chips * .006 - split * .006
    sand = noise(112, 3, 60, .8) * .0016 + .0035 + noise(113, 80, 900, 0) * .00025
    dusty = step(-.0008, .0016, sand - h)
    h = np.maximum(h, sand)
    hue = per(ident, 114)
    c = tint(hue, (0, '#96897a'), (.35, '#ada08d'), (.7, '#bfb29c'), (1, '#a18c74'))
    c = c * (1 + grain * .04 + noise(115, 2, 30, .8) * .07)[..., None]
    c = mix(c, tint(hue, (0, '#cabfa9'), (1, '#d1c6b0')), chips * .4)
    c = c * (1 - split * .55)[..., None]
    loose = tint(unit(sand + grain * .0004), (0, '#9a815f'), (1, '#c5ab84'))
    c = mix(c, loose, np.maximum(dusty, step(.4, 1.6, noise(116, 2, 40, .9)) * .45))
    polish = worn * step(-.6, .8, noise(117, 2, 14, 1))
    return surface(h, c, .86 - polish * .24 + dusty * .1, metres=m)


@layer(2.2)
def cobble(m):
    """Old setts, rounded by carts and packed with earth."""
    d, ident, lx, ly = courses([1 + .12 * s for s in tile.rng(120).uniform(-1, 1, 15)],
                               [11 + k * 5 % 4 for k in range(15)], 121, .006, .0035, .5)
    d = d * m + noise(122, 8, 160, .7) * .0028
    lo = np.clip(d / .06, 0, 1)
    dome = np.sqrt(np.maximum(0, 1 - (1 - lo) ** 2.4))
    grain = noise(123, 40, 700, .3)
    h = dome * .024 + per(ident, 124, -.006, .006) * step(0, .01, d)
    h = h + (per(ident, 125, -1, 1) * lx + per(ident, 126, -1, 1) * ly) * .004 * lo
    h = h + noise(127, 10, 120, .7) * .0011 * lo + grain * .0003
    pits = step(.9, .96, unit(noise(128, 30, 200, .2))) * lo
    h = h - pits * .003
    earth = .0065 + noise(129, 2, 50, .9) * .0028 + noise(130, 90, 900, 0) * .0004
    fill = step(-.0015, .0015, earth - h)
    h = np.maximum(h, earth)
    hue = per(ident, 131)
    c = tint(hue, (0, '#5d564e'), (.3, '#7b7165'), (.6, '#918574'), (.85, '#a5977f'), (1, '#6b5a4c'))
    c = c * (1 + grain * .06 + noise(132, 4, 60, .8) * .08)[..., None]
    c = mix(c, tint(hue, (0, '#b3a68f'), (1, '#b3a68f')), step(.75, 1, dome) * step(0, 1.6, noise(133, 3, 50, .7)) * .3)
    soil = tint(unit(earth + grain * .0008), (0, '#7a6247'), (.6, '#a38862'), (1, '#bfa57c'))
    c = mix(c, soil, fill)
    return surface(h, c, .88 - step(.8, 1, dome) * .26 * (1 - fill) + fill * .06, metres=m, strength=.7)


@layer(3., relief=4)
def sand(m):
    """Wind-rippled sand with grit, twigs of shadow and a few half-buried stones."""
    u, v = grid()
    bend = noise(140, 1, 9, 1)
    phase = (v * 26 + u * 3) + bend * .55 + noise(141, 6, 40, .8) * .09
    wave = phase % 1
    ripple = np.where(wave < .68, wave / .68, (1 - wave) / .32)
    ripple = blur(ripple.astype(np.float32), 5) * step(-1.1, .5, noise(142, 1, 7, 1))
    fine = noise(143, 150, 1000, -.2)
    h = ripple * .0052 + noise(144, 1, 8, 1.2) * .006 + noise(145, 12, 120, .5) * .0006 + fine * .00028
    h, ids = scatter(h, 146, 1100, (.004, .022), m, (.0, .35), step(-.3, 1.2, noise(147, 1, 6, 1)))
    stone = (ids >= 0).astype(np.float32)
    c = tint(unit(ripple * .5 + bend * .35 + fine * .12), (0, '#a38c6c'), (.5, '#bea686'), (1, '#d6c4a4'))
    c = c * (1 + fine * .05)[..., None]
    dark = step(.94, .985, unit(noise(148, 200, 1000, 0)))
    c = c * (1 - dark * .35)[..., None]
    c = mix(c, tint(per(np.maximum(ids, 0), 149), (0, '#75654f'), (.6, '#a08b6b'), (1, '#c9b897')), stone)
    return surface(h, c, .93 - stone * .12, metres=m, strength=.8)


@layer(2.8, relief=4)
def dirt(m):
    """Trodden earth: a dried crust, gravel pressed into it and straw."""
    crust = noise(160, 1, 10, 1.1)
    border, ident, *_ = voronoi(17, 161, 1, noise(162, 3, 90, .7) * .01, noise(163, 3, 90, .7) * .01)
    dry = step(-.2, .9, noise(164, 1, 6, 1))
    plate = step(0, .006, border) * dry + (1 - dry)
    fine = noise(165, 60, 900, .1)
    h = crust * .006 + plate * .0028 + per(ident, 166, -.001, .001) * dry + fine * .00045
    h = h + noise(167, 8, 90, .7) * .0016
    loose = step(-.6, 1.2, noise(168, 1, 9, .9))
    h, ids = scatter(h, 169, 9000, (.003, .02), m, (-.05, .35), loose)
    h, big = scatter(h, 170, 110, (.02, .045), m, (.1, .4), loose, .8)
    stone = np.maximum(ids >= 0, big >= 0).astype(np.float32)
    c = tint(unit(crust + fine * .22), (0, '#7b6245'), (.5, '#9a7e5b'), (1, '#b99c74'))
    c = c * (1 - (1 - plate) * .35 + fine * .05)[..., None]
    which = per(np.maximum(np.where(big >= 0, big + 7000, ids), 0), 171)
    c = mix(c, tint(which, (0, '#6a5e4e'), (.5, '#9b8d76'), (.9, '#bfb196'), (1, '#8a5f45')), stone)
    dusty = step(.2, 1.5, noise(172, 3, 60, .8)) * .5
    c = mix(c, tint(crust, (0, '#b79a72'), (1, '#b79a72')), dusty)
    return surface(h, c, .93 - stone * .1, metres=m, strength=.8)


@layer(1.8)
def gravel(m):
    """Demolition gravel: broken stone, brick and mortar crumbs in dust."""
    h = noise(180, 1, 12, 1) * .005 + noise(181, 60, 800, .2) * .0004
    h, a = scatter(h, 182, 14000, (.004, .014), m, (-.1, .3))
    h, b = scatter(h, 183, 2600, (.013, .042), m, (-.05, .3))
    ids = np.where(b >= 0, b + 9000, a)
    which = per(np.maximum(ids, 0), 184)
    fine = noise(185, 50, 900, .1)
    c = tint(which, (0, '#6f665a'), (.35, '#958a79'), (.7, '#b5a992'), (.87, '#cdc3ad'), (.9, '#96573c'),
             (1, '#ad7050'))
    dust = tint(unit(fine), (0, '#8c7657'), (1, '#b89f79'))
    c = np.where((ids >= 0)[..., None], c, dust)
    settle = step(.002, -.004, cavity(h, m, .02))
    c = mix(c * (1 + fine * .05)[..., None], dust, settle * .6)
    return surface(h, c, .9 + settle * .06, metres=m, strength=.6)


@layer(4., 2, 4)
def cliff(m):
    """Weathered desert sandstone: beds of uneven hardness, joints and rubble-choked ledges."""
    _, v = grid()
    sag = noise(300, 1, 8, 1.4) * .012 + noise(301, 6, 60, .9) * .002
    bed, ident, *_ = courses([1.6, .5, 1.1, .35, .8, 1.9, .4, .9, .6, 1.3], [3, 7, 4, 9, 6, 2, 8, 5, 7, 4], 302, .002, .004, .5)
    row = np.floor(((v + sag) % 1) * 14).astype(int) % 14
    hard = per(row, 303, -1, 1)
    band = blur(hard.astype(np.float32), (2, 14))
    rough = noise(304, 2, 500, 1.05)
    fine = noise(305, 40, 900, .3)
    flute = noise(306, 5, 90, .8, (1, 5))
    joint = step(0, .02, bed * m)
    h = band * .05 + rough * .03 + flute * .012 + joint * .02 + per(ident, 307, -.02, .02) + fine * .002
    split = cracks(308, 7, .03, .5)
    h = h - split * .03
    c = tint(unit(band + rough * .35), (0, '#85695a'), (.3, '#a08770'), (.55, '#b5a088'), (.8, '#a08069'), (1, '#c8b79f'))
    c = c * (1 + rough * .06 + fine * .05)[..., None]
    varnish = step(.1, 1.6, noise(309, 2, 40, .9, (1, 6)) + band * .4)
    c = mix(c, tint(unit(fine), (0, '#685147'), (1, '#7a6255')), varnish * .4)
    c = c * (1 - np.clip((1 - joint) * .35 + split * .4, 0, .6))[..., None]
    return surface(h, c, .92 + fine * .02, metres=m, strength=.6)


@layer(3.)
def asphalt(m):
    """Coarse tarmac with polished aggregate, alligator cracks and one cold patch."""
    fine = noise(190, 100, 1000, 0)
    h = noise(191, 1, 8, 1.2) * .003 + fine * .0003
    h, ids = scatter(h, 192, 30000, (.004, .010), m, (.05, .4), None, .7)
    border, ident, *_ = voronoi(15, 193, 1, noise(194, 4, 80, .7) * .006, noise(195, 4, 80, .7) * .006)
    zone = step(.5, 1.3, noise(196, 1, 4, 1))
    crack = np.maximum(step(.0035, .001, border) * zone, cracks(197, 3, .03, .5))
    h = h - crack * .006 + per(ident, 200, -.0015, .0015) * zone
    which = per(np.maximum(ids, 0), 201)
    c = tint(which, (0, '#4b4a48'), (.6, '#6d6a66'), (1, '#918b82'))
    binder = tint(unit(fine), (0, '#3a3938'), (1, '#565452'))
    c = np.where((ids >= 0)[..., None], c, binder)
    dusty = step(-.8, 1.6, noise(202, 1, 24, .9)) * .5 + crack * .4
    c = mix(c, tint(fine, (0, '#94866f'), (1, '#94866f')), np.clip(dusty, 0, 1))
    return surface(h, c, .88 + dusty * .06, metres=m, strength=.7)


# ------------------------------------------------------------------------------ tiles
def star(u, v):
    """Eight-fold star-and-cross lattice in one unit cell: signed distances to star and band."""
    x, y = np.abs(u - .5), np.abs(v - .5)
    square = np.maximum(x, y)
    diamond = (x + y) / np.sqrt(2)
    inner = np.minimum(np.maximum(square, diamond), 9)
    points = np.minimum(square, diamond)
    return points, inner, square


@layer(1.6)
def tiles(m):
    """Encaustic cement floor: a star field with a plain corner, walked dull and cracked."""
    u, v = grid()
    n = 8
    i, j = np.floor(u * n).astype(np.int32), np.floor(v * n).astype(np.int32)
    ident = j * n + i
    fu, fv = u * n % 1, v * n % 1
    d = np.minimum(np.minimum(fu, 1 - fu), np.minimum(fv, 1 - fv)) / n * m
    d = d + noise(210, 10, 200, .7) * .0004
    face = step(.0008, .0022, d)
    fine = noise(211, 40, 900, .2)
    h = face * .0022 + (per(ident, 212, -1, 1) * (fu - .5) + per(ident, 213, -1, 1) * (fv - .5)) * .0018
    h = h + per(ident, 214, -.0007, .0007) + fine * .00006
    broken = step(.8, .81, per(ident, 215))
    split = cracks(216, 7, .012, .8) * broken
    chip = step(.93, .97, unit(noise(219, 8, 120, .5) + step(.02, 0, d) * 1.4))
    h = h - split * .002 - chip * .0018
    w = noise(220, 10, 120, .7) * .004
    points, inner, square = star(fu + w, fv + w)
    cream, ink = '#cfc3aa', '#3d4a50'
    c = np.empty((*u.shape, 3), np.float32)
    c[:] = tint(0., (0, cream), (1, cream))
    c = mix(c, tint(0., (0, '#8f4a35'), (1, '#8f4a35')), step(.395, .385, points))
    c = mix(c, tint(0., (0, cream), (1, cream)), step(.335, .325, points))
    c = mix(c, tint(0., (0, ink), (1, ink)), step(.285, .275, points))
    c = mix(c, tint(0., (0, '#b98d4f'), (1, '#b98d4f')), step(.15, .14, inner))
    corner = np.hypot(np.minimum(fu, 1 - fu) + w, np.minimum(fv, 1 - fv) + w)
    c = mix(c, tint(0., (0, ink), (1, ink)), step(.215, .205, corner))
    c = mix(c, tint(0., (0, cream), (1, cream)), step(.13, .12, corner))
    c = c * (per(ident, 221, .82, 1.1) + fine * .025)[..., None]
    worn = step(-.2, 1.6, noise(222, 2, 50, .8))
    c = mix(c, tint(0., (0, '#b3a68e'), (1, '#b3a68e')), worn * .5)
    c = mix(c, tint(0., (0, '#a4967c'), (1, '#a4967c')), chip * .85)
    grime = np.clip((1 - face) + split + step(.6, 2, noise(223, 2, 70, .8)) * .4, 0, 1)
    c = mix(c, tint(0., (0, '#55493a'), (1, '#55493a')), grime * .75)
    return surface(h, c, .52 + worn * .22 + grime * .2 + chip * .15 + fine * .015, metres=m)


@layer(.9, 2, 4)
def zellige(m):
    """Hand-cut glazed mosaic: stars, crosses and bands, every chip set at its own tilt."""
    u, v = grid()
    n = 6
    fu, fv = u * n % 1, v * n % 1
    cell = np.floor(v * n).astype(np.int32) * n + np.floor(u * n).astype(np.int32)
    w = noise(230, 8, 80, .8) * .003
    points, inner, square = star(fu + w, fv + w)
    cu, cv = (u * n + .5) % 1, (v * n + .5) % 1
    other = np.floor((v * n + .5) % n).astype(np.int32) * n + np.floor((u * n + .5) % n).astype(np.int32)
    points2, inner2, _ = star(cu + w, cv + w)
    rings = [(.17 - inner, 0, '#d8cfb6'), (.30 - points, 1, '#1f5f74'), (.375 - points, 2, '#d9d2c0'),
             (.17 - inner2, 3, '#a4552f'), (.29 - points2, 4, '#1d6a5c')]
    c = np.empty((*u.shape, 3), np.float32)
    c[:] = tint(0., (0, '#16394f'), (1, '#16394f'))
    ident, edge = cell * 6 + 5, np.full_like(u, 1.)
    for distance, k, colour in rings[::-1]:
        inside = distance > 0
        edge = np.where(inside, distance, np.minimum(edge, -distance))
        ident = np.where(inside, (other if k > 2 else cell) * 6 + k, ident)
        c = np.where(inside[..., None], tint(0., (0, colour), (1, colour)), c)
    turn = np.floor(np.arctan2(fv - .5, fu - .5) / (2 * np.pi) * 8 + 8.5).astype(np.int32) % 8
    ident = ident * 8 + np.where((ident % 6 == 0) | (ident % 6 == 3), 0, turn)
    ray = np.abs((np.arctan2(fv - .5, fu - .5) / (2 * np.pi) * 8 + 8.5) % 1 - .5)
    seam = (.5 - ray) * np.hypot(fu - .5, fv - .5) * .8
    edge = np.where((ident // 8 % 6 == 0) | (ident // 8 % 6 == 3), edge, np.minimum(edge, seam))
    edge = edge / n * m
    face = step(.0002, .0012, edge)
    lean = per(ident, 231, -1, 1) * (fu - .5) + per(ident, 232, -1, 1) * (fv - .5)
    h = face * .0016 + lean * .0035 * face + noise(233, 6, 60, .8) * .00022
    lost = step(.965, .966, per(ident, 234))
    h = h - lost * face * .002
    c = c * (per(ident, 235, .7, 1.25) + noise(236, 10, 200, .6) * .07)[..., None]
    craze = cracks(237, 60, .002, .4)
    c = c * (1 - craze * .15)[..., None]
    bed = np.clip((1 - face) + lost, 0, 1)
    c = mix(c, tint(0., (0, '#9c917d'), (1, '#9c917d')), bed)
    rough = .16 + per(ident, 240, 0, .14) + step(.3, 2, noise(241, 2, 60, .8)) * .25
    return surface(h, c, mix(rough, .85, bed), metres=m)


# ------------------------------------------------------------------------------ wood, metal
@layer(1.6)
def planks(m):
    """Sun-greyed boards with the grain along u, raised by weather and nailed at the ends."""
    u, v = grid()
    n = 10
    k = np.floor(v * n).astype(np.int32)
    fv = v * n % 1
    shift = tile.rng(250).random(n).astype(np.float32)
    along = (u + shift[k]) % 1
    ident = k * 2 + (along > .55)
    butt = np.minimum(np.abs(along - .55), np.minimum(along, 1 - along)) * m
    gap = np.minimum(np.minimum(fv, 1 - fv) / n * m, butt)
    face = step(.0008, .004, gap + noise(251, 6, 120, .7) * .0006)
    # Rings of a log cut lengthwise: the plank samples a stretched, bent cylinder.
    bow = noise(252, 1, 9, 1, (3, 1)) * .16
    knot_d, _, kx, ky = voronoi((3, 10), 253, .9)
    near = np.exp(-((kx * m / .11) ** 2 + (ky * m / .035) ** 2)) * step(.6, .62, per(voronoi((3, 10), 253, .9)[1], 254))
    ring = (fv - .5) * per(ident, 255, 5, 11) + per(ident, 256, 0, 20) + bow * 6 + near * 5
    saw = ring % 1
    late = step(.45, .95, saw) * step(1, .96, saw)
    fibre = noise(257, 3, 1000, .25, (45, 1))
    check = step(.925, .97, unit(noise(258, 2, 160, .5, (30, 1))))
    h = face * .006 + per(ident, 259, -.0014, .0014) + ((fv - .5) ** 2) * per(ident, 260, -.006, .006)
    h = h + late * .0006 + fibre * .0002 - check * .0022 - near * .0004
    along_nail = np.minimum(np.abs(along - .04), np.abs(along - .51)) * m
    nail = np.hypot(along_nail, (np.abs(fv - .5) - .3) / n * m)
    head = step(.0042, .0034, nail)
    h = h + head * .0012
    c = tint(per(ident, 261), (0, '#7f6a52'), (.4, '#97805f'), (.75, '#a8926f'), (1, '#8a7c69'))
    c = c * (1 - late * .22 + fibre * .06)[..., None]
    silver = step(-.6, 1.6, noise(262, 1, 30, .9, (4, 1)))
    c = mix(c, tint(unit(fibre), (0, '#8c857a'), (1, '#b4aca0')), silver * .5)
    c = c * (1 - check * .5 - near * .45)[..., None]
    bleed = np.exp(-np.maximum(0, nail - .004) / .012)
    c = mix(c, tint(0., (0, '#4a3728'), (1, '#4a3728')), np.clip(bleed * .55 + head, 0, 1))
    c = mix(tint(0., (0, '#2c241b'), (1, '#2c241b')), c, face)
    return surface(h, c, .82 + silver * .08 - late * .04 - head * .2, metres=m)


def corrosion(seed):
    """Shared rust field: 0 sound, 1 eaten."""
    return unit(noise(seed, 2, 260, .75) + noise(seed + 1, 1, 5, 1) * .6)


def rusty(value, fine):
    c = tint(value, (0, '#3a2219'), (.3, '#5e3320'), (.6, '#83482a'), (.85, '#a5663a'), (1, '#c08a55'))
    return c * (1 + fine * .1)[..., None]


@layer(1.4, 2, 4)
def rust(m):
    """Steel gone brown: scale, blisters and pits."""
    eaten = corrosion(270)
    fine = noise(272, 60, 900, .2)
    scale = step(.55, .6, unit(noise(273, 4, 160, .8)))
    pits = step(.9, .97, unit(noise(274, 50, 360, .1)))
    h = blur(scale, 1.2) * .0007 + fine * .00016 - pits * .0009 + noise(275, 2, 20, 1) * .0008
    c = rusty(unit(eaten * .7 + fine * .12 + scale * .2), fine)
    c = c * (1 - pits * .4)[..., None]
    return surface(h, c, .78 + eaten * .12 - scale * .05, metres=m)


@layer(1.4, 2, 4)
def paint(m):
    """Brushed-on enamel for steel, neutral so the palette colours it. Chips come from the blend."""
    brush = noise(280, 3, 400, .4, (14, 1))
    fine = noise(281, 60, 700, .1)
    runs = noise(282, 2, 40, .9, (5, 1))
    h = brush * .00007 + fine * .00005 + noise(283, 1, 10, 1.1) * .0007 + runs * .00012
    dent = step(1.3, 2.6, noise(284, 2, 9, .8))
    h = h - dent * .0014 + blur(step(.62, .66, unit(noise(285, 4, 120, .8))), 1.5) * .00022
    chalk = unit(noise(286, 1, 30, .9))
    c = tint(chalk, (0, '#b4b2ac'), (.5, '#cbc9c4'), (1, '#dddbd6'))
    c = c * (1 + brush * .02 + fine * .015)[..., None]
    scuff = step(.88, .98, unit(noise(287, 6, 300, .4, (1, 6))))
    c = c * (1 - scuff * .2)[..., None]
    return surface(h, c, .46 + chalk * .2 + fine * .02 + scuff * .1, metres=m)


@layer(1.6)
def corrugated(m):
    """Galvanised sheet: 76 mm corrugations, an overlap with washered nails, rust from the laps."""
    u, v = grid()
    n = 21
    wave = np.cos(u * n * 2 * np.pi)
    lap = v % .5
    over = step(.02, .012, lap)
    dent = noise(290, 1, 12, 1)
    h = wave * .008 + over * .0012 + dent * .0016 + noise(291, 80, 700, .1) * .00004
    nail_u = np.abs((u * n / 3 + .5) % 1 - .5) * 3 / n * m
    nail = np.hypot(nail_u, (lap - .03) * m)
    washer = step(.011, .0095, nail)
    h = h + washer * .0016 + step(.005, .003, nail) * .0016
    drip = warp(noise(292, 2, 120, .6, (1, 16)), dent * .004, 0)
    eaten = unit(corrosion(293) * .45 + drip * .14 + np.exp(-lap * 9) * .5 + washer * .2)
    gone = step(.74, .88, eaten)
    fine = noise(296, 60, 900, .1)
    spangle = per(voronoi(70, 297, 1)[1], 298)
    zinc = tint(unit(spangle * .5 + unit(dent) * .5), (0, '#84888a'), (1, '#b3b6b6'))
    zinc = zinc * (1 + fine * .03)[..., None]
    stain = step(.5, .8, eaten)
    zinc = mix(zinc, tint(0., (0, '#97806a'), (1, '#97806a')), stain * .55)
    c = mix(zinc, rusty(unit(eaten + fine * .05), fine), gone)
    metal = np.clip((1 - gone) * (1 - stain * .65), 0, 1)
    return surface(h, c, .36 + spangle * .08 + stain * .22 + gone * .34, metal=metal, metres=m)


# ------------------------------------------------------------------------------ cloth
@layer(.5, 2, 4)
def canvas(m):
    """Plain-woven awning cloth, slubbed and sun-bleached; neutral for the palette."""
    u, v = grid()
    n = 150
    wu = noise(300, 2, 40, .8) * .0009
    wv = noise(301, 2, 40, .8) * .0009
    over = np.sin((u + wu) * n * np.pi) * np.sin((v + wv) * n * np.pi) > 0
    warp_t, weft = np.abs(np.cos((u + wu) * n * np.pi)), np.abs(np.cos((v + wv) * n * np.pi))
    thread = np.where(over, warp_t, weft)
    slub = noise(302, 2, 220, .4, (22, 1)) * over + noise(303, 2, 220, .4, (1, 22)) * ~over
    h = thread * .0004 + slub * .00006 + noise(304, 2, 14, 1) * .0006
    c = tint(unit(noise(305, 1, 40, .8) + slub * .4), (0, '#b9b5ac'), (1, '#e0ddd6'))
    c = c * (.80 + thread * .22 + slub * .035)[..., None]
    return surface(h, c, .92 - thread * .04, metres=m, strength=.35)


@layer(1., 2, 4)
def rug(m):
    """A knotted carpet, one per tile: border, spandrels and a stepped medallion."""
    u, v = grid()
    x, y = np.abs(u - .5) * 2, np.abs(v - .5) * 2
    knots = 170
    qx, qy = np.floor(x * knots) / knots, np.floor(y * knots) / knots
    d = 1 - np.maximum(qx, qy)
    red, ink, cream, gold, blue = '#7d2a22', '#1f2733', '#d2c3a2', '#b27a3c', '#3c5a68'
    flat = lambda value: tint(0., (0, value), (1, value))
    c = np.empty((*u.shape, 3), np.float32)
    c[:] = flat(red)
    along = np.where(qx > qy, qy, qx)
    tooth = np.abs((along * 11) % 1 - .5) * 2
    petal = np.abs((along * 7) % 1 - .5) * 2
    c = np.where((d < .30)[..., None], flat(ink), c)
    c = np.where(((d > .07) & (d < .25) & (np.abs(d - .16) < .085 * (1 - petal * .85)))[..., None], flat(gold), c)
    c = np.where(((d > .07) & (d < .25) & (np.abs(d - .16) < .045 * (1 - petal)))[..., None], flat(red), c)
    c = np.where(((np.abs(d - .275) < .018) | (np.abs(d - .05) < .016))[..., None], flat(cream), c)
    c = np.where(((np.abs(d - .275) < .018) & (tooth > .5))[..., None], flat(red), c)
    c = np.where((d < .02)[..., None], flat(red), c)
    inside = d > .30
    stepx = np.floor(qx * 24) / 24
    stepy = np.floor(qy * 24) / 24
    diamond = stepx * 1.05 + stepy
    for limit, colour in ((.62, ink), (.57, blue), (.46, cream), (.42, red), (.28, ink), (.24, gold), (.12, ink), (.07, cream)):
        c = np.where((inside & (diamond < limit))[..., None], flat(colour), c)
    spandrel = (.70 - stepx) + (.70 - stepy)
    for limit, colour in ((.34, ink), (.29, gold), (.20, blue), (.09, cream)):
        c = np.where((inside & (spandrel < limit))[..., None], flat(colour), c)
    sprig = np.hypot((qx * 9) % 1 - .5, (qy * 9) % 1 - .5)
    c = np.where((inside & (sprig < .17) & (diamond > .66) & (spandrel > .38))[..., None], flat(gold), c)
    row = np.floor(v * 340).astype(np.int32)
    abrash = tile.rng(310).normal(0, 1, 340).astype(np.float32)
    abrash = np.convolve(np.concatenate([abrash] * 3), np.ones(9) / 5, 'same')[340:680].astype(np.float32)
    pile = noise(311, 100, 900, 0)
    c = c * (1 + abrash[row % 340] * .06 + pile * .09)[..., None]
    fade = unit(noise(312, 1, 30, .9))
    c = mix(c, flat('#a58d70'), step(.45, 1, fade) * .42)
    knot = np.abs(np.sin(u * 340 * np.pi)) * np.abs(np.sin(v * 340 * np.pi))
    h = knot * .0006 + pile * .00022 + noise(313, 1, 10, 1) * .001 - step(.7, 1, fade) * .0008
    return surface(h, c, .95 - fade * .05, metres=m, strength=.3)


@layer(.6, 2, 4)
def scrub(m):
    """Small dry leaves over open gaps; the height is the cutout."""
    r = tile.rng(320)
    n = tile.N
    cover, shade = np.zeros((n, n), np.float32), np.full((n, n), .55, np.float32)
    c = np.empty((n, n, 3), np.float32)
    c[:] = tint(0., (0, '#4d5233'), (1, '#4d5233'))
    for k in range(230):
        i, j, turn, size = r.integers(n), r.integers(n), r.random() * 6.283, r.uniform(.035, .06) * n
        reach = np.arange(-int(size) - 1, int(size) + 2)
        du, dv = np.meshgrid(reach, reach)
        a, b = (du * np.cos(turn) + dv * np.sin(turn)) / size, (dv * np.cos(turn) - du * np.sin(turn)) / size
        leaf = np.abs(b) < .36 * np.maximum(0, 1 - a * a) * (1 + .3 * a)
        green = tint(r.random(), (0, '#59603a'), (.6, '#7c8050'), (1, '#a39a66'))
        vein = 1 - .28 * step(.06, .0, np.abs(b)) + .1 * np.sign(b)
        at = (j + dv[leaf]) % n, (i + du[leaf]) % n
        c[at], shade[at], cover[at] = green * vein[leaf][:, None], .55 + .45 * k / 230, 1
    return surface(blur(cover, 1.5), c * shade[..., None], np.full_like(cover, .85), ao=shade, metres=m)
