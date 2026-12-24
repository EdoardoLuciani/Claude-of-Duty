"""Finishes shared by every part: prints, sewing, wear, dust and the part record itself."""
from dataclasses import dataclass

import numpy as np
from player_arms.sculpt import MM, Surface, fbm, lerp, noise, smoothstep, stitch


@dataclass
class Part:
    """A finished sculpt. Weights, UV regions and hidden flags live on the coarser `source` mesh
    that the runtime geometry is reduced from."""
    name: str
    high: Surface
    color: np.ndarray
    rough: np.ndarray
    metal: np.ndarray
    source: Surface
    weights: np.ndarray
    region: np.ndarray | None
    hidden: np.ndarray | None
    triangles: int
    density: float
    mirrored: bool
    # Arms and rifle move apart from the body, so neither shades the other.
    held: bool


def paint(n, color):
    return np.ones((n, 1), np.float32) * np.asarray(color, np.float32)


def mix(a, b, t):
    return lerp(a, np.asarray(b, np.float32), np.asarray(t)[:, None])


# Print layers from the ground up: feature size, threshold, softness.
_BLOTS = ((.075, .10, .030), (.062, .20, .030), (.052, .22, .020), (.040, .30, .014))


def camouflage(p, palette, scale=1., seed=0):
    """Organic layered print. `palette` holds two grounds, four blots and a pale accent."""
    p = np.asarray(p, np.float32) / scale
    q = p + np.stack([noise(p, .030, seed + i) for i in (201, 202, 203)], 1) * .010
    long = np.array([1.35, 1., 1.35])
    color = lerp(np.array(palette[0]), np.array(palette[1]), smoothstep(-.35, .45, fbm(q, .13 * long, 2, seed + 210))[:, None])
    for i, (size, level, soft) in enumerate(_BLOTS):
        n = fbm(q, size * long, 3, seed + 221 + i * 10, .45)
        color = mix(color, palette[2 + i], smoothstep(level - soft, level + soft, n))
    spark = np.abs(noise(q, .036 * long, seed + 271)) + .25 * smoothstep(.05, -.4, noise(q, .042, seed + 272))
    color = mix(color, palette[6], smoothstep(.055, .030, spark) * smoothstep(.10, .30, noise(q, .05, seed + 273)))
    return color.astype(np.float32)


class Dress:
    """Accumulates relief, thread and paint on a sculpt before it is displaced once."""

    def __init__(self, surface, color, rough=.88, metal=0.):
        self.s, self.n = surface, len(surface.v)
        self.up = surface.normals()
        self.h = np.zeros(self.n, np.float32)
        self.color = paint(self.n, color) if np.ndim(color) == 1 else np.asarray(color, np.float32)
        self.rough = np.full(self.n, rough, np.float32)
        self.metal = np.full(self.n, metal, np.float32)

    def raise_(self, distance, height):
        """Plateau where `distance` is negative. Returns its mask."""
        inside = smoothstep(.0009, -.0009, distance)
        self.h += inside * height
        return inside

    def groove(self, distance, depth, width=.0008):
        self.h -= depth * np.exp(-(distance / width) ** 2)

    def sew(self, distance, along, color, live=1.):
        """Lockstitch sized for one texel per millimetre: raised thread, sunken holes, pulled fabric."""
        thread, hole = stitch(np.abs(distance), along, .0052, .70, .00085)
        thread, hole = thread * live, hole * live
        self.h += .55 * MM * (thread * .7 - hole * .6 - np.exp(-(distance / .003) ** 2) * live * .55)
        self.color = mix(self.color, color, np.clip(thread * 1.1, 0, 1))
        self.color = self.color * (1 - .4 * hole)[:, None]

    def tint(self, mask, color, rough=None, metal=None):
        self.color = mix(self.color, color, mask)
        if rough is not None:
            self.rough = lerp(self.rough, rough, mask)
        if metal is not None:
            self.metal = lerp(self.metal, metal, mask)

    def crumple(self, p, size, height, seed, valleys=None):
        self.h += height * fbm(p, size, 3, seed) * (1 if valleys is None else valleys)

    def finish(self):
        self.s.v = self.s.v + self.up * self.h[:, None]
        self.up = self.s.normals()
        return self

    def relief(self, rounds=10):
        """Signed height over the locally smoothed form: crests positive, creases negative."""
        return np.sum((self.s.v - self.s.smooth(self.s.v, rounds, .6)) * self.up, 1)

    def wear(self, seed, crest=.35, crease=.30, bleach=(.03, .026, .02), scale=.0006, bare=None, rounds=10):
        """Sun-bleached or bare edges, dark creases, broad unevenness."""
        p = self.s.v
        r = self.relief(rounds)
        mid, big = fbm(p, .018, 3, seed), fbm(p, .09, 2, seed + 1)
        edge = smoothstep(scale * .25, scale * 1.4, r)
        low = smoothstep(-scale * .15, -scale * 1.3, r)
        self.color = self.color * (1 + .10 * mid + .10 * big)[:, None]
        if bare is None:
            worn = edge * (crest + .5 * crest * smoothstep(-.2, .5, mid))
            self.color = mix(self.color, self.color * 1.35 + np.asarray(bleach), np.clip(worn, 0, 1))
        else:
            chips = edge * smoothstep(.05, .30, mid + .35 * noise(p, .004, seed + 2) + crest - .35)
            self.tint(chips, bare, .38, 1.)
        self.color = self.color * (1 - crease * low)[:, None]
        self.rough = np.clip(self.rough + .05 * low + .035 * mid, .06, 1)
        return self

    def dust(self, seed, amount, fade=(.55, .02)):
        """Pale street dust, light on top of ledges and heavy past `fade`: the heights where it starts and is full."""
        p = self.s.v
        n = fbm(p, .045, 3, seed)
        height = smoothstep(*fade, p[:, 1]) * (.75 + .9 * n)
        ledge = smoothstep(.45, .95, self.up[:, 1]) * (.35 + .8 * n)
        where = np.clip(amount * (.10 + 1.5 * height + .8 * ledge + .35 * smoothstep(.1, .6, n)), 0, .72)
        self.color = mix(self.color, (.32, .235, .15), where)
        self.rough = lerp(self.rough, .95, where * .8)
        self.metal = self.metal * (1 - where)
        return self

    def part(self, name, weights, triangles, density=1., pieces=None, hide=None, mirrored=False, held=False):
        """`pieces` numbers UV regions, `hide` marks buried surface; both take positions."""
        coarse = getattr(self.s, 'coarse', None)
        source = Surface(self.s.v, self.s.f) if coarse is None else Surface(self.s.v[:int(coarse.max()) + 1], coarse)
        v = source.v
        return Part(name, Surface(self.s.v, self.s.f), np.clip(self.color, 0, 1).astype(np.float32),
                    np.clip(self.rough, .05, 1).astype(np.float32), np.clip(self.metal, 0, 1).astype(np.float32), source,
                    weights(v).astype(np.float32), pieces and np.asarray(pieces(v)).astype(np.int32), hide and hide(v),
                    triangles, density, mirrored, held)


def rounded(u, v, half_u, half_v, radius):
    """Signed distance to a rounded rectangle."""
    a, b = np.abs(u) - half_u + radius, np.abs(v) - half_v + radius
    return np.hypot(np.maximum(a, 0), np.maximum(b, 0)) + np.minimum(np.maximum(a, b), 0) - radius


def outline(u, v, half_u, half_v):
    """Arc length along a rectangle's nearer side, for stitches."""
    return np.where(np.abs(np.abs(u) - half_u) < np.abs(np.abs(v) - half_v), v, u)
