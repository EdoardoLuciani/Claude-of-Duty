"""P320 parts in metres: +Y forward, +Z up, +X the shooter's right. Outlines come from the photographs in the
README; the grip, trigger, rail and mounts stay where the hands and attachments are fitted."""
import math

import bpy
import numpy as np

import picatinny
from common import active, ease
from weapon_kit.shapes import chamfered, eased, skin

BORE, SPRING = .037, .0192          # axes of the barrel and of the recoil spring below it
REAR, NOSE = -.0325, .150           # slide roof; the rear face rakes back toward the frame
SLIDE_LOW, SLIDE_TOP = .0272, .0497
RAIL_Y = .097


def rake(z):
    """How far the slide's rear face leans back below the roof."""
    return -.0050 * (SLIDE_TOP - z) / (SLIDE_TOP - SLIDE_LOW)


def facet(y):
    """Height at which the slide's flat side starts to lean in; it rises toward the rear."""
    return .0386 + .0034 * (NOSE - y) / (NOSE - REAR)


def slide_section(y):
    """Right half of the slide's outline, bottom to top. Each break is a narrow band, so both flats stay flat."""
    z = facet(y)
    return [(.0127, SLIDE_LOW), (.0134, SLIDE_LOW + .0007), (.0134, z - .0003), (.01332, z + .0002), (.0112, .0468),
            (.0109, .0475), (.0096, .0487), (.0090, .0490), (.0060, .04945), (.0030, .04965)]


def slide_side(y, z):
    """Half width of the finished slide at a height on its side."""
    low = facet(y)
    return .0134 - .0022 * max(0, (z - low) / (.0468 - low))


def grip_ring(z, y, ry, rx, count=44):
    """One rounded-rectangular grip section, squarer where it runs into the frame, with the thumb shelf
    sculpted into its sides. Sections tilt along the shelf's crease, so the crease runs down a row of edges."""
    square = .67 - .25 * ease((z + .024) / .020)
    fine = np.linspace(0, math.tau, 1441)
    curve = np.stack([np.copysign(np.abs(np.cos(fine)) ** square, np.cos(fine)) * rx, y + np.copysign(np.abs(np.sin(fine)) ** square, np.sin(fine)) * ry], 1)
    length = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(curve, axis=0), axis=1))])
    at = np.linspace(0, length[-1], count, endpoint=False)
    tilt = .17 * ease((z + .034) / .020) * ease((.0085 - z) / .0100)
    # The frame's side sinks slowly to the crease, then a short wall climbs back out to the grip.
    sunk = .0031 * ease((.0070 - z) / .0115) * ease((z + .0090) / .0045) - .0007 * ease((-.0055 - z) / .0035) * ease((z + .0240) / .0130)
    out = []
    for x, yy in zip(np.interp(at, length, curve[:, 0]), np.interp(at, length, curve[:, 1])):
        along = ease((yy + .0255) / .0160) * ease((.0175 - yy) / .0110) * (abs(x) / rx) ** 2
        out.append((x - math.copysign(sunk * along, x), yy, z - tilt * (yy + .005)))
    return out


def build_geometry(asset, shop, finish_named):
    def empty(name, loc=(0, 0, 0), parent=None):
        o = bpy.data.objects.new(name, None)
        asset.objects.link(o)
        o.parent, o.location, o.empty_display_size = parent, loc, .006
        return o

    rig = empty('P320_RIG')
    rig['subject'] = 'SIG SAUER P320 Nitron Full-Size | visual reconstruction'
    body = empty('frame', parent=rig)
    slide = empty('slide', parent=rig)
    barrel = empty('barrel', (0, .064, BORE), rig)
    trigger = empty('trigger', (0, .030, .010), rig)
    catch = empty('slide_catch', (0, -.006, .020), rig)
    mag = empty('magazine', parent=rig)
    spare = empty('magazine_spare', parent=rig)
    round_live = empty('magazine_round', parent=mag)
    round_spare = empty('magazine_spare_round', parent=spare)
    stock = empty('MUZZLE_device', parent=barrel)
    exposed = empty('MUZZLE_device_removed', parent=barrel)
    bpy.context.view_layer.update()
    mats = {name: shop.finish(name, make) for name, make in finish_named.items()}

    # ------------------------------------------------------------- modelling helpers
    def finish(o, name, mat, parent, bevel):
        o.name = name
        for c in list(o.users_collection):
            c.objects.unlink(o)
        asset.objects.link(o)
        if mat:
            o.data.materials.append(mats[mat])
        if parent:
            o.parent, o.matrix_parent_inverse = parent, parent.matrix_world.inverted()
        if bevel:
            o.modifiers.new('Edge radius', 'BEVEL').width = bevel
        return o

    def mesh(name, verts, faces, mat='polymer', parent=body, bevel=.0004):
        data = bpy.data.meshes.new(name)
        data.from_pydata(verts, [], faces)
        o = bpy.data.objects.new(name, data)
        asset.objects.link(o)
        active(o)
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.mesh.normals_make_consistent(inside=False)
        bpy.ops.object.mode_set(mode='OBJECT')
        return finish(o, name, mat, parent, bevel)

    def loft(name, rings, *how, **more):
        return mesh(name, [p for ring in rings for p in ring], skin(len(rings[0]), len(rings)), *how, **more)

    def profile(name, points, width, *how, x=0, **more):
        """A (y, z) side outline as a plate standing at `x`."""
        return loft(name, [[(x + s * width / 2, y, z) for y, z in points] for s in (-1, 1)], *how, **more)

    def plate(name, points, width, chamfer, *how, x=0, **more):
        """A side outline whose whole rim is machined back."""
        return loft(name, [[(x + dx, y, z) for y, z in row] for dx, row in chamfered(points, width, chamfer)], *how, **more)

    def box(name, low, high, *how, **more):
        a, b = low, high
        return loft(name, [[(a[0], y, a[2]), (b[0], y, a[2]), (b[0], y, b[2]), (a[0], y, b[2])] for y in (a[1], b[1])], *how, **more)

    def turned(name, rows, mat, parent, count=32, at=(0, BORE), bevel=.0002, lean=0, tube=False):
        """A part turned about the +Y axis through `at` (x, z); `rows` are (y, radius) from one end to the other.
        `lean` tips its faces with a sloping seat, and a `tube` closes on its first row instead of being capped."""
        turn = [i * math.tau / count for i in range(count)]
        verts = [(at[0] + r * math.cos(a), y + r * math.sin(a) * lean, at[1] + r * math.sin(a)) for y, r in rows for a in turn]
        n = len(rows)
        faces = [[a * count + i, a * count + (i + 1) % count, (a + 1) % n * count + (i + 1) % count, (a + 1) % n * count + i]
                 for a in range(n) for i in range(count)] if tube else skin(count, n)
        return mesh(name, verts, faces, mat, parent, bevel)

    def join(o, other, operation='DIFFERENCE'):
        active(o)
        mod = o.modifiers.new('Boolean', 'BOOLEAN')
        mod.operation, mod.solver, mod.object = operation, 'EXACT', other
        while o.modifiers.find(mod.name) > 0:
            bpy.ops.object.modifier_move_up(modifier=mod.name)
        bpy.ops.object.modifier_apply(modifier=mod.name)
        bpy.data.objects.remove(other, do_unlink=True)

    def split(o):
        """Settle how twisted sides fold, for clean cuts and for the bake's hidden-face test."""
        active(o)
        mod = o.modifiers.new('Split', 'TRIANGULATE')
        while o.modifiers.find(mod.name) > 0:
            bpy.ops.object.modifier_move_up(modifier=mod.name)
        bpy.ops.object.modifier_apply(modifier=mod.name)

    CUT = dict(mat=None, parent=None, bevel=0)

    def cut_box(o, low, high):
        join(o, box('CUT', low, high, **CUT))

    def cut_profile(o, points, width, x=0):
        join(o, profile('CUT', points, width, x=x, **CUT))

    def cut_bore(o, y0, y1, r, z=BORE, count=32):
        join(o, turned('CUT', [(y0, r), (y1, r)], None, None, count, (0, z), 0))

    # ------------------------------------------------------------------------- slide
    rings = []
    for y, k, lean in [(REAR, .955, 1), (REAR + .0010, 1, 1), (.1385, 1, 0), (.1391, .998, 0), (.1494, .875, 0), (NOSE, .855, 0)]:
        half = slide_section(y)
        ring = [(x * k, z) for x, z in half] + [(0, SLIDE_TOP)] + [(-x * k, z) for x, z in reversed(half)]
        low = (1 - k) * .006 if y > .1 else 0
        rings.append([(x, y + rake(z) * lean, z - low * (z > .04)) for x, z in ring])
    shell = loft('Slide | chamfered Nitron shell', rings, 'nitron', slide, bevel=.0004)
    split(shell)
    # The recoil spring's housing hangs below the muzzle and runs in the frame's cradle.
    arc = [(-.0080 * math.cos(a), SPRING - .0080 * math.sin(a)) for a in np.linspace(0, math.pi, 13)]
    nose = [(-.0080, .0300), *arc, (.0080, .0300)]
    join(shell, loft('CUT', [[(x * k, y, SPRING + (z - SPRING) * (k if z < SPRING else 1)) for x, z in nose] for y, k in ((.1215, 1), (.1490, 1), (NOSE, .94))], **CUT), 'UNION')
    cut_box(shell, (-.0084, -.060, .0150), (.0084, .1215, .0304))              # channel over the frame's rails
    cut_box(shell, (-.0103, .0340, .0200), (.0103, .1370, .0455))              # barrel tunnel
    cut_bore(shell, .130, .160, .0076, count=40)
    cut_bore(shell, .1300, .1484, .0076, .0400)                                # room for the tilted barrel
    cut_bore(shell, .1100, .160, .0050, SPRING, 32)
    # Ejection port: across the roof, then down the right side only.
    cut_box(shell, (-.02, .0335, .0457), (.02, .0655, .06))
    cut_profile(shell, [(.0335, .0470), (.0335, .0388), (.0352, .0364), (.0632, .0364), (.0648, .0371), (.0655, .0388), (.0655, .0470)], .02, .0145)
    # Extractor slot, open to the port.
    slot = [(.0360, .0389), (.0168, .0389), (.0153, .0397), (.0145, .0415), (.0153, .0433), (.0168, .0441), (.0360, .0441)]
    cut_profile(shell, slot, .0040, .0135)
    for a, b, high in ((.0444, .0543, .0286), (-.0062, .0008, .0281)):         # takedown and catch notches
        for side in (-1, 1):
            cut_profile(shell, [(a, .0265), (a, high - .0006), (a + .0008, high), (b - .0008, high), (b, high - .0006), (b, .0265)], .008, side * .0125)
    # Scalloped serrations: each floor ramps down to a steep rear wall, which the fingers pull against.
    for first, count, pitch, top in ((-.0236, 7, .00548, .0436), (.0912, 7, .0058, .0378)):
        for i in range(count):
            y = first + i * pitch
            # (across, below the top) corners of a round-headed slot, leaning forward as it rises.
            ring = lambda w, shift: [(y + shift + u * w + .70 * (z - .0320), z) for u, z in
                                     [(0, .0255), (1, .0255), *((.5 + .5 * math.cos(a), top - .5 * w * (1 - math.sin(a))) for a in np.linspace(0, math.pi, 6))]]
            wide, floor = ring(.0043, 0), ring(.0013, .0002)
            for side in (-1, 1):
                join(shell, loft('CUT', [[(side * x, yy, z) for yy, z in row] for x, row in ((.0154, wide), (.0134, wide), (.0127, floor))], **CUT))
    # Rear face: a pocket for the striker plate, open below for the frame's rails.
    lean = lambda z: REAR + rake(z)
    join(shell, loft('CUT', [[(x, lean(z) + dy, z) for x, z in ((-.0066, .0300), (.0066, .0300), (.0066, .0448), (.0052, .0462), (-.0052, .0462), (-.0066, .0448))] for dy in (-.002, .0022)], **CUT))
    corner = [(-.0062, .0322), (-.0054, .0314), (.0054, .0314), (.0062, .0322), (.0062, .0440), (.0050, .0456), (-.0050, .0456), (-.0062, .0440)]
    loft('Rear striker cover', [[(x * k, lean(z) + dy, .0385 + (z - .0385) * k) for x, z in corner] for dy, k in ((.0018, 1), (.0002, 1), (-.0004, .93))], 'nitron', slide, bevel=.0003)
    box('Rear striker tongue', (-.0030, -.0350, .0282), (.0030, -.0300, .0318), 'control', slide, bevel=.0003)
    # Extractor: a bar lying in its slot, whose claw wedges in over the chamber.
    claw = [(.0166, .0396), (.0300, .0396), (.0352, .0396), (.0374, .0401), (.0374, .0427), (.0352, .0434), (.0300, .0434), (.0166, .0434), (.0158, .0415)]
    loft('Extractor claw', [[(slide_side(.02, z) - deep - (.0013 if y > .036 else 0), y, z) for y, z in claw] for deep in (.0022, .0004)], 'control', slide, bevel=.0003)
    # Sights: rear block with a square notch, front blade on its dovetail.
    rear = plate('Rear sight | square notch', [(-.0290, .0492), (-.0186, .0492), (-.0188, .0510), (-.0202, .0536), (-.0216, .0553), (-.0268, .0553), (-.0276, .0546)], .0140, .0006, 'sight', slide, bevel=.0002)
    cut_box(rear, (-.00185, -.04, .0520), (.00185, -.01, .06))
    cut_profile(rear, [(-.0196, .0494), (-.0196, .0508), (-.0170, .0508), (-.0170, .0494)], .03)
    plate('Front sight | blade', [(.1356, .0492), (.1455, .0492), (.1455, .0502), (.1432, .0535), (.1416, .0549), (.1362, .0549), (.1356, .0545)], .0036, .00035, 'sight', slide, bevel=.0002)
    box('Front sight | foot', (-.0050, .1352, .0480), (.0050, .1460, .04995), 'sight', slide, bevel=.0003)
    slope = .0014 / .0054
    for x, y, z, r, lean in [(-.0046, -.0290 + .0038 * slope, .0530, .00115, slope), (.0046, -.0290 + .0038 * slope, .0530, .00115, slope), (0, .1356, .0527, .00125, 0)]:
        turned('SIGLITE | white ring', [(y + .0004, r), (y - .00012, r)], 'white', slide, 20, (x, z), 0, lean)
        turned('SIGLITE | tritium vial', [(y, r * .52), (y - .00020, r * .52), (y - .00030, r * .30)], 'tritium', slide, 14, (x, z), 0, lean)

    # ------------------------------------------------------------------------ barrel
    bore = .0045
    turned('Barrel | chamber to muzzle', [(.0600, .0040), (.0600, .0068), (.1482, .0068), (.1482, bore), (.1180, bore), (.1180, .0001)], 'barrel', barrel, 40)
    turned('Barrel | crown', [(.1476, .0046), (.1476, .00684), (.1497, .00684), (.1503, .0062), (.1503, .0056), (.1494, .0046)], 'barrel', stock, 40, bevel=0, tube=True)
    turned('Barrel | external muzzle thread', [(.1476, .00684), (.1640, .00684), (.1645, .0063), (.1645, .0046), (.1476, .0046)], 'barrel', exposed, 32, tube=True)
    hood = []
    for y, corner in ((.0339, .0405), (.0349, .0405), (.0600, .0440), (.0650, .0446)):
        half = [(.0092, .0340), (.0099, .0346), (.0099, corner - .0003), (.0097, corner + .0002), (.0070, .0483), (.0064, .0487)]
        inset = .96 if y == .0339 else 1
        hood.append([(x * inset, y, z) for x, z in half + [(-x, z) for x, z in reversed(half)]])
    split(loft('Barrel | hood', hood, 'barrel', barrel, bevel=.0004))
    flats = lambda r: [(max(-.0034, min(.0034, r * math.cos(a))), r * math.sin(a)) for a in np.linspace(0, math.tau, 28, endpoint=False)]
    turn = math.radians(38)
    cap = [[(x * math.cos(turn) - z * math.sin(turn), y, SPRING + x * math.sin(turn) + z * math.cos(turn)) for x, z in flats(r)] for y, r in ((.1440, .0044), (.1498, .0044), (.1502, .0041))]
    loft('Guide rod | front cap', cap, 'control', slide, bevel=.0002)
    turned('Guide rod | collar', [(.1380, .0050), (.1455, .0050)], 'control', slide, 20, (0, SPRING), .0002)

    # ------------------------------------------------------------------------- frame
    stations = [(-.0825, -.026, .0243, .0143), (-.0818, -.026, .0250, .0149), (-.0800, -.025, .0255, .0155), (-.073, -.024, .0257, .0159),
                (-.064, -.022, .0260, .0161), (-.054, -.020, .0255, .0160), (-.044, -.017, .0253, .0155), (-.034, -.014, .0245, .0148),
                (-.026, -.0114, .0243, .0142), (-.0195, -.0090, .0244, .0137), (-.0150, -.0079, .0246, .0135), (-.0115, -.0075, .0248, .0134),
                (-.0092, -.0072, .0249, .0133), (-.0080, -.0072, .0250, .0133), (-.0065, -.0071, .0253, .0132), (-.0050, -.0072, .0257, .0132),
                (-.0030, -.0076, .0262, .0131), (.0002, -.0080, .0270, .0130), (.0040, -.0087, .0284, .0129), (.0078, -.0095, .0300, .0129),
                (.0104, -.0100, .0308, .0122), (.0240, -.0095, .030, .0110)]
    grip = loft('Frame | continuous Full-Size polymer shell', [grip_ring(*s) for s in stations], 'polymer', body, bevel=.00069)
    # Upper frame: forward sections are slab-sided; behind the grip they round off into the tang.
    upper = []
    for y, top, low, wide, soft in [(-.0528, .0139, .0112, .0072, 1), (-.0518, .0143, .0102, .0088, 1), (-.0495, .0157, .0090, .0101, 1),
                                    (-.0462, .0183, .0077, .0110, 1), (-.0428, .0217, .0064, .0118, .9), (-.0400, .0246, .0057, .0123, .75),
                                    (-.0378, .0266, .0056, .0126, .5), (-.0350, .0268, .0057, .0127, .2), (-.0310, .0268, .0058, .01285, 0),
                                    (.0220, .0268, .0058, .01285, 0), (.0370, .0268, .0085, .01285, 0), (.1420, .0268, .0092, .01285, 0),
                                    (.1427, .0268, .0092, .0128, 0), (.1494, .0268, .0096, .0113, 0), (.1500, .0264, .0100, .0109, 0)]:
        r = min(.0024 + soft * .0040, (top - low) * .48, wide * .6)
        shoulder = .0005 + soft * min(.0030, (top - low) * .4)
        side = [(wide - r, low), (wide - r * .62, low + r * .08), (wide - r * .29, low + r * .29), (wide - r * .08, low + r * .62), (wide, low + r),
                (wide, max(low + r + .00001, top - shoulder)), (wide - shoulder * .3, max(low + r + .00002, top - shoulder * .3)), (wide - shoulder, top)]
        upper.append([(x, y, z) for x, z in side] + [(-x, y, z) for x, z in reversed(side)])
    join(grip, loft('Frame upper', upper, **CUT), 'UNION')
    # Trigger guard, its rim eased, swept out of the dust cover and back into the grip.
    traced = lambda points: [(.150 - (x - 13) * .000302, .056 - (y - 19) * .000300) for x, y in points]
    guard = eased(traced([(270, 160), (282, 182), (283, 214), (284, 246), (281, 272), (305, 275), (342, 276), (386, 275), (423, 272), (449, 269),
                          (483, 275), (502, 215), (478, 164)]), 4, True)
    join(grip, loft('Guard', [[(x, y, z) for y, z in row] for x, row in chamfered(guard, .0184, .0016)], **CUT), 'UNION')
    points, faces = picatinny.prism([(x, .002 - z) for x, z in picatinny.section(bottom=-.021)], .0665, .1480)
    join(grip, mesh('Rail', points, faces, **CUT), 'UNION')
    for i in range(-1, 5):
        y, deep = RAIL_Y + i * picatinny.PITCH, .002 + picatinny.SLOT_DEPTH
        cut_box(grip, (-.0125, y - picatinny.SLOT / 2, deep - .012), (.0125, y + picatinny.SLOT / 2, deep))
    # Below the flat band the dust cover steps in twice, both steps ending in a slant over the guard.
    for side in (-1, 1):
        cut_profile(grip, [(.160, .0158), (.0650, .0158), (.0598, .0072), (.0598, .0050), (.160, .0050)], .0040, side * .01345)
        cut_profile(grip, [(.160, .0132), (.0748, .0132), (.0694, .0094), (.0694, .0085), (.160, .0085)], .0040, side * .0125)
    # Guard opening, flared at the rear where it runs into the grip.
    window = eased(traced([(306, 184), (359, 183), (419, 182), (442, 189), (453, 206), (456, 224), (452, 245), (429, 258), (387, 262), (334, 264),
                           (306, 260), (294, 246), (292, 212), (295, 194)]), 3, True)
    grow = lambda k: [(y - .0022 * k * min(1, max(0, (.038 - y) / .018)), z) for y, z in window]
    join(grip, loft('CUT', [[(x, y, z) for y, z in grow(k)] for x, k in ((-.019, 1), (-.0115, 1), (-.0085, .28), (-.006, 0), (.006, 0), (.0085, .28), (.0115, 1), (.019, 1))], **CUT))
    # Inside: the magazine well, the chassis channel and the cradle for the slide's nose.
    well = [(-.096, .0100), (-.030, .0100), (-.014, .0090), (.014, .0082)]
    join(grip, loft('CUT', [[(x, -.0250 + (z + .081) * .2872 + dy, z) for x, dy in ((-h, -.0157), (h, -.0157), (h, .0120), (h - .004, .0162), (-h + .004, .0162), (-h, .0120))] for z, h in well], **CUT))
    cut_box(grip, (-.0104, -.0330, .0125), (.0104, .0900, .0400))
    cradle = [(-.0084, .0400), *[(-.0084 * math.cos(a), SPRING - .0084 * math.sin(a)) for a in np.linspace(0, math.pi, 13)], (.0084, .0400)]
    join(grip, loft('CUT', [[(x, y, z) for x, z in cradle] for y in (.0850, .1600)], **CUT))
    # Tang: an inset for the chassis tongue. Heel: the floorplate's seat, finger notches and lanyard hollow.
    join(grip, loft('CUT', [[(x, y, z) for y, z in ((-.0300, .0320), (-.0420, .0320), (-.0480, .0166), (-.0400, .0164), (-.0300, .0164))] for x in (-.0053, .0053)], **CUT))
    cut_box(grip, (-.02, -.0408, -.095), (.02, .02, -.0788))
    cut_profile(grip, [(-.0118, -.0800), (-.0146, -.0753), (-.0362, -.0753), (-.0384, -.0800)], .05)
    cut_box(grip, (-.0070, -.0480, -.0900), (.0070, -.0432, -.0735))
    # Window for the serial plate, on the right only.
    cut_profile(grip, [(-.0025, .0171), (-.0017, .0163), (.0337, .0163), (.0345, .0171), (.0345, .0203), (.0337, .0211), (-.0017, .0211), (-.0025, .0203)], .0040, .01415)
    # Steel chassis inside, and its tongue filling the tang.
    for side in (-1, 1):
        near, far = sorted((side * .0085, side * .0101))
        box('Chassis | rail' + ('' if side < 0 else '.001'), (near, -.0320, .0100), (far, .0780, .0262), 'steel', body, bevel=.0002)
    box('Chassis | sear housing', (-.0076, -.0335, .0115), (.0076, -.0150, .0294), 'steel', body, bevel=.0003)
    box('Chassis | locking block', (-.0083, .0560, .0125), (.0083, .0800, .0235), 'steel', body, bevel=.0003)
    slope = lambda z: -.0356 - (.0294 - z) * .9
    tongue = [(-.0049, .0186), (-.0036, .0170), (.0036, .0170), (.0049, .0186), (.0049, .0268), (.0076, .0268), (.0076, .0292), (.0034, .0292),
              (.0034, .0276), (-.0034, .0276), (-.0034, .0292), (-.0076, .0292), (-.0076, .0268), (-.0049, .0268)]
    loft('Chassis | rear tongue', [[(x, slope(z) + dy, z) for x, z in tongue] for dy in (.0030, 0)], 'plate', body, bevel=.0003)
    for side in (-1, 1):
        turned('Chassis | rail pin' + ('' if side < 0 else '.001'), [(-.0384, .0008), (-.0340, .0008)], 'plate', body, 12, (side * .0066, .0254), .0002)

    # ---------------------------------------------------------------------- controls
    bean = eased([(.0085, -.0119), (.0128, -.0135), (.0142, -.0158), (.0122, -.0188), (.0085, -.0203), (.0060, -.0196), (.0055, -.0158), (.0062, -.0126)], 2, True)
    # The grip curves away under the button, so both faces lean with it.
    for name, side, mat, rows in (('checkered face', -1, 'control', ((-.0020, 1), (.0009, 1), (.0013, .88))), ('reverse face', 1, 'polymer', ((-.0020, .9), (.0002, .9), (.0004, .8)))):
        loft('Magazine release | ' + name, [[(side * (.0123 - .42 * (y - .0085) + proud), .0098 + (y - .0098) * k, -.0162 + (z + .0162) * k) for y, z in bean]
                                             for proud, k in rows], mat, body, bevel=.0003)
    lever = eased([(.0607, .0252), (.0540, .0256), (.0440, .0250), (.0365, .0240), (.0357, .0190), (.0440, .0180), (.0492, .0164), (.0545, .0140), (.0578, .0146), (.0596, .0185)], 2, True)
    plate('Takedown lever | plate', lever, .0022, .0004, 'control', body, x=-.0136, bevel=.0003)
    paddle = [(.0475, .0244), (.0368, .0236), (.0361, .0194), (.0440, .0184), (.0485, .0190)]
    loft('Takedown lever | paddle', [[(-.0140, y, z) for y, z in paddle], [(-.0165, y + (-.0024 if y > .046 else 0), .0214 + (z - .0214) * .92) for y, z in paddle]], 'control', body, bevel=.0004)
    disc = [(.0555 + .0040 * math.cos(a), min(.0201, .0172 + .0040 * math.sin(a))) for a in np.linspace(0, math.tau, 28, endpoint=False)]
    profile('Takedown | reverse pin', disc, .0030, 'steel', body, x=.0124, bevel=.0003)
    for side in (-1, 1):
        name = 'Ambidextrous slide catch' + ('' if side > 0 else '.001')
        pad = [(-.0110, .0180), (-.0100, .0172), (.0010, .0176), (.0020, .0190), (.0018, .0242), (.0006, .0252), (-.0098, .0252), (-.0110, .0240)]
        loft(name, [[(side * x, -.0046 + (y + .0046) * k, .0212 + (z - .0212) * k) for y, z in pad] for x, k in ((.0115, .96), (.0151, 1), (.0156, .90))], 'control', catch, bevel=.0003)
    # Serial plate, set into its window.
    box('Identification plate', (.0100, .0026, .0168), (.0125, .0190, .0206), 'plate', body, bevel=.0003)
    # Curved trigger blade with its shank tucked into the frame; the fitted finger rests on this surface.
    sections = [(-.0146, .0388, .0406, .0008), (-.0141, .0359, .0410, .0018), (-.0132, .0328, .0397, .0025), (-.0115, .0299, .0370, .0028),
                (-.0078, .0279, .0346, .0032), (-.0028, .0272, .0339, .0035), (.0026, .0275, .0349, .0036), (.0080, .0280, .0375, .0037), (.0150, .0285, .0375, .0037)]
    rows = np.array(sections)
    fine = np.concatenate([[t, t + .5] for t in range(len(rows) - 1)] + [[len(rows) - 1]])
    halves = lambda p: np.array([p[int(t)] if t % 1 == 0 else (9 * (p[int(t)] + p[int(t) + 1]) - p[max(0, int(t) - 1)] - p[min(len(p) - 1, int(t) + 2)]) / 16 for t in fine])
    loft('Trigger | original curved blade', [[(w * math.copysign(abs(math.cos(a)) ** .8, math.cos(a)),
         (back + front + (front - back) * math.copysign(abs(math.sin(a)) ** .8, math.sin(a))) / 2, z) for a in np.linspace(0, math.tau, 16, endpoint=False)]
         for z, back, front, w in halves(rows)], 'control', trigger, bevel=.0003)

    # ---------------------------------------------------------------------- magazine
    shell_rings = []
    for z, half in [(-.0800, .0094), (-.0190, .0094), (-.0110, .0090), (.0020, .0076), (.0125, .0072), (.0166, .0066)]:
        y = -.0250 + (z + .081) * .2872
        section = [(half * .72, -.0155), (half, -.0135), (half, .0095), (half * .90, .0126), (half * .62, .0147), (half * .25, .0155)]
        shell_rings.append([(x, y + dy, z) for x, dy in section] + [(-x, y + dy, z) for x, dy in reversed(section)])
    tube = loft('Magazine | stamped body', shell_rings, 'magazine', mag, bevel=.0004)
    join(tube, loft('CUT', [[(x, y + dy, z) for x, y in ((-h, -.0110), (h, -.0110), (h, .0165), (-h, .0165))] for z, h, dy in ((.0060, .0062, -.0030), (.0145, .0056, 0), (.0180, .0043, .0010))], **CUT))
    cut_profile(tube, [(.0090, .0118), (.0240, .0100), (.0240, .0200), (.0110, .0200)], .03)     # lips open toward the chamber
    loft('Magazine | follower', [[(x, y, z) for x, y in ((-.0058, -.0110), (.0058, -.0110), (.0058, .0150), (-.0058, .0150))] for z in (.0060, .0098)], 'follower', mag, bevel=.0005)
    foot = lambda k, z: [(math.copysign(abs(math.cos(a)) ** .67, math.cos(a)) * .0146 * k, max(-.0402, -.0204 + math.copysign(abs(math.sin(a)) ** .67, math.sin(a)) * .0218 * k), z)
                         for a in np.linspace(0, math.tau, 32, endpoint=False)]
    base = loft('Magazine | flush polymer floorplate', [foot(.95, -.0790), foot(1, -.0797), foot(1, -.0834), foot(.94, -.0846)], 'polymer', mag, bevel=.0004)
    join(base, profile('CUT', [(-.0128, -.0800), (-.0152, -.0757), (-.0356, -.0757), (-.0376, -.0800)], .0276, **CUT), 'UNION')
    # The top round, resting under the lips.
    y0 = -.0104
    turned('Magazine | visible round', [(y0, .0042), (y0 + .0004, .0048), (y0 + .0012, .0048), (y0 + .0017, .0042), (y0 + .0025, .0048), (y0 + .0188, .00475)], 'brass', round_live, 24, (0, .0146), .0002)
    turned('Magazine | round nose', [(y0 + .0185, .00446), (y0 + .0205, .00440), (y0 + .0232, .0039), (y0 + .0258, .0029), (y0 + .0276, .0016), (y0 + .0283, .0003)], 'copper', round_live, 20, (0, .0146), 0)

    # Sockets keep their authored positions; under the bones they export in game axes.
    for name, pos, parent in [('SOCKET_muzzle', (0, .150, BORE), barrel), ('SOCKET_ejection', (.015, .048, .042), slide),
                              ('SOCKET_sight', (0, -.033, .0537), rig), ('MOUNT_muzzle', (0, .152, BORE), barrel), ('MOUNT_rail', (0, RAIL_Y, .002), body)]:
        o = empty(name, pos, parent)
        o.matrix_parent_inverse = parent.matrix_world.inverted()
    return [rig, body, slide, barrel, trigger, catch, mag, spare, round_live, round_spare]
