"""Gun finishes in millimetres on the prop kit's shader graph. The twins keep hard edges: each
part's own `round` radius is broken in the shader, so flats stay flat right up to the edge."""
import numpy as np

from prop_kit.finishes import Finish, times
from reflectance import ALUMINUM, BRASS, COPPER, STEEL

CARBON = (.012, .011, .010)
# Palette the guns share, linear; ranked as product photographs show them: grey Parkerizing over
# black anodizing over nylon. A photographed color includes the coating's own reflection, which the
# game adds again, so every finish here and in the recipes has about .02 taken off.
BLACK, PHOSPHATE, NYLON = (.0120, .0126, .0134), (.0195, .0206, .0218), (.0110, .0114, .0120)
# Rolled or lasered marks without paint: the shade inside the cut.
CUT = (.0050, .0052, .0055)


class GunFinish(Finish):
    def __init__(self, name, edge=.85, cavity=1.6):
        super().__init__(name, 0, edge, cavity)
        self.round = self.node('ShaderNodeBevel', {'Radius': self.attribute('round', 'Fac')}, samples=6)
        # Smooth noise along edges, so wear comes in strokes instead of dots.
        self.run = self.noise(self.p, 1 / 11, 1, .4)
        # Handling: broad patches where gloves and slings polish a surface.
        self.rub = self.step(self.big * .6 + self.mid * .4, .47, .64)

    def spot(self, at, radius, strength, soft):
        """How close a point is to a centre, with a ragged border."""
        away = self.vector('DISTANCE', self.at, tuple(at), out='Value')
        return self.step(away + (self.mid - .5) * radius * .9, radius, radius * soft) * strength

    def near(self, spots):
        """How close a point is to any of (centre, radius, strength)."""
        mask = 0
        for spot in spots:
            mask = self.spot(*spot, .4) + mask
        return mask.sat() if spots else 0

    def soot(self, spots, color, rough):
        """Carbon thrown from ports and muzzles: (centre, radius, strength)."""
        for spot in spots:
            mask = self.spot(*spot, .15)
            color, rough = self.mix(color, CARBON, mask), self.lerp(rough, .78, mask)
        return color, rough


def coated(color, rough=.46, under=ALUMINUM, wear=.2, scuff=.3, grain=.35, polish=.12, bare=.34, thin=1.45,
           dust=.2, soot=(), knocks=(), inks=(), edge=.85):
    """Anodizing, cerakote or phosphate over metal: softly thinned along the edges and polished where
    it is handled. It breaks through to metal only in `knocks`, the (centre, radius, strength) spots
    that slings, magazines and doorways reach. Keep `edge` under a thin wall's thickness."""
    s = GunFinish('coated', edge)
    body = s.mix(times(color, .90), times(color, 1.12), s.step(s.big, .32, .68))
    body = s.mix(body, times(color, 1.10), s.step(s.fine, .5, .72) * .5)
    hit = s.near(knocks)
    scratch = s.scratches(scuff)
    level = s.edge * .62 + s.run * .50 + s.mid * .14 + s.fine * .06 + hit * .20
    start = 1.20 - wear * .20
    halo = s.step(level, start - .34, start + .04)
    chip = s.step(level, start, start + .06)
    ding = s.step(s.noise(s.vector('ADD', s.p, (53., 17., 5.)), 1 / 2.1, 4, .66), .775, .79)
    chip = chip.max(ding * hit).max(scratch * hit * .5)
    body = s.mix(body, times(color, thin), (halo * .7 + scratch * .32 * scuff).sat())
    r = rough + (s.mid - .5) * .16 + (s.fine - .5) * .08 - s.rub * polish - halo * .06 + scratch * .08
    height = (s.fine - .5) * grain
    body, r, metal, height = s.print(inks, body, r, 0., height, chip)
    body = s.mix(body, times(color, .45), s.cavity * .5)
    shine = s.tint(under, .36 + s.fine * .34)    # handled metal is dull, not polished
    body = s.mix(body, shine, chip)
    r = s.lerp(r, bare + s.fine * .16, chip)
    body, r = s.soot(soot, body, r)
    return s.finish(body, r, chip.max(metal) if inks else chip, height - chip * .22 - scratch * .1, dust, .09)


def phosphate(rough, grain, soot, inks):
    """Parkerized barrels and small steel."""
    return coated(PHOSPHATE, rough, STEEL, grain=grain, bare=.28, thin=1.6, dust=.14, inks=inks, soot=soot)


def sight(wear=.05, inks=()):
    """Matte steel round an aperture, close to the eye."""
    return coated(PHOSPHATE, .62, STEEL, wear=wear, scuff=.1, grain=.5, polish=.04, dust=.1, inks=inks)


def bright(f0=STEEL, rough=.3, dust=.12, soot=(), inks=()):
    """Bare working steel: machining lines, wiped oil film and carbon in the corners."""
    s = GunFinish('bright', .5, 1.2)
    lines = s.noise(s.vector('MULTIPLY', s.local, (.04, 2.1, 2.1)), 1, 3, .6)
    dull = (s.cavity * .8 + s.step(s.mid * .6 + s.big * .4, .46, .66) * .5).sat() * .35
    scratch = s.scratches(.8)
    color = s.tint(f0, .74 + s.mid * .2 + (lines - .5) * .28)
    color = s.mix(s.mix(color, times(f0, .3), dull), times(f0, 1.05), s.edge * .5)
    r = rough + (s.mid - .5) * .18 + (lines - .5) * .26 + dull * .3 - s.edge * .08 + scratch * .1
    height = (lines - .5) * .4 - scratch * .14
    color, r, metal, height = s.print(inks, color, r, 1 - dull * .35, height)
    color, r = s.soot(soot, color, r)
    return s.finish(color, r, metal, height, dust, .06)


def cartridge(f0=BRASS, rough=.26):
    """Drawn case metal: bright, lightly fingerprinted, annealed blush in patches."""
    s = GunFinish('cartridge', .4, 1.)
    f0 = tuple(c * c for c in f0)    # drawing marks and handling bounce the light twice
    print_ = s.step(s.mid * .5 + s.fine * .5, .5, .68)
    color = s.mix(s.tint(f0, .82 + s.fine * .22), times(f0, .5), print_ * .4)
    color = s.mix(color, times(f0, .25), s.cavity * .6)
    return s.finish(color, rough + print_ * .2 + s.scratches(.6) * .12, 1., s.fine * .05, .08, .04)


def copper():
    """Projectile jackets."""
    return cartridge(COPPER, .3)


def moulded(color, rough=.62, grain=.6, wear=.3, scuff=.3, dust=.24, inks=(), soot=(), panels=()):
    """Glass-filled nylon: moulded grain, rubbed glossy where hands and slings run. `panels` are masks of
    a coarse, wormy texture etched for grip; their half-strength borders stay smooth grooves."""
    s = GunFinish('moulded', .9, 1.8)
    spark = s.noise(s.p, 1 / .95, 3, .7)
    cell = s.cells(s.p, 1 / (.95 * .9), 'SMOOTH_F1')
    body = s.mix(times(color, .84), times(color, 1.16), s.big)
    rub = (s.edge * s.step(s.run, .35, .6) * .9 + s.rub * .4).sat() * wear
    scratch = s.scratches(scuff)
    body = s.mix(body, times(color, 1.8), (rub * .5 + scratch * .4 * scuff).sat())
    r = rough + (s.mid - .5) * .12 + (spark - .5) * .1 - rub * .2 + scratch * .1
    height = (cell * .5 + spark * .6) * grain * (1 - rub * .75) - scratch * .2
    if panels:
        drawn = 0
        for ink in panels:
            drawn = ink.mask(s).max(drawn)
        rim, panel = s.step(drawn, .15, .35), s.step(drawn, .65, .85)
        # Level lines of a noise field wander like the worms etched into a real mould.
        level = lambda seed, size: (s.noise(s.vector('ADD', s.p, (seed, seed * .3, seed * .7)), 1 / size, 1.5, .5) - .5).abs()
        worm = s.step(level(0, 1.5), .10, .025).max(s.step(level(71, 1.9), .07, .02))
        etched = s.mix(s.mix(times(color, .55), times(color, 1.3), worm), times(color, 2.0), worm * s.rub * .5)
        body = s.mix(body, etched, panel)
        r = s.lerp(r, .80 - worm * (.14 + s.rub * .16), panel)
        height = s.lerp(s.lerp(height, -2.2, rim), worm * 2.3 + spark * .5 - .6, panel)
    body, r, metal, height = s.print(inks, body, r, 0., height)
    body = s.mix(body, times(color, .5), s.cavity * .5)
    body, r = s.soot(soot, body, r)
    return s.finish(body, r, metal, height, dust, .11)


def smoked(color, rough=.26, inks=()):
    """Translucent magazine polymer: glossy, lighter where the wall is thin and lit through its edges.
    Inks without depth draw what shows inside."""
    s = GunFinish('smoked', 1.6, 1.2)
    body = s.mix(times(color, .85), times(color, 1.2), s.big)
    body = s.mix(body, times(color, 1.9), s.edge * .8)
    body, r, metal, height = s.print(inks, body, rough + (s.mid - .5) * .1 + s.rub * .1 + s.scratches(.4) * .16, 0., s.fine * .05)
    return s.finish(s.mix(body, times(color, .4), s.cavity * .5), r, metal, height, .1, .06)


def stippled(color, pitch=1.3, rough=.74, depth=.9, dust=.45):
    """Grip panels: raised pips, flattened and shiny on their tops."""
    s = GunFinish('stippled', .7, 1.4)
    pip = 1 - s.step(s.cells(s.p, 1 / pitch), .30, .55)
    body = s.mix(times(color, .55), times(color, 1.2), pip)
    body = s.mix(body, times(color, 1.6), pip * s.rub * .5)
    return s.finish(body, rough - pip * (.1 + s.rub * .14), 0., pip * depth, dust, .22)


def checkered(color, axes, pitch=1.6, rough=.66, dust=.45):
    """Checkered side panels; `axes` are the two groove normals in asset space, whose cross
    product is the way the panels face."""
    s = GunFinish('checkered', .7, 1.4)
    out = tuple(np.cross(*axes) / np.linalg.norm(np.cross(*axes)))
    panel = s.step(s.vector('DOT_PRODUCT', s.n, out, out='Value').abs(), .66, .8)
    ridge = 1
    for axis in axes:
        run = s.vector('DOT_PRODUCT', s.at, tuple(axis), out='Value') * (1 / pitch)
        ridge = s.math('MINIMUM', ridge, s.math('PINGPONG', run, .5) * 2)
    ridge = s.lerp(.55 + (s.fine - .5) * .3, ridge, panel)
    top = s.step(ridge, .3, .8)
    body = s.mix(times(color, .6), times(color, 1.35), top)
    return s.finish(body, rough - top * .12 - s.rub * top * .12, 0., ridge * 1.3, dust, .3)


def rubber(color=(.0120, .0123, .0127), rough=.84, dust=.35):
    s = GunFinish('rubber', .9, 1.8)
    spark = s.noise(s.p, 1 / .8, 4, .65)
    chalk = s.step(s.mid * .5 + s.big * .5, .5, .66) * .4 + s.edge * .4
    body = s.mix(s.mix(times(color, .8), times(color, 1.3), s.mid), times(color, 2.4), chalk * .4)
    return s.finish(body, rough + (spark - .5) * .12, 0., spark * .5, dust, .12)


def painted(color, rough=.7):
    """Flat sight paint, never worn enough to lose the aiming mark."""
    s = GunFinish('painted')
    return s.finish(s.tint(color, .9 + s.fine * .2), rough, 0., None, 0.)


def lens(tint):
    """The outer element of a magnified optic, seen from outside: black depth under a coating's faint `tint`."""
    s = GunFinish('lens')
    return s.finish(s.tint(tint, .9 + s.big * .2), .06, 1., None, 0.)
