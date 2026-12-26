"""P320 finishes, and everything about its surfaces that exists only in the bake."""
import numpy as np

from prop_kit.finishes import Canvas, Ink
from prop_kit.shapes import circle, inset, rect
from weapon_kit.finishes import CUT, NYLON, STEEL, bright, cartridge, coated, copper, moulded, painted, phosphate, sight
from weapon_kit.shapes import eased

from .geometry import magazine_axis

TRITIUM = (.16, 1, .11)
NITRON = (.0175, .0179, .0188)
NITRIDE = (.0125, .0128, .0136)
BLUED = (.0135, .0142, .0155)
PORT, MUZZLE = (6, 50, 44), (0, 150, 37)    # soot sources in asset millimetres
# Holsters rub the muzzle corners; hands and racking polish the rear of the slide.
HOLSTER = [((s * 12.5, 146, z), 9, .75) for s in (-1, 1) for z in (30, 45)] + [((s * 12.5, -34, 44), 9, .5) for s in (-1, 1)]

TEXELS = {'SIGLITE': 4, 'Rear sight': 3, 'Front sight': 3, 'Slide |': 1.35, 'Rear striker': 1.9, 'Chassis | rear': 1.8,
          'Chassis |': .5, 'Extractor': 1.6, 'Barrel | hood': 1.5, 'Barrel | crown': 1.6, 'Barrel | chamber': .7,
          'Barrel | external': .5, 'Takedown': 1.4, 'Ambidextrous': 1.6, 'Magazine release': 1.6, 'Trigger': 1.2,
          'Guide rod': 1.6, 'Identification': 1.5, 'Frame |': 1.1, 'Magazine | stamped': .75, 'Magazine | follower': .6,
          'Magazine | visible': .8}


def finishes(panels):
    """Bake graphs by name; `panels` mark the etched grip texture."""
    return {
        'nitron': lambda inks: coated(NITRON, .38, STEEL, wear=.34, scuff=.35, grain=.26, bare=.3, thin=1.55, dust=.06,
                                      inks=inks, soot=[(PORT, 13, .4), (MUZZLE, 11, .5)], knocks=HOLSTER, edge=.6),
        'polymer': lambda inks: moulded(NYLON, .56, wear=.36, dust=.22, inks=inks, panels=panels),
        'control': lambda inks: phosphate(.40, .3, [], inks),
        'sight': lambda inks: sight(.12, inks),
        'barrel': lambda inks: coated(NITRIDE, .38, STEEL, wear=.2, scuff=.55, grain=.12, bare=.22, thin=1.9, dust=.05,
                                      inks=inks, soot=[(MUZZLE, 9, .75)], knocks=[((4, 48, 48), 9, .8)]),
        'steel': lambda inks: bright((.24, .237, .23), .42, inks=inks, soot=[(PORT, 20, .3)]),
        'plate': lambda inks: bright((.27, .267, .26), .46, dust=.2, inks=inks),
        'magazine': lambda inks: coated(BLUED, .30, STEEL, wear=.55, scuff=.8, grain=.12, bare=.24, thin=1.9, dust=.1, inks=inks,
                                        knocks=[((s * 9, y, z), 13, .8) for s in (-1, 1) for y, z in ((0, 6), (-30, -60))]),
        'follower': lambda inks: moulded((.055, .046, .030), .5, inks=inks),
        'brass': lambda inks: cartridge(),
        'copper': lambda inks: copper(),
        'white': lambda inks: painted((.62, .63, .58), .5),
        'tritium': lambda inks: painted((.20, .42, .18), .22),
    }


def logo(canvas, x, y, cap):
    """The maker's stepped wordmark: SIG, then SAUER hung half a step lower."""
    canvas.text('SIG', x, y, cap, 'oblique', 'LEFT', 1.02)
    canvas.text('SAUER', x + cap * 1.72, y - cap * .42, cap, 'oblique', 'LEFT', 1.0)


# Side grip panel in (forward, up) millimetres, read off the left profile photograph.
PANEL = [(5.6, -20.5), (-6, -19.6), (-20.5, -16.6), (-24.8, -17.6), (-27.2, -24), (-34, -48), (-39.3, -68.4), (-36.6, -71.6),
         (-14.5, -73.6), (-10.6, -76), (-2.6, -76.6), (-1.0, -72), (1.6, -54), (5.4, -34)]
MIDDLE = np.array((-17, -47.))
WORDMARK = (-8.6, .7, 3.5)          # start, height and capitals around LETTERED
LETTERED = np.array((-12.4, -28.6))


def bordered(canvas, outline):
    """Fill a counter-clockwise outline, every corner of which sees the middle, with a half-strength border."""
    middle = tuple(np.mean(outline, 0))
    for ring, value in ((inset(outline, -.55), .5), (outline, 1.)):
        canvas.triangles([(middle, a, b) for a, b in zip(ring, ring[1:] + ring[:1])], value)


def grip_panels():
    """Masks of the two side panels, the front strap and the backstrap."""
    out = []
    for side in (-1, 1):    # +1 is the shooter's left
        canvas, letters = Canvas(54, 68, 16), Canvas(54, 68, 16)
        bordered(canvas, [(-side * (y - MIDDLE[0]), z - MIDDLE[1]) for y, z in eased(PANEL, 3, True)[::-side]])
        # The raised letters stand smooth in the texture.
        shift = LETTERED - MIDDLE
        logo(letters, WORDMARK[0] - side * shift[0], WORDMARK[1] + shift[1], WORDMARK[2])
        canvas.pixels *= 1 - letters.pixels
        out.append(Ink(canvas, (-side * 15, *MIDDLE), (0, -side, 0), (0, 0, 1), reach=12))
    for out_y, low, high, half in ((1, -77, -32, 7.4), (-1, -74.5, -18, 7.0)):
        canvas = Canvas(half * 2 + 3, high - low + 3, 16)
        bordered(canvas, rect(half * 2, high - low, 3, 4))
        out.append(Ink(canvas, (0, 0 if out_y > 0 else -42, (low + high) / 2), (-out_y, 0, 0), (0, 0, 1), reach=26))
    return out


def detail(d):
    """Lettering, pins, seams and recesses. `d` counts sides from the shooter's left (+1)."""
    slide, frame = 'Slide | chamfered Nitron shell', 'Frame | continuous Full-Size polymer shell'
    hood, body = 'Barrel | hood', 'Magazine | stamped body'

    # Slide: rolled wordmark, dovetails, breech face and the striker plate's screwed corner.
    canvas = Canvas(46, 9, 24)
    logo(canvas, -20.5, .9, 3.3)
    canvas.text('P320', 3.2, .3, 3.5, 'stamp', 'LEFT', 1.3)
    d.print(slide, canvas, 1, .0122, (.1060, .0430), CUT, depth=-1.7, worn=.1, reach=5)
    d.stamp(slide, (0, .03345, .0370), (0, 1, 0), (0, 0, 1), circle(5.0, 32), .9, round=.12)
    d.stamp(slide, (0, .0326, .0370), (0, 1, 0), (0, 0, 1), circle(.9, 16), 1.0, round=.1)
    d.screw(slide, (.0098, -.0349, .0392), (0, -1, .22), 1.9, 'pin', finish='control', sunk=.05)
    for y in (-.0275, -.0185, .1340, .1465):    # sight dovetails
        d.rows(slide, (0, y, .0496), (0, 0, 1), (0, 1, 0), 1, 0, (24, .35), .45, round=.08)

    # Striker plate, chassis tongue and pins on the rear face.
    d.stamp('Rear striker cover', (0, -.0354, .0384), (0, -1, .22), (0, .22, 1), rect(8.7, 11.2, 1.0, 4), .45, round=.15)
    d.stamp('Chassis | rear tongue', (0, -.0424, .0218), (0, -1, .9), (0, .9, 1), rect(6.6, 7.4, .9, 4), .22, round=.12)

    # Barrel hood lettering, on the port side.
    for label, z in (('SIG', .0428), ('9MM PARA', .0398)):
        d.text(hood, label, -1, .0099, (.0628, z), .0019, 'stamp', 'RIGHT', color=CUT, depth=-1.5)

    # Controls: fine horizontal ribs on every pad a thumb pushes.
    for i in range(5):
        z = .0191 + i * .00125
        d.slot('Takedown lever | paddle', 1, .0165, (.0378, z), (.0450, z + .0009), .00062, .42, round=.1)
    for side in (-1, 1):
        pad = 'Ambidextrous slide catch' + ('' if side < 0 else '.001')
        for z in (.0191, .0207, .0223):
            d.slot(pad, side, .0156, (-.0098, z), (.0006, z), .0007, .42, round=.1)
    # The magazine release leans forward with the grip.
    d.rows('Magazine release | checkered face', (-.0131, .0098, -.0162), (-1, .42, 0), (0, .12, 1), 9, 1.0, (.46, 11), .34, round=.08)
    d.rows('Magazine release | reverse face', (.0122, .0098, -.0162), (1, .42, 0), (0, 0, 1), 1, 0, (.4, 5.5), .35, round=.06)
    d.pin('Takedown | reverse pin', -1, .0139, (.0555, .0172), 1.1, 'pin', sunk=.05)

    # Frame: moulded lettering, gates, the seam, and grooves across the guard.
    for side in (-1, 1):
        canvas = Canvas(24, 8, 24)
        logo(canvas, *WORDMARK)
        d.print(frame, canvas, side, .0155, tuple(LETTERED / 1000), None, depth=3.0, worn=0, reach=7)
        # Recess under the slide catch, where the lever's foot shows.
        d.slot(frame, side, .01285, (-.0116, .0158), (.0022, .0158), .0016, .7, round=.25)
    d.text(frame, 'EXETER, NH', -1, .01215, (.0206, .0187), .0021, 'stamp', depth=2.2)
    d.text(frame, 'FULL  MEDIUM', -1, .0129, (.1010, .0208), .0020, 'stamp', depth=2.0)
    for i, y in enumerate((.0692, .0691, .0686, .0682, .0682, .0682, .0683, .0684)):    # the guard's front is curved
        d.rows(frame, (0, y, -.0194 + i * .00235), (0, 1, 0), (0, 0, 1), 1, 0, (13.5, 1.05), .75, round=.3)
    d.rows(frame, (0, .0580, -.0208), (0, 0, -1), (0, 1, 0), 1, 0, (.28, 20), .18, round=.08)
    d.rows(frame, (0, .1060, .0020), (0, 0, -1), (0, 1, 0), 1, 0, (.28, 74), .15, round=.08)
    d.text('Identification plate', '58C017320', -1, .0125, (.0033, .0187), .0025, 'stamp', color=(.03, .03, .032), depth=-1.6)

    # Magazine: pressed flutes, the maker's marks and numbered witness holes down the spine.
    for side in (-1, 1):
        for shift in (-.0068, .0050):
            a, b = -.0735, .0010
            d.slot(body, side, .0094, (magazine_axis(a) + shift, a), (magazine_axis(b) + shift, b), .0036, .55, round=.5)
        d.text(body, 'SIG SAUER' if side > 0 else '9 mm PARA', side, .0094, (magazine_axis(-.012) + .0130, -.0125), .0019, 'stamp', color=CUT, depth=-1.0)
    canvas = Canvas(14, 66, 18)
    for i, n in enumerate(range(17, 3, -2)):
        side = 1 if i % 2 else -1
        canvas.disc(2.4 * side, 28 - i * 8, 1.25)
        canvas.text(str(n), -2.2 * side, 28 - i * 8, 1.7, 'stamp')
    d.shop.ink(d.parts[body], Ink(canvas, (0, magazine_axis(-.040) * 1000 - 15, -40), (1, 0, 0), (0, .276, .961), CUT, .7, -1.8, .1, reach=5))
    foot = 'Magazine | flush polymer floorplate'
    d.screw(foot, (0, -.0195, -.0846), (0, 0, -1), 2.0, 'pin', sunk=.35)
    canvas = Canvas(20, 5, 24)
    canvas.text('SIG SAUER', 0, 0, 2.7, 'oblique')
    d.shop.ink(d.parts[foot], Ink(canvas, (0, -33.0, -84.6), (-1, 0, 0), (0, 1, 0), None, .6, 2.2, 0, reach=3))

    # Sights: the vial maker's tiny print.
    for side in (-1, 1):
        d.text('Rear sight | square notch', 'MH3', side, .0070, (-.0205, .0530), .0011, 'sans', color=(.075, .075, .072), depth=-.3, worn=0)
        d.text('Front sight | blade', 'MH3  AN', side, .0018, (.1425, .0524), .0010, 'sans', color=(.075, .075, .072), depth=-.3, worn=0)
