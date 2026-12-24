"""Tileable fabric micro-relief. RG holds one layer's slope and BA the other's."""
import numpy as np

SIZE, TILE = 512, .018


def _blur(x, radius):
    k = np.fft.fftfreq(SIZE)[:, None] ** 2 + np.fft.fftfreq(SIZE)[None] ** 2
    return np.fft.ifft2(np.fft.fft2(x) * np.exp(-2 * (np.pi * radius) ** 2 * k)).real


def _grain(seed, radius):
    x = _blur(np.random.default_rng(seed).normal(size=(SIZE, SIZE)), radius)
    return x / x.std()


def _yarn(phase):
    return np.sqrt(np.clip(1 - (2 * (phase % 1) - 1) ** 2, 0, 1))


def knit():
    """Jersey: interlocking V stitches in columns."""
    y, x = np.mgrid[:SIZE, :SIZE] / SIZE
    wales, courses = 26, 34
    x = x + .0012 * _grain(1, 14)
    u = x * wales * 2
    side = np.where(np.floor(u) % 2 == 0, 1, -1)
    v = y * courses + side * ((u % 1) - .5) * .85
    return .75 * _yarn(u) * (.45 + .55 * _yarn(v)) + .05 * _grain(2, 1.0)


def leather():
    """Pebbled hide: cell walls between irregular grains plus pores."""
    rng = np.random.default_rng(5)
    n = 30
    cell = (np.stack(np.mgrid[:n, :n], -1) + .5 + rng.uniform(-.42, .42, (n, n, 2))) / n
    grid = np.stack(np.mgrid[:SIZE, :SIZE], -1) / SIZE
    warp = np.stack([_grain(6, 9), _grain(7, 9)], -1) * .0035
    where = grid + warp
    # The two closest grains always sit within two cells of the texel.
    home = np.floor(where * n).astype(int)
    d = []
    for i, j in np.ndindex(5, 5):
        at = home + [i - 2, j - 2]
        d.append(np.linalg.norm(cell[at[..., 0] % n, at[..., 1] % n] + np.floor(at / n) - where, axis=-1))
    d = np.sort(d, 0)
    wall = (d[1] - d[0]) * n
    dome = 1 - np.exp(-(wall / .28) ** 1.4)
    return .85 * _blur(dome, 1.2) + .055 * _grain(8, 1.4)


def ripstop():
    """Plain weave with a doubled reinforcing yarn every few millimetres."""
    y, x = np.mgrid[:SIZE, :SIZE] / SIZE
    n = 48
    x, y = x + .0007 * _grain(11, 10), y + .0007 * _grain(12, 10)
    u, v = x * n, y * n
    over = (np.floor(u) + np.floor(v)) % 2 == 0
    warp = _yarn(u) * (.55 + .45 * np.sin(np.pi * (v % 1)))
    weft = _yarn(v) * (.55 + .45 * np.sin(np.pi * (u % 1)))
    weave = np.where(over, warp, weft)
    rib = np.maximum(np.where(np.floor(u) % 12 < 2, _yarn(u), 0), np.where(np.floor(v) % 12 < 2, _yarn(v), 0))
    return .55 * weave + .62 * rib + .05 * _grain(13, 1.1)


def twill():
    """Heavier diagonal weave for doubled cuffs, tabs and the elbow panel."""
    y, x = np.mgrid[:SIZE, :SIZE] / SIZE
    x, y = x + .0009 * _grain(21, 12), y + .0009 * _grain(22, 12)
    line = _yarn((x + y) * 30)
    return .8 * line * (.62 + .38 * _yarn(x * 60)) + .05 * _grain(23, 1.1)


def normal_map(height, strength):
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * strength
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * strength
    length = np.sqrt(dx * dx + dy * dy + 1)
    return np.stack([-dx, -dy, np.ones_like(dx)], -1) / length[..., None] * .5 + .5


def pack(first, second):
    return np.concatenate([first[..., :2], second[..., :2]], -1).astype(np.float32)


def layers():
    """Selector 0 uses RG, selector 1 uses BA."""
    return {'Glove': pack(normal_map(knit(), 1.5), normal_map(leather(), 1.6)),
            'Sleeve': pack(normal_map(ripstop(), 1.5), normal_map(twill(), 1.5))}
