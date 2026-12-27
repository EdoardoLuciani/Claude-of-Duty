"""M4 finishes: hard-coat receivers, the RIS II's brown "FDE" anodizing, phosphate steel and moulded furniture."""
from m4.geometry import GUARD_FRONT
from reflectance import ALUMINUM
from weapon_kit.finishes import BLACK, NYLON, bright, cartridge, checkered, coated, copper, moulded, painted, phosphate, rubber, sight

FDE, DRY_FILM, OLIVE = (.066, .046, .031), (.054, .056, .059), (.044, .054, .022)
PORT, MUZZLE = (18, 66, 85), (0, 535, 75)    # soot sources in asset millimetres
# Magazines and barriers chip the well's lip and front corner first.
WELL = [((0, 112, 14), 24, .8), ((0, 78, 5), 24, .7), ((0, 45, -1), 22, .7)]


def build_materials(shop):
    makers = {
        'anodized': lambda inks: coated(BLACK, .46, dust=.14, inks=inks, soot=[(PORT, 34, .4)], knocks=WELL),
        'fde': lambda inks: coated(FDE, .50, grain=.4, dust=.22, inks=inks, knocks=[((0, -GUARD_FRONT, 75), 30, .5)]),
        'polymer': lambda inks: moulded(NYLON, .60, inks=inks),
        'grip': lambda inks: checkered(NYLON, ((0, .81, .59), (0, .81, -.59)), 1.9),
        'rubber': lambda inks: rubber(),
        'steel': lambda inks: phosphate(.50, .7, [(MUZZLE, 40, .7)], inks),
        'sight': lambda inks: sight(),
        'burnished': lambda inks: bright((.46, .455, .45), .30, soot=[(PORT, 30, .35)]),
        'magmat': lambda inks: coated(DRY_FILM, .52, ALUMINUM, scuff=.6, grain=.2, dust=.18, edge=.3, inks=inks,
                                      knocks=[((0, 125, -88), 26, .8), ((0, 70, -103), 22, .8)]),
        'brass': lambda inks: cartridge(),
        'copper': lambda inks: copper(),
        'follower': lambda inks: moulded(OLIVE, .55),
        'paint': lambda inks: painted((.035, .49, .012), .7),
    }
    return {name: shop.finish(name, make) for name, make in makers.items()}
