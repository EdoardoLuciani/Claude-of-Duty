"""The three soldiers: palettes and what each one wears. Colors are linear reflectance."""
import numpy as np

import gear
import hands
import head
import rifle
from rig import unit
from uniform import uniform

SKIN = dict(skin=(.40, .235, .155), hair=(.022, .014, .009), iris=(.09, .06, .035))
LOOKS = {
    'vanguard': dict(
        SKIN, bulk=1., bloused=True, scale=1.25, dust=.25, beard=.6, helmet='cover', weapon='carbine', knuckles=False, heavy=False, sling=.030,
        trousers=[(.235, .175, .105), (.165, .150, .080), (.105, .098, .052), (.270, .215, .140), (.095, .062, .034), (.055, .052, .030), (.36, .30, .20)],
        patch_field=(.09, .075, .05), badge='bar', badge_color=(.30, .25, .17), gear=(.165, .118, .068), hard=(.12, .092, .058),
        glove=(.10, .080, .050), palm=(.055, .042, .028), boot=(.190, .130, .075), sole=(.045, .036, .026),
        furniture=(.150, .110, .066), magazine=(.130, .098, .060), scarf=(.215, .165, .105), weave=(.15, .115, .07),
        headset=(.075, .070, .045), frame=(.030, .028, .024), lens=(.020, .014, .008)),
    'irregular': dict(
        SKIN, bulk=.94, bloused=False, scale=1.3, dust=.4, beard=1., weapon='ak', knuckles=False, heavy=False, sling=.020,
        trousers=[(.085, .080, .040), (.058, .066, .030), (.030, .040, .017), (.120, .098, .055), (.050, .032, .017), (.017, .019, .011), (.16, .135, .08)],
        shirt=(.200, .165, .115), patch_field=(.17, .14, .10), badge='bar', badge_color=(.14, .12, .09), gear=(.085, .082, .045), hard=(.05, .05, .04),
        glove=(.045, .043, .032), palm=(.060, .040, .022), boot=(.095, .060, .034), sole=(.03, .024, .018),
        scarf=(.38, .35, .29), weave=(.045, .05, .035), wrap=(.060, .062, .036), lens=(.008, .008, .010)),
    'breacher': dict(
        SKIN, bulk=1.06, bloused=True, scale=1.1, dust=.2, beard=.5, helmet='paint', weapon='carbine', knuckles=True, heavy=True, sling=.034,
        trousers=[(.095, .100, .108), (.070, .075, .083), (.036, .039, .045), (.140, .146, .155), (.022, .024, .028), (.012, .013, .016), (.21, .215, .225)],
        patch_field=(.04, .042, .046), badge='diamond', badge_color=(.32, .05, .035), gear=(.060, .063, .068), hard=(.030, .031, .034),
        glove=(.028, .029, .032), palm=(.016, .016, .017), boot=(.024, .024, .026), sole=(.014, .014, .014),
        furniture=(.030, .031, .034), magazine=(.026, .027, .029), scarf=(.020, .021, .024), shell=(.075, .079, .086),
        headset=(.030, .031, .034), frame=(.022, .022, .024), lens=(.010, .014, .020)),
}
LOOKS['irregular'].update(skin=(.33, .185, .115))
BACK = np.pi


def _worn(form, look, name, angle, y, half, seed, **options):
    """A pouch seated on the body at `angle` around it, resting on whatever is `lift` thick."""
    lift = options.pop('lift', .015)
    outward = np.array([np.sin(angle), 0, np.cos(angle)])
    at = form.seat(np.array([[0, y, 0]]) + outward * .22, lift + half[2], 8)[0]
    at[1] = y
    normal = form.gradient(at[None])[0] * [1, 0, 1]
    shade = 1 + .10 * np.sin(seed * 2.4)
    options.setdefault('color', np.asarray(look['gear']) * shade)
    return lambda: gear.pouch(name, at, half, look, seed, gear.yaw(np.arctan2(*unit(normal)[[0, 2]])), **options)


def _front(look, name, x, y, half, seed, lift=0., **options):
    """A pouch on the curved front plate."""
    axes = gear.yaw(1.6 * x)
    at = np.array([x, y, .1625 + lift - .8 * x * x]) + axes[2] * (half[2] + .001)
    return lambda: gear.pouch(name, at, half, look, seed, axes, color=np.asarray(look['gear']) * (1 + .08 * np.sin(seed * 1.9)), **options)


def _hands(look):
    return [lambda: hands.glove('R', look, 201), lambda: hands.glove('L', look, 202), lambda: hands.boot(look, 203), lambda: rifle.rifle(look, 204)]


def parts(name, body, form):
    """Independent jobs; each returns one part or a list of them."""
    look = LOOKS[name]
    seed = 1000 * (1 + list(LOOKS).index(name))
    jobs = uniform(look, seed, body, form) + head.head(name, look, seed + 100) + _hands(look)
    jobs += [lambda: gear.belt(look, form, seed + 300), lambda: gear.sling(look, form, seed + 301)]

    def worn(*args, **options):
        return _worn(form, look, *args, **options)
    if name == 'irregular':
        jobs += [lambda: gear.chest_rig(look, form, seed + 310)]
        for i, angle in enumerate((-.62, 0, .62)):
            jobs.append(worn(f'Ammo{i}', angle, 1.208, (.041, .078, .019), seed + 320 + i, lift=.017, triangles=170))
        jobs += [worn('Grenades', 1.28, 1.215, (.030, .045, .020), seed + 330, lift=.016), worn('Satchel', 1.45, .885, (.075, .085, .032), seed + 331, lift=.012, triangles=190),
                 worn('Canteen', -2.1, .930, (.048, .070, .030), seed + 332, lift=.012), worn('Pack', BACK, 1.275, (.125, .150, .046), seed + 333, lift=.016, triangles=320),
                 worn('PackPocket', BACK, 1.215, (.090, .068, .020), seed + 334, lift=.112, style='zip', triangles=170)]
        return jobs
    heavy = look['heavy']
    jobs += [lambda: gear.carrier(look, form, seed + 310), lambda: gear.knee_pad(look, form, seed + 311), lambda: gear.holster(look, form, seed + 312),
             lambda: gear.ptt(look, form, seed + 313), lambda: gear.radio(look, seed + 314, (.163 if heavy else .158, 1.262, .040), gear.yaw(1.35))]
    lift = .009 if heavy else 0
    for i, x in enumerate((-.079, 0, .079)):
        jobs.append(_front(look, f'Mag{i}', x, 1.196, (.0355, .066, .0165), seed + 320 + i, lift, style='flap' if heavy else 'open', inserts=0 if heavy else 1))
    jobs += [worn('Ifak', -2.45, .965, (.062, .050, .030), seed + 330, style='zip'), worn('Dump', 2.35, .930, (.062, .076, .024), seed + 331),
             worn('Utility', 1.35, .955, (.045, .055, .026), seed + 332, style='zip'), worn('PistolMagA', .62, .960, (.017, .042, .013), seed + 333, style='open', triangles=90),
             worn('PistolMagB', .92, .960, (.017, .042, .013), seed + 334, style='open', triangles=90),
             worn('BackPanel', BACK, 1.290, (.098, .125, .026) if not heavy else (.110, .130, .038), seed + 335, lift=.036 + lift, style='zip', triangles=260)]
    if heavy:
        jobs += [lambda: gear.groin_flap(look, form, seed + 340), lambda: gear.shoulder_pad(look, form, seed + 341),
                 worn('Charge', -1.35, 1.255, (.040, .062, .024), seed + 342, lift=.024)]
    return jobs
