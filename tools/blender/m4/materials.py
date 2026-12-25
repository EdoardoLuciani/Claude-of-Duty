"""M4 finishes: hard-coat receivers, the RIS II's brown "FDE" anodizing, phosphate steel and moulded furniture."""
from reflectance import ALUMINUM, BRASS, COPPER, STEEL
from weapon_kit.finishes import BLACK, NYLON, PHOSPHATE, bright, cartridge, checkered, coated, moulded, painted, rubber

FDE, DRY_FILM, OLIVE = (.066, .046, .031), (.054, .056, .059), (.044, .054, .022)
PORT, MUZZLE = (21, 52, 78), (0, 535, 75)    # soot sources in asset millimetres
# Magazines and barriers chip the well's lip and front corner first.
WELL = [((0, 99, 14), 24, .8), ((0, 66, 6), 24, .7), ((0, 45, 4), 22, .7)]


def build_materials(shop):
    makers = {
        'anodized': lambda inks: coated(BLACK, .46, dust=.14, inks=inks, soot=[(PORT, 34, .4)], knocks=WELL),
        'fde': lambda inks: coated(FDE, .50, grain=.4, dust=.22, inks=inks, knocks=[((0, 440, 75), 30, .5)]),
        'polymer': lambda inks: moulded(NYLON, .60, inks=inks),
        'grip': lambda inks: checkered(NYLON, ((0, .81, .59), (0, .81, -.59)), 1.9),
        'rubber': lambda inks: rubber(),
        'steel': lambda inks: coated(PHOSPHATE, .50, STEEL, grain=.7, bare=.28, thin=1.6, dust=.14, inks=inks, soot=[(MUZZLE, 40, .7)]),
        'sight': lambda inks: coated(PHOSPHATE, .62, STEEL, wear=.05, scuff=.1, grain=.5, polish=.04, dust=.1),
        'burnished': lambda inks: bright((.46, .455, .45), .30, soot=[(PORT, 30, .35)]),
        'magmat': lambda inks: coated(DRY_FILM, .52, ALUMINUM, scuff=.6, grain=.2, dust=.18, edge=.3, inks=inks,
                                      knocks=[((0, 110, -88), 26, .8), ((0, 58, -98), 22, .8)]),
        'brass': lambda inks: cartridge(BRASS),
        'copper': lambda inks: cartridge(COPPER, .3, name='copper'),
        'follower': lambda inks: moulded(OLIVE, .55),
        'paint': lambda inks: painted((.035, .49, .012), .7),
    }
    return {name: shop.finish(name, make) for name, make in makers.items()}
