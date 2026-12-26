"""Surface detail in a recipe's own coordinates, metres. Everything here exists only in the bake.

Side walls take (along, up) points: `along` runs muzzle to butt in game-basis recipes and forward
in +X ones. Other calls take the recipe's native (x, y, z)."""
from math import ceil, floor

from mathutils import Vector

import picatinny
from prop_kit.finishes import Canvas, Ink


class Detail:
    def __init__(self, shop, collection, xyz, side, along, up):
        self.shop, self.xyz = shop, lambda v: xyz(Vector(v))
        self.side, self.along, self.up = map(Vector, (side, along, up))
        self.parts = {o.name: o for o in collection.objects if o.type == 'MESH'}

    def at(self, side, off, along, up):
        return self.xyz(self.side * side * off + self.along * along + self.up * up)

    def wall(self, name, side, off, points, depth, **how):
        """Press (or raise) an (along, up) outline into a side wall standing `off` from the centre."""
        self.shop.stamp(self.parts[name], self.at(side, off, 0, 0), self.xyz(self.side * side), self.xyz(self.up),
                        [(-side * a * 1000, u * 1000) for a, u in points], depth, **how)

    def slot(self, name, side, off, a, b, width, depth, **how):
        """A straight round-ended groove between two (along, up) points."""
        a, b = Vector(a), Vector(b)
        run = (b - a).normalized() * width / 2
        across = Vector((-run.y, run.x))
        ends = [(b, run, across), (a, -run, -across)]
        arc = ((0, 1), (.5, .87), (.87, .5), (1, 0), (.87, -.5), (.5, -.87), (0, -1))
        self.wall(name, side, off, [tuple(p + r * k + c * s) for p, r, c in ends for k, s in arc], depth, **how)

    def pin(self, name, side, off, point, r, kind='pin', **how):
        self.shop.fastener(self.parts[name], self.at(side, off, *point), self.xyz(self.side * side), r, kind, up=self.xyz(self.up), **how)

    def screw(self, name, at, out, r, kind='hex', **how):
        self.shop.fastener(self.parts[name], self.xyz(at), self.xyz(out), r, kind, up=self.xyz(self.up), **how)

    def stamp(self, name, at, out, up, outline, depth, **how):
        """Press (or raise) an (across, up) outline in millimetres anywhere on a part."""
        self.shop.stamp(self.parts[name], self.xyz(at), self.xyz(out), self.xyz(up), outline, depth, **how)

    def rows(self, name, at, out, up, *how, step=None, **more):
        self.shop.grooves(self.parts[name], self.xyz(at), self.xyz(out), self.xyz(up), *how,
                          step=self.xyz(step) if step else None, **more)

    def bands(self, name, at, r, *how, axis=None, **more):
        self.shop.bands(self.parts[name], self.xyz(at), self.xyz(axis or self.along), r, *how, **more)

    def flutes(self, name, at, r, *how, axis=None, **more):
        self.shop.flutes(self.parts[name], self.xyz(at), self.xyz(axis or self.along), r, *how, **more)

    def text(self, name, label, side, off, point, cap, face='stamp', align='LEFT', **how):
        """Letter a side wall; `point` is the start of the text at the middle of its capitals."""
        self.shop.engrave(self.parts[name], label, self.at(side, off, *point), self.xyz(-self.along * side),
                          self.xyz(self.up), cap, face, align=align, **how)

    def print(self, name, canvas, side, off, point, color, **how):
        """Put artwork on a side wall, centred on `point`."""
        self.shop.ink(self.parts[name], Ink(canvas, tuple(self.at(side, off, *point) * 1000), tuple(self.xyz(-self.along * side)),
                                            tuple(self.xyz(self.up)), color, **{'reach': 4, **how}))

    def shade(self, name, side, off, outlines, color, **how):
        """Tint filled (along, up) outlines on a side wall, without depth."""
        points = [Vector(p) * 1000 for outline in outlines for p in outline]
        low, high = (Vector((pick(p.x for p in points), pick(p.y for p in points))) for pick in (min, max))
        middle, size = (low + high) / 2, high - low
        canvas = Canvas(size.x + 2, size.y + 2, 10)
        for outline in outlines:
            canvas.polygon([(-side * (a * 1000 - middle.x), u * 1000 - middle.y) for a, u in outline])
        self.print(name, canvas, side, off, middle * .001, color, **{'rough': .3, 'depth': 0, 'worn': 0, **how})

    def dots(self, name, side, off, points, r, height):
        """Moulded round pips of radius `r` metres, raised by `height`."""
        self.shade(name, side, off, [[(a + r * k, u + r * c) for k, c in ((1, .4), (.4, 1), (-.4, 1), (-1, .4), (-1, -.4), (-.4, -1), (.4, -1), (1, -.4))]
                                     for a, u in points], None, depth=height)

    def roundel(self, name, label, side, off, point, r, color, **how):
        """Engrave a word inside a ring of radius `r` metres."""
        r *= 1000
        canvas = Canvas(r * 2.2, r * 2.2, min(40, 260 / r))
        canvas.disc(0, 0, r)
        canvas.disc(0, 0, r * .91, 0)
        canvas.text(label, 0, 0, r * (.85 if len(label) > 2 else 1.0), 'sans')
        self.print(name, canvas, side, off, point, color, **{'depth': -2.5, 'worn': .1, **how})

    def matrix_code(self, name, side, off, point, size, color):
        """A lasered square of cells like an item label's data matrix; it encodes nothing."""
        n, size = 14, size * 1000
        canvas, cell = Canvas(size, size, 24), size / n
        for i in range(n):
            for j in range(n):
                if i == 0 or j == 0 or (i * 7 + j * 11 + i * j * 5 + (i ^ j)) % 5 < 2:
                    canvas.rect((i + .5) * cell - size / 2, (j + .5) * cell - size / 2, cell * 1.02, cell * 1.02)
        self.print(name, canvas, side, off, point, color, depth=-.4, worn=.15)

    def slot_numbers(self, name, start, end, origin, height, color, letter='', skip=None, first=1, out=None, centre=(0, 0, 0)):
        """Print every second recoil groove's number on a rail's bed, `height` from `centre` along `out`,
        which is up unless given."""
        out = Vector(out) if out else self.up
        canvas = Canvas(12, (end - start) * 1000, 14)
        forward = -1 if self.along.z else 1    # game-basis recipes run backwards along +Z
        slots = range(ceil((start - origin) / picatinny.PITCH) + 1, floor((end - origin) / picatinny.PITCH))
        for i, k in enumerate(slots if forward > 0 else reversed(slots), 1):
            along = origin + k * picatinny.PITCH
            if i % 2 == 0 and not (skip and skip(along)):
                canvas.text(letter + str(first + i - 1), 0, forward * (along - (start + end) / 2) * 1000, 2.0, 'sans')
        bed = self.xyz(Vector(centre) + out * (height - picatinny.SLOT_DEPTH) + self.along * (start + end) / 2) * 1000
        ahead = self.xyz(self.along * forward)
        self.shop.ink(self.parts[name], Ink(canvas, tuple(bed), tuple(ahead.cross(self.xyz(out))), tuple(ahead), color, .6, -.4, .2, reach=2))
