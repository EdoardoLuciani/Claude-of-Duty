"""Ready-made patches of small debris; every piece reuses the baked charts of its own prop."""
from functools import cache
from math import cos, pi, sin, sqrt, tau
from random import Random

from cover import brick_a, brick_b, rock_a, rock_b
from kit import Prop
from nature import litter

# Height of each piece's origin above the ground; stones and bricks sit slightly sunk.
REST = {rock_a: .05, rock_b: .032, brick_a: .026, brick_b: .026, litter: .004}


@cache
def parts(make):
    return make().parts


def patch(name, pieces):
    """Merge (prop, x, y, yaw, scale) pieces into one prop."""
    p = Prop(name)
    for make, x, y, yaw, scale in pieces:
        with p.at((x, y, REST[make] * scale), (0, 0, yaw), scale):
            for part in parts(make):
                p.add(part.mesh, None, None, share=part.share, density=part.density)
    return p


def gravel(name, seed):
    """Loose stones in a 2.4 m strip along X, for the seam between two grounds."""
    r = Random(seed)
    return patch(name, [(rock_a if i % 3 == 0 else rock_b, -1.2 + 2.4 * (i + r.random()) / 10,
                         max(-.17, min(.17, r.gauss(0, .08))), r.uniform(0, tau), r.uniform(.45, 1))
                        for i in range(10)])


def clutter(name, seed):
    """Paper, broken brick and stones scattered over a 0.8 m radius."""
    r = Random(seed)
    kinds = [litter, brick_a, litter, rock_b, litter, brick_b, rock_b]
    spots = [(.8 * sqrt((i + .5) / len(kinds)), i * pi * (3 - sqrt(5)) + seed) for i in range(len(kinds))]
    return patch(name, [(make, d * cos(a), d * sin(a), r.uniform(0, tau), r.uniform(.65, 1.1))
                        for make, (d, a) in zip(kinds, spots)])


def rubble(name, seed):
    """Broken stone and brick heaped over a 1 m radius, the big pieces in the middle."""
    r = Random(seed)
    kinds = [rock_a, brick_a, rock_b, rock_a, brick_b, rock_b, rock_b]
    pieces = []
    for i in range(30):
        d, a = sqrt((i + .3) / 30), i * pi * (3 - sqrt(5)) + r.uniform(-.4, .4)
        make = kinds[i % len(kinds)]
        grow = 1 if make in (brick_a, brick_b) else r.uniform(1.2, 1.9) - d
        pieces.append((make, d * cos(a), d * sin(a), r.uniform(0, tau), grow))
    return patch(name, pieces)


ALL = [lambda: gravel('gravel_a', 3), lambda: gravel('gravel_b', 8),
       lambda: clutter('clutter_a', 1), lambda: clutter('clutter_b', 5),
       lambda: rubble('rubble_a', 2), lambda: rubble('rubble_b', 9)]
