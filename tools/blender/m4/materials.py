"""M4 finishes: worn hard-coat receivers, an FDE rail, phosphate steel and moulded furniture."""
from reflectance import ALUMINUM, BRASS, COPPER, STEEL
from weapon_kit.finishes import BLACK, NYLON, PHOSPHATE, bright, cartridge, checkered, coated, moulded, painted, rubber

FDE, DRY_FILM, OLIVE = (.190, .122, .068), (.105, .110, .113), (.060, .072, .036)
PORT, MUZZLE = (21, 52, 78), (0, 535, 75)    # soot sources in asset millimetres


def build_materials(shop):
    makers = {
        'anodized': lambda inks: coated(BLACK, .43, wear=.42, scuff=.55, dust=.16, inks=inks, soot=[(PORT, 34, .55)]),
        'fde': lambda inks: coated(FDE, .52, wear=.50, scuff=.6, grain=.5, thin=1.35, dust=.42, inks=inks),
        'polymer': lambda inks: moulded(NYLON, .60, wear=.55, inks=inks),
        'grip': lambda inks: checkered(NYLON, ((0, .81, .59), (0, .81, -.59)), 1.9),
        'rubber': lambda inks: rubber(),
        'steel': lambda inks: coated(PHOSPHATE, .50, STEEL, wear=.62, scuff=.5, grain=.8, bare=.28, thin=2.2, dust=.2,
                                     inks=inks, soot=[(MUZZLE, 40, .9)]),
        'sight': lambda inks: coated(PHOSPHATE, .62, STEEL, wear=.05, scuff=.1, grain=.5, polish=.04, dust=.1),
        'burnished': lambda inks: bright((.46, .455, .45), .30, soot=[(PORT, 30, .35)]),
        'magmat': lambda inks: coated(DRY_FILM, .50, ALUMINUM, wear=.5, scuff=.9, grain=.2, thin=1.4, dust=.35,
                                      edge=.3, inks=inks),
        'brass': lambda inks: cartridge(BRASS),
        'copper': lambda inks: cartridge(COPPER, .3, name='copper'),
        'follower': lambda inks: moulded(OLIVE, .55),
        'paint': lambda inks: painted((.035, .49, .012), .7),
    }
    return {name: shop.finish(name, make) for name, make in makers.items()}
