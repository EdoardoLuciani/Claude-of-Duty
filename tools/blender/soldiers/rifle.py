"""Enemy rifles in the weapon frame: x left, y up, z along the bore, origin in the firing hand."""
import numpy as np
from forms import Sculpt, box, cylinder, ellipsoid, refine, tube, yaw
from player_arms.sculpt import MM, noise, smoothstep
from rig import BORE, SUPPORT, from_weapon, rigid
from surfaces import Dress, rounded

STEEL, POLYMER, WOOD = (.045, .046, .049), (.026, .027, .028), (.200, .068, .022)
STEP = .00115
# Points the runtime animates and fires from; the sculpts are built around them.
ANCHORS = {'carbine': dict(muzzle=(0, BORE, .447), magBottom=(0, -.155, .135), ejection=(-.022, .100, .052)),
           'ak': dict(muzzle=(0, BORE, .512), magBottom=(0, -.160, .198), ejection=(-.022, .098, .066))}


def _finish(name, field, color, rough, metal, triangles, seed, look, bare=None, detail=None, chip=.35, density=1.5):
    """Dust settles above the hand; the grip and magazine stay clean from handling."""
    s = refine(field.mesh(1))
    d = Dress(s, color, rough, metal)
    if detail:
        detail(d, *s.v.T.copy())
    d.finish().wear(seed, chip, .28, scale=.00045, bare=bare, bleach=(.03, .028, .024), rounds=8).dust(seed + 1, look['dust'] * .45, fade=(0, .02))
    s.v = from_weapon(s.v).astype(np.float32)
    d.up = s.normals()
    return d.part(name, rigid('HandR'), triangles, density=density, held=True)


def _grip(field):
    field.add(box((0, -.018, -.010), (.0140, .056, .0235), .010, yaw(pitch=-.30)), .003)
    field.add(ellipsoid((0, .032, -.034), (.0135, .016, .018)), .008)


def _trigger():
    return [tube([(0, .036, .022), (0, .012, .030), (0, .009, .066), (0, .034, .078)], .0040, .0020, steps=4, power=3, near=.01),
            tube([(0, .044, .056), (0, .030, .054), (0, .021, .060)], .0034, .0026, steps=3, near=.01)]


def _teeth(d, y, z):
    """Cross slots of the top rail."""
    teeth = np.abs(((z + .078) / .0100) % 1 - .5) * .0100 - .0026
    d.h -= smoothstep(.0005, -.0005, teeth) * (y > .1205) * 2.2 * MM


def _magazine(points, half_width, half_depth):
    points = np.asarray(points, float)
    return tube(points, half_depth, half_width, side=(0, 0, 1), power=6, steps=4)


def carbine(look, seed):
    """Short flat-top carbine: free-float rail, collapsed stock, red dot, light and suppressor-style brake."""
    guard, at = (.168, .368), ANCHORS['carbine']
    port_y, port_z = at['ejection'][1:]
    receiver = Sculpt.of([box((0, .062, .050), (.0125, .023, .076), .004), box((0, .040, .112), (.0145, .030, .034), .003),
                          box((0, .040, -.018), (.011, .012, .018), .005), box((0, .100, .046), (.0158, .0185, .122), .006),
                          cylinder((-.017, .106, -.040), (-.026, .110, -.052), .0062), box((0, .1215, .046), (.0105, .0045, .122), .001),
                          box((0, .121, -.078), (.0235, .0048, .010), .002)], STEP, .0015)
    for shape in _trigger():
        receiver.add(shape, .001)

    def machined(d, x, y, z):
        right = x < 0
        port = rounded(z - port_z, y - port_y, .034, .0095, .002)
        d.h -= smoothstep(.0006, -.0006, port) * right * 1.8 * MM
        cover = rounded(z - port_z, y - port_y + .018, .036, .0060, .001)
        d.raise_(np.where(right, cover, 1), 1.0 * MM)
        d.groove(np.where(np.abs(x) > .008, y - .083, 1), .7 * MM, .0007)
        for a, b, r in ((.108, .064, .0032), (-.006, .060, .0030), (.024, .066, .0052), (.030, .052, .0030)):
            pin = np.where(np.abs(x) > .009, np.hypot(z - a, y - b) - r, 1)
            d.raise_(pin, .9 * MM)
            d.groove(pin - .0004, .5 * MM, .0006)
        for k in range(4):
            d.groove(np.where((np.abs(x) > .010) & (y < .062), z - .090 - k * .0125, 1), .8 * MM, .0016)
        _teeth(d, y, z)
    parts = [_finish('Receiver', receiver, STEEL, .42, .75, 900, seed, look, (.30, .29, .28), machined)]

    rail = Sculpt.of([box((0, BORE, np.mean(guard)), (.0215, .0225, np.ptp(guard) / 2), .0075), box((0, .1215, np.mean(guard)), (.0105, .0045, np.ptp(guard) / 2), .001),
                      box((.0235, .078, .325), (.010, .012, .030), .005), cylinder((.0235, .078, .350), (.0235, .078, .366), .0125, .0142)], STEP, .0012)

    def slotted(d, x, y, z):
        _teeth(d, y, z)
        side = np.abs(x) > .0195
        cell = ((z - guard[0]) / .0285) % 1
        slot = np.where(side & (x < .022), rounded((cell - .5) * .0285, y - BORE, .0105, .0036, .0034), 1)
        under = np.where((y < .076) & (np.abs(x) < .012), rounded((cell - .5) * .0285, x, .0105, .0036, .0034), 1)
        cut = smoothstep(.0005, -.0005, np.minimum(slot, under))
        d.h -= cut * 3.0 * MM
        d.color = d.color * (1 - .75 * cut)[:, None]
        lens = np.where(z > .364, np.hypot(x - .0235, y - .078) - .0105, 1)
        d.tint(smoothstep(.0005, -.0005, lens), (.35, .36, .38), .08, .3)
    parts.append(_finish('Handguard', rail, look['furniture'], .5, .35, 520, seed + 1, look, (.24, .23, .22), slotted))

    barrel = Sculpt.of([cylinder((0, BORE, guard[1] - .01), (0, BORE, .440), .0092), cylinder((0, BORE, .394), at['muzzle'], .0128, round_=.0016)], STEP, .001)
    barrel.cut(cylinder((0, BORE, .436), (0, BORE, .46), .0050), .0008)

    def ported(d, x, y, z):
        a = np.arctan2(x, y - BORE)
        port = np.where(np.hypot(x, y - BORE) > .010, rounded((a / (np.pi / 3) % 1 - .5) * .0134, z - .421, .0022, .0105, .002), 1)
        d.h -= smoothstep(.0005, -.0005, port) * 2.6 * MM
        d.groove(z - .3985, .8 * MM, .001)
        d.tint(smoothstep(.405, .447, z) * .5, (.02, .018, .016), .7, .2)
    parts.append(_finish('Barrel', barrel, STEEL, .38, .85, 190, seed + 2, look, (.32, .31, .30), ported))

    furniture = Sculpt.of([box((0, .067, -.186), (.0165, .034, .034), .007), box((0, .098, -.150), (.0190, .0165, .062), .009),
                           box((0, .042, -.196), (.0150, .024, .022), .006, yaw(pitch=.25)), box((0, .070, -.224), (.0170, .054, .0060), .004)], STEP * 1.1, .006)
    furniture.add(cylinder((0, BORE - .002, -.150), (0, BORE - .002, -.070), .0140), .001)
    _grip(furniture)

    def moulded(d, x, y, z):
        grip = (y < .030) & (z > -.06)
        d.h += grip * .45 * MM * noise(np.stack([x, y, z], 1), .0022, seed + 9)
        d.groove(np.where(z < -.215, (y / .007 % 1 - .5) * .007, 1), .9 * MM, .0014)
        d.groove(np.where((np.abs(x) > .012) & (z < -.09), rounded(z + .160, y - .070, .036, .012, .006), 1), 1.4 * MM, .0016)
        for k in range(4):
            d.groove(np.where((np.abs(x) < .013) & (y < .02) & (z > -.01), y + .012 + k * .016, 1), 1.0 * MM, .0022)
    parts.append(_finish('Stock', furniture, look['furniture'], .62, 0, 640, seed + 3, look, None, moulded, density=1.3))

    line = [(0, .030, .1125), (0, -.030, .114), (0, -.090, .121), (0, -.150, .134)]
    mag = Sculpt.of([_magazine(line, .0112, .0305), box(np.add(at['magBottom'], [0, .002, 0]), (.0135, .0060, .034), .003, yaw(pitch=.2))], STEP, .001)

    def ribbed(d, x, y, z):
        for k in range(6):
            d.groove(np.where(np.abs(x) > .008, y + .035 + k * .017 + (z - .12) * .15, 1), .9 * MM, .0018)
        d.groove(np.where(np.abs(x) > .008, z - .098 + (y + .15) * .10, 1), .8 * MM, .0014)
    parts.append(_finish('Magazine', mag, look['magazine'], .6, 0, 230, seed + 4, look, None, ribbed, density=1.2))

    sight = Sculpt.of([box((0, .1335, .030), (.0125, .0085, .021), .002), box((0, .163, .030), (.0190, .0215, .025), .006),
                       box((-.018, .150, .030), (.005, .007, .010), .002)], STEP, .002)
    sight.cut(box((0, .1645, .030), (.0142, .0160, .060), .005), .0005)
    parts.append(_finish('Optic', sight, POLYMER, .5, .4, 300, seed + 5, look, (.25, .24, .23)))
    glass = Sculpt.of([box((0, .1645, .044), (.0150, .0168, .0016), .001)], STEP, .001)
    parts.append(_finish('Lens', glass, (.050, .012, .020), .05, .25, 12, seed + 6, look, chip=0))
    return parts


def ak(look, seed):
    """Worn AKM: stamped receiver, laminate furniture, curved steel magazine."""
    at = ANCHORS['ak']
    port_y, port_z = at['ejection'][1:]
    receiver = Sculpt.of([box((0, .070, .052), (.0155, .0245, .098), .003), box((0, .0985, .044), (.0140, .0090, .086), .006), tube([(0, .100, -.040), (0, .101, .126)], .0142, .0125),
                          box((0, .113, .142), (.0125, .0125, .020), .003), cylinder((0, BORE, .146), (0, BORE, .186), .0165)], STEP, .0015)
    handle = [(-.014, .097, .070), (-.026, .098, .072), (-.036, .101, .070)]
    shapes = [tube(handle, .0048, near=.01), box((-.0170, .076, .034), (.0014, .0065, .046), .001, yaw(pitch=.10)), *_trigger()]
    for shape in shapes:
        receiver.add(shape, .001)

    def stamped(d, x, y, z):
        side = np.abs(x) > .010
        for k in range(5):
            d.groove(np.where((y > .101) & (z < .11), z + .022 + k * .026, 1), -1.1 * MM, .0034)
        d.groove(np.where(side, y - .0915, 1), .9 * MM, .0008)
        d.h -= smoothstep(.0008, -.0008, np.where(side, rounded(z - .108, y - .064, .018, .0075, .006), 1)) * 1.2 * MM
        for a, b in ((-.030, .060), (-.030, .080), (.020, .060), (.058, .054), (.134, .058), (.134, .084), (.090, .052)):
            rivet = np.where(side, np.hypot(z - a, y - b) - .0032, 1)
            d.raise_(rivet, 1.0 * MM)
        d.h -= smoothstep(.0006, -.0006, np.where(x < -.008, rounded(z - port_z, y - port_y, .030, .0045, .002), 1)) * 1.4 * MM
        d.h -= smoothstep(.0008, -.0008, np.where(y > .118, np.abs(x) - .0035, 1)) * (z > .135) * 1.5 * MM
    parts = [_finish('Receiver', receiver, STEEL, .40, .85, 920, seed, look, (.34, .32, .30), stamped, chip=.5)]

    wood = Sculpt.of([box((0, .081, .243), (.0215, .0185, .062), .012), box((0, .122, .243), (.0145, .0110, .056), .009),
                      tube([(0, .076, -.052), (0, .068, -.100), (0, .057, -.160), (0, .050, -.216)], [.0215, .0225, .0330, .0435], [.0155, .0160, .0175, .0185], side=(0, 1, 0), power=3, steps=3)], STEP * 1.1, .010)
    wood.add(box((0, -.018, -.010), (.0145, .052, .0225), .010, yaw(pitch=-.30)), .002)

    def grain(d, x, y, z):
        p = np.stack([x, y, z], 1)
        ply = np.sin((x + .0025 * noise(p, (.02, .02, .09), seed + 20)) / .0011)
        fibre = noise(p, (.0016, .0022, .040), seed + 21)
        d.color = d.color * (1 + .22 * ply + .24 * fibre)[:, None]
        grip = (y < .034) & (z > -.05) & (z < .05)
        d.tint(grip * 1., (.085, .028, .014), .5)
        d.groove(np.where((np.abs(x) > .016) & (z > .15), y - .083, 1), 2.4 * MM, .0035)
        d.h += .25 * MM * fibre
    parts.append(_finish('Furniture', wood, WOOD, .50, 0, 760, seed + 1, look, None, grain, chip=.45, density=1.4))

    butt = Sculpt.of([box((0, .050, -.2235), (.0190, .0445, .0035), .0025, yaw(pitch=.10))], STEP, .001)
    parts.append(_finish('Buttplate', butt, STEEL, .45, .8, 50, seed + 2, look, (.32, .3, .28), chip=.5))

    front = .430
    tubes = [cylinder((0, BORE, .180), (0, BORE, .500), .0082), cylinder((0, .1235, .150), (0, .1235, .372), .0088), cylinder((0, BORE, .475), at['muzzle'], .0110, .0100),
             box((0, .108, .366), (.0095, .0190, .014), .004), box((0, BORE, .310), (.0215, .0225, .0055), .003), cylinder((0, .072, .190), (0, .072, .476), .0030),
             box((0, BORE + .004, front), (.0105, .0150, .012), .003), box((0, .124, front), (.0052, .022, .0080), .002), box((0, .143, front), (.0085, .0035, .0060), .001),
             box((0, .1325, .158), (.0085, .0060, .034), .002, yaw(pitch=-.03)), cylinder((-.0066, .143, front), (-.0066, .160, front), .0026), cylinder((.0066, .143, front), (.0066, .160, front), .0026),
             cylinder((0, .140, front), (0, .156, front), .0017)]
    metal = Sculpt.of(tubes, STEP, .0018)
    metal.cut(cylinder((0, BORE, .502), (0, BORE, .52), .0052), .0006)
    metal.cut(box((0, .120, .513), (.03, .020, .010), .001, yaw(pitch=.6)), .001)

    def blued(d, x, y, z):
        d.tint(smoothstep(.44, .512, z) * .5, (.02, .018, .016), .7, .2)
        for k in range(3):
            d.groove(np.where((y > .112) & (y < .135), z - .335 - k * .008, 1), .7 * MM, .0012)
    parts.append(_finish('Barrel', metal, STEEL, .38, .88, 760, seed + 3, look, (.34, .33, .31), blued, chip=.5))

    line = [(0, .048, .1130), (0, -.010, .1160), (0, -.068, .1330), (0, -.120, .1620), (0, -.158, .1960)]
    mag = Sculpt.of([_magazine(line, .0125, .0300), box(at['magBottom'], (.0140, .0050, .031), .002, yaw(pitch=.72))], STEP, .001)
    centre = np.array(line)

    def pressed(d, x, y, z):
        spine_ = np.interp(y, centre[::-1, 1], centre[::-1, 2])
        side = np.abs(x) > .008
        for o in (-.014, 0, .014):
            d.groove(np.where(side & (y < .03), z - spine_ - o, 1), -1.2 * MM, .0024)
        d.groove(np.where(~side, y % .024 - .012, 1), .7 * MM, .002)
    parts.append(_finish('Magazine', mag, (.040, .036, .032), .44, .8, 330, seed + 4, look, (.34, .32, .3), pressed, chip=.5, density=1.2))
    return parts


def rifle(look, seed):
    return (ak if look['weapon'] == 'ak' else carbine)(look, seed)


def sockets(look):
    """Runtime anchors in actor space, without building the sculpt."""
    return {name: from_weapon(p) for name, p in dict(ANCHORS[look['weapon']], foregrip=SUPPORT).items()}
