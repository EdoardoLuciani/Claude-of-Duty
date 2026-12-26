"""Procedural bake finishes in millimetres. Each yields color, roughness, metalness and height;
wear follows convex edges, grime follows cavities, and `Ink` prints or engraves artwork."""
from dataclasses import dataclass
from math import ceil, cos, hypot, pi, sin

import bpy
import numpy as np

from marking_font import apply as marking_font
from reflectance import STEEL
from world_props.kit import CAP_HEIGHT
from world_props.mats import Graph


# ---------------------------------------------------------------------- artwork
class Canvas:
    """Antialiased one-channel artwork in millimetres, origin at its centre, +y up."""

    def __init__(self, w, h, density=16):
        self.w, self.h, self.k = w, h, density * 3
        self.pixels = np.zeros((ceil(h * self.k / 3) * 3, ceil(w * self.k / 3) * 3), np.float32)
        self.baked = None

    def triangles(self, tris, value=1.):
        """Fill (n, 3, 2) triangles."""
        p = (np.asarray(tris, float) + (self.w / 2, self.h / 2)) * self.k
        rows, cols = self.pixels.shape
        for a, b, c in p:
            lo = np.maximum(np.floor(np.min((a, b, c), 0)).astype(int), 0)
            hi = np.minimum(np.ceil(np.max((a, b, c), 0)).astype(int) + 1, (cols, rows))
            if (hi <= lo).any():
                continue
            x, y = np.meshgrid(np.arange(lo[0], hi[0]) + .5, np.arange(lo[1], hi[1]) + .5)
            area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if abs(area) < 1e-9:
                continue
            inside = np.ones(x.shape, bool)
            for s, e in ((a, b), (b, c), (c, a)):
                inside &= ((e[0] - s[0]) * (y - s[1]) - (e[1] - s[1]) * (x - s[0])) * np.sign(area) >= -1e-6
            self.pixels[lo[1]:hi[1], lo[0]:hi[0]][inside] = value

    def polygon(self, points, value=1.):
        """Fill a convex polygon."""
        self.triangles([(points[0], a, b) for a, b in zip(points[1:], points[2:])], value)

    def rect(self, x, y, w, h, value=1.):
        self.polygon([(x - w / 2, y - h / 2), (x + w / 2, y - h / 2), (x + w / 2, y + h / 2), (x - w / 2, y + h / 2)], value)

    def disc(self, x, y, r, value=1.):
        self.polygon([(x + r * cos(2 * pi * i / 48), y + r * sin(2 * pi * i / 48)) for i in range(48)], value)

    def frame(self, x, y, w, h, line):
        for sx, sy, a, b in ((0, 1, w, line), (0, -1, w, line), (1, 0, line, h), (-1, 0, line, h)):
            self.rect(x + sx * (w - line) / 2, y + sy * (h - line) / 2, a, b)

    def stroke(self, points, width):
        """A polyline with round joints."""
        for (ax, ay), (bx, by) in zip(points, points[1:]):
            k = width / 2 / hypot(bx - ax, by - ay)
            nx, ny = (ay - by) * k, (bx - ax) * k
            self.polygon([(ax - nx, ay - ny), (bx - nx, by - ny), (bx + nx, by + ny), (ax + nx, ay + ny)])
        for x, y in points:
            self.disc(x, y, width / 2)

    def matrix(self, x, y, size, n=14):
        """A square of cells like an item label's data matrix; it encodes nothing."""
        cell = size / n
        for i in range(n):
            for j in range(n):
                if i == 0 or j == 0 or (i * 7 + j * 11 + i * j * 5 + (i ^ j)) % 5 < 2:
                    self.rect(x + (i + .5) * cell - size / 2, y + (j + .5) * cell - size / 2, cell * 1.02, cell * 1.02)

    def text(self, body, x, y, cap, face='sans', align='CENTER', spacing=1., turn=0):
        """Lettering by cap height, vertically centred on y, then turned about (x, y) by `turn` degrees."""
        curve = bpy.data.curves.new('ink', 'FONT')
        curve.body, curve.size, curve.resolution_u = body, 1, 3
        curve.space_character = spacing
        marking_font(curve, face)
        curve.align_x, curve.align_y = align, 'BOTTOM_BASELINE'
        obj = bpy.data.objects.new('ink', curve)
        bpy.context.scene.collection.objects.link(obj)
        bpy.context.view_layer.update()
        mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        bpy.data.objects.remove(obj)
        mesh.calc_loop_triangles()
        size = cap / CAP_HEIGHT[face]
        c, s = cos(turn * pi / 180), sin(turn * pi / 180)
        v = (np.array([p.co[:2] for p in mesh.vertices]) * size - (0, cap / 2)) @ ((c, s), (-s, c)) + (x, y)
        self.triangles(v[[t.vertices[:] for t in mesh.loop_triangles]])
        bpy.data.meshes.remove(mesh)

    def lines(self, rows, face='sans', spacing=1.08):
        """Letter (body, x, y, cap[, face]) rows."""
        for body, x, y, cap, *rest in rows:
            self.text(body, x, y, cap, *(rest or [face]), spacing=spacing)
        return self

    def image(self):
        """The finished artwork; drawing is over once a finish reads it."""
        if self.baked is None:
            p, self.pixels = self.pixels, None
            p = p.reshape(p.shape[0] // 3, 3, p.shape[1] // 3, 3).mean((1, 3))
            self.baked = image = bpy.data.images.new('ink', p.shape[1], p.shape[0], float_buffer=True)
            image.colorspace_settings.name = 'Non-Color'
            rgba = np.ones((*p.shape, 4), np.float32)
            rgba[..., :3] = p[..., None]
            image.pixels.foreach_set(rgba.ravel())
            image.pack()
        return self.baked


@dataclass(eq=False)
class Ink:
    """Artwork projected onto a finish. `right` and `up` span its plane in asset millimetres;
    `wrap` rolls it at that radius around the `up` axis through `at` instead, centred where `right` points.
    it marks surfaces within `reach` of that plane or radius.
    `depth` raises (or engraves, when negative) the surface; `color` None leaves only relief."""

    canvas: Canvas
    at: tuple = (0, 0, 0)
    right: tuple = (1, 0, 0)
    up: tuple = (0, 0, 1)
    color: tuple | None = (.6, .6, .55)
    rough: float = .6
    depth: float = .02
    worn: float = .4
    reach: float = 6
    wrap: float | None = None
    metal: float = 0
    opacity: float = 1

    def mask(self, s):
        p = s.vector('SUBTRACT', s.at, tuple(self.at))
        along = lambda axis: s.vector('DOT_PRODUCT', p, tuple(axis), out='Value')
        v = along(self.up)
        if self.wrap:
            x, y = along(self.right), along(np.cross(self.up, self.right))
            u, facing = s.math('ARCTAN2', y, x) * self.wrap, 1
            away = s.math('SQRT', x * x + y * y) - self.wrap
        else:
            u, n = along(self.right), tuple(np.cross(self.right, self.up))
            facing, away = s.step(s.vector('DOT_PRODUCT', s.n, n, out='Value'), .4, .6), along(n)
        facing = s.step(away.abs(), self.reach + .2, self.reach) * facing
        uv = s.combine(u * (1 / self.canvas.w) + .5, v * (1 / self.canvas.h) + .5, 0)
        node = s.node('ShaderNodeTexImage', {'Vector': uv}, image=self.canvas.image(), extension='CLIP')
        return node * facing


# --------------------------------------------------------------------- finishes
class Finish(Graph):
    """Shared inputs, and the outputs of the four bake passes."""

    def __init__(self, name, bevel=.25, edge=.7, cavity=1.4):
        super().__init__(name)
        self.at, self.seed = self.attribute('pos'), self.attribute('seed', 'Fac')
        shift = self.seed * 173.1
        self.p = self.vector('ADD', self.at, self.combine(shift, shift * .7, shift * .3))
        local = self.attribute('coord')
        self.local = self.vector('ADD', local, self.combine(shift, shift * .7, shift * .3))
        geometry = self.tree.nodes.new('ShaderNodeNewGeometry')
        self.n = type(self.seed)(self, geometry.outputs['Normal'])
        self.up = self.n.xyz()[2]
        self.round = self.node('ShaderNodeBevel', {'Radius': bevel}, samples=4) if bevel else self.n
        inside = self.node('ShaderNodeAmbientOcclusion', {'Distance': edge}, out='AO', samples=4, inside=True)
        self.edge = self.step(inside, .93, .45)
        self.open = self.node('ShaderNodeAmbientOcclusion', {'Distance': cavity}, out='AO', samples=4)
        self.cavity = self.step(self.open, .92, .35)
        self.big = self.noise(self.p, 1 / 45, 4, .6)
        self.mid = self.noise(self.p, 1 / 9, 5, .62)
        self.fine = self.noise(self.p, 1 / 1.1, 4, .6)

    def combine(self, x, y, z):
        return self.node('ShaderNodeCombineXYZ', {0: x, 1: y, 2: z})

    def scratches(self, amount):
        """Fine straight scuffs in three directions, gathered into patches."""
        out = 0
        for i, (a, b) in enumerate(((.5, .2), (-.9, .5), (1.4, -.6))):
            turned = self.node('ShaderNodeVectorRotate', {'Vector': self.p, 'Rotation': (a, b, a * 1.7)},
                               rotation_type='EULER_XYZ')
            line = self.noise(self.vector('MULTIPLY', turned, (.03, 1.6, 1.6)), 1, 2, .5)
            patch = self.step(self.noise(self.vector('ADD', self.p, (i * 31., 7., i * 13.)), 1 / 16, 3), .5, .62)
            out = self.step(line, .69 - amount * .04, .73 - amount * .04) * patch + out
        return out.sat()

    def finish(self, color, rough, metal=0., height=None, dust=.3, relief=.1):
        """`height` is in units of `relief` millimetres; micro-relief is derived in `bake.py` so
        Cycles only traces `ShaderNodeBevel` on the normal pass."""
        out = self.tree.nodes.new('ShaderNodeOutputMaterial')
        emit = lambda c: self.node('ShaderNodeEmission', {'Color': c})
        pack = lambda *c: self.node('ShaderNodeCombineColor', dict(enumerate(c)))
        # Emission clamps nothing, but keep physical bounds for the maps.
        rough = rough.max(.06).min(1) if hasattr(rough, 'max') else rough
        # CombineXYZ keeps signed heights (engravings and recesses are negative) unclamped.
        relief_mm = height * relief if height is not None else 0.
        passes = {
            'base': emit(color), 'surface': emit(pack(self.open, rough, metal)),
            'mask': emit(self.combine(self.mid * .6 + self.fine * .4, relief_mm, dust)),
            'lit': self.node('ShaderNodeBsdfPrincipled', {'Normal': self.round}),
        }
        self.mat['passes'] = {k: v.socket.node.name for k, v in passes.items()}
        self.tree.links.new(passes['lit'].socket, out.inputs['Surface'])
        return self.mat

    def print(self, inks, color, rough, metal, height, bare=0.):
        """Lay artwork over a finish; it flakes away with the surface under it."""
        for ink in inks:
            mask = ink.mask(self)
            if ink.color is not None:
                lost = self.step(self.fine * .55 + self.mid * .45 + self.edge * .3, .66 - ink.worn * .16, .70 - ink.worn * .16)
                kept = mask * (1 - lost) * (1 - bare) * ink.opacity
                color = self.mix(color, self.tint(ink.color, .86 + self.mid * .28), kept)
                rough = self.lerp(rough, ink.rough, kept)
                metal = self.lerp(metal, ink.metal, kept)
                mask = kept if ink.depth > 0 else mask
            height = height + mask * ink.depth
        return color, rough, metal, height


def times(color, k):
    return tuple(min(1, c * k) for c in color)


def paint(color, wear=.5, gloss=.5, under=STEEL, primer=(.13, .105, .075), rust=.0, inks=(), dust=.35, peel=.25,
          bevel=.25, edge=.7, scuff=.5, spots=.4, name='paint'):
    """Sprayed enamel over primer over metal: chipped on edges, scuffed on faces, faded on top."""
    s = Finish(name, bevel, edge)
    body = s.mix(times(color, .832), times(color, 1.192), s.step(s.big, .3, .7))
    body = s.mix(body, times(color, .72), s.step(s.mid, .56, .74) * .35)
    body = s.mix(body, s.tint(color, 1.35), s.edge * .35)
    orange = s.noise(s.p, 1 / .55, 2, .5)
    rough = gloss + (s.mid - .5) * .22 + (s.fine - .5) * .1
    scratch = s.scratches(scuff)
    body = s.mix(body, times(color, 1.9), scratch * .4 * min(1, scuff * 1.6))
    rough = rough + scratch * .12
    # Impact marks away from the edges, and long wear along them.
    ding = s.step(s.noise(s.vector('ADD', s.p, (91., 3., 47.)), 1 / 2.6, 4, .66), .745 - spots * .07, .76 - spots * .07)
    level = s.mid * .55 + s.fine * .45 + s.edge * .34
    lost = 1.02 - wear * .36
    chip = s.step(level, lost, lost + .02).max(ding).max(scratch * s.step(level, lost - .2, lost - .1) * .8)
    halo = s.step(level, lost - .045, lost - .015).max(s.step(ding, .02, .2))
    color_, rough, coat, height = s.print(inks, body, rough, 0., orange * peel * .12, chip)
    color_ = s.mix(color_, s.tint(primer, .8 + s.fine * .5), halo * .85)
    color_ = s.mix(color_, times(color, .42), s.cavity * .45)
    shine = s.tint(under, .62 + s.fine * .5)
    red = s.mix((.055, .019, .008), (.27, .085, .024), s.step(s.fine, .35, .68))
    eaten = (s.step(s.mid * .6 + s.big * .4, .62 - rust * .25, .68 - rust * .2) * rust + s.cavity * rust * .8).sat() if rust else 0.
    metal_ = s.mix(shine, red, eaten) if rust else shine
    color_ = s.mix(color_, metal_, chip)
    if rust:
        weep = s.step(s.noise(s.vector('MULTIPLY', s.p, (.5, .5, .035)), 1, 4, .6), .56, .72)
        stain = (halo * .7 + weep * s.step(s.big, .42, .6) * .55) * rust * (1 - chip)
        color_ = s.mix(color_, (.20, .075, .028), stain)
        rough = s.lerp(rough, .8, stain)
    bare = chip * (1 - eaten) if rust else chip
    rough = s.lerp(rough, .34 + s.fine * .2, chip)
    rough = s.lerp(rough, .86, chip * eaten) if rust else rough
    height = height + (1 - chip) * .6 + (1 - halo) * .25 - scratch * .12 + s.fine * chip * .15
    return s.finish(color_, rough, bare.max(coat) if inks else bare, height, dust)


def metal(f0=STEEL, rough=.35, brushed=0., tarnish=.3, stain=(.09, .065, .045), inks=(), dust=.25, bevel=.2, edge=.6,
          name='metal', polish=.3):
    """Bare metal: machining marks, handling scratches, polished edges and tarnish in the recesses."""
    s = Finish(name, bevel, edge, 1.1)
    grain = s.noise(s.vector('MULTIPLY', s.local, (.05, 2.4, 2.4)), 1, 3, .6)
    blot = s.step(s.mid * .6 + s.big * .4, .44, .66)
    dull = (s.cavity * .85 + blot * .45).sat() * tarnish
    scratch = s.scratches(.7)
    color = s.tint(f0, .8 + s.mid * .2 + (grain - .5) * brushed * .5)
    color = s.mix(color, s.tint(f0, 1.08), s.edge * .5)
    color = s.mix(color, stain, dull * .8)
    r = rough + (s.mid - .5) * .25 + (grain - .5) * brushed * .5 + dull * .32 - s.edge * polish * .4 + scratch * .1
    height = (grain - .5) * brushed * .5 + s.fine * .08 - scratch * .12
    color, r, m, height = s.print(inks, color, r, 1 - dull * .55, height)
    return s.finish(color, r, m, height, dust)


def polymer(color, rough=.58, grain=.5, wear=.4, inks=(), dust=.3, bevel=.3, edge=.8, scuff=.5, pore=.42,
            name='polymer'):
    """Injection-moulded plastic: spark-eroded grain rubbed smooth on edges, pale scuffs."""
    s = Finish(name, bevel, edge)
    cell = s.cells(s.p, 1 / pore, 'SMOOTH_F1')
    spark = s.noise(s.p, 1 / (pore * .8), 3, .7)
    body = s.mix(times(color, .86), times(color, 1.14), s.big)
    body = s.mix(body, times(color, .7), s.cavity * .5)
    rub = (s.edge * s.step(s.mid, .3, .62) + s.step(s.big * .5 + s.mid * .5, .57, .68) * .35).sat() * wear
    scratch = s.scratches(scuff)
    body = s.mix(body, s.mix(times(color, 1.55), (.24, .23, .21), .22), (rub * .55 + scratch * .4 * scuff).sat())
    r = rough + (s.mid - .5) * .16 + (spark - .5) * .1 * grain - rub * .17 + scratch * .12
    height = (cell * .7 + spark * .6) * grain * (1 - rub * .75) - scratch * .25
    body, r, m, height = s.print(inks, body, r, 0., height)
    return s.finish(body, r, m, height, dust)


def rubber(color=(.030, .031, .032), rough=.82, wear=.4, inks=(), dust=.55, bevel=.35, name='rubber'):
    s = Finish(name, bevel, 1.)
    spark = s.noise(s.p, 1 / .5, 4, .65)
    body = s.mix(times(color, .8), times(color, 1.35), s.mid)
    chalk = (s.step(s.mid * .5 + s.big * .5, .5, .66) * .35 + s.edge * .4) * wear
    body = s.mix(body, times(color, 2.6), chalk)
    body = s.mix(body, times(color, .55), s.cavity * .5)
    r = rough + (spark - .5) * .14 - s.edge * .1
    body, r, m, height = s.print(inks, body, r, 0., spark * .5)
    return s.finish(body, r, m, height, dust)


def cloth(color, pitch=.9, dust=.4, name='cloth'):
    """Webbing woven along the part's own x axis."""
    s = Finish(name, .15, .8)
    x, y, z = s.local.xyz()
    over = s.math('SINE', x * (2 * pi / pitch)) * s.math('SINE', (y + z) * (2 * pi / pitch))
    fibre = s.noise(s.vector('MULTIPLY', s.local, (.6, 5, 5)), 1, 3, .6)
    body = s.tint(color, .72 + over * .16 + fibre * .5)
    body = s.mix(body, times(color, 1.7), s.edge * s.step(s.mid, .4, .6) * .5)
    body = s.mix(body, times(color, .5), s.cavity * .5)
    return s.finish(body, .9, 0., over * .8 + fibre * .5, dust, .16)


def glass(color=(.01, .012, .014), rough=.12, dust=.12, inks=(), name='glass'):
    s = Finish(name, 0, .5)
    smear = s.step(s.mid * .5 + s.big * .5, .46, .66)
    r = rough + smear * .12 + s.scratches(.4) * .15
    body, r, m, height = s.print(inks, s.tint(color, .8 + s.big * .4), r, 0., s.fine * .01)
    return s.finish(body, r, m, height, dust)
