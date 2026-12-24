"""Gloved hands closed around the rifle, and boots."""
import numpy as np
from forms import Sculpt, Shape, box, cylinder, ellipsoid, refine, tube
from player_arms.sculpt import MM, smoothstep
from rig import J, chain, from_weapon, to_weapon, unit
from surfaces import Dress

# Finger joints in the weapon frame: knuckle, middle, end, tip. The firing hand holds the pistol grip.
FIRING = [((-.029, .040, -.004), (-.031, .046, .030), (-.020, .044, .050), (-.002, .040, .054)),
          ((-.028, .015, -.002), (-.021, .011, .032), (.004, .007, .038), (.021, .006, .018)),
          ((-.027, -.006, -.006), (-.021, -.011, .026), (.004, -.015, .032), (.021, -.015, .012)),
          ((-.025, -.025, -.012), (-.019, -.032, .017), (.004, -.036, .023), (.019, -.035, .005))]
FIRING_THUMB = ((-.010, .012, -.046), (.014, .034, -.036), (.030, .042, -.004), (.030, .040, .026))
SUPPORT = [((-.022, .052, .222), (-.044, .068, .232), (-.043, .096, .238), (-.029, .112, .240)),
           ((-.023, .050, .201), (-.046, .067, .209), (-.045, .096, .215), (-.030, .113, .217)),
           ((-.022, .049, .181), (-.045, .066, .187), (-.044, .094, .192), (-.030, .110, .194)),
           ((-.019, .049, .163), (-.041, .064, .166), (-.042, .089, .170), (-.030, .103, .172))]
SUPPORT_THUMB = ((.022, .040, .172), (.043, .062, .188), (.047, .092, .204), (.036, .113, .214))
SIZE = (.0098, .0102, .0096, .0084)


def glove(suffix, look, seed):
    firing = suffix == 'R'
    fingers, thumb = (FIRING, FIRING_THUMB) if firing else (SUPPORT, SUPPORT_THUMB)
    elbow = to_weapon(J['Forearm' + suffix])
    hand = np.array([-.018, .002, -.030]) if firing else np.array([.012, .038, .178])
    back = unit(elbow - hand)
    wrist, cuff = hand + back * .052, hand + back * .118
    out = unit([-1, .1, -.25]) if firing else unit([-.1, -1, -.1])
    knuckles = np.array([f[0] for f in fingers])
    row = unit(knuckles[0] - knuckles[-1])
    shapes = [tube([wrist, hand + out * .004, knuckles.mean(0)], [.029, .038, .037], [.022, .0175, .0135], side=row, power=2.4),
              tube([cuff + back * .004, wrist], [.041, .030], [.040, .025], side=row)]
    field = Sculpt.around(shapes + [tube(f, .013) for f in (*fingers, thumb)], .00165, .012)
    for shape in shapes:
        field.add(shape, .016)
    field.add(tube([wrist + (np.array(thumb[0]) - wrist) * .3, thumb[0], thumb[1]], [.018, .0185, .013], steps=3), .014)
    field.add(tube(thumb[1:], [.0125, .0118, .0096], steps=3), .006)
    for finger, r in zip(fingers, SIZE):
        field.add(tube(finger, [r * 1.12, r * 1.06, r, r * .86], steps=3), .0045)
        # Moulded knuckle over each first joint.
        if look['knuckles']:
            field.add(ellipsoid(np.array(finger[0]) + out * (r + .004), (.0078, .0056, .0085), np.stack([row, out, np.cross(row, out)])), .003)
    if look['knuckles']:
        field.add(tube(knuckles + out * .0125, [.0085] * 4, [.0045] * 4, side=np.cross(row, out)), .003)
    field.cut(cylinder(hand + back * .112, hand + back * .19, .08), .003)
    s, = refine(field.mesh(2))
    q = s.v.copy()
    base, palm = np.asarray(look['glove']), np.asarray(look['palm'])
    d = Dress(s, base, .84)
    outward = d.up @ out
    t = (q - hand) @ back
    inner = smoothstep(.05, -.25, outward) * smoothstep(.055, .045, t)
    d.tint(inner, palm, .72)
    d.groove(np.where(t < .05, (outward + .10) * .012, 1), .9 * MM, .0011)
    # Creases where digits bend.
    for finger in (*fingers, thumb):
        for a, joint, b in zip(finger, finger[1:], finger[2:]):
            along = unit(np.array(b) - a)
            near = np.linalg.norm(q - joint, axis=1) < .016
            for o in (-.0032, .0008, .0046):
                d.groove(np.where(near, (q - joint) @ along - o, 1), .55 * MM, .0009)
    if look['knuckles']:
        guard = np.min([np.linalg.norm(q - (k + out * .012), axis=1) for k in knuckles], 0) - .0125
        d.tint(smoothstep(.0012, -.0012, guard) * smoothstep(.1, .4, outward), look['hard'], .5)
        d.groove(np.where(outward > .1, guard, 1), .8 * MM, .001)
    # Wrist strap.
    strap = np.abs(t - .066) - .0125
    d.raise_(strap, 1.7 * MM)
    d.tint(smoothstep(.001, -.001, strap), base * .55, .9)
    around = np.arctan2((q - wrist) @ row, (q - wrist) @ np.cross(back, row)) * .034
    d.sew(np.abs(t - .066) - .0095, around, base * 1.5)
    d.sew(t - .108, around, base * 1.5)
    d.crumple(q, .012, 1.1 * MM, seed, .5 + smoothstep(.03, .08, t))
    d.finish().wear(seed + 1, .5, .36, scale=.0007, rounds=10).dust(seed + 2, look['dust'])
    s.v = from_weapon(s.v).astype(np.float32)

    def weights(p):
        # The hand joint sits inside the grip, so the wrist blend belongs behind the palm.
        local = (to_weapon(p) - hand) @ back
        out_ = chain(p, ['Hand' + suffix], ())
        fore = smoothstep(.040, .082, local)[:, None]
        return out_ * (1 - fore) + chain(p, ['Forearm' + suffix], ()) * fore
    return d.part('Glove' + suffix, weights, 1250, density=1.25,
                  hide=lambda p: (to_weapon(p) - hand) @ back > .1105)


def boot(look, seed):
    """Left boot, mirrored for the right."""
    c = J['FootL']
    x0 = c[0] + .002
    last = [ellipsoid((x0, .062, -.034), (.037, .052, .043)), tube([(x0, .060, -.030), (x0 + .001, .066, .035), (x0 + .003, .050, .096), (x0 + .003, .044, .138)],
                                                                    [.037, .040, .046, .035], [.050, .051, .037, .027], steps=3)]
    shaft = tube([(x0, .070, -.026), (x0, .125, -.022), (x0 - .001, .185, -.020), (x0 - .001, .243, -.019)], [.041, .043, .050, .054], [.048, .050, .056, .060], steps=3)
    field = Sculpt.around([*last, shaft], .0022, .02)
    for shape in (*last, shaft):
        field.add(shape, .022)
    field.cut(box((x0, .335, -.02), (.12, .10, .12), .001), .002)
    field.cut(box((x0, -.022, .04), (.12, .036, .25), .001), .001)
    upper, = refine(field.mesh(3))
    p = upper.v.copy()
    x, y, z = p[:, 0] - x0, p[:, 1], p[:, 2]
    base = np.asarray(look['boot'])
    d = Dress(upper, base, .86)
    thread = base * 1.35
    nose = np.hypot(x / .050, (z - .150) / .062) - 1
    toe = nose * .05
    d.raise_(toe, 1.6 * MM)
    d.sew(toe + .004, np.arctan2(x, z - .1) * .06, thread)
    heel = (z + .030 + .35 * np.maximum(y - .06, 0)) + .010
    d.raise_(np.where(y < .135, heel, 1), 1.6 * MM)
    d.sew(np.where(y < .135, heel + .004, 1), y, thread)
    collar = y - .222
    d.h += 2.2 * MM * smoothstep(-.004, .004, collar)
    # Tongue gap, lace rows and hooks up the front.
    ankle = smoothstep(.075, .095, y)
    facing = np.where(y < .10, (z > .02) & (z < .095), z > -.01)
    path = np.where(z > .03, .100 - (z - .03) * .55, y)
    rail = np.abs(np.abs(x) - (.013 + .010 * ankle))
    d.groove(np.where(facing & (d.up[:, 1] + d.up[:, 2] > .4), np.abs(x) - (.010 + .006 * ankle), 1), 2.2 * MM, .0022)
    front = facing & (np.abs(x) < .030) & (d.up[:, 1] + d.up[:, 2] > .55)
    v = np.where(y < .105, .105 + (.03 - z) * .9, y + .028)
    row = (v / .0165) % 1
    slant = np.where(np.floor(v / .0165) % 2 == 0, x, -x) * 9
    lace = np.where(front & (np.abs(x) < .020), np.abs((row + slant * .55) % 1 - .5) * .0165 - .0021, 1)
    d.tint(d.raise_(lace, 2.2 * MM), base * .35, .8)
    eyelet = np.where(front, np.hypot(np.abs(x) - (.016 + .009 * ankle), (row - .5) * .0165) - .0036, 1)
    d.tint(d.raise_(eyelet, 1.4 * MM), (.05, .045, .04), .4)
    d.crumple(p, (.016, .010, .016), 1.8 * MM, seed, np.exp(-((y - .115) / .035) ** 2) + .25)
    d.crumple(p, .008, .5 * MM, seed + 1)
    d.finish().wear(seed + 2, .55, .36, scale=.0010, rounds=14).dust(seed + 3, look['dust'], low=.32)
    weights = lambda q: chain(q, ['LegL', 'FootL', 'ToeL'], (.032, .022))
    parts = [d.part('Boot', weights, 780, mirrored=True, pieces=lambda q: (q[:, 0] > x0).astype(int), hide=lambda q: q[:, 1] < .012)]
    # Rubber sole: the boot's own outline, a welt wider, down to the ground.
    def footprint(x, y, z):
        x, y, z = np.broadcast_arrays(x, y, z)
        side = field.sample(np.stack([x.ravel(), np.full(x.size, .050), z.ravel()], 1)).reshape(x.shape)
        return np.maximum(side - .0025, np.abs(y - .0175) - .0170)
    ground = Sculpt.of([Shape((x0 - .07, -.004, -.10), (x0 + .07, .04, .20), footprint)], .0020, .003)
    ground.cut(box((x0, .0, .012), (.2, .008, .020), .003), .004)
    sole, = refine(ground.mesh(2))
    p = sole.v
    d = Dress(sole, look['sole'], .8)
    lug = np.minimum(np.abs((p[:, 2] / .017 + .2 * np.sin(p[:, 0] * 90)) % 1 - .5) * .017, 1)
    d.groove(np.where(p[:, 1] < .014, lug, 1), 2.6 * MM, .0026)
    d.groove(p[:, 1] - .030, 1.0 * MM, .0014)
    d.finish().wear(seed + 4, .5, .3, bleach=(.03, .025, .02)).dust(seed + 5, look['dust'] * .9, low=.12)
    parts.append(d.part('Sole', weights, 340, mirrored=True))
    return parts
