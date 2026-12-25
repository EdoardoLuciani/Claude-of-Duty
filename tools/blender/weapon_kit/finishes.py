"""Gun finishes in millimetres on the prop kit's shader graph. The twins keep hard edges: each
part's own `round` radius is broken in the shader, so flats stay flat right up to the edge."""
import numpy as np

from prop_kit.finishes import Finish, times
from reflectance import ALUMINUM, BRASS, COPPER, STEEL

CARBON = (.012, .011, .010)
# Palette the guns share, linear.
BLACK, PHOSPHATE, NYLON = (.0175, .0185, .0200), (.0260, .0272, .0285), (.0165, .0170, .0178)


class GunFinish(Finish):
    def __init__(self, name, edge=.85, cavity=1.6):
        super().__init__(name, 0, edge, cavity)
        self.round = self.node('ShaderNodeBevel', {'Radius': self.attribute('round', 'Fac')}, samples=6)
        # Smooth noise along edges, so wear comes in strokes instead of dots.
        self.run = self.noise(self.p, 1 / 11, 1, .4)
        # Handling: broad patches where gloves and slings polish a surface.
        self.rub = self.step(self.big * .6 + self.mid * .4, .47, .64)

    def soot(self, spots, color, rough):
        """Carbon thrown from ports and muzzles: (centre, radius, strength)."""
        for at, radius, strength in spots:
            away = self.vector('DISTANCE', self.at, tuple(at), out='Value')
            mask = self.step(away + (self.mid - .5) * radius * .9, radius, radius * .15) * strength
            color, rough = self.mix(color, CARBON, mask), self.lerp(rough, .78, mask)
        return color, rough


def coated(color, rough=.46, under=ALUMINUM, wear=.5, scuff=.5, grain=.35, polish=.12, bare=.34, thin=1.7,
           dust=.3, soot=(), inks=(), edge=.85, name='coated'):
    """Anodizing, cerakote or phosphate over metal: thinned then broken on the edges, polished
    where it is handled, with sparse fine scratches. Keep `edge` under a thin wall's thickness."""
    s = GunFinish(name, edge)
    body = s.mix(times(color, .86), times(color, 1.16), s.step(s.big, .32, .68))
    body = s.mix(body, times(color, 1.14), s.step(s.fine, .5, .72) * .5)
    scratch = s.scratches(scuff)
    level = s.edge * .60 + s.run * .62 + s.mid * .10 + s.fine * .05
    start = 1.12 - wear * .30
    halo = s.step(level, start - .20, start + .02)
    chip = s.step(level, start + .02, start + .10)
    ding = s.step(s.noise(s.vector('ADD', s.p, (53., 17., 5.)), 1 / 2.1, 4, .66), .775 - wear * .05, .79 - wear * .05)
    chip = chip.max(ding * min(1, wear * 1.4)).max(scratch * s.step(level, start - .3, start - .15) * .55)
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


def bright(f0=STEEL, rough=.3, along=1., tarnish=.35, dust=.12, soot=(), inks=(), name='bright'):
    """Bare working steel: machining lines, wiped oil film and carbon in the corners."""
    s = GunFinish(name, .5, 1.2)
    lines = s.noise(s.vector('MULTIPLY', s.local, (.04, 2.1, 2.1)), 1, 3, .6)
    dull = (s.cavity * .8 + s.step(s.mid * .6 + s.big * .4, .46, .66) * .5).sat() * tarnish
    scratch = s.scratches(.8)
    color = s.tint(f0, .74 + s.mid * .2 + (lines - .5) * .28 * along)
    color = s.mix(s.mix(color, times(f0, .3), dull), times(f0, 1.05), s.edge * .5)
    r = rough + (s.mid - .5) * .18 + (lines - .5) * .26 * along + dull * .3 - s.edge * .08 + scratch * .1
    height = (lines - .5) * .4 * along - scratch * .14
    color, r, metal, height = s.print(inks, color, r, 1 - dull * .35, height)
    color, r = s.soot(soot, color, r)
    return s.finish(color, r, metal, height, dust, .06)


def cartridge(f0=BRASS, rough=.26, name='brass'):
    """Drawn case metal: bright, lightly fingerprinted, annealed blush in patches."""
    s = GunFinish(name, .4, 1.)
    f0 = tuple(c * c for c in f0)    # drawing marks and handling bounce the light twice
    print_ = s.step(s.mid * .5 + s.fine * .5, .5, .68)
    color = s.mix(s.tint(f0, .82 + s.fine * .22), times(f0, .5), print_ * .4)
    color = s.mix(color, times(f0, .25), s.cavity * .6)
    return s.finish(color, rough + print_ * .2 + s.scratches(.6) * .12, 1., s.fine * .05, .08, .04)


def moulded(color, rough=.62, grain=.6, pore=.95, wear=.45, scuff=.5, dust=.32, inks=(), soot=(), name='moulded'):
    """Glass-filled nylon: moulded grain, rubbed glossy where hands and slings run."""
    s = GunFinish(name, .9, 1.8)
    spark = s.noise(s.p, 1 / pore, 3, .7)
    cell = s.cells(s.p, 1 / (pore * .9), 'SMOOTH_F1')
    body = s.mix(times(color, .84), times(color, 1.16), s.big)
    rub = (s.edge * s.step(s.run, .35, .6) * .9 + s.rub * .4).sat() * wear
    scratch = s.scratches(scuff)
    body = s.mix(body, s.mix(times(color, 1.9), (.12, .12, .12), .2), (rub * .5 + scratch * .4 * scuff).sat())
    r = rough + (s.mid - .5) * .12 + (spark - .5) * .1 - rub * .2 + scratch * .1
    height = (cell * .5 + spark * .6) * grain * (1 - rub * .75) - scratch * .2
    body, r, metal, height = s.print(inks, body, r, 0., height)
    body = s.mix(body, times(color, .5), s.cavity * .5)
    body, r = s.soot(soot, body, r)
    return s.finish(body, r, metal, height, dust, .11)


def stippled(color, pitch=1.5, rough=.74, depth=.9, dust=.45, inks=(), name='stippled'):
    """Grip panels: raised pips, flattened and shiny on their tops."""
    s = GunFinish(name, .7, 1.4)
    pip = s.step(s.cells(s.p, 1 / pitch), .52, .16)
    body = s.mix(times(color, .62), times(color, 1.4), pip)
    body = s.mix(body, times(color, 2.1), pip * s.rub * .5)
    body, r, metal, height = s.print(inks, body, rough - pip * (.1 + s.rub * .14), 0., pip * depth)
    return s.finish(body, r, metal, height, dust, .22)


def checkered(color, axes, pitch=1.6, rough=.66, name='checkered', dust=.45):
    """Checkered side panels; `axes` are the two groove normals in asset space, whose cross
    product is the way the panels face."""
    s = GunFinish(name, .7, 1.4)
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


def rubber(color=(.017, .0175, .018), rough=.84, dust=.5, inks=(), name='rubber'):
    s = GunFinish(name, .9, 1.8)
    spark = s.noise(s.p, 1 / .8, 4, .65)
    chalk = s.step(s.mid * .5 + s.big * .5, .5, .66) * .4 + s.edge * .4
    body = s.mix(s.mix(times(color, .8), times(color, 1.3), s.mid), times(color, 2.4), chalk * .4)
    body, r, metal, height = s.print(inks, body, rough + (spark - .5) * .12, 0., spark * .5)
    return s.finish(body, r, metal, height, dust, .12)


def painted(color, rough=.7, name='painted'):
    """Flat sight paint, never worn enough to lose the aiming mark."""
    s = GunFinish(name)
    return s.finish(s.tint(color, .9 + s.fine * .2), rough, 0., None, 0.)
