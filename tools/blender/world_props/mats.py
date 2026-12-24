"""Procedural bake materials. Each yields base colour, roughness, metalness and height from
part-local coordinates, so grain follows the part and `seed` makes every part differ."""
from functools import lru_cache

import bpy

SAMPLES = 4


class Graph:
    """Tiny expression builder over a shader node tree."""

    def __init__(self, name):
        self.mat = bpy.data.materials.new(name)
        self.mat.use_nodes = True
        self.tree = self.mat.node_tree
        self.tree.nodes.clear()

    def node(self, kind, inputs=None, out=0, **props):
        node = self.tree.nodes.new(kind)
        for key, value in props.items():
            setattr(node, key, value)
        for key, value in (inputs or {}).items():
            self.link(node.inputs[key], value)
        return Value(self, node.outputs[out])

    def link(self, socket, value):
        if isinstance(value, Value):
            self.tree.links.new(value.socket, socket)
        elif isinstance(value, tuple) and len(value) == 3 and socket.type == 'RGBA':
            socket.default_value = (*value, 1)
        else:
            socket.default_value = value

    def attribute(self, name, out='Vector'):
        return self.node('ShaderNodeAttribute', out=out, attribute_name=name)

    def math(self, op, *args, clamp=False):
        return self.node('ShaderNodeMath', dict(enumerate(args)), operation=op, use_clamp=clamp)

    def vector(self, op, *args, out=0):
        return self.node('ShaderNodeVectorMath', dict(enumerate(args)), out=out, operation=op)

    def noise(self, vec, scale, detail=3, rough=.55, distortion=0):
        return self.node('ShaderNodeTexNoise', {
            'Vector': vec, 'Scale': scale, 'Detail': detail, 'Roughness': rough,
            'Distortion': distortion})

    def cells(self, vec, scale, feature='F1', out='Distance'):
        return self.node('ShaderNodeTexVoronoi', {'Vector': vec, 'Scale': scale}, out=out,
                         feature=feature)

    def step(self, x, lo, hi):
        """Smoothstep from lo to hi; a reversed range falls."""
        flip = lo > hi
        lo, hi = min(lo, hi), max(lo, hi)
        s = self.node('ShaderNodeMapRange', {'Value': x, 'From Min': lo, 'From Max': hi},
                      interpolation_type='SMOOTHSTEP')
        return 1 - s if flip else s

    def mix(self, a, b, fac):
        """Colour mix; tuples are linear RGB."""
        node = self.tree.nodes.new('ShaderNodeMix')
        node.data_type, node.clamp_factor = 'RGBA', True
        self.link(node.inputs[0], fac)
        self.link(node.inputs[6], a)
        self.link(node.inputs[7], b)
        return Value(self, node.outputs[2])

    def lerp(self, a, b, fac):
        return a + (b - a) * fac

    def tint(self, color, value):
        """Scale a colour by a scalar."""
        return self.node('ShaderNodeVectorMath', {0: color, 3: value}, operation='SCALE')


class Value:
    def __init__(self, graph, socket):
        self.g, self.socket = graph, socket

    def __add__(self, o): return self.g.math('ADD', self, o)
    def __radd__(self, o): return self.g.math('ADD', o, self)
    def __sub__(self, o): return self.g.math('SUBTRACT', self, o)
    def __rsub__(self, o): return self.g.math('SUBTRACT', o, self)
    def __mul__(self, o): return self.g.math('MULTIPLY', self, o)
    def __rmul__(self, o): return self.g.math('MULTIPLY', o, self)
    def __truediv__(self, o): return self.g.math('DIVIDE', self, o)
    def __pow__(self, o): return self.g.math('POWER', self, o)
    def abs(self): return self.g.math('ABSOLUTE', self)
    def max(self, o): return self.g.math('MAXIMUM', self, o)
    def min(self, o): return self.g.math('MINIMUM', self, o)
    def sat(self): return self.g.math('ADD', self, 0, clamp=True)

    def xyz(self):
        node = self.g.tree.nodes.new('ShaderNodeSeparateXYZ')
        self.g.tree.links.new(self.socket, node.inputs[0])
        return [Value(self.g, s) for s in node.outputs]


def srgb(hex_color):
    """Linear RGB from an sRGB hex string."""
    c = [int(hex_color[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in c)


DUST = srgb('b39c7a')
SOOT = srgb('16130f')


class Surface(Graph):
    """Shared inputs and the finishing layers every prop material ends with."""

    def __init__(self, name, bevel=.004, axis='x'):
        super().__init__(name)
        self.seed = self.attribute('seed', 'Fac')
        raw = self.attribute('coord')
        x, y, z = raw.xyz()
        order = {'x': (x, y, z), 'y': (y, z, x), 'z': (z, x, y)}[axis]
        shift = self.seed * 17.3
        self.p = self.combine(order[0] + shift, order[1] + shift * .7, order[2] + shift * .3)
        geometry = self.tree.nodes.new('ShaderNodeNewGeometry')
        self.normal = Value(self, geometry.outputs['Normal'])
        self.world = Value(self, geometry.outputs['Position'])
        self.wz = self.world.xyz()[2]
        self.up = self.normal.xyz()[2]
        self.round = self.node('ShaderNodeBevel', {'Radius': bevel}, samples=SAMPLES)
        wide = self.node('ShaderNodeBevel', {'Radius': bevel * 2.4}, samples=SAMPLES)
        self.edge = self.step(self.vector('DOT_PRODUCT', wide, self.normal, out='Value'), .985, .8)
        self.occlusion = self.node('ShaderNodeAmbientOcclusion', {'Distance': .22}, out='AO',
                                   samples=SAMPLES * 2)
        self.cavity = self.step(self.node('ShaderNodeAmbientOcclusion', {'Distance': .035},
                                          out='AO', samples=SAMPLES * 2), .95, .35)

    def combine(self, x, y, z):
        return self.node('ShaderNodeCombineXYZ', {0: x, 1: y, 2: z})

    def stretch(self, sx, sy, sz):
        return self.vector('MULTIPLY', self.p, (sx, sy, sz))

    def finish(self, color, rough, metal=0, height=None, relief=.002, dust=.35, soot=0):
        """Settle dust in cavities, on ledges and near the ground, then wire the outputs."""
        blotch = self.noise(self.world, 5, 4, .6)
        if dust:
            low = self.step(self.wz, .28, -.02) * .55
            settle = (self.cavity * .8 + self.step(self.up, .55, 1) * .45 + low) * dust
            mask = (settle * self.step(blotch, .25, .7)).sat()
            color = self.mix(color, DUST, mask * .85)
            rough = self.lerp(rough, .93, mask)
            metal = metal * (1 - mask) if isinstance(metal, Value) or metal else metal
        if soot:
            mask = (self.step(self.noise(self.world, 2.2, 5, .62), .3, .62) * soot).sat()
            color = self.mix(color, SOOT, mask)
            rough = self.lerp(rough, .95, mask)
            metal = metal * (1 - mask) if isinstance(metal, Value) or metal else metal
        normal = self.round
        if height is not None:
            normal = self.node('ShaderNodeBump', {'Height': height, 'Strength': 1,
                                                  'Distance': relief, 'Normal': self.round})
        out = self.tree.nodes.new('ShaderNodeOutputMaterial')
        base = self.node('ShaderNodeEmission', {'Color': color})
        packed = self.node('ShaderNodeEmission', {'Color': self.node(
            'ShaderNodeCombineColor', {0: self.occlusion, 1: rough, 2: metal})})
        lit = self.node('ShaderNodeBsdfPrincipled', {
            'Base Color': color, 'Roughness': rough, 'Metallic': metal, 'Normal': normal})
        self.mat['passes'] = {'base': base.socket.node.name, 'orm': packed.socket.node.name,
                              'lit': lit.socket.node.name}
        self.tree.links.new(lit.socket, out.inputs['Surface'])
        return self.mat


def show(mat, which):
    """Route one bake pass ('base', 'orm' or 'lit') to the material output."""
    tree = mat.node_tree
    out = next(n for n in tree.nodes if n.type == 'OUTPUT_MATERIAL')
    tree.links.new(tree.nodes[mat['passes'][which]].outputs[0], out.inputs['Surface'])


# ------------------------------------------------------------------- materials
@lru_cache(None)
def wood(tone='9a7650', paint=None, cover=.6, age=.5):
    s = Surface('wood')
    fibre = s.noise(s.stretch(3, 70, 70), 1, 4, .6, .15)
    band = s.noise(s.stretch(.9, 13, 13), 1, 3, .55, .9)
    rings = s.math('PINGPONG', band * 9, 1)
    knot = s.step(s.cells(s.stretch(1.1, 6, 6), 1), .16, .05)
    dark = tuple(c * .36 for c in srgb(tone))
    light = srgb(tone)
    color = s.mix(dark, light, (rings * .45 + fibre * .75).sat())
    color = s.mix(color, tuple(c * .16 for c in light), knot * .75)
    grey = s.step(s.noise(s.stretch(1.2, 5, 5), 1, 4, .6), .62 - age * .4, .85 - age * .3)
    color = s.mix(color, s.mix(srgb('6d655a'), srgb('a59c8c'), fibre), grey * age)
    # Parts of one prop come from different boards.
    color = s.tint(color, .68 + .55 * s.math('FRACT', s.seed * 7.13))
    split = s.step(s.noise(s.stretch(1.4, 46, 46), 1, 2, .5), .335, .27)
    color = s.mix(color, tuple(c * .1 for c in light), split * .85)
    color = s.mix(color, srgb('c5a67c'), s.edge * s.step(fibre, .35, .6) * .45)
    color = s.mix(color, tuple(c * .13 for c in light), s.cavity * .5)
    rough = .74 + fibre * .16
    height = fibre * .5 + rings * .18 - split * 1.5 - knot * .2
    if paint:
        flake = s.noise(s.stretch(5, 24, 24), 1, 6, .68, .4)
        worn = s.step(flake + s.edge * .33 + s.cavity * .02, cover + .015, cover - .015)
        coat = s.mix(srgb(paint), s.mix(srgb(paint), (1, 1, 1), .22), s.noise(s.p, 6, 4))
        coat = s.mix(coat, tuple(c * .4 for c in srgb(paint)), s.step(band, .5, .75) * .35)
        color = s.mix(color, coat, worn)
        rough = s.lerp(rough, .58, worn)
        height = height * (1 - worn * .65) + worn * .8
    return s.finish(color, rough, 0, height, .0016)


@lru_cache(None)
def metal(paint='4d6470', wear=.5, rust=.4, dust=.3, bevel=.004, soot=0, gloss=.5):
    """Painted sheet steel: chipped edges, primer halo, rust blooms and run-off streaks."""
    s = Surface('metal', bevel, 'z')
    fine = s.noise(s.p, 55, 5, .65)
    broad = s.noise(s.p, 7, 5, .62)
    base = srgb(paint)
    color = s.mix(tuple(c * .72 for c in base), tuple(min(1, c * 1.22) for c in base), broad)
    streak = s.step(s.noise(s.vector('MULTIPLY', s.world, (34, 34, 1.6)), 1, 4, .6), .52, .78)
    color = s.mix(color, tuple(c * .42 for c in base), streak * .4)
    chip = s.step(broad * .55 + fine * .45 + s.edge * .26, .74 - wear * .16, .755 - wear * .16)
    halo = s.step(broad * .55 + fine * .45 + s.edge * .26, .68 - wear * .16, .74 - wear * .16)
    red = rusty(s, fine, broad)
    color = s.mix(color, red, halo * rust * .8)
    color = s.mix(color, srgb('a5764c'), streak * rust * s.step(broad, .48, .66) * .7)
    eaten = s.step(s.noise(s.p, 3.1, 7, .7), .66 - rust * .24, .7 - rust * .2)
    steel = s.mix(srgb('8d8a84'), red, (rust * 1.3 + eaten).sat())
    color = s.mix(color, steel, chip)
    color = s.mix(color, red, eaten * rust)
    bare = chip * max(0, 1 - rust * 1.6)
    corroded = (chip * min(1, rust * 1.6)).max(eaten * rust)
    rough = s.lerp(gloss + broad * .16, .88, corroded)
    rough = s.lerp(rough, .38, bare)
    height = 1 - chip * .8 - eaten * rust * .5 + fine * (.08 + corroded * .7)
    return s.finish(color, rough, bare, height, .0012, dust, soot)


def rusty(s, fine, broad):
    color = s.mix(srgb('3c2219'), srgb('8f4a24'), s.step(broad, .3, .7))
    return s.mix(color, srgb('bd7337'), s.step(fine, .52, .74) * .7)


@lru_cache(None)
def rust(dust=.3, bright=1., soot=0):
    s = Surface('rust', axis='z')
    fine, broad = s.noise(s.p, 60, 6, .7), s.noise(s.p, 6, 6, .65)
    color = s.tint(rusty(s, fine, broad), bright)
    streak = s.step(s.noise(s.vector('MULTIPLY', s.world, (28, 28, 1.4)), 1, 4), .5, .75)
    color = s.mix(color, srgb('b98457'), streak * .3)
    color = s.mix(color, srgb('5c5650'), s.edge * .5)
    height = fine * .8 + broad * .8
    return s.finish(color, .84 + fine * .1, 0, height, .0014, dust, soot)


@lru_cache(None)
def steel(tone='9a9a96', rough=.42, stain=.35):
    """Bare, galvanised or cast metal with spangle, tarnish and light rust in cavities."""
    s = Surface('steel', .003, 'z')
    spangle = s.cells(s.p, 70, out='Color').xyz()[0]
    broad, fine = s.noise(s.p, 8, 5, .6), s.noise(s.p, 70, 4, .6)
    base = srgb(tone)
    color = s.mix(tuple(c * .7 for c in base), base, spangle * .5 + broad * .6)
    mark = (s.step(broad, .5, .72) * stain + s.cavity * stain).sat()
    color = s.mix(color, rusty(s, fine, broad), mark * .75)
    scratch = s.step(s.noise(s.stretch(4, 160, 160), 1, 2), .63, .7)
    return s.finish(color, rough + broad * .22 + mark * .35 - scratch * .1, 1 - mark,
                    fine * .4 + spangle * .1 - scratch * .3, .0006, .25)


@lru_cache(None)
def concrete(tone='a39a8b', chips=.5, stain=.5, bevel=.012, paint=None, cover=.55):
    s = Surface('concrete', bevel)
    broad, mid = s.noise(s.p, 2.6, 6, .62), s.noise(s.p, 16, 6, .68)
    fine = s.noise(s.p, 110, 3, .6)
    base = srgb(tone)
    color = s.mix(tuple(c * .66 for c in base), tuple(min(1, c * 1.18) for c in base),
                  broad * .7 + mid * .35)
    grit = s.cells(s.p, 85, out='Color').xyz()[0]
    pore = s.step(s.cells(s.p, 34), .17, .08) * s.step(s.noise(s.p, 5, 2), .48, .6)
    broken = s.step(s.edge * .5 + mid * .62 + broad * .25, .82 - chips * .18, .85 - chips * .18)
    color = s.mix(color, s.mix(srgb('6e675d'), srgb('b8ae9c'), grit), broken * .8)
    run = s.step(s.noise(s.vector('MULTIPLY', s.world, (16, 16, .9)), 1, 5, .6), .5, .74)
    color = s.mix(color, srgb('4c443a'), run * stain * .55)
    color = s.mix(color, srgb('37322b'), pore * .7)
    crack = s.step(s.cells(s.vector('ADD', s.p, s.tint(s.noise(s.p, 4, 4), .5)), 1.7,
                           'DISTANCE_TO_EDGE'), .012, .004) * s.step(broad, .5, .6)
    color = s.mix(color, srgb('2f2a24'), crack * .8)
    height = mid * .5 + fine * .2 - pore * 1.4 - crack * 1.6 - broken * (1.4 - grit * .8)
    rough = .86 + mid * .1
    if paint:
        flake = s.noise(s.p, 13, 7, .7)
        coat = s.step(flake + s.edge * .2, cover + .02, cover - .02) * (1 - broken)
        color = s.mix(color, s.tint(srgb(paint), .8 + mid * .35), coat)
        rough = s.lerp(rough, .7, coat)
        height = height + coat * .3
    return s.finish(color, rough, 0, height, .003, .3)


@lru_cache(None)
def brick():
    s = Surface('brick', .008)
    mid, fine = s.noise(s.p, 18, 6, .65), s.noise(s.p, 90, 4, .6)
    color = s.mix(srgb('5a2f20'), srgb('96543a'), mid)
    color = s.mix(color, srgb('b07d5c'), s.step(fine, .55, .7) * .5)
    mortar = s.step(s.noise(s.p, 7, 5, .7), .53, .58)
    color = s.mix(color, s.mix(srgb('8d8474'), srgb('bcb29f'), fine), mortar)
    return s.finish(color, .92, 0, mid + fine * .4 + mortar * .8, .004, .3)


@lru_cache(None)
def rubber(dust=.55, tone='2b2a28'):
    s = Surface('rubber', .003)
    broad, fine = s.noise(s.p, 6, 5, .65), s.noise(s.p, 60, 4)
    base = srgb(tone)
    color = s.mix(tuple(c * .7 for c in base), tuple(c * 1.9 for c in base), broad)
    color = s.mix(color, srgb('77695a'), s.step(broad * .6 + fine * .4, .47, .68) * .5)
    color = s.mix(color, srgb('5b5753'), s.edge * .4)
    return s.finish(color, .8 + fine * .12, 0, fine * .5 + broad * .4, .0008, dust)


@lru_cache(None)
def weave(tone='a68c62', pitch=.011, dirt=.45, fold=1.):
    """Woven sacking. `coord` is (run, height) in metres, so the thread is to scale."""
    s = Surface('weave', .003)
    x, y, _ = s.attribute('coord').xyz()
    warp = s.math('SINE', x * (6.2832 / pitch))
    weft = s.math('SINE', y * (6.2832 / pitch))
    thread = warp * weft
    slub = s.noise(s.stretch(18, 190, 1), 1, 2) + s.noise(s.stretch(190, 18, 1), 1, 2)
    broad = s.noise(s.p, 5, 5, .62)
    base = srgb(tone)
    color = s.mix(tuple(c * .62 for c in base), tuple(min(1, c * 1.2) for c in base),
                  broad * .55 + slub * .28)
    color = s.mix(color, tuple(c * .4 for c in base), s.step(thread, -.1, -.9) * .42)
    color = s.mix(color, srgb('5a4934'), s.step(broad, .48, .72) * dirt)
    color = s.mix(color, tuple(c * .3 for c in base), s.cavity * .55)
    crease = s.noise(s.stretch(9, 5, 1), 1, 4, .6, 1.2)
    height = thread * .12 + slub * .12 + crease * 1.8 * fold
    return s.finish(color, .94, 0, height, .006)


@lru_cache(None)
def kilim(field, border, accent, w, d):
    """Flat-woven rug. `coord` runs from the middle seam (x = 0) to the fringe (x = w)."""
    s = Surface('kilim', .003)
    x, y, _ = s.attribute('coord').xyz()
    # Steps in the weave make every diagonal a staircase.
    sx, sy = (s.math('SNAP', v, .018) for v in (x, y))
    across = (sy - d / 2).abs()
    edge = (w - sx).min(d / 2 - across)
    a, b, c = srgb(field), srgb(border), srgb(accent)
    diamond = s.math('PINGPONG', sx, .3) / .3 + across / .48
    ring = s.math('PINGPONG', diamond * 3.2, 1)
    color = s.mix(a, c, s.step(ring, .62, .64))
    color = s.mix(color, b, s.step(ring, .3, .28))
    color = s.mix(color, a, s.step(diamond, 1.24, 1.26))
    teeth = s.math('PINGPONG', sx + sy, .06) / .06
    color = s.mix(color, s.mix(b, c, s.step(teeth, .6, .62)), s.step(edge, .2, .195))
    color = s.mix(color, b, s.step(edge, .07, .065))
    color = s.mix(color, srgb('cdbf9d'), s.step(x, w - .035, w - .03))
    broad, slub = s.noise(s.p, 4, 5, .62), s.noise(s.stretch(14, 220, 1), 1, 2)
    color = s.tint(color, .62 + broad * .5 + slub * .22)
    color = s.mix(color, DUST, s.step(broad, .5, .78) * .4)
    thread = s.math('SINE', x * 900) * s.math('SINE', y * 520)
    crease = s.noise(s.stretch(5, 3, 1), 1, 4, .6, 1.2)
    return s.finish(color, .95, 0, thread * .1 + slub * .15 + crease * 1.2, .005, .3)


@lru_cache(None)
def ticking():
    """Striped mattress cotton with old stains."""
    s = Surface('ticking', .01)
    _, y, _ = s.attribute('coord').xyz()
    wide = s.step(s.math('SINE', y * 78), .55, .7)
    thin = s.step(s.math('SINE', y * 78 + 3.1416), .93, .97)
    broad = s.noise(s.p, 4, 5, .6)
    base = srgb('cfc4ab')
    color = s.mix(tuple(c * .8 for c in base), base, broad)
    color = s.mix(color, srgb('56708a'), (wide + thin) * .72)
    ring = s.noise(s.p, 2.3, 3, .5, .6)
    color = s.mix(color, srgb('8c6b3d'), s.step(ring, .54, .57) * s.step(ring, .75, .57) * .5)
    color = s.mix(color, srgb('6a5a44'), s.step(broad, .52, .75) * .5)
    return s.finish(color, .95, 0, s.noise(s.stretch(14, 14, 1), 1, 4) + s.noise(
        s.p, 130, 2) * .15, .005, .3)


@lru_cache(None)
def cloth(tone='7a3b2e', dust=.35):
    s = Surface('cloth', .003)
    broad, fine = s.noise(s.p, 4, 5), s.noise(s.stretch(150, 150, 1), 1, 2)
    base = srgb(tone)
    color = s.mix(tuple(c * .6 for c in base), tuple(min(1, c * 1.25) for c in base), broad)
    return s.finish(color, .93, 0, s.noise(s.stretch(8, 3, 1), 1, 4) + fine * .1, .005, dust)


@lru_cache(None)
def card(tone='b08a5c'):
    s = Surface('card', .004)
    broad, fine = s.noise(s.p, 5, 5), s.noise(s.p, 80, 3)
    base = srgb(tone)
    color = s.mix(tuple(c * .76 for c in base), tuple(min(1, c * 1.12) for c in base),
                  broad * .8 + fine * .2)
    flute = s.math('SINE', s.wz * 900)
    soft = s.step(s.edge * .5 + broad * .5, .5, .8)
    color = s.mix(color, srgb('cdb28a'), soft * .55)
    color = s.mix(color, srgb('5e4830'), s.step(s.noise(s.world, 3.4, 5, .6), .54, .7) * .5)
    dent = s.noise(s.p, 7, 3)
    return s.finish(color, .88, 0, dent * 2.2 + flute * .03 + fine * .1, .004, .3)


@lru_cache(None)
def plastic(tone='2f5c86', rough=.48, dust=.3, scuff=.5):
    s = Surface('plastic')
    broad, fine = s.noise(s.p, 5, 5), s.noise(s.p, 120, 2)
    base = srgb(tone)
    color = s.mix(tuple(c * .8 for c in base), tuple(min(1, c * 1.15) for c in base), broad)
    pale = tuple(min(1, c * .6 + .22) for c in base)
    scratch = s.step(s.noise(s.stretch(6, 90, 90), 1, 3, .6, .5), .6, .68)
    mark = ((s.edge * .7 + scratch * .5) * s.step(broad, .35, .6)).sat() * scuff
    color = s.mix(color, pale, mark)
    return s.finish(color, rough + broad * .15 + mark * .3, 0, fine * .3 - scratch * .3, .0005,
                    dust)


@lru_cache(None)
def bark():
    s = Surface('bark', .01, 'z')
    fibre = s.noise(s.stretch(5, 60, 60), 1, 5, .65)
    broad = s.noise(s.p, 5, 5)
    color = s.mix(srgb('4a3826'), srgb('a18a69'), fibre * .7 + broad * .3)
    color = s.mix(color, srgb('2a1f14'), s.cavity * .8)
    color = s.mix(color, srgb('b9a789'), s.edge * .5)
    return s.finish(color, .95, 0, fibre * 1.6 + broad * .6, .008, .25)


@lru_cache(None)
def leaf(tone='6d7a3c', tip='a08c4e', rib='b3ab70'):
    """Blade: `coord` is (along 0..1, across -1..1)."""
    s = Surface('leaf', .001)
    x, y, _ = s.attribute('coord').xyz()
    streak = s.noise(s.combine(x * 3 + s.seed * 9, y * 16, s.seed), 1, 4)
    base = srgb(tone)
    color = s.mix(tuple(c * .5 for c in base), tuple(min(1, c * 1.35) for c in base), streak)
    color = s.mix(color, srgb(tip), s.step(x + streak * .35, .85, 1.25))
    color = s.mix(color, srgb(rib), s.step(y.abs(), .16, .04) * .75)
    return s.finish(color, .62 + streak * .15, 0, streak + s.step(y.abs(), .2, .05), .002, .15)


@lru_cache(None)
def soil():
    s = Surface('soil', .004)
    lump, fine = s.noise(s.p, 30, 6, .7), s.noise(s.p, 120, 4)
    base = srgb('5d4934')
    color = s.mix(tuple(c * .5 for c in base), tuple(c * 1.3 for c in base), lump)
    return s.finish(color, .97, 0, lump * 2 + fine * .5, .01, .3)


@lru_cache(None)
def fruit(tone='c06a26', blush='8d2f1d'):
    s = Surface('fruit', .002)
    broad, fine = s.noise(s.p, 14, 4), s.noise(s.p, 160, 2)
    color = s.mix(srgb(tone), srgb(blush), s.step(broad, .42, .7))
    color = s.mix(color, (.02, .015, .01), s.cavity * .5)
    return s.finish(color, .45 + fine * .1, 0, fine, .0008, .12)


@lru_cache(None)
def paper(tone='cfc6b0'):
    s = Surface('paper', .002)
    broad = s.noise(s.p, 7, 5)
    color = s.mix(tuple(c * .7 for c in srgb(tone)), srgb(tone), broad)
    return s.finish(color, .93, 0, s.noise(s.p, 16, 4), .004, .3)


@lru_cache(None)
def ink(tone='1f1d1a', cover=.62):
    """Stencil or print; the bake reads it as paint, so it stays worn but opaque."""
    s = Surface('ink', .0005)
    worn = s.noise(s.world, 45, 5, .7)
    color = s.tint(srgb(tone), .8 + worn * .5)
    color = s.mix(color, DUST, s.step(worn, cover - .02, cover + .1) * .7)
    return s.finish(color, .7, 0, None, 0, .15)


@lru_cache(None)
def void(tone='0b0a09'):
    """Unlit interior seen through a grille or slot."""
    s = Surface('void')
    return s.finish(srgb(tone), .95, 0, None, 0, .1)
