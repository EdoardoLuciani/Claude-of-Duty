import * as THREE from 'three';

import type { Rng } from '../../src/core/rng.ts';
import { kitModule } from './blender-meshes.ts';
import type { Assembler } from './builder.ts';
import type { BuildingInfo } from './buildings.ts';
import {
  addModule,
  addRun,
  BOX,
  BOX_FINE,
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
import { Accum, catenaryTube, clothGeometry, driftBerm, keyedRng, overlapsRect } from './util.ts';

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
          host.plinthKey ?? 'ashlar',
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

/** Stretch a cloth's metre UVs over one repeat of the carpet surface. */
function wholeCarpet(cloth: THREE.BufferGeometry, w: number, h: number): THREE.BufferGeometry {
  const uv = cloth.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / w, uv.getY(i) / h);
  return cloth;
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
    A.addOnce('rug', wholeCarpet(cloth, w, h), LL(IDENT, x, y, z, ry), {
      masks: [0.35, rng.range(0.42, 0.72), 0.2],
    });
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
        'rug',
        wholeCarpet(c2, w * 0.55, h * 0.7),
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
      const [cw, ch] = [rng.range(0.8, 1.4), rng.range(0.7, 1.1)];
      const cloth = clothGeometry(cw, ch, {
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
        'rug',
        wholeCarpet(cloth, cw, ch),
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
  const { z, span } = GATE;
  addModule(A, 'city_gate', LL(IDENT, 0, 0, z, Math.PI));
  const r = span / 2;
  rubbleMound(A, rng, -r - 1, 0, z + 2.4, 1.2, 16, { key: 'limestone' });
  rubbleMound(A, rng, r + 1.4, 0, z - 2.1, 1, 12, { key: 'limestone' });
}

// =============================================================== the vista ==
const TOWN: [module: string, x: number, z: number, yaw: number, scale: number][] = [
  ['minaret', 5.5, -83, 0.3, 1],
  ['mosque', -20, -98, 0.12, 1.15],
  ['minaret', -96, 34, 0, 0.8],
  ['mosque', 104, 42, 1.3, 0.8],
];

/** The town past the map walls, then desert and mountains out to the horizon. */
export function buildVista(A: Assembler): void {
  // One mesh per finish: it surrounds every view, so cells would only add draws.
  const batches = new Map<string, Accum>();
  const place = (name: string, matrix: THREE.Matrix4): void => {
    for (const { key, geo } of kitModule(name).parts)
      batches.getOrInsertComputed(key, (): Accum => new Accum(key)).add(geo, matrix);
  };
  for (const [name, x, z, yaw, scale] of TOWN)
    place(name, LL(IDENT, x, -0.4, z, yaw, scale, scale, scale));
  for (const [ring, radius] of [68, 84, 103, 126].entries()) {
    const count = Math.round((radius * 2 * Math.PI) / 17);
    for (let i = 0; i < count; i++) {
      const rng = keyedRng('vista-house', ring, i);
      const angle = ((i + rng.range(-0.25, 0.25)) / count) * Math.PI * 2;
      const r = radius + rng.range(-5, 5);
      const x = Math.cos(angle) * r;
      const cz = Math.sin(angle) * r;
      // The outer wall is square, so its corners reach past the first ring.
      if (Math.max(Math.abs(x), Math.abs(cz)) < 65) continue;
      if (
        TOWN.some(([name, tx, tz]): boolean => {
          return Math.hypot(tx - x, tz - cz) < (name === 'mosque' ? 27 : 11);
        })
      )
        continue;
      const yaw = Math.round(rng.range(0, 4)) * (Math.PI / 2) + rng.range(-0.12, 0.12);
      const s = rng.range(0.9, 1.25);
      const name = rng.pick(['house_a', 'house_b', 'house_c', 'house_d']);
      place(name, LL(IDENT, x, rng.range(-1, 0), cz, yaw, s, s * rng.range(0.85, 1.2), s));
    }
  }

  place('country', LL(IDENT, 0, 0, 0));
  for (const [key, batch] of batches) {
    A.proto(`vista:${key}`, { geo: batch.build(), key, visualOnly: true, castShadow: false });
    A.place(`vista:${key}`, LL(IDENT, 0, 0, 0));
  }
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
        rng.pick(['plaster_sand', 'plaster_cream', 'ashlar']),
        BOX(A),
        LL(IDENT, px, h / 2, pz, ry, len / n + 0.05, h, 0.4),
        { masks: [0.25, 0.4, 0.2] }
      );
      const half = len / n / 2 + 0.05;
      addRun(A, 'coping', LL(IDENT, px, h, pz, ry, 1, 1, 1.6).clone(), -half, half, 0);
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
