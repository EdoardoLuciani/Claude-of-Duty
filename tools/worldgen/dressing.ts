import * as THREE from 'three';

import { kitModule } from './blender-meshes.ts';
import type { Assembler } from './builder.ts';
import type { BuildingInfo } from './buildings.ts';
import { addModule, addRun, BED, BOX, IDENT, LL, rubbleMound, stripedCloth } from './kit.ts';
import { GATE, SET_PIECES, STREET } from './level/layout.ts';
import { ROOF_AERIALS } from './level/roof-aerials.ts';
import { placed } from './placement.ts';
import { Accum, catenaryTube, keyedRng } from './util.ts';
import type { AssemblyOptions } from './util.ts';

/**
 * WORLD — set dressing.
 *
 * Geometry makes a level; dressing makes it a *place*. This pass builds merged
 * ground wear, cloth, cables and other procedural micro-detail around the
 * explicitly authored props in level/placements/. Everything is authored in LEVEL
 * space and batched through the Assembler.
 */

// ================================================================== street ==
export function dressStreet(A: Assembler): void {
  marketStalls(A);
  overheadLines(A);
  rubbleDust(A);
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

// --- cables ---------------------------------------------------------------------
function overheadLines(A: Assembler): void {
  for (const [x0, y0, z0, x1, y1, z1, sag] of SET_PIECES.cables) {
    // A centimetre cable is not cover; simplified, it collapses into a sheet.
    const finish: AssemblyOptions = { masks: [0.4, 0.7, 0.2], visualOnly: true };
    A.add('metal_dark', catenaryTube([x0, y0, z0], [x1, y1, z1], sag, 0.022, 0.05), null, finish);
    // a second, thinner line running with it — never one lonely wire
    const t2 = catenaryTube(
      [x0, y0 - 0.22, z0 + 0.18],
      [x1, y1 - 0.18, z1 + 0.2],
      sag * 1.12,
      0.014,
      0.06
    );
    A.add('metal_dark', t2, null, finish);
    A.put('insulator', x0, y0 + 0.06, z0);
    A.put('insulator', x1, y1 + 0.06, z1);
    // The paired lower span needs its own wall-mounted terminations too.
    A.put('insulator', x0, y0 - 0.16, z0 + 0.18);
    A.put('insulator', x1, y1 - 0.12, z1 + 0.2);
  }
}

// --- rubble -----------------------------------------------------------------
function rubbleDust(A: Assembler): void {
  for (const [x, y, z, radius] of SET_PIECES.rubble)
    rubbleMound(A, keyedRng('rubble', x, z), x, y, z, radius);
}

// =============================================================== buildings ==
/**
 * Roof aerials, driven by the anchors each building
 * returned while it was being generated.
 */
export function dressBuildings(A: Assembler, infos: BuildingInfo[]): void {
  for (const { spec, roofSpec, roofY: top } of infos) {
    const roofY = top + 0.02;
    const hole = spec.stairHoles?.[spec.floors];
    for (const [x, z, h, yaw] of ROOF_AERIALS[spec.id] ?? []) {
      const px = roofSpec.x + x;
      const pz = roofSpec.z + z;
      const clear = 1.7; // half an aerial, and room to climb out past it
      if (
        hole &&
        px + clear > hole.x0 &&
        px - clear < hole.x1 &&
        pz + clear > hole.z0 &&
        pz - clear < hole.z1
      )
        throw new Error(`[world] ${spec.id} roof aerial blocks stair access`);
      A.putS('aerial_mast', px, roofY, pz, 0, 1, h, 1);
      A.put('aerial_head', px, roofY + h - 0.12, pz, yaw);
      if (h > 2) A.put('aerial_head', px, roofY + h * 0.66, pz, yaw + 1.9, 0.75);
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
  rubbleMound(A, rng, -r - 1, 0, z + 2.4, 1.2);
  rubbleMound(A, rng, r + 1.4, 0, z - 2.1, 1);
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
      batches.getOrInsertComputed(key, (): Accum => new Accum()).add(geo, matrix);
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
    // Nothing collides out here, so the meshes need no solid ids.
    const geo = batch.build().deleteAttribute('_solid');
    A.proto(`vista:${key}`, { geo, key, visualOnly: true, castShadow: false });
    A.place(`vista:${key}`, LL(IDENT, 0, 0, 0));
  }
}

/**
 * The map edge: a continuous wall of compound walls, blocked side streets and
 * distant infill so the playable 120 m reads as part of a bigger town.
 */
export function buildPerimeter(A: Assembler): void {
  const R = 58;
  const WALL = 3.4;
  // Whole metres put every pier on a column of the light bake.
  const BAY = 8;
  const segs = [
    // [x0,z0,x1,z1] runs of compound wall
    [-R, -R, R, -R],
    [-R, R, R, R],
    [-R, -R, -R, R],
    [R, -R, R, R],
  ];
  for (const [x0, z0, x1, z1] of segs) {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    const ry = Math.atan2(dx, dz) - Math.PI / 2;
    for (let from = 0; from < len; from += BAY) {
      const bay = Math.min(BAY, len - from);
      const t = (from + bay / 2) / len;
      const px = x0 + dx * t;
      const pz = z0 + dz * t;
      A.add('plaster_sand', BOX, LL(IDENT, px, (WALL - BED) / 2, pz, ry, bay, WALL + BED, 0.4), {
        masks: [0.25, 0.4, 0.2],
      });
      // A pier covers each joint, so the bays read as one wall.
      const cx = x0 + (dx * from) / len;
      const cz = z0 + (dz * from) / len;
      A.add(
        'plaster_sand',
        BOX,
        LL(IDENT, cx, (WALL + 0.14 - BED) / 2, cz, ry, 0.6, WALL + 0.14 + BED, 0.62),
        {
          masks: [0.35, 0.4, 0.2],
        }
      );
      addRun(A, 'coping', LL(IDENT, px, WALL, pz, ry, 1, 1, 1.6).clone(), -bay / 2, bay / 2, 0);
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
    rubbleMound(A, rng, bx - 3.4, 0, bz, 2.2);
    rubbleMound(A, rng, bx + 3.6, 0, bz, 2.0);
  }
}
