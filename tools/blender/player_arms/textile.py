"""Yarn-level cotton crepe for the bandage: the strip itself and the edges of its rolled layers."""
from math import tau

import numpy as np

WIDTH, HEIGHT, OVER = 512, 1024, 2     # finished pixels, and their supersampling
STRIP, COIL = 400, 416                 # the strip's right edge and the coil's left one, in pixels
COTTON = np.array((.45, .39, .292))   # unbleached; linear reflectance of a yarn's crown
STAIN = np.array((.30, .215, .12))
THREAD = np.array((.035, .085, .19))   # coloured selvedge yarn
LAYERS = 15                            # wound layers between the core and the rim


def ripple(shape, waves, seed, decay=.8):
    """Smooth noise repeating over the tile, roughly within -1..1; `waves` bounds (x, y) cycles."""
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:shape[0], 0:shape[1]] / np.array(shape)[:, None, None] * tau
    out = np.zeros(shape, np.float32)
    total = 0
    for _ in range(14):
        a, b = (int(rng.integers(-n, n + 1)) for n in waves)
        weight = 1 / (1 + np.hypot(a / waves[0], b / waves[1])) ** decay
        out += weight * np.sin(a * x + b * y + rng.uniform(0, tau))
        total += weight ** 2
    return out / np.sqrt(total)


def shrink(x):
    h, w = x.shape[0] // OVER, x.shape[1] // OVER
    return x.reshape(h, OVER, w, OVER, -1).mean((1, 3)).squeeze()


def crepe(tile, width=.044):
    """`tile` metres of cloth per repeat. Returns linear color, packed occlusion/roughness/
    metalness, height in texels, and where the strip ends and the coil begins across U."""
    shape = HEIGHT * OVER, WIDTH * OVER
    v, u = np.mgrid[0:shape[0], 0:shape[1]].astype(np.float32)
    v, u = (v + .5) / shape[0], (u + .5) / (STRIP * OVER)
    fuzz = np.random.default_rng(5).normal(0, 1, shape).astype(np.float32)
    # Crepe's hard-twisted yarns contract unevenly, so the threads wander and crossways crinkles form.
    warps, wefts = round(width / .00082), round(tile / .00098)
    crinkle = ripple(shape, (5, 46), 1)
    across = u * warps + .34 * ripple(shape, (3, 24), 2) + .16 * ripple(shape, (22, 60), 3)
    along = v * wefts + .42 * ripple(shape, (6, 9), 4) + .20 * ripple(shape, (30, 40), 6)
    column, row = np.floor(across), np.floor(along)
    parity = (column + row) % 2
    # A yarn is a half-round, riding high over one neighbour and diving under the next.
    warp = np.sqrt(np.clip(1 - ((across % 1 - .5) / .43) ** 2, 0, 1)) * (.55 + .45 * np.sin(np.pi * (along % 1)) * (2 * parity - 1))
    weft = np.sqrt(np.clip(1 - ((along % 1 - .5) / .40) ** 2, 0, 1)) * (.55 + .45 * np.sin(np.pi * (across % 1)) * (1 - 2 * parity))
    over = warp > weft
    yarn = np.maximum(warp, weft)
    # Plied fibres wind around each yarn.
    twist = np.where(over, np.sin(tau * (across * 1.6 + along * 2.4)), np.sin(tau * (along * 1.6 + across * 2.4)))
    thread = np.random.default_rng(9).normal(0, 1, (2, 257))
    tone = np.where(over, thread[0][column.astype(int) % warps], thread[1][row.astype(int) % wefts])
    edge = np.minimum(u, 1 - u) * width
    selvedge = np.clip((.0021 - edge) / .0006, 0, 1)
    height = yarn * (1 + .10 * twist) + .55 * crinkle + .5 * selvedge + .05 * fuzz
    open_ = np.clip(yarn * 1.7, 0, 1)
    dirt = np.clip(.5 * ripple(shape, (2, 5), 7) + .25 * ripple(shape, (9, 21), 8) - .35, 0, 1)
    shade = (.50 + .50 * open_) * (1 + .055 * tone + .05 * twist + .05 * crinkle + .03 * fuzz) * (1 - .30 * np.clip((.0005 - edge) / .0005, 0, 1))
    cotton = COTTON + (STAIN - COTTON) * (dirt * .55)[..., None]
    line = over & (np.minimum(column, warps - 1 - column) == 4)
    color = np.where(line[..., None], THREAD * 1.1, cotton) * shade[..., None]

    # Rolled-up edges, unwrapped: across is the radius, along is the angle, one layer gained per turn.
    r = (np.mgrid[0:shape[0], 0:shape[1]][1] / OVER - COIL) / (WIDTH - COIL)
    layer = r * LAYERS - v + .22 * ripple(shape, (4, 7), 10)
    sheet = np.sqrt(np.clip(1 - ((layer % 1 - .5) / .46) ** 2, 0, 1))
    ends = np.sin(tau * (v * 118 + .5 * np.floor(layer))) * .5 + .5
    lip = np.random.default_rng(12).normal(0, 1, 64)[np.floor(layer).astype(int) % 64]
    coil_height = sheet * (1.5 + .35 * ends + .35 * lip) + .08 * fuzz
    coil = COTTON * .92 * ((.30 + .70 * sheet) * (1 + .06 * lip - .10 * (1 - ends) + .04 * fuzz))[..., None]
    rolled = r > -8 / (WIDTH - COIL)
    color = np.where(rolled[..., None], coil, color)
    height = np.where(rolled, coil_height, height)
    open_ = np.where(rolled, .35 + .65 * sheet, .45 + .55 * open_)
    surface = np.stack([open_, np.clip(.90 + .05 * fuzz * .4 - .05 * (yarn - .5), .8, 1), np.zeros(shape, np.float32)], -1)
    return (shrink(np.clip(color, .01, .8)).astype(np.float32), shrink(surface).astype(np.float32), shrink(height) * 1.1,
            STRIP / WIDTH, COIL / WIDTH)
