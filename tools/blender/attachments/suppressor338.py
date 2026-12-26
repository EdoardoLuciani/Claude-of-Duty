"""SIG SAUER SRD338Ti-QD precision-rifle can."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from attachments.kit import Attachment, block, revolve
from attachments.srd762ti import GRAPHITE, TITANIUM, address, welds
from weapon_kit.finishes import CARBON, CUT, coated

LENGTH, BORE = 280, 5.6
SEGMENT = 48.3
RUBBED = [((x, y, z), 12, .6) for x, y, z in ((-20, 270, 14), (20, 268, -10), (-24, 58, 8), (24, 200, 6), (8, 130, 24))]


if __name__ == '__main__':
    a = Attachment('suppressor338', 1024, {
        'graphite': lambda inks: coated(tuple(c * 1.1 for c in GRAPHITE), .56, TITANIUM, wear=.30, scuff=.6, grain=.45, thin=1.5, dust=.12,
                                        inks=inks, knocks=RUBBED, soot=[((0, LENGTH, 0), 10, .9)]),
        'steel': lambda inks: coated((.018, .019, .020), .48, wear=.4, scuff=.5, dust=.12, inks=inks, edge=.6),
        'bore': lambda inks: coated(CARBON, .8, TITANIUM, dust=0),
    }, {'Blast': .25, 'QD': 1.4, 'Shoulder': 1.3})
    a.add('QD collar', revolve([(0, 12), (0, 19.6), (1, 20.6), (9, 20.6), (10, 19.6), (10, 12)], 40, closed=True), 'steel', .3)
    a.knurl('QD collar', 1.8, 8.2, 20.5, 72, .35)
    # The spring latch that locks the collar, on the shooter's left.
    a.add('QD latch', block((-22.6, 1.4, -5), (-17, 12.6, 5)), 'steel', .9)
    a.rows('QD latch', (-22.6, 7, 0), (-1, 0, 0), (0, 0, 1), 6, 1.5, (.7, 7.4), .5, round=.1)
    a.add('Shoulder', revolve([(9.5, 12), (9.5, 17.4), (16, 17.4), (19, 18.4), (34, 23.8), (38, 24.8), (41, 25), (66, 25), (66, 23), (24, 12)],
                              48, closed=True), 'graphite', .3)
    a.add('Step ring', revolve([(65.5, 23), (65.5, 24.2), (68.6, 24.2), (68.6, 23)], 40, closed=True), 'graphite')
    a.add('Baffles', revolve([(68.4, 24.45), (68.4 + SEGMENT, 24.45)], 40, caps=(False, False)), 'graphite')
    a.sleeve('Baffles', welds(68.4, 68.4 + SEGMENT, 4, 24.5, .22), 96, round=.5)
    for i in range(1, 4):
        a.repeat(f'Baffles {i}', 'Baffles', (0, i * SEGMENT, 0), (0, i * 81, 0))
    # The baffles are only a skin; without this wall the bore looks out through them.
    a.add('Blast liner', revolve([(68.2, 23.3), (68.2, 23.9), (261.5, 23.9), (261.5, 23.3)], 40, closed=True), 'bore')
    a.add('End cap', revolve([(261, 22.5), (261, 24.7), (272, 24.7), (275.4, 24.0), (278, 22.4), (279.6, 19.8), (LENGTH, 17), (LENGTH, 6.6), (279.2, BORE),
                              (262, BORE), (262, 22.5)], 48, closed=True), 'graphite')
    a.add('Blast baffle', revolve([(244, 23), (260, 6), (261.4, 6), (246, 23.4)], 24, closed=True), 'bore')
    rows = ['SIG SAUER, INC.', 'EXETER, NH, USA', 'SRD338TI-QD', '.338LM', 'SN: 61A007452', 'LIVE FREE OR DIE']
    for side in (-1, 1):
        a.art('Shoulder', address(rows), (side * 23, 51, 10), (side, 0, .45), (0, 0, 1), CUT, depth=-1.4, reach=9)
    a.finish(SOCKET_mount=(0, 0, 0), SOCKET_muzzle=(0, LENGTH, 0))
    a.clear_bore(5.3, LENGTH)
