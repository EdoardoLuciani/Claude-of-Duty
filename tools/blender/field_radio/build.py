"""FR-12 field radio. Parts use the runtime's axes in millimetres: +X right, +Y up the body, +Z to the face."""
from math import cos, pi, sin, tau
from pathlib import Path
import sys

import bpy

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent)]
from prop_kit.bake import Asset, export, link, output
from prop_kit.finishes import Canvas, Ink, glass, metal, paint, polymer, rubber
from prop_kit.shapes import box, carve, extrude, fillet, lathe, loft, merge, rect, stack

OUT = HERE.parents[2] / '.cache/blender/props/field-radio'
GREEN, BLACK, ORANGE = (.082, .085, .045), (.024, .025, .026), (.50, .115, .028)
PALE, AMBER = (.52, .50, .40), (.50, .31, .06)
# LCD aperture; its mesh is flat glass whose UVs span the runtime canvas.
LCD = dict(x=0, y=77.4, w=39.6, h=19.8, z=19.07)


def front(canvas, x, y, z, **kw):
    """Artwork on the face; asset space is Blender's, so runtime +Z is -Y."""
    return Ink(canvas, (x, -z, y), (1, 0, 0), (0, 0, 1), **kw)


def print_(items, w, h, density=22):
    c = Canvas(w, h, density)
    for body, x, y, cap, *face in items:
        c.text(body, x, y, cap, *(face or ['sans']), spacing=1.08)
    return c


# -------------------------------------------------------------------------- shapes
def shell_back(q):
    return loft([(-16.8, 43.6, 97.6, 4), (-16.2, 45.6, 99.6, 4.6), (-13.6, 50, 104.6, 5.4), (-12, 51, 106, 5.8), (3.5, 51, 106, 5.8)]
                if not q.fine else
                [(-16.8, 43.6, 97.6, 4), (-16.6, 44.6, 98.6, 4.3), (-16.0, 45.8, 99.9, 4.7), (-13.8, 49.6, 104.2, 5.4),
                 (-12.9, 50.6, 105.5, 5.7), (-11.8, 51, 106, 5.8), (3.1, 51, 106, 5.8), (3.5, 50.4, 105.4, 5.5)], q(3, 14), seams=2)


def shell_front(q):
    return loft([(4.6, 51, 106, 5.8), (12.8, 51, 106, 5.8), (15.8, 49, 104, 5), (17, 46.2, 101.2, 4)]
                if not q.fine else
                [(4.6, 50.4, 105.4, 5.5), (5.0, 51, 106, 5.8), (12.4, 51, 106, 5.8), (14, 50.6, 105.6, 5.7), (15.4, 49.5, 104.5, 5.2),
                 (16.4, 48, 103, 4.6), (17, 46.2, 101.2, 4)], q(3, 14), seams=2)


def rim(sections):
    """A frame around an opening: rounded rectangles swept through a closed profile."""
    def shape(q):
        rows = sections if not q.fine else soften(sections)
        return stack([[(x, y, z) for x, y in rect(w, h, r, q(2, 10))] for w, h, r, z in rows], loop=True, axis=(0, 0, 1))
    return shape


def soften(rows, cut=.22):
    """Break every corner of a frame profile for the detailed twin."""
    out, n = [], len(rows)
    for i, row in enumerate(rows):
        for other in (rows[i - 1], rows[(i + 1) % n]):
            size = max(abs(a - b) for a, b in zip(row, other)) or 1
            out.append(tuple(a + (b - a) * min(.4, cut * 2 / size) for a, b in zip(row, other)))
    return out


def key(w, h, high, r=1.5):
    def shape(q):
        if not q.fine:
            return stack([[(x, y, z) for x, y in rect(a, b, c, 2)] for a, b, c, z in
                          ((w, h, r, 0), (w, h, r, high - .7), (w - 1.3, h - 1.3, r - .4, high))], (False, True), axis=(0, 0, 1))
        dome = [(w, h, r, 0), (w, h, r, high - .9), (w - .3, h - .3, r - .1, high - .42), (w - .9, h - .9, r - .35, high - .1),
                (w - 1.8, h - 1.8, max(.2, r - .8), high), (w * .5, h * .45, .4, high - .22), (w * .2, h * .2, .1, high - .28)]
        return stack([[(x, y, z) for x, y in rect(a, b, c, 10)] for a, b, c, z in dome], (False, True), axis=(0, 0, 1))
    return shape


def grille(q):
    plate = extrude(rect(38, 17.4, 2.6, q(2, 10)), 1.0, .4, q(1, 5))
    if not q.fine:
        return plate
    slots = [extrude(rect(w, 1.35, .67, 8), 3) .placed((0, -6.3 + 2.1 * i, -1)) for i, w in enumerate((29, 32.5, 34, 34, 34, 32.5, 29))]
    return carve(plate, *slots)


def knob(r, high, ribs):
    """Knurled skirt under a dished cap with a pointer slot."""
    def shape(q):
        profile = fillet([(r + .9, 0), (r + .9, 1.3), (r, 1.5), (r, high), (0, high)], [.2, .3, 0, .9, 0], q(1, 6), False)
        if q.fine:
            profile = profile[:-1] + [(r * .62, high), (r * .55, high - .35), (0, high - .35)]
        turn = (lambda a, rr, z: rr - (.42 * (max(0, cos(a * ribs)) ** .6) if rr > r - .5 and 1.7 < z < high - .3 else 0)) if q.fine else None
        body = lathe(profile, q(22, ribs * 12), turn=turn)
        return body
    return shape


def screw(q):
    head = lathe(fillet([(1.75, 0), (1.75, .55), (0, .62)], [0, .3, 0], q(1, 5), False), q(10, 48))
    if not q.fine:
        return head
    star = [((.92 if i % 2 else .62) * cos(tau * i / 12), (.92 if i % 2 else .62) * sin(tau * i / 12)) for i in range(12)]
    return carve(head, extrude(fillet(star, .12, 3), 2).placed((0, 0, .12)))


def whip(q):
    """Ribbed spring boot, then the tapered whip and its moulded tip."""
    boot = [(4.5, 0), (4.5, 1.6)]
    for i in range(7):
        z = 2.2 + i * 2.05
        r = 4.25 - i * .14
        boot += [(r, z), (r, z + 1.05), (r - .75, z + 1.3), (r - .75, z + 1.85)] if q.fine else [(r, z), (r, z + 1.05), (r - .7, z + 1.55)]
    top = [(2.95, 17.2), (2.6, 19.5), (2.35, 26), (1.85, 74), (1.8, 77), (2.35, 77.8), (2.35, 81.2), (1.7, 82.6), (0, 83)]
    return lathe(boot + top, q(12, 64), crease=60, seams=1)


def pod(q):
    """Laser designator at the antenna's foot, its window facing away from the operator."""
    return extrude(fillet([(-6.4, -4.6), (6.4, -4.6), (6.4, 2.2), (4, 4.6), (-4, 4.6), (-6.4, 2.2)], .9, q(1, 6)), 11.5, .6, q(1, 5))


def build(folder):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    a = Asset('FR12', folder, (2048, 2048), reach=14, grime=.55)
    title = print_([('FR-12', -9.6, 0, 3.1, 'square'), ('TACTICAL', 9.6, .75, 1.5), ('LASER DESIGNATOR', 9.6, -1.35, 1.0)], 46, 6)
    lower = print_([('AUDIO', 0, 24.4, 1.2)], 46, 60)
    serial = print_([('RADIO SET, FIELD  FR-12', 0, 9, 2.2, 'stamp'), ('BATTERY LI-ION 10.8V 5.8AH', 0, 5, 1.6, 'stamp'),
                     ('NSN 5820-01-067-2412', 0, 1.6, 1.6, 'stamp'), ('SER 24067-0812', 0, -1.8, 1.6, 'stamp')], 40, 26)
    serial.frame(0, 0, 39, 25, .35)
    for i in range(34):
        serial.rect(-16.5 + i, -8, .28 + .4 * ((i * 7) % 5 > 2), 5)
    seam = Canvas(60, 4, 16)
    seam.rect(0, 0, 60, .8)
    case = polymer(GREEN, .6, grain=.55, wear=.75, scuff=.8, dust=.4, name='case', inks=[
        front(title, 0, 99, 17, color=PALE, worn=.5, depth=.06), front(lower, 0, 0, 17, color=PALE, worn=.6, depth=.06),
        Ink(serial, (0, 16.8, 74), (-1, 0, 0), (0, 0, 1), (.45, .44, .38), worn=.7),
        Ink(seam, (0, 16.8, 46), (-1, 0, 0), (0, 0, 1), None, depth=-4, reach=30)])
    legend = print_([(s, (i % 3 - 1) * 13.4, 6.9 - i // 3 * 6.9, 2.1, 'sans') for i, s in enumerate('123456789')], 44, 24, 30)
    for i, s in enumerate(('', 'ABC', 'DEF', 'GHI', 'JKL', 'MNO', 'PQRS', 'TUV', 'WXYZ')):
        legend.text(s, (i % 3 - 1) * 13.4 + 3.1, 6.7 - i // 3 * 6.9, .8, 'sans') if s else None
    menu = print_([('MENU', -15.4, 0, 1.25), ('SEND', 15.4, 0, 1.25)], 46, 8, 30)
    for sign in (1, -1):
        menu.polygon([(-1.5, sign * 1.15 - .55 * sign), (1.5, sign * 1.15 - .55 * sign), (0, sign * 1.15 + 1.1 * sign)])
    soft = rubber(BLACK, .78, wear=.55, dust=.35, name='silicone', inks=[
        front(legend, 0, 38.2, 19.2, color=PALE, worn=.35, depth=.05), front(menu, 0, 54.2, 19.4, color=PALE, worn=.3, depth=.05)])
    send = polymer(ORANGE, .5, grain=.25, wear=.6, dust=.25, name='send key', inks=[front(menu, 0, 54.2, 19.4, color=(.75, .73, .66), worn=.3, depth=.05)])
    boot = rubber((.028, .029, .029), .8, wear=.5, dust=.5, name='bumper')
    seal = rubber((.012, .012, .012), .9, wear=0, dust=.7, name='gasket')
    black = polymer((.022, .023, .024), .5, grain=.4, wear=.8, dust=.35, name='black polymer')
    dial = Canvas(16, 16, 30)
    for i in range(12):
        t = pi * (.2 + 1.6 * i / 11)
        dial.polygon([(6.75 * cos(t + s) * k, 6.75 * sin(t + s) * k) for s, k in ((-.035, 1), (.035, 1), (.035, .86), (-.035, .86))])
    pointer = Canvas(16, 16, 30)
    pointer.rect(0, -3.2, 1.0, 4.4)
    knobs = polymer((.022, .023, .024), .55, grain=.4, wear=.9, dust=.35, name='knob', inks=[
        Ink(pointer, (-14.6, -2, 117.4), (1, 0, 0), (0, 1, 0), PALE, worn=.3, depth=.05),
        Ink(pointer, (-.6, -2, 114.6), (1, 0, 0), (0, 1, 0), AMBER, worn=.3, depth=.05)])
    hard = paint((.026, .027, .029), wear=.95, gloss=.42, under=(.80, .81, .82), primer=(.05, .05, .05), dust=.3, scuff=.8, spots=.1, name='anodized')
    steel = metal((.56, .56, .55), .34, tarnish=.55, dust=.4, name='steel')
    lens = glass((.10, .006, .004), .08, dust=.05, name='lens')
    dark = polymer((.006, .006, .007), .9, grain=0, wear=0, dust=.5, bevel=0, name='void')

    with a.at(rot=(90, 0, 0)):
        with a.at((0, 54, 0)):
            a.add(shell_back, case, density=.5, cage=1.2)
            a.add(lambda q: loft([(3.4, 50, 105, 5.3), (4.7, 50, 105, 5.3)], q(3, 14), seams=4), seal, density=.5)
            face = a.add(shell_front, case, density=1.15, cage=1.2)
        # Moulded grip bars and the raised rail that guards the keys.
        for side in (-1, 1):
            face.detail(lambda q: merge(*[box(1.6, 2.2, 6.4, .5, 4).placed((side * 25.2, -45.4 + 4 * i, 5.6)) for i in range(11)]), case)
        for x in (-20.6, 20.6):
            for y in (-46.6, 47.4):
                face.detail(lambda q: lathe([(2.6, 16.6), (2.6, 17.18), (2.15, 17.22), (2.1, 16.6)], 48), case, (x, y, 0))
        for x in (-20.6, 20.6):
            for y in (7.4, 101.4):
                a.add(screw, steel, (x, y, 16.9), share='screw', density=1.3)

        # Display: rubber bumper, alloy bezel, glass.
        with a.at((LCD['x'], LCD['y'], 0)):
            a.add(rim([(47.4, 30.6, 3.8, 16.6), (47.4, 30.6, 3.8, 19.6), (45.6, 28.8, 3.2, 20.7), (43.6, 26.8, 2.4, 20.7), (43.2, 26.4, 2.2, 16.6)]), boot)
            a.add(rim([(43.6, 26.8, 2.3, 17), (43.6, 26.8, 2.3, 20.1), (40.9, 21.1, .9, 20.1), (39.4, 19.6, .5, 18.8), (39.4, 19.6, .5, 17)]), hard, density=1.2)

        # Keys on one silicone mat.
        a.add(lambda q: extrude(rect(44.6, 35.6, 3, q(2, 10)), .8, .3, q(1, 5)), seal, (0, 43.4, 16.9), density=.8)
        for i in range(9):
            a.add(key(11.8, 5.6, 1.9), soft, ((i % 3 - 1) * 13.4, 45.1 - i // 3 * 6.9, 17.4), density=1.35)
        a.add(key(12.4, 7.2, 2.1, 1.8), soft, (-15.4 + .6, 54.6, 17.4), density=1.35)
        a.add(key(14, 8, 2.1, 3.4), soft, (0, 54.6, 17.4), density=1.35)
        a.add(key(12.4, 7.2, 2.1, 1.8), send, (15.4 - .6, 54.6, 17.4), density=1.35)
        a.add(grille, black, (0, 13.4, 16.9), density=.9).detail(lambda q: box(36, 15.4, .2), dark, (0, 0, .15))

        # Top deck.
        with a.at((-14.6, 106.2, 2), (-90, 0, 0)):
            a.add(lambda q: lathe(fillet([(7.9, -1), (7.9, 1.6), (6.4, 1.9)], [0, .5, 0], q(1, 5), False), q(20, 96)), hard)
            a.add(knob(6.2, 9.4, 18), knobs, (0, 0, 1.8), density=1.3)
        with a.at((-.6, 106.2, 2), (-90, 0, 0)):
            a.add(lambda q: lathe(fillet([(5.6, -1), (5.6, 1.2), (4.8, 1.5)], [0, .4, 0], q(1, 5), False), q(16, 96)), hard)
            a.add(knob(4.4, 6.9, 14), knobs, (0, 0, 1.4), density=1.3)
        with a.at((14, 105.4, -5), (-90, 0, 0)):
            a.add(lambda q: lathe(fillet([(6.7, 0), (6.7, 2.4), (5.6, 2.8), (5.6, 5.4), (4.4, 5.9)], [0, .4, .3, .5, 0], q(1, 5), False), q(18, 144),
                                  turn=(lambda t, r, z: r - (.28 * max(0, cos(t * 36)) if r > 5.4 and 3 < z < 5.2 else 0)) if q.fine else None), steel)
            a.add(whip, boot, (0, 0, 5.2), density=.8, cage=1.)
        with a.at((14, 109.2, -5.6), (180, 0, 0)):
            a.add(pod, hard, density=.7)
            a.add(lambda q: lathe(fillet([(3.3, 0), (3.3, .9), (2.5, .9), (2.3, .3)], [0, .3, .2, 0], q(1, 4), False), q(14, 64)), steel, (0, 1.2, 11.4), density=.6)
            a.add(lambda q: lathe([(2.4, 0), (1.7, .35), (0, .5)], q(12, 48)), lens, (0, 1.2, 11.6), density=.6)

        # Push-to-talk on the left edge, covered audio socket on the right.
        with a.at((-25.2, 74, 4), (0, -90, 0)):
            a.add(lambda q: extrude(rect(13, 34, 4.2, q(2, 10)), 1.9, .9, q(1, 5)), boot, density=.7).detail(
                lambda q: merge(*[box(8.6, 1.3, .7, .3, 3).placed((0, -11 + 2.75 * i, 1.7)) for i in range(9)]), boot)
        with a.at((25.2, 80, -3), (0, 90, 0)):
            a.add(lambda q: lathe(fillet([(7.4, 0), (7.4, 1.2), (6.2, 1.9), (0, 1.9)], [0, .5, .4, 0], q(1, 5), False), q(20, 160),
                                  turn=(lambda t, r, z: r - (.35 * max(0, cos(t * 24)) if r > 6.9 and z > .1 else 0)) if q.fine else None), black, density=.6)
            a.add(screw, steel, (0, 0, 1.85), share='screw')
        # Power and transmit lamps, dark: the display carries the live state.
        for x, tone in ((19.4, (.02, .16, .05)), (15.6, (.25, .02, .015))):
            a.add(lambda q: lathe([(1.05, 0), (.8, .45), (0, .62)], q(8, 32)), glass(tone, .16, dust=.05, name='lamp'), (x, 94.6, 16.9), density=1.2)

    a.bake()
    grip = link('GRIP_radio', None)
    housing, = a.meshes({'body': ('Radio_housing', (0, 0, 0))}).values()
    for obj in (housing, display()):
        obj.parent = grip
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / 'field-radio.blend'))
    export(folder / 'field-radio.glb', [grip, *grip.children])


def display():
    points = rect(LCD['w'], LCD['h'], .55, 2)
    data = bpy.data.meshes.new('SCREEN_radio')
    data.from_pydata([((x + LCD['x']) * .001, -LCD['z'] * .001, (y + LCD['y']) * .001) for x, y in points], [], [list(range(len(points)))])
    layer = data.uv_layers.new(name='UVMap')
    for loop in data.loops:
        x, y = points[loop.vertex_index]
        layer.data[loop.index].uv = x / LCD['w'] + .5, y / LCD['h'] + .5
    mat = bpy.data.materials.new('LCD cover glass, live content at runtime')
    mat.use_nodes = True
    mat.use_backface_culling = True
    shader = mat.node_tree.nodes['Principled BSDF']
    shader.inputs['Base Color'].default_value = (.009, .014, .011, 1)
    shader.inputs['Roughness'].default_value = .29
    data.materials.append(mat)
    return link('SCREEN_radio', data)


if __name__ == '__main__':
    build(output(OUT))
