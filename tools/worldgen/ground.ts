import * as THREE from 'three';

import type { Assembler } from './builder.ts';
import { BED, BOX, BOX_SOFT, IDENT, LL } from './kit.ts';
import { ALLEYS, BUILDINGS, STREET } from './level/layout.ts';
import { fbm3, paintMasks } from './util.ts';

/** The pavements run on past the street, up to the houses that close it. */
const PAVEMENT_END = 48.4;

/** One finish for all packed earth. The terrain lies millimetres under the alley slabs, too close
 * for the depth buffer to separate from afar. */
const DIRT: [number, number, number] = [0.2, 0.5, 0.2];

const ALLEY_MOUTHS: { side: number; z0: number; z1: number }[] = [];
for (const [x0, z0, x1, z1] of ALLEYS) {
  const mouth = { z0: z0 - 0.2, z1: z1 + 0.2 };
  if (x0 >= STREET.kerb - 0.5) ALLEY_MOUTHS.push({ side: 1, ...mouth });
  if (x1 <= -STREET.kerb + 0.5) ALLEY_MOUTHS.push({ side: -1, ...mouth });
}

const TERRAIN_STEP = 4;
const TERRAIN_HALF = 84;
const TERRAIN_SEGMENTS = (TERRAIN_HALF * 2) / TERRAIN_STEP;
/** Sculpted ground: sunk under the street, flush with the alley slabs round them. */
function terrainVertexY(x: number, z: number): number {
  let away = Math.max(Math.abs(x) - STREET.kerb, STREET.zMin - z, z - STREET.zMax);
  if (away <= 0) return -0.05;
  for (const [x0, z0, x1, z1] of ALLEYS) {
    away = Math.min(away, Math.max(x0 - x, x - x1, z0 - z, z - z1));
  }
  const rise = Math.min(1, Math.max(0, (away - TERRAIN_STEP) / 8));
  const y = (fbm3(x * 0.045, 7.3, z * 0.045, 3) - 0.5) * 1.1 * rise + 0.055;
  // Every vertex of a quad under a low ground floor stays below its slab.
  const underFloor = BUILDINGS.some(
    (b): boolean =>
      b.interiorFloors !== undefined &&
      Math.abs(x - b.x) < b.w / 2 + TERRAIN_STEP &&
      Math.abs(z - b.z) < b.d / 2 + TERRAIN_STEP
  );
  return underFloor ? Math.min(y, 0.12) : y;
}

/** Split a run into equal pieces of about `size`. */
function each(
  from: number,
  to: number,
  size: number,
  fn: (centre: number, length: number) => void
): void {
  const n = Math.max(1, Math.round((to - from) / size));
  const length = (to - from) / n;
  for (let i = 0; i < n; i++) fn(from + (i + 0.5) * length, length);
}

/**
 * WORLD — ground plane, road and kerbs.
 *
 * Three surfaces, each with one job: a cambered cobbled road, subdivided so it catches grazing
 * sunlight, a flagged pavement at one height, and packed earth everywhere else. Collision is a handful of flat boxes rather than the
 * visual triangles, which keeps the BVH tiny and the character controller smooth.
 */
export function buildGround(A: Assembler): void {
  const { halfWidth: HW, kerb: KB, walkH: WH, zMin, zMax } = STREET;

  // ------------------------------------------------------------- terrain --
  // Sandy ground under everything, gently undulating so the horizon isn't a
  // ruler-straight line where it meets the buildings.
  const terrain = new THREE.PlaneGeometry(
    TERRAIN_HALF * 2,
    TERRAIN_HALF * 2,
    TERRAIN_SEGMENTS,
    TERRAIN_SEGMENTS
  );
  terrain.rotateX(-Math.PI / 2);
  const pa = terrain.getAttribute('position');
  for (let i = 0; i < pa.count; i++) pa.setY(i, terrainVertexY(pa.getX(i), pa.getZ(i)));
  terrain.computeVertexNormals();
  A.add('dirt', terrain, null, { masks: DIRT });

  // ---------------------------------------------------------------- road --
  const roadLen = zMax - zMin;
  const road = new THREE.BoxGeometry(HW * 2, BED, roadLen, 12, 1, Math.round(roadLen / 2));
  const rp = road.getAttribute('position');
  for (let i = 0; i < rp.count; i++) {
    if (rp.getY(i) < 0) {
      rp.setY(i, -BED);
      continue;
    }
    const x = rp.getX(i);
    const z = rp.getZ(i);
    const camber = (1 - (x / HW) ** 2) * 0.055;
    const wear = (fbm3(x * 0.55 + 3, 2.2, z * 0.35, 3) - 0.5) * 0.07;
    // shallow ruts where wheels have polished the surface
    const rut = -Math.exp(-((Math.abs(x) - 1.6) ** 2) / 0.5) * 0.022;
    rp.setY(i, camber + wear + rut);
  }
  road.computeVertexNormals();
  paintMasks(road, ({ x, z, out }): void => {
    const n = fbm3(x * 0.7, 4.4, z * 0.7, 3);
    out[1] = 0.1 + Math.max(0, (Math.abs(x) - 3.4) / 1.5) * 0.35 + n * 0.18;
    out[0] = 0.2 + n * 0.3;
  });
  road.translate(0, 0, (zMin + zMax) / 2);
  A.add('road_dust', road);

  // ------------------------------------------------------- pavement slabs --
  for (const side of [-1, 1]) {
    const mouths = ALLEY_MOUTHS.filter((mouth): boolean => mouth.side === side);
    for (const mouth of mouths) {
      const from = Math.max(zMin, mouth.z0);
      const to = Math.min(zMax, mouth.z1);
      A.add(
        'dirt',
        BOX(A),
        LL(
          IDENT,
          (side * (KB + HW)) / 2,
          (0.07 - BED) / 2,
          (from + to) / 2,
          0,
          KB - HW,
          0.07 + BED,
          to - from
        ),
        { masks: DIRT }
      );
    }

    // One flat deck from mouth to mouth: flags are cut in the surface, kerbstones in the mesh.
    // The flags start inside the kerb's width, because two flush front faces would flicker.
    const inner = HW + 0.12;
    let from = zMin;
    for (const { z0, z1 } of [...mouths, { z0: PAVEMENT_END, z1: 0 }].sort(
      (a, b): number => a.z0 - b.z0
    )) {
      each(from, z0, 6, (z, length): void => {
        A.add(
          'paving',
          BOX(A),
          LL(IDENT, (side * (KB + inner)) / 2, (WH - BED) / 2, z, 0, KB - inner, WH + BED, length),
          {
            masks: [0.3, 0.45, 0.2],
          }
        );
      });
      each(from, z0, 1.2, (z, length): void => {
        A.add(
          'limestone',
          BOX_SOFT(A),
          LL(IDENT, side * (HW + 0.11), WH / 2 + 0.01, z, 0, 0.22, WH + 0.02, length),
          {
            masks: [0.6, 0.35, 0.1],
          }
        );
      });
      from = z1;
    }
  }

  // ------------------------------------------------------------- alleys --
  for (const [x0, z0, x1, z1] of ALLEYS) {
    A.add(
      'dirt',
      BOX(A),
      LL(IDENT, (x0 + x1) / 2, (0.06 - BED) / 2, (z0 + z1) / 2, 0, x1 - x0, 0.06 + BED, z1 - z0),
      { masks: DIRT }
    );
  }
}
