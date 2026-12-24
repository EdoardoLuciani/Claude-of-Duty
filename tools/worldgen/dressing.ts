import * as THREE from 'three';

import type { Rng } from '../../src/core/rng.ts';
import type { Assembler } from './builder.ts';
import type { BuildingInfo } from './buildings.ts';
import {
  BOX,
  BOX_FINE,
  BOX_SOFT,
  BOX_THIN,
  IDENT,
  LL,
  rubbleMound,
  ryOf,
  stripedCloth,
  worldOf,
} from './kit.ts';
import { BUILDINGS, GATE, SET_PIECES, STREET } from './level/layout.ts';
import { ROOF_FIXTURES } from './level/roof-fixtures.ts';
import { placed } from './placement.ts';
import { groundY, isOpen } from './queries.ts';
import type { ClothOptions } from './util.ts';
import { catenaryTube, clothGeometry, driftBerm, keyedRng, overlapsRect } from './util.ts';

/**
 * WORLD — set dressing.
 *
 * Geometry makes a level; dressing makes it a *place*. This pass builds merged
 * ground wear, cloth, cables and other procedural micro-detail around the
 * explicitly authored props in level/placements/. Everything is authored in LEVEL
 * space and batched through the Assembler.
 */

const _m = new THREE.Matrix4();
const _box = new THREE.Box3();

// ================================================================== street ==
export function dressStreet(A: Assembler): void {
  marketStalls(A);
  overheadLines(A);
  facadeHangings(A);
  rubbleDust(A);
  streetRubble(A);
  streetFloor(A);
}

// --- the street floor -------------------------------------------------------
/**
 * The bottom third of every wide shot.
 *
 * A street is not a plane with a few crates on it: it is a floor with mass —
 * sand and swept rubble banked against every wall base, masonry spilling off the
 * kerb, polished ruts down the driving line, and enough at eye level in the
 * 10-30 m band to give the alley depth. The berms do double duty: they bury the
 * hard geometric line where wall meets ground, which otherwise reads as a
 * Z-fighting seam in every establishing shot.
 */
function streetFloor(A: Assembler): void {
  const { halfWidth: HW, kerb: KB, walkH: WH, zMin, zMax } = STREET;

  // ---- 0. the wall-to-ground junction ----
  // A facade that meets the pavement on a ruled line is the tell that says
  // "two boxes intersecting". Every real wall has a 15-25 cm band of splashed
  // dirt at its foot. It is drawn on the outer face of the building's PLINTH, in
  // the plinth's own material with the grime mask pinned high, so it reads as
  // staining on the concrete rather than as a stripe of mud geometry — and the
  // segment-by-segment height jitter keeps its top edge from ruling a second
  // straight line 20 cm up.
  for (const side of [-1, 1]) {
    const rng = keyedRng('street-junction', side);
    let z = zMin;
    while (z < zMax) {
      const seg = rng.range(0.5, 1.1);
      const cz = z + seg / 2;
      let host = null;
      for (const b of BUILDINGS) {
        // the facade that faces the street sits at |x| = kerb
        if (Math.abs(Math.abs(b.x) - b.w / 2 - KB) > 0.3) continue;
        if (Math.sign(b.x) !== side) continue;
        if (cz > b.z - b.d / 2 + 0.05 && cz < b.z + b.d / 2 - 0.05) {
          host = b;
          break;
        }
      }
      if (host) {
        const h = rng.range(0.15, 0.25);
        // the plinth stands 7 cm proud of the facade: stain ITS face, not the
        // render 7 cm behind it, or the band is buried and does nothing
        const px = side * (KB + 0.056);
        A.add(
          host.plinthKey ?? 'concrete',
          BOX_THIN(A),
          LL(IDENT, px, WH + h / 2 - 0.025, cz, 0, 0.034, h, seg * 0.99),
          { masks: [0.0, 1.0, 0.85] }
        );
        // and a low fillet of swept grit in the corner itself
        if (rng.float() < 0.75) {
          const g = driftBerm(rng, seg * 0.95, rng.range(0.16, 0.34), rng.range(0.04, 0.09), {
            nz: 3,
          });
          A.addOnce(
            'dirt',
            g,
            LL(
              IDENT,
              side * (KB - 0.04),
              WH - 0.012,
              cz,
              side > 0 ? Math.PI / 2 : -Math.PI / 2,
              1,
              1,
              1
            ),
            { masks: [0.1, 0.95, 0.7] }
          );
        }
      }
      z += seg;
    }
  }

  // ---- 1. drift berms banked against the building line, both sides ----
  for (const side of [-1, 1]) {
    const rng = keyedRng('street-berm', side);
    let z = zMin + 1;
    while (z < zMax - 2) {
      const len = rng.range(2.2, 6.5);
      const cz = z + len / 2;
      const x = side * (KB - 0.06);
      // Alley mouths and doorways stay clear: a berm across a door reads as a bug.
      if (isOpen(x - side * 0.5, cz, 0.05) && rng.float() < 0.96) {
        const h = rng.range(0.14, 0.42);
        const w = rng.range(0.6, 1.5);
        const g = driftBerm(rng, len, w, h);
        // ry = -PI/2 for the +X side puts the tall edge against the wall
        A.addOnce(
          rng.float() < 0.72 ? 'sand' : 'road_dust',
          g,
          LL(IDENT, x, WH - 0.02, cz, side > 0 ? Math.PI / 2 : -Math.PI / 2, 1, 1, 1),
          { masks: [0.15, 0.55, 0.45] }
        );
      }
      z += len + rng.range(0.1, 0.9);
    }
  }

  // ---- 2. the kerb line: sand spilling off the pavement into the gutter ----
  for (let i = 0; i < 70; i++) {
    const rng = keyedRng('street-kerb', i);
    const side = rng.float() < 0.5 ? -1 : 1;
    const cz = rng.range(zMin + 2, zMax - 2);
    const len = rng.range(1.2, 3.4);
    if (!isOpen(side * (HW + 0.4), cz, 0.05)) continue;
    const g = driftBerm(rng, len, rng.range(0.35, 0.8), rng.range(0.05, 0.14), { nz: 3 });
    A.addOnce(
      'sand',
      g,
      LL(IDENT, side * (HW + 0.12), 0.02, cz, side > 0 ? -Math.PI / 2 : Math.PI / 2, 1, 1, 1),
      {
        masks: [0.15, 0.5, 0.3],
      }
    );
  }

  // ---- 3. dust ridges thrown up between the wheel tracks ----
  // Laid in long overlapping runs so the line wanders instead of ruling a
  // straight edge down the middle of the frame.
  for (const side of [-1, 1]) {
    const rng = keyedRng('street-rut', side);
    let z = zMin + 2;
    while (z < zMax - 3) {
      const len = rng.range(5.0, 13.0);
      const x = side * rng.range(1.25, 1.95);
      const camber = (1 - (x / HW) ** 2) * 0.055 + 0.038;
      if (rng.float() < 0.6) {
        const dg = driftBerm(rng, len * 0.8, 0.3, 0.035, { nz: 3 });
        A.addOnce(
          'road_dust',
          dg,
          LL(IDENT, x - side * 0.42, camber + 0.004, z + len / 2, Math.PI / 2, 1, 1, 1),
          {
            masks: [0.1, 0.4, 0.2],
          }
        );
      }
      z += len + rng.range(0.5, 4.0);
    }
  }
}

// --- market stalls ----------------------------------------------------------
/** Modelled width of the `stall` prop. */
const STALL_WIDTH = 2.3;

function marketStalls(A: Assembler): void {
  const canopy = ['fabric_red', 'fabric_teal', 'fabric_cream'] as const;
  for (const stall of placed('stall')) {
    const rng = keyedRng('stall', stall.elements[12], stall.elements[14]);
    const width = STALL_WIDTH * rng.range(1.02, 1.16);
    const depth = rng.range(1.32, 1.6);
    const keys = [rng.pick(canopy), rng.pick(canopy)];
    const slack = rng.range(0.8, 1.5);
    stripedCloth(A, keys, LL(stall, 0, 2.02, 0, 0, 1, 1, 1, -Math.PI / 2), width, depth, {
      segY: 7,
      sag: 0.19 * slack,
      wrinkle: 0.028 * slack,
      bulge: 0.05 * slack,
      thickness: 0.0028,
      fray: 0.012,
      skipBand: rng.float() < 0.3 ? rng.int(0, 5) : -1,
      rng,
      masks: [0.35, rng.range(0.4, 0.7), 0.15],
    });
    stripedCloth(A, keys, LL(stall, 0, 1.86, 0), width, rng.range(0.24, 0.4), {
      segY: 3,
      sag: 0.06 * slack,
      wrinkle: 0.028 * slack,
      thickness: 0.0026,
      fray: 0.016,
      rng,
      masks: [0.4, rng.range(0.45, 0.75), 0.2],
    });
  }
}

// --- cables, laundry --------------------------------------------------------
/** Fit the upper seam to the actual rendered cable, including droop and sway. */
function laundryCloth(
  line: THREE.TubeGeometry,
  t: number,
  w: number,
  h: number,
  opts: ClothOptions
): THREE.BufferGeometry {
  const { path, tubularSegments: segments } = line.parameters;
  const a = path.getPointAt(0);
  const b = path.getPointAt(1);
  const span = Math.hypot(b.x - a.x, b.z - a.z);
  const yaw = Math.atan2(a.z - b.z, b.x - a.x);
  const point = new THREE.Vector3();
  const next = new THREE.Vector3();
  // TubeGeometry spaces its rings by arc length; interpolate between those rings.
  const onLine = (f: number): THREE.Vector3 => {
    const at = THREE.MathUtils.clamp(f, 0, 1) * segments;
    const i = Math.min(Math.floor(at), segments - 1);
    path.getPointAt(i / segments, point);
    path.getPointAt((i + 1) / segments, next);
    return point.lerp(next, at - i);
  };
  const centre = onLine(t).clone();
  const frame = LL(IDENT, centre.x, centre.y - h / 2, centre.z, yaw).clone();
  const inverse = frame.clone().invert();
  return clothGeometry(w, h, {
    ...opts,
    topEdge: (u): THREE.Vector3 =>
      onLine(t + ((u - 0.5) * w) / span)
        .clone()
        .applyMatrix4(inverse),
  }).applyMatrix4(frame);
}

function overheadLines(A: Assembler): void {
  for (const [x0, y0, z0, x1, y1, z1, sag] of SET_PIECES.cables) {
    const t = catenaryTube([x0, y0, z0], [x1, y1, z1], sag, 0.022, {
      seg: 14,
      radial: 4,
      jitter: 0.05,
    });
    A.addOnce('metal_dark', t, null, { masks: [0.4, 0.7, 0.2] });
    // a second, thinner line running with it — never one lonely wire
    const t2 = catenaryTube(
      [x0, y0 - 0.22, z0 + 0.18],
      [x1, y1 - 0.18, z1 + 0.2],
      sag * 1.12,
      0.014,
      { seg: 14, radial: 4, jitter: 0.06 }
    );
    A.addOnce('metal_dark', t2, null, { masks: [0.4, 0.7, 0.2] });
    A.put('insulator', x0, y0 + 0.06, z0);
    A.put('insulator', x1, y1 + 0.06, z1);
    // The paired lower span needs its own wall-mounted terminations too.
    A.put('insulator', x0, y0 - 0.16, z0 + 0.18);
    A.put('insulator', x1, y1 - 0.12, z1 + 0.2);
  }

  const SAG = 0.42;
  for (const [x0, y0, z0, x1, y1, z1] of SET_PIECES.laundry) {
    const rng = keyedRng('laundry', x0, y0, z0, x1, y1, z1);
    const line = catenaryTube([x0, y0, z0], [x1, y1, z1], SAG, 0.012, { seg: 12, radial: 4 });
    A.addOnce('metal_dark', line, null, { masks: [0.3, 0.6, 0.2] });
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    const n = Math.max(2, Math.round(len / 1.7));
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      if (rng.float() < 0.12) continue;
      const w = rng.range(0.72, 1.15);
      const h = rng.range(0.85, 1.45);
      const cloth = laundryCloth(line, t, w, h, {
        segX: 9,
        segY: 10,
        sag: rng.range(0.18, 0.3),
        wrinkle: rng.range(0.05, 0.085),
        rng,
        twist: rng.range(0.1, 0.2),
        bulge: 0.06,
        thickness: rng.range(0.0016, 0.003),
        fray: rng.range(0.01, 0.03),
        bow: x0 > 0 ? -1 : 1,
      });
      A.addOnce(rng.pick(['fabric_red', 'fabric_teal', 'fabric_cream', 'burlap']), cloth, null, {
        masks: [0.3, rng.range(0.4, 0.8), 0.2],
      });
    }
  }
}

// --- hanging rugs on facades ------------------------------------------------
function facadeHangings(A: Assembler): void {
  for (const [x, y, z, ry, w, h] of SET_PIECES.hangings) {
    const rng = keyedRng('hanging', x, y, z);
    // A rug on a facade is the biggest single piece of cloth in the frame, so it
    // is also the one that most obviously reads as a sheet of glass if it has no
    // thickness, no hem and no slack. Heavy gauge, deep folds, frayed bottom.
    const cloth = clothGeometry(w, h, {
      segX: 10,
      segY: 10,
      sag: rng.range(0.09, 0.15),
      wrinkle: rng.range(0.04, 0.07),
      rng,
      bulge: rng.range(0.05, 0.11),
      twist: rng.range(0.03, 0.1),
      thickness: rng.range(0.0026, 0.004),
      fray: rng.range(0.015, 0.035),
      bow: -1, // belly out into the street, not through the facade
    });
    A.addOnce(
      rng.pick(['fabric_red', 'fabric_teal', 'fabric_cream']),
      cloth,
      LL(IDENT, x, y, z, ry),
      {
        masks: [0.35, rng.range(0.42, 0.72), 0.2],
      }
    );
    // the rail it hangs from
    A.add('metal_rust', BOX_FINE(A), LL(IDENT, x, y + h / 2 + 0.06, z, ry, w + 0.2, 0.035, 0.035), {
      masks: [0.9, 0.5, 0.1],
    });
    // a second, smaller rug beside it, half-rolled
    if (rng.float() < 0.6) {
      const c2 = clothGeometry(w * 0.55, h * 0.7, {
        segX: 7,
        segY: 8,
        sag: 0.12,
        wrinkle: 0.06,
        rng,
        thickness: 0.0032,
        fray: 0.025,
        bow: -1,
      });
      A.addOnce(
        rng.pick(['fabric_red', 'fabric_cream']),
        c2,
        LL(IDENT, x - Math.sin(ry) * (w * 0.75), y - 0.25, z - Math.cos(ry) * (w * 0.75), ry),
        { masks: [0.4, 0.6, 0.25] }
      );
    }
  }
}

// --- rubble -----------------------------------------------------------------
function rubbleDust(A: Assembler): void {
  for (const [x, z, radius, count] of SET_PIECES.rubble) {
    const rng = keyedRng('rubble', x, z);
    const y = groundY(x, z);
    rubbleMound(A, rng, x, y, z, radius, count, { key: 'concrete' });
  }
}

function streetRubble(A: Assembler): void {
  for (const [x, z, radius, count] of SET_PIECES.streetRubble) {
    const rng = keyedRng('street-rubble', x, z);
    rubbleMound(A, rng, x, groundY(x, z), z, radius, count, {
      key: 'concrete_prop',
    });
  }
}

// =============================================================== buildings ==
/**
 * Facade services and roof clutter, driven by the anchors each building
 * returned while it was being generated.
 */
export function dressBuildings(A: Assembler, infos: BuildingInfo[]): void {
  for (const info of infos) dressBuilding(A, keyedRng('dress', info.spec.id), info);
  alleyLines(A);
}

function dressBuilding(A: Assembler, rng: Rng, info: BuildingInfo): void {
  const spec = info.spec;

  // ---- AC units, conduit and sat dishes hung off the open facades ----
  for (const wnd of info.windows) {
    const pm = wnd.pm;
    if (wnd.f === 0) continue;
    if (rng.float() < 0.34) {
      // beside the window, bracketed off the wall
      const dx = (rng.float() < 0.5 ? -1 : 1) * (wnd.w / 2 + 0.55);
      // condensate runs down the render below the unit: a narrow grime streak
      const runH = wnd.y - 1.1;
      if (runH > 0.5) {
        A.add(
          'plaster_sand',
          BOX_FINE(A),
          LL(pm, wnd.x + dx, wnd.y - 0.75 - runH / 2, -0.004, 0, 0.16, runH, 0.008),
          { masks: [0.0, 1.0, 0.75] }
        );
      }
    }
    // washing line strung across a balcony window
    if (rng.float() < 0.18) {
      const a = worldOf(pm, wnd.x - wnd.w / 2 - 0.1, wnd.y + 0.5, -0.12).slice();
      const b = worldOf(pm, wnd.x + wnd.w / 2 + 0.1, wnd.y + 0.45, -0.12).slice();
      const line = catenaryTube(a, b, 0.08, 0.008, { seg: 6, radial: 4 });
      A.addOnce('metal_dark', line, null, { masks: [0.3, 0.6, 0] });
      for (let i = 0; i < 2; i++) {
        const t = 0.3 + i * 0.4;
        const cloth = laundryCloth(line, t, rng.range(0.3, 0.5), rng.range(0.4, 0.7), {
          segX: 5,
          segY: 6,
          sag: 0.1,
          wrinkle: rng.range(0.04, 0.065),
          twist: 0.1,
          fray: 0.012,
          rng,
        });
        A.addOnce(rng.pick(['fabric_red', 'fabric_teal', 'fabric_cream']), cloth, null, {
          masks: [0.35, 0.6, 0.2],
        });
      }
    }
  }

  // ---- balconies get lived in ----
  for (const bal of info.balconies) {
    const pm = bal.pm;
    const rng = keyedRng('balcony-rug', spec.id, bal.side, bal.floor, bal.bay);
    // rug over the railing — instantly reads as inhabited
    if (rng.float() < 0.55) {
      const cloth = clothGeometry(rng.range(0.8, 1.4), rng.range(0.7, 1.1), {
        segX: 7,
        segY: 7,
        sag: 0.09,
        wrinkle: rng.range(0.04, 0.07),
        thickness: 0.0034,
        fray: rng.range(0.012, 0.03),
        rng,
      });
      const wp = worldOf(pm, bal.x + rng.range(-0.3, 0.3), bal.y + 0.95, -bal.d - 0.03);
      A.addOnce(
        rng.pick(['fabric_red', 'fabric_teal', 'fabric_cream']),
        cloth,
        LL(IDENT, wp[0], wp[1], wp[2], ryOf(pm) + Math.PI),
        { masks: [0.4, 0.55, 0.2], visualOnly: true }
      );
    }
  }

  // Fixtures follow the roof plate, including any setback.
  const roof = ROOF_FIXTURES[spec.id];
  if (!roof) return;
  const rs = info.roofSpec ?? spec;
  const roofY = info.roofY + 0.02;
  if (roof.line) {
    const [nearZ, farZ, garments] = roof.line;
    const a = [rs.x - rs.w / 2 + 0.4, roofY + 1.0, rs.z + nearZ];
    const b = [rs.x + rs.w / 2 - 0.4, roofY + 0.96, rs.z + farZ];
    const line = catenaryTube(a, b, 0.3, 0.01, { seg: 10, radial: 4 });
    A.addOnce('metal_dark', line, null, { masks: [0.3, 0.6, 0] });
    for (const sx of [-1, 1]) {
      A.add(
        'metal_rust',
        BOX_FINE(A),
        LL(
          IDENT,
          rs.x + sx * (rs.w / 2 - 0.4),
          roofY + 0.9,
          a[2] + (sx > 0 ? b[2] - a[2] : 0),
          0,
          0.06,
          1.8,
          0.06
        ),
        {
          masks: [0.9, 0.5, 0.1],
        }
      );
    }
    for (const [i, [key, w, h, sag, wrinkle, twist, fray, seed, grime]] of garments.entries()) {
      const cloth = laundryCloth(line, (i + 0.5) / garments.length, w, h, {
        segX: 7,
        segY: 8,
        sag,
        wrinkle,
        twist,
        fray,
        seed,
      });
      A.addOnce(key, cloth, null, { masks: [0.3, grime, 0.2] });
    }
  }

  const hole = spec.stairHoles?.[info.floorY.length];
  for (const [x, z, h, yaw] of roof.aerials ?? []) {
    const px = rs.x + x;
    const pz = rs.z + z;
    _box.min.set(px - 0.5, roofY, pz - 0.5);
    _box.max.set(px + 0.5, roofY, pz + 0.5);
    if (hole && overlapsRect(_box, hole, 1.2))
      throw new Error(`[world] ${spec.id} roof aerial blocks stair access`);
    A.putS('aerial_mast', px, roofY, pz, 0, 1, h, 1);
    A.put('aerial_head', px, roofY + h - 0.12, pz, yaw);
    if (h > 2) A.put('aerial_head', px, roofY + h * 0.66, pz, yaw + 1.9, 0.75);
  }
}

/** Cables and washing lines strung across the alleys between buildings. */
function alleyLines(A: Assembler): void {
  const spans = [
    [-6.6, 5.0, 21.0, -6.6, 5.4, 24.0],
    [-6.6, 4.2, -9.0, -6.6, 4.6, -11.5],
    [7.0, 4.6, 2.5, 7.0, 4.2, 6.6],
    [7.0, 5.6, -16.0, 7.0, 5.2, -20.0],
    [-8.0, 6.4, 20.6, -8.0, 6.0, 23.8],
    [8.6, 6.2, 2.2, 8.6, 5.8, 7.2],
  ];
  for (const [x0, y0, z0, x1, y1, z1] of spans) {
    const rng = keyedRng('alley-line', x0, y0, z0, x1, y1, z1);
    const t = catenaryTube([x0, y0, z0], [x1, y1, z1], 0.5, 0.016, {
      seg: 10,
      radial: 4,
      jitter: 0.04,
    });
    A.addOnce('metal_dark', t, null, { masks: [0.4, 0.7, 0.2] });
    const n = rng.int(2, 4);
    for (let i = 0; i < n; i++) {
      const f = (i + 0.5) / n;
      const cloth = laundryCloth(t, f, rng.range(0.45, 0.8), rng.range(0.5, 1.0), {
        segX: 6,
        segY: 8,
        sag: rng.range(0.12, 0.22),
        wrinkle: rng.range(0.045, 0.075),
        twist: rng.range(0.08, 0.18),
        fray: rng.range(0.01, 0.025),
        rng,
      });
      A.addOnce(rng.pick(['fabric_red', 'fabric_teal', 'fabric_cream', 'burlap']), cloth, null, {
        masks: [0.3, rng.range(0.4, 0.8), 0.2],
      });
    }
  }
}

// ================================================================ the gate ==
/**
 * The street terminator at the south end of the vista: two gatehouse blocks at different
 * heights, a tower over the east one, and an arched span between them that shows sky and the
 * street behind. +Z is the face every street view sees.
 */
export function buildGate(A: Assembler): void {
  const rng = keyedRng('gate');
  const { z, depth, span, height, bodyH, xL0, xL1, hL, xR0, xR1, hR, eastProud, hT } = GATE;
  const front = z + depth / 2;
  const box = (
    key: string,
    [x, y, zc]: number[],
    [w, h, d]: number[],
    masks: [number, number, number],
    rz = 0
  ): void => void A.add(key, BOX(A), LL(IDENT, x, y, zc, 0, w, h, d, 0, rz), { masks });

  /** Coping and an uneven row of merlons along a wall top. */
  const parapet = (key: string, x0: number, x1: number, y: number, zc: number, d: number): void => {
    const w = x1 - x0 + 0.06; // proud of the ends, or it fights a tower standing on it
    box('concrete', [(x0 + x1) / 2, y + 0.07, zc], [w, 0.14, d + 0.3], [0.85, 0.4, 0.15]);
    const n = Math.round((x1 - x0) / 1.5);
    const pitch = (x1 - x0) / n;
    for (let i = 0; i < n; i++) {
      const h = rng.range(0.35, 1.1);
      const x = x0 + pitch * (i + rng.range(0.42, 0.58));
      box(key, [x, y + 0.14 + h / 2, zc + d * 0.2], [pitch * 0.62, h, d * 0.45], [0.55, 0.45, 0.2]);
    }
  };

  /** One block from `y0` to `y1`: body, corner pilasters, cornice, windows and parapet. */
  const block = (
    key: string,
    [x0, x1]: number[],
    [y0, y1]: number[],
    proud: number,
    windows: [x: number, y: number, w: number, h: number][]
  ): void => {
    const cx = (x0 + x1) / 2;
    const w = x1 - x0;
    const d = depth + proud;
    const zc = z + proud / 2;
    const zf = front + proud;
    box(key, [cx, (y0 + y1) / 2, zc], [w, y1 - y0, d], [0.45, 0.6, 0.35]);
    for (const s of [-1, 1])
      box(
        key,
        [cx + s * (w / 2 - 0.3), (y0 + y1) / 2, zf + 0.15],
        [0.6, y1 - y0, 0.34],
        [0.6, 0.5, 0.25]
      );
    box('concrete', [cx, y1 - 0.22, zc + 0.2], [w + 0.5, 0.3, d + 0.66], [0.8, 0.45, 0.2]);
    if (y0 === 0) {
      box('concrete', [cx, 0.4, zc], [w + 0.24, 0.8, d + 0.26], [0.6, 0.85, 0.55]);
      box('concrete', [cx, y1 * 0.46, zf + 0.11], [w + 0.18, 0.16, 0.3], [0.8, 0.5, 0.25]);
    }
    for (const [x, y, ww, h] of windows) {
      box('window_void', [x, y, zf], [ww, h, 0.04], [0.15, 0.95, 1]);
      for (const s of [-1, 1]) {
        box(
          'concrete',
          [x, y + s * (h / 2 + 0.1), zf + 0.1],
          [ww + 0.5, 0.2, 0.36],
          [0.7, 0.5, 0.25]
        );
        box(
          'concrete_dark',
          [x + s * (ww / 2 + 0.07), y, zf + 0.08],
          [0.14, h, 0.2],
          [0.3, 0.8, 0.8]
        );
      }
    }
    parapet(key, x0, x1, y1, zc, d);
  };

  const cxL = (xL0 + xL1) / 2;
  const cxR = (xR0 + xR1) / 2;
  block('plaster_sand', [xL0, xL1], [0, hL], 0, [
    [cxL - 1.9, hL * 0.66, 0.9, 1.5],
    [cxL, hL * 0.66, 0.9, 1.5],
    [cxL + 1.9, hL * 0.66, 0.9, 1.5],
    [cxL, hL * 0.3, 1.1, 1.3],
  ]);
  block('plaster_blue', [xR0, xR1], [0, hR], eastProud, [
    [cxR, hR * 0.62, 1, 1.6],
    [cxR, hR * 0.34, 0.85, 1.2],
  ]);
  block('plaster_cream', [xR0, xR1], [hR - 0.12, hT], eastProud, [
    [cxR, (hR + hT) / 2, 1.45, 1.15],
  ]);
  // a bent aerial breaks the tower's hard corner against the sky
  A.putS('aerial_mast', xR1 - 0.5, hT, z, 0, 1, 3.6, 1, 0, 0.07);

  // The span over the opening, its rampart walkway and the arch stones under it.
  const spanH = bodyH - height;
  box('plaster_sand', [0, height + spanH / 2, z], [span + 0.4, spanH, depth], [0.45, 0.6, 0.35]);
  box('roof_screed', [0, bodyH + 0.11, front + 0.38], [span + 1.4, 0.22, 0.82], [0.55, 0.35, 0.15]);
  const r = span / 2;
  // Raised deck behind the parapet; the rampart sandbags stand on it.
  box('concrete', [0, bodyH + 0.18, front - 1.675], [span + 1.2, 0.36, 1.85], [0.85, 0.4, 0.15]);
  parapet('plaster_sand', -r - 0.6, r + 0.6, bodyH + 0.22, front, 1.2);
  for (let i = 0; i <= 15; i++) {
    const a = (i / 15) * Math.PI;
    box(
      'concrete',
      [-Math.cos(a) * r, height - r + Math.sin(a) * r * 1.18, z],
      [0.62, 0.42, depth + 0.14],
      [0.7, 0.45, 0.25],
      Math.PI / 2 - a
    );
  }

  rubbleMound(A, rng, -r - 1, 0, z + 1.4, 1.2, 16, { key: 'concrete' });
  rubbleMound(A, rng, r + 1.4, 0, z - 1.6, 1, 12, { key: 'concrete' });
}

/**
 * The map edge: a continuous wall of compound walls, blocked side streets and
 * distant infill so the playable 120 m reads as part of a bigger town.
 */
export function buildPerimeter(A: Assembler): void {
  const R = 58;
  const segs = [
    // [x0,z0,x1,z1] runs of compound wall
    [-R, -R, R, -R],
    [-R, R, R, R],
    [-R, -R, -R, R],
    [R, -R, R, R],
  ];
  for (const [x0, z0, x1, z1] of segs) {
    const rng = keyedRng('perimeter-wall', x0, z0, x1, z1);
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    const ry = Math.atan2(dx, dz) - Math.PI / 2;
    const n = Math.round(len / 4);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const px = x0 + dx * t;
      const pz = z0 + dz * t;
      const h = rng.range(3.0, 3.8);
      A.add(
        rng.pick(['plaster_sand', 'plaster_cream', 'concrete']),
        BOX(A),
        LL(IDENT, px, h / 2, pz, ry, len / n + 0.05, h, 0.4),
        { masks: [0.5, 0.7, 0.4] }
      );
      A.add('concrete', BOX_SOFT(A), LL(IDENT, px, h + 0.06, pz, ry, len / n + 0.14, 0.12, 0.54), {
        masks: [0.8, 0.4, 0.15],
      });
    }
  }
  // Blocked cross-streets: rubble barricades rather than an invisible wall, so
  // the boundary is diegetic. Barriers and debris are in level/placements/.
  const blocks = [
    [0, STREET.zMax + 1.5],
    [0, STREET.zMin - 1.5],
  ];
  for (const [bx, bz] of blocks) {
    const rng = keyedRng('perimeter-block', bx, bz);
    rubbleMound(A, rng, bx - 3.4, 0, bz, 2.2, 30);
    rubbleMound(A, rng, bx + 3.6, 0, bz, 2.0, 26);
  }
}
