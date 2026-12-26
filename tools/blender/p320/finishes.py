"""P320 finishes, and everything about its surfaces that exists only in the bake."""
import numpy as np
from mathutils import Vector

from prop_kit.finishes import Canvas, Ink, times
from prop_kit.shapes import circle
from texture_maps import finish_image
from weapon_kit.finishes import CUT, NYLON, STEEL, GunFinish, bright, cartridge, coated, copper, moulded, painted, phosphate, sight
from weapon_kit.shapes import eased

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
        'polymer': lambda inks: textured(inks, panels),
        'control': lambda inks: phosphate(.40, .3, [], inks),
        'sight': lambda inks: sight(.12) if not inks else coated(NITRON, .60, STEEL, wear=.12, scuff=.1, grain=.4, dust=.1, inks=inks),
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


def textured(inks, panels):
    """Glass-filled nylon with a coarse, wormy texture etched into the grip panels."""
    s = GunFinish('frame', .9, 1.8)
    spark = s.noise(s.p, 1 / .8, 3, .7)
    body = s.mix(times(NYLON, .84), times(NYLON, 1.16), s.big)
    rub = (s.edge * s.step(s.run, .35, .6) * .9 + s.rub * .45).sat() * .36
    scratch = s.scratches(.35)
    body = s.mix(body, times(NYLON, 1.9), (rub * .5 + scratch * .16).sat())
    rough = .56 + (s.mid - .5) * .12 + (spark - .5) * .1 - rub * .24 + scratch * .1
    height = spark * .75 * (1 - rub * .7) - scratch * .2
    # Panels are drawn at full strength inside a half-strength border, which stays a smooth groove.
    drawn = 0
    for ink in panels:
        drawn = ink.mask(s).max(drawn)
    rim, panel = s.step(drawn, .15, .35), s.step(drawn, .65, .85)
    # Level lines of a noise field wander like the worms etched into the real mould.
    level = lambda seed, size: (s.noise(s.vector('ADD', s.p, (seed, seed * .3, seed * .7)), 1 / size, 1.5, .5) - .5).abs()
    worm = s.step(level(0, 1.5), .10, .025).max(s.step(level(71, 1.9), .07, .02))
    skin = s.mix(times(NYLON, .55), times(NYLON, 1.3), worm)
    body = s.mix(body, s.mix(skin, times(NYLON, 2.0), worm * s.rub * .5), panel)
    rough = s.lerp(rough, .80 - worm * (.14 + s.rub * .16), panel)
    height = s.lerp(s.lerp(height, -2.2, rim), worm * 2.3 + spark * .5 - .6, panel)
    body, rough, metal, height = s.print(inks, body, rough, 0., height)
    body = s.mix(body, times(NYLON, .5), s.cavity * .5)
    return s.finish(body, rough, metal, height, .22, .12)


def logo(canvas, x, y, cap, grow=0.):
    """The maker's stepped wordmark: SIG, then SAUER hung half a step lower."""
    canvas.text('SIG', x, y, cap, 'oblique', 'LEFT', 1.02)
    canvas.text('SAUER', x + cap * 1.72, y - cap * .42, cap, 'oblique', 'LEFT', 1.0)


# Side grip panel in (forward, up) millimetres, read off the left profile photograph.
PANEL = [(5.6, -20.5), (-6, -19.6), (-20.5, -16.6), (-24.8, -17.6), (-27.2, -24), (-34, -48), (-39.3, -68.4), (-36.6, -71.6),
         (-14.5, -73.6), (-10.6, -76), (-2.6, -76.6), (-1.0, -72), (1.6, -54), (5.4, -34)]
MIDDLE = np.array((-17, -47.))
WORDMARK = (-8.6, .7, 3.5)          # start, height and capitals around (-12.4, -28.6)


def bordered(canvas, points, border=.55):
    """Fill a clockwise outline every corner of which sees the middle, with a half-strength border."""
    points = np.array(points)
    if np.sum(points[:, 0] * np.roll(points[:, 1], -1) - points[:, 1] * np.roll(points[:, 0], -1)) > 0:
        points = points[::-1]
    run = np.roll(points, -1, 0) - np.roll(points, 1, 0)
    out = np.stack([-run[:, 1], run[:, 0]], 1) / np.linalg.norm(run, axis=1)[:, None]
    middle = points.mean(0)
    for ring, value in ((points + out * border, .5), (points, 1.)):
        canvas.triangles([(middle, a, b) for a, b in zip(ring, np.roll(ring, -1, 0))], value)


def grip_panels():
    """Masks of the two side panels, the front strap and the backstrap."""
    out = []
    for side in (-1, 1):    # +1 is the shooter's left
        canvas, letters = Canvas(54, 68, 16), Canvas(54, 68, 16)
        bordered(canvas, [(-side * (y - MIDDLE[0]), z - MIDDLE[1]) for y, z in eased(PANEL, 3, True)])
        # The raised letters stand smooth in the texture.
        logo(letters, WORDMARK[0] - side * (-12.4 - MIDDLE[0]), WORDMARK[1] - 28.6 - MIDDLE[1], WORDMARK[2])
        canvas.pixels *= 1 - letters.pixels
        out.append(Ink(canvas, (-side * 15, *MIDDLE), (0, -side, 0), (0, 0, 1), reach=12))
    for out_y, low, high, half in ((1, -77, -32, 7.4), (-1, -74.5, -18, 7.0)):
        canvas = Canvas(half * 2 + 3, high - low + 3, 16)
        bordered(canvas, rounded(-half, half, (low - high) / 2, (high - low) / 2, 3))
        out.append(Ink(canvas, (0, 0 if out_y > 0 else -42, (low + high) / 2), (-out_y, 0, 0), (0, 0, 1), reach=26))
    return out


def detail(d):
    """Lettering, pins, seams and recesses. `d` counts sides from the shooter's left (+1)."""
    slide, frame = 'Slide | chamfered Nitron shell', 'Frame | continuous Full-Size polymer shell'
    hood, body = 'Barrel | hood', 'Magazine | stamped body'
    xyz = lambda v: Vector(v)

    # Slide: rolled wordmark, dovetails, breech face and the striker plate's screwed corner.
    canvas = Canvas(46, 9, 24)
    logo(canvas, -20.5, .9, 3.3)
    canvas.text('P320', 3.2, .3, 3.5, 'stamp', 'LEFT', 1.3)
    d.print(slide, canvas, 1, .0122, (.1060, .0430), CUT, depth=-1.7, worn=.1, reach=5)
    d.shop.stamp(d.parts[slide], xyz((0, .03345, .0370)), (0, 1, 0), (0, 0, 1), circle(5.0, 32), .9, round=.12)
    d.shop.stamp(d.parts[slide], xyz((0, .0326, .0370)), (0, 1, 0), (0, 0, 1), circle(.9, 16), 1.0, round=.1)
    d.shop.fastener(d.parts[slide], xyz((.0098, -.0349, .0392)), (0, -1, .22), 1.9, 'pin', 'control', sunk=.05)
    for y0, y1, z in ((-.0275, -.0185, .0497), (.1340, .1465, .0497)):    # sight dovetails
        for y in (y0, y1):
            d.rows(slide, (0, y, z - .0001), (0, 0, 1), (0, 1, 0), 1, 0, (24, .35), .45, round=.08)

    # Striker plate, chassis tongue and pins on the rear face.
    d.shop.stamp(d.parts['Rear striker cover'], xyz((0, -.0360, .0384)), (0, -1, .22), (0, .22, 1), panel_outline(8.7, 11.2, 1.0), .45, round=.15)
    d.shop.stamp(d.parts['Chassis | rear tongue'], xyz((0, -.0424, .0218)), (0, -1, .9), (0, .9, 1), panel_outline(6.6, 7.4, .9), .22, round=.12)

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
        d.print(frame, canvas, side, .0155, (-.0124, -.0286), None, depth=3.0, worn=0, reach=7)
        # Recess under the slide catch, where the lever's foot shows.
        d.slot(frame, side, .01285, (-.0116, .0158), (.0022, .0158), .0016, .7, round=.25)
    d.text(frame, 'EXETER, NH', -1, .01215, (.0206, .0187), .0021, 'stamp', depth=2.2)
    d.text(frame, 'FULL  MEDIUM', -1, .0129, (.1010, .0208), .0020, 'stamp', depth=2.0)
    d.rows(frame, (0, .0697, -.0112), (0, 1, 0), (0, 0, 1), 8, 2.35, (13.5, 1.05), .75, step=(0, 0, 1), round=.3)
    d.rows(frame, (0, .0600, -.0330), (0, 0, -1), (0, 1, 0), 1, 0, (.28, 24), .18, round=.08)
    d.rows(frame, (0, .1060, .0020), (0, 0, -1), (0, 1, 0), 1, 0, (.28, 74), .15, round=.08)
    d.text('Identification plate', '58C017320', -1, .0125, (.0033, .0187), .0025, 'stamp', color=(.03, .03, .032), depth=-1.6)

    # Magazine: pressed flutes, the maker's marks and numbered witness holes down the spine.
    for side in (-1, 1):
        for shift in (-.0068, .0050):
            a, b = (-.0735, .0010)
            d.slot(body, side, .0094, (axis(a) + shift, a), (axis(b) + shift, b), .0036, .55, round=.5)
        d.text(body, 'SIG SAUER' if side > 0 else '9 mm PARA', side, .0094, (axis(-.012) + .0130, -.0125), .0019, 'stamp', color=CUT, depth=-1.0)
    canvas = Canvas(14, 66, 18)
    for i, n in enumerate(range(17, 3, -1)):
        if i % 2 == 0:
            canvas.disc(-2.4 if i % 4 else 2.4, 28 - i * 4.0, 1.25)
            canvas.text(str(n), 2.2 if i % 4 else -2.2, 28 - i * 4.0, 1.7, 'stamp')
    d.shop.ink(d.parts[body], Ink(canvas, (0, axis(-.040) * 1000 - 15, -40), (1, 0, 0), (0, .276, .961), CUT, .7, -1.8, .1, reach=5))
    foot = 'Magazine | flush polymer floorplate'
    d.screw(foot, (0, -.0195, -.0846), (0, 0, -1), 2.0, 'pin', sunk=.35)
    canvas = Canvas(20, 5, 24)
    canvas.text('SIG SAUER', 0, 0, 2.7, 'oblique')
    d.shop.ink(d.parts[foot], Ink(canvas, (0, -33.0, -84.6), (-1, 0, 0), (0, 1, 0), None, .6, 2.2, 0, reach=3))

    # Sights: the vial maker's tiny print.
    for side in (-1, 1):
        d.text('Rear sight | square notch', 'MH3', side, .0070, (-.0205, .0530), .0011, 'sans', color=(.075, .075, .072), depth=-.3, worn=0)
        d.text('Front sight | blade', 'MH3  AN', side, .0018, (.1425, .0524), .0010, 'sans', color=(.075, .075, .072), depth=-.3, worn=0)


def axis(z):
    """Forward position of the raked magazine's centre line, in metres."""
    return -.0250 + (z + .081) * .2872


def panel_outline(w, h, r):
    """A rounded (across, up) rectangle in millimetres."""
    return [(x * 1000, y * 1000) for x, y in rounded(-w / 2000, w / 2000, -h / 2000, h / 2000, r / 1000)]


def rounded(a, b, low, high, r):
    """A rectangle between two corners with eased corners."""
    arc = ((1, 0), (.924, .383), (.707, .707), (.383, .924), (0, 1))
    out = []
    for cx, cy, sx, sy, turn in ((b - r, high - r, 1, 1, 1), (a + r, high - r, -1, 1, -1), (a + r, low + r, -1, -1, 1), (b - r, low + r, 1, -1, -1)):
        out += [(cx + sx * r * c, cy + sy * r * s) for c, s in arc[::turn]]
    return out


def glow(vials, folder, size=1024):
    """Light the tritium vials' own charts and wire that map into the finished material."""
    pixels = np.zeros((size, size, 3), np.float32)
    for vial in vials:
        mesh = vial.data
        uvs = mesh.uv_layers.active.data
        for face, hidden in zip(mesh.polygons, mesh.attributes['unseen'].data):
            if not hidden.value:    # faces nothing can see have no chart of their own
                uv = np.array([uvs[i].uv[:] for i in face.loop_indices]) * size
                low, high = np.floor(uv.min(0)).astype(int), np.ceil(uv.max(0)).astype(int)
                pixels[low[1]:high[1], low[0]:high[0]] = TRITIUM
    material = vials[0].data.materials[0]
    nodes, links = material.node_tree.nodes, material.node_tree.links
    texture = nodes.new('ShaderNodeTexImage')
    texture.image = finish_image('P320_emission', pixels, folder, color=True)
    shader = nodes['Principled BSDF']
    links.new(texture.outputs['Color'], shader.inputs['Emission Color'])
    # Unit luminance: the game scales it by the vials' measured brightness.
    shader.inputs['Emission Strength'].default_value = 1 / float(np.dot(TRITIUM, (.2126, .7152, .0722)))
