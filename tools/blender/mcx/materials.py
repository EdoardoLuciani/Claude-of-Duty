"""MCX finishes: Elite Concrete receivers, black controls, moulded furniture and a smoked magazine."""
from weapon_kit.finishes import BLACK, NYLON, bright, cartridge, coated, copper, moulded, phosphate, rubber, sight, smoked, stippled

CONCRETE, SMOKE = (.077, .079, .081), (.052, .039, .034)
PORT, MUZZLE = (-6, -26, 12), (310, 0, 9)    # soot sources in asset millimetres


def build_materials(shop):
    makers = {
        'coating': lambda inks: coated(CONCRETE, .50, grain=.4, thin=1.3, dust=.2, inks=inks, soot=[(PORT, 32, .35)],
                                       knocks=[((37, 0, -58), 20, .55)]),
        'anodized': lambda inks: coated(BLACK, .46, dust=.14, inks=inks),
        'steel': lambda inks: phosphate(.46, .6, [(MUZZLE, 42, .7)], inks),
        'sight': lambda inks: sight(),
        'burnished': lambda inks: bright((.46, .455, .45), .30, inks=inks, soot=[(PORT, 26, .35)]),
        'polymer': lambda inks: moulded(NYLON, .60, inks=inks),
        'stipple': lambda inks: stippled(NYLON),
        'rubber': lambda inks: rubber(),
        'brass': lambda inks: cartridge(),
        'copper': lambda inks: copper(),
        'smoke': lambda inks: smoked(SMOKE, inks=inks),
    }
    return {name: shop.finish(name, make) for name, make in makers.items()}
