"""The town and country beyond the map walls: seen from afar, never reached, never solid."""
import math

from mathutils import Matrix

from kit import module

WALL, STONE = 'plaster_white', 'limestone'


def ring(m, key, r, z, n, size, tilt=0.):
    for k in range(n):
        a = math.tau * k / n
        m.box(key, (r * math.cos(a), r * math.sin(a), z), size, 0, turn=Matrix.Rotation(a, 3, 'Z'), hide='x')


def finial(m, z, s=1.):
    m.lathe('metal_dark', [(.09 * s, z), (.09 * s, z + .3 * s), (.3 * s, z + .6 * s), (.09 * s, z + .9 * s), (.18 * s, z + 1.1 * s),
                           (.04 * s, z + 1.4 * s), (.04 * s, z + 2 * s)], 8)
    moon = [(.42 * s * math.cos(a), 0, z + 2.4 * s + .42 * s * math.sin(a)) for a in (math.radians(120 + 300 * k / 10) for k in range(11))]
    m.tube('metal_dark', moon, [(.01 + .07 * math.sin(math.pi * k / 10)) * s for k in range(11)], 4)


def slits(m, r, z0, z1, n, sides, wide=.5):
    for k in range(n):
        a = math.tau * (k + .5) / n
        m.box('window_void', (r * math.cos(a), r * math.sin(a), (z0 + z1) / 2), (.12, wide, z1 - z0), 0,
              turn=Matrix.Rotation(a, 3, 'Z'), hide='x')


@module()
def minaret(m):
    """Square base, octagonal shaft, two galleries and an onion cap: 38 m."""
    m.box('ashlar', (0, 0, 6), (5.2, 5.2, 12), .12, hide='z')
    m.box(STONE, (0, 0, 12.15), (5.8, 5.8, .5), .1)
    for s in ((0, -2.62), (0, 2.62)):
        m.box('window_void', (0, s[1], 8), (.9, .1, 2.6), 0)
    m.lathe(WALL, [(2.3, 12.3), (2.15, 13), (2.0, 23.4)], 8)
    m.lathe('zellige', [(2.12, 20.6), (2.12, 21.8)], 8)
    m.lathe(STONE, [(2.0, 23.2), (2.3, 23.6), (2.3, 23.9), (2.7, 24.3), (2.7, 24.6), (3.1, 25), (3.1, 25.35), (1.6, 25.35)], 16)
    ring(m, STONE, 3.0, 25.85, 16, (.16, .8, 1.0))
    slits(m, 2.02, 16, 18.4, 4, 8)
    m.lathe(WALL, [(1.55, 25.3), (1.5, 31.2)], 12)
    slits(m, 1.5, 26, 28.4, 6, 12, .55)
    m.lathe('zellige', [(1.58, 29.6), (1.58, 30.5)], 12)
    m.lathe(STONE, [(1.5, 31.1), (1.75, 31.5), (2.1, 31.9), (2.1, 32.2), (1.1, 32.2)], 16)
    m.lathe(WALL, [(1.05, 32.2), (1.0, 34)], 10)
    m.lathe('zellige', [(1.0, 34), (1.32, 34.5), (1.4, 35.1), (1.15, 35.9), (.6, 36.7), (.2, 37.3), (.06, 37.9)], 16, worn=0)
    finial(m, 37.8, .8)


@module()
def mosque(m):
    """Prayer hall under a great tiled dome with four half-size companions."""
    m.box(WALL, (0, 0, 5), (30, 24, 10), .1, hide='z')
    m.box(STONE, (0, 0, 10.2), (30.8, 24.8, .5), .1)
    for k in range(15):
        for y in (-12.1, 12.1):
            m.box(STONE, (-14 + k * 2, y, 10.9), (1.1, .4, 1.), .05)
    for k in range(9):
        for y in (-12.05, 12.05):
            m.box('window_void', (-12 + k * 3, y, 5.6), (1.2, .1, 4.4), 0)
    m.box(WALL, (0, 0, 11.8), (16, 16, 3.4), .1, hide='z')
    m.lathe(STONE, [(8.0, 13.4), (8.0, 13.9), (7.4, 13.9)], 24)
    m.lathe(WALL, [(7.4, 13.8), (7.4, 17)], 24)
    slits(m, 7.38, 14.5, 16.4, 16, 24, .9)
    m.lathe(STONE, [(7.4, 16.9), (7.8, 17.2), (7.8, 17.6), (7.4, 17.7)], 24)
    curve = [(7.5 * math.cos(a) ** .85 + .3 * math.sin(2 * a), 17.6 + 9.2 * math.sin(a)) for a in (math.pi / 2 * k / 12 for k in range(13))]
    m.lathe('zellige', curve, 32, worn=0)
    finial(m, 26.6, 1.4)
    for x in (-11, 11):
        for y in (-8, 8):
            m.lathe(WALL, [(2.8, 10.4), (2.8, 12.2), (3, 12.4)], 14, at=(x, y, 0))
            m.lathe('zellige', [(2.9 * math.cos(a) ** .85, 12.4 + 3.4 * math.sin(a)) for a in (math.pi / 2 * k / 7 for k in range(8))],
                    16, at=(x, y, 0), worn=0)


def house(m, key, w, d, floors, extra=None):
    h = floors * 3.1 + .6
    m.box(key, (0, 0, h / 2), (w, d, h), 0, hide='z')
    m.box(STONE, (0, 0, h + .06), (w + .3, d + .3, .16), 0, hide='z')
    m.box('roof_screed', (0, 0, h + .16), (w - .5, d - .5, .05), 0, hide='z')
    for f in range(floors):
        for side in (-1, 1):
            for span, off, flip in ((w, d, False), (d, w, True)):
                n = int(span // 2.8)
                for k in range(n):
                    if m.random.random() < .22:
                        continue
                    at = (k + .5) * span / n - span / 2
                    place = (side * (off / 2 + .01), at) if flip else (at, side * (off / 2 + .01))
                    size = (.06, 1.05, 1.5) if flip else (1.05, .06, 1.5)
                    m.box('window_void', (*place, f * 3.1 + 1.9), size, 0)
                    wide = (.3, 1.4, .14) if flip else (1.4, .3, .14)
                    m.box(STONE, (*place, f * 3.1 + 1.06), wide, 0)
    if extra == 'tower':
        m.box(key, (w * .22, d * .2, h + 1.5), (w * .4, d * .42, 3), 0, hide='z')
        m.box(STONE, (w * .22, d * .2, h + 3.06), (w * .4 + .3, d * .42 + .3, .16), 0, hide='z')
    if extra == 'dome':
        m.lathe(WALL, [(w * .3, h), (w * .3, h + .9)] + [(w * .3 * math.cos(a), h + .9 + w * .27 * math.sin(a)) for a in (math.pi / 2 * k / 6 for k in range(1, 7))], 14)


@module()
def house_a(m):
    house(m, 'plaster_cream', 11, 9, 3, 'tower')


@module()
def house_b(m):
    house(m, 'plaster_sand', 9, 12, 2, 'dome')


@module()
def house_c(m):
    house(m, 'plaster_pink', 8, 8, 4)


@module()
def house_d(m):
    house(m, 'plaster_blue', 13, 9, 2, 'tower')
