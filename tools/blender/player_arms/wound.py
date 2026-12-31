"""The forearm wound: a torn sleeve, the gash under it and blood that runs down the cloth.

Painted flat in metres, `along` the forearm (towards the elbow) and `around` it (towards the
far side), then laid on the sleeve by `bandage.py`. The packed map's red channel is not occlusion
but time: 0 where blood shows first, 1 where it arrives last."""
import numpy as np

from sculpt import fbm, smoothstep

ALONG = (-.050, .050)
AROUND = (-.082, .040)      # the runs need room below the gash
SIZE = 640, 512             # pixels around, along
TILT = .42                  # the gash crosses the arm at a slant
LENGTH, GAPE = .021, .0044  # half-length and half-width of the gash
# Where along the arm each run starts, how far it falls, its half-width and when it sets off.
RUNS = [(.0125, .070, .0016, .0), (.0005, .047, .0013, .22), (-.0115, .031, .0011, .10), (.0070, .024, .0008, .45)]

SKIN = np.array((.27, .125, .080))
RAW = np.array((.30, .050, .036))
FLESH = np.array((.115, .0065, .0055))
DEEP = np.array((.016, .0009, .0010))
FRESH = np.array((.125, .0032, .0034))
SOAKED = np.array((.030, .0016, .0016))
THREAD = np.array((.115, .105, .060))


def _noise(x, y, scale, octaves, seed):
    p = np.stack([x, y, np.full_like(x, seed * .37)], -1)
    return fbm(p.reshape(-1, 3), scale, octaves, seed).reshape(x.shape)


def _mix(a, b, w):
    return a + (b - a) * w[..., None]


def _threads(x, y, edge):
    """Frayed yarn ends reaching in over the tear from its torn border."""
    rng = np.random.default_rng(31)
    cover, crown = np.zeros_like(x), np.zeros_like(x)
    for _ in range(120):
        turn = rng.uniform(0, 2 * np.pi)
        root = np.array((np.cos(turn) * edge[0], np.sin(turn) * edge[1])) * rng.uniform(.96, 1.1)
        c, s = np.cos(TILT), np.sin(TILT)
        root = np.array((c * root[0] - s * root[1], s * root[0] + c * root[1]))
        # Yarns follow the weave, so ends stick out along it rather than radially.
        lie = np.array(((0, -np.sign(root[1])), (-np.sign(root[0]), 0))[int(rng.random() < .35)], float)
        lie += rng.normal(0, .35, 2)
        lie /= np.hypot(*lie)
        length, width = rng.uniform(.0018, .0056), rng.uniform(.00016, .00026)
        dx, dy = x - root[0], y - root[1]
        t = np.clip((dx * lie[0] + dy * lie[1]) / length, 0, 1)
        bend = rng.normal(0, .22) * length * t * t
        off = np.abs(-(dx - lie[0] * length * t) * lie[1] + (dy - lie[1] * length * t) * lie[0] - bend)
        far = np.hypot(dx - lie[0] * length * t, dy - lie[1] * length * t)
        yarn = np.clip(1 - np.maximum(off, far - np.abs(bend)) / width, 0, 1)
        cover = np.maximum(cover, smoothstep(0, .35, yarn))
        crown = np.maximum(crown, np.sqrt(yarn))
    return cover, crown


def paint():
    """Linear color with straight alpha, packed time/roughness/metalness, and height in metres."""
    width, height = SIZE
    v, u = np.mgrid[0:height, 0:width].astype(np.float64)
    x = ALONG[0] + (v + .5) / height * (ALONG[1] - ALONG[0])
    y = AROUND[0] + (u + .5) / width * (AROUND[1] - AROUND[0])
    c, s = np.cos(TILT), np.sin(TILT)
    broad, fine = _noise(x, y, .010, 4, 1), _noise(x, y, .0022, 3, 2)
    grain = _noise(x, y, .0007, 2, 3)
    along, across = c * x + s * y, -s * x + c * y + .0011 * broad

    # Lens-shaped gash with ragged lips, inside a longer tear in the cloth.
    span = np.clip(1 - (along / LENGTH) ** 2, 0, 1)
    gape = GAPE * span ** .8 * (1 + .55 * broad + .40 * fine)
    inside = gape - np.abs(across)
    outside = np.where(np.abs(along) < LENGTH, -inside, np.hypot(np.abs(along) - LENGTH, across))
    tear = (LENGTH * 1.32, .0118)
    hole = np.hypot(along / tear[0], across / tear[1]) + .24 * broad + .13 * fine
    open_ = smoothstep(1.02, .96, hole)

    # Skin, bruised and smeared, darkening into split flesh.
    color = _mix(np.broadcast_to(SKIN, (*x.shape, 3)) * (1 + .10 * fine + .06 * grain)[..., None], RAW, smoothstep(.0085, .0012, outside))
    smear = np.clip(smoothstep(-.60, .30, broad + .5 * fine) * .85 + smoothstep(.006, .001, outside), 0, 1)
    color = _mix(color, FRESH, smear * .93)
    fibres = .5 + .5 * np.sin(across * 5200 + 3 * broad + along * 260)
    color = _mix(color, FLESH * (.55 + .75 * fibres)[..., None], smoothstep(0, .0007, inside))
    color = _mix(color, DEEP, smoothstep(.0009, .0030, inside + .0006 * fine))
    lip = np.exp(-((outside - .0006) / .0011) ** 2)
    relief = .0004 * lip * (1 + broad) - .0016 * smoothstep(0, .0028, inside) + .00022 * fibres * (inside > 0) + .00026 * fine * (1 - .5 * lip) + .00010 * grain
    rough = .54 - .16 * smear + .16 * fine + .05 * grain
    rough = np.where(inside > 0, .30 + .14 * fibres, rough)
    alpha = open_.copy()
    time = np.full_like(x, .02)

    # Cloth edge: a dark, blood-wet border that turns up around the tear.
    hem = np.exp(-((hole - 1.05) / .085) ** 2)
    relief += .0014 * hem + .00012 * hem * np.sin(x * 9000) * np.sin(y * 9000)
    reach = np.hypot(x * .92, np.where(y < 0, y * .62, y * 1.12))
    stain = smoothstep(.0345, .0190, reach + .0072 * broad + .0028 * fine)
    cloth = 1 - open_
    # Fresh blood still sits on the cloth in patches around the tear.
    pooled = smoothstep(.0215, .0120, reach + .0085 * broad + .0050 * fine)
    weave = .82 + .18 * np.sin(x * 7600) * np.sin(y * 7600)
    color = np.where((cloth > .5)[..., None], _mix(np.broadcast_to(SOAKED, color.shape), FRESH * .62, pooled) * (weave * (1 + .35 * fine))[..., None], color)
    rough = np.where(cloth > .5, .66 - .26 * pooled + .12 * fine, rough)
    alpha = np.maximum(alpha, cloth * stain * .96)
    time = np.where(cloth > .5, np.clip(.04 + .50 * (reach / .032) ** 1.3 + .10 * broad, 0, 1), time)
    shadow = np.exp(-(np.clip(.98 - hole, 0, 1) / .085) ** 2) * open_
    color *= (1 - .62 * shadow)[..., None]

    # Runs: thin films with a heavy bead leading, wandering down the near side.
    for start, length, half, delay in RUNS:
        fall = -(y + .002)
        at = np.clip(fall, 0, length)
        t = at / length
        line = np.full_like(at, start)
        path = start + (.0052 * _noise(line, at, .017, 3, 5) + .0008 * _noise(line, at, .004, 2, 6)) * np.clip(at / .008, 0, 1)
        radius = half * ((1 - .52 * t ** .7) * (1 + .55 * _noise(line, at, .0075, 2, 7)) + .85 * np.exp(-((1 - t) * length / .0024) ** 2))
        d = np.hypot(x - path, fall - at) - np.maximum(radius, .0003)
        # They spill over the lower lip, never across the gash itself.
        wet = smoothstep(.00030, -.00025, d) * smoothstep(-.0002, .0016, outside)
        dome = np.sqrt(np.clip(-d / np.maximum(radius, 1e-5), 0, 1))
        color = _mix(color, FRESH * (1.25 - .75 * dome)[..., None], wet)
        rough = rough + (.20 - rough) * wet
        relief += wet * dome * .00085
        time = np.where(wet > .5, np.clip(delay + (1 - delay) * t, .03, 1), time)
        alpha = np.maximum(alpha, wet)

    cover, crown = _threads(x, y, tear)
    color = _mix(color, _mix(THREAD * (.55 + .6 * crown)[..., None], FRESH, np.clip(.62 + .4 * broad, 0, .92)), cover)
    rough = rough + (.7 - rough) * cover
    relief += .0007 * crown
    alpha = np.maximum(alpha, cover * smoothstep(1.5, 1.2, hole))

    # Nothing may touch the border of the patch.
    rim = np.minimum(np.minimum(u, width - 1 - u) / 14, np.minimum(v, height - 1 - v) / 14)
    alpha *= smoothstep(0, 1, rim)
    packed = np.stack([time, np.clip(rough, .07, 1), np.zeros_like(x)], -1)
    return np.concatenate([np.clip(color, .0004, .8), alpha[..., None]], -1), packed, relief
