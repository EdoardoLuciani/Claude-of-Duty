"""MCX finishes: worn Elite Concrete receivers over black controls and moulded furniture."""
from reflectance import BRASS, COPPER, STEEL
from weapon_kit.finishes import BLACK, NYLON, PHOSPHATE, bright, cartridge, coated, moulded, painted, rubber, stippled

CONCRETE = (.080, .074, .066)
PORT, MUZZLE = (-6, -26, 12), (310, 0, 9)    # soot sources in asset millimetres


def build_materials(shop):
    makers = {
        'coating': lambda inks: coated(CONCRETE, .50, wear=.52, scuff=.6, grain=.45, thin=1.5, dust=.3, inks=inks,
                                       soot=[(PORT, 36, .6)]),
        'anodized': lambda inks: coated(BLACK, .43, wear=.46, scuff=.55, dust=.16, inks=inks),
        'steel': lambda inks: coated(PHOSPHATE, .46, STEEL, wear=.55, scuff=.5, grain=.6, bare=.28, thin=2.2, dust=.2,
                                     inks=inks, soot=[(MUZZLE, 42, .9)]),
        'sight': lambda inks: coated(PHOSPHATE, .62, STEEL, wear=.05, scuff=.1, grain=.5, polish=.04, dust=.1),
        'burnished': lambda inks: bright((.46, .455, .45), .30, inks=inks, soot=[(PORT, 26, .35)]),
        'polymer': lambda inks: moulded(NYLON, .60, wear=.55, inks=inks),
        'stipple': lambda inks: stippled(NYLON, 1.5),
        'rubber': lambda inks: rubber(),
        'brass': lambda inks: cartridge(BRASS),
        'copper': lambda inks: cartridge(COPPER, .3, name='copper'),
        'red': lambda inks: painted((.32, .025, .012), .62),
    }
    return {name: shop.finish(name, make) for name, make in makers.items()}
