"""Original compact 9mm pistol can with a visible booster, not a scaled rifle can."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import can
from reflectance import STEEL

root, out = can.begin('SUPPRESSOR9MM', '.cache/blender/attachments/compact-9mm')
coat = can.material('Compact 9mm | graphite ceramic', (.035, .039, .044), .61)
steel = can.material('Booster | nitrided piston', (.064, .070, .077), .32)
edge = can.material('Booster | machined collars', STEEL, .4, 1)


def tube(name, rear, front, radius, inner, mat):
    # Shade the outer and bore walls; the end faces stay flat.
    return can.lathe(name, [(rear, radius), (front, radius), (front, inner), (rear, inner)],
                     mat, root, sides=64, smooth=(0, 2))


# The stepped rear piston, exposed waist and fluted booster collar distinguish
# this moving-barrel mount from the long SRD762Ti direct-thread rifle exterior.
tube('Piston | rear seating sleeve', 0, .009, .0085, .00705, steel)
tube('Piston | exposed waist', .009, .018, .0078, .00705, steel)
tube('Booster | rear retaining ring', .008, .010, .010, .00705, edge)
tube('Booster | housing', .018, .033, .0115, .0052, coat)
can.ring('Booster | radial grip', 12, .0115, .0255, (.0015, .011, .0015), steel, root)
tube('Can | rear shoulder', .033, .037, .0132, .0052, edge)
tube('Can | compact body', .037, .130, .014, .0052, coat)
for y in (.041, .119, .127):
    tube('Can | circumferential seam', y, y+.0006, .0142, .01395, steel)
tube('Endcap | service ring', .130, .135, .0136, .0052, steel)
tube('Endcap | recessed bore', .133, .134, .007, .0052, coat)
# Real 10.4 mm opening: verify an unobstructed 10.2 mm gauge, including booster.
can.assert_clear('9mm', (0, .0025, .0051), .135)
can.export(root, out, 'suppressor9mm', .135)
