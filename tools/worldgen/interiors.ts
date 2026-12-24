import * as THREE from 'three';

import type { Assembler, AssemblyOptions } from './builder.ts';
import type { BuildingInfo } from './buildings.ts';
import { BOX, BOX_FINE, IDENT, LL, mergeSimple, rubbleMound } from './kit.ts';
import type { CounterFootprint, RoomFixture, RoomProp } from './level/room-fixtures.ts';
import { ROOM_FIXTURES } from './level/room-fixtures.ts';
import type { RectXZ } from './util.ts';
import { clothGeometry, keyedRng } from './util.ts';

/** Room rects run to the centre line of a partition, not its face. */
export const PARTITION_THICKNESS = 0.16;

interface RoomSpec extends RectXZ {
  y: number;
  h: number;
  doors: { x: number; z: number }[];
  envelope: RectXZ;
  facadeOpenings: BuildingInfo['facadeOpenings'];
  partitions: RectXZ[];
  voids?: (RectXZ | undefined)[];
}

function inDoorway(r: Pick<RoomSpec, 'doors'>, x: number, z: number, rad = 1.25): boolean {
  for (const d of r.doors) {
    const dx = x - d.x;
    const dz = z - d.z;
    if (dx * dx + dz * dz < rad * rad) return true;
  }
  return false;
}

const overlap = (a0: number, a1: number, b0: number, b1: number): number =>
  Math.max(
    0,
    Math.min(Math.max(a0, a1), Math.max(b0, b1)) - Math.max(Math.min(a0, a1), Math.min(b0, b1))
  );

function inVoid(r: Pick<RoomSpec, 'voids'>, x: number, z: number): boolean {
  for (const v of r.voids ?? []) {
    if (x >= v!.x0 && x <= v!.x1 && z >= v!.z0 && z <= v!.z1) return true;
  }
  return false;
}

function beamHitsVoid(
  r: Pick<RoomSpec, 'voids'>,
  alongX: boolean,
  jx: number,
  jz: number,
  span: number
): boolean {
  const h = span / 2;
  for (const v of r.voids ?? []) {
    if (alongX) {
      if (jz >= v!.z0 && jz <= v!.z1 && jx - h < v!.x1 && jx + h > v!.x0) return true;
    } else if (jx >= v!.x0 && jx <= v!.x1 && jz - h < v!.z1 && jz + h > v!.z0) return true;
  }
  return false;
}

function onEnvelope(
  r: Pick<RoomSpec, 'x0' | 'x1' | 'z0' | 'z1' | 'envelope'>,
  side: number
): boolean {
  const edge = (['z0', 'x1', 'z1', 'x0'] as const)[side];
  return Math.abs(r[edge] - r.envelope[edge]) < 0.3;
}

/** True when the full footprint is backed by wall, excluding openings. */
function wallBacking(
  r: Pick<
    RoomSpec,
    'x0' | 'x1' | 'z0' | 'z1' | 'y' | 'envelope' | 'facadeOpenings' | 'partitions' | 'doors'
  >,
  side: number,
  t0: number,
  t1: number,
  y0: number,
  y1: number
): boolean {
  const horizontal = side === 0 || side === 2;
  const edge = side === 0 ? r.z0 : side === 2 ? r.z1 : side === 3 ? r.x0 : r.x1;
  const c0 = Math.min(t0, t1);
  const c1 = Math.max(t0, t1);

  if (onEnvelope(r, side)) {
    for (const opening of r.facadeOpenings) {
      if (opening.side !== side) continue;
      const oc = horizontal ? opening.x : opening.z;
      if (
        overlap(c0, c1, oc - opening.w / 2, oc + opening.w / 2) > 0.001 &&
        overlap(y0, y1, opening.y0, opening.y1) > 0.001
      )
        return false;
    }
    return true;
  }

  let covered = 0;
  for (const wall of r.partitions) {
    const aligned = horizontal
      ? Math.abs(wall.z1 - wall.z0) < 0.25 && Math.abs(edge - wall.z0) < 0.3
      : Math.abs(wall.x1 - wall.x0) < 0.25 && Math.abs(edge - wall.x0) < 0.3;
    if (!aligned) continue;
    const a0 = horizontal ? wall.x0 : wall.z0;
    const a1 = horizontal ? wall.x1 : wall.z1;
    covered += overlap(c0, c1, a0, a1);
  }
  if (covered < c1 - c0 - 0.02) return false;

  // Partition door records are centre points; their authored clear width is
  // 1.05 m and their height is 2.36 m.
  if (overlap(y0, y1, r.y, r.y + 2.36) > 0.001) {
    for (const door of r.doors) {
      const dc = horizontal ? door.x : door.z;
      if (overlap(c0, c1, dc - 0.525, dc + 0.525) > 0.001) return false;
    }
  }
  return true;
}

/** Bare bulb on a twisted flex — the only light source in most of these rooms. */
function hangingBulb(A: Assembler, x: number, yCeil: number, z: number, drop: number): void {
  A.putS('bulb_cord', x, yCeil, z, 0, 1, drop, 1);
  A.put('bulb_holder', x, yCeil - drop, z);
  A.put('bulb_glass', x, yCeil - drop - 0.05, z);
  if (A.interiorLights.length < 15) A.interiorLights.push({ x, y: yCeil - drop - 0.05, z });
}

/** Lay counters end to end over the footprint; returns the height of the top. */
function shopCounter(A: Assembler, r: RoomSpec, [x, z, length]: CounterFootprint): number {
  for (let i = 0; i <= 6; i++) {
    if (inDoorway(r, x, z + (i / 6 - 0.5) * length))
      throw new Error(`[world] authored shop counter at ${x}/${z} blocks a doorway`);
  }
  const count = Math.round(length / COUNTER_LENGTH);
  const run = length / count;
  for (let i = 0; i < count; i++)
    A.putS(
      'shop_counter',
      x,
      r.y,
      z + (i - (count - 1) / 2) * run,
      (-Math.sign(x) * Math.PI) / 2,
      run / COUNTER_LENGTH,
      1,
      1
    );
  return r.y + 0.93;
}

function setProp(
  A: Assembler,
  [name, dx, dy, dz, yaw, scale]: RoomProp,
  x: number,
  y: number,
  z: number
): void {
  if (!A.has(name)) throw new Error(`[world] unknown room prop prototype ${name}`);
  A.put(name, x + dx, y + dy, z + dz, yaw, scale);
}

/** Modelled lengths of the props that stretch to their authored size. */
const COUNTER_LENGTH = 2.1;
const SHELF_LENGTH = 1.4;
const SHEET = { width: 0.75, height: 1.5 };

const CONDUIT_RADIUS = 0.016;
const CONDUIT_SIDES = 6;
const CONDUIT_FINISH: AssemblyOptions = { masks: [0.35, 0.5, 0.1] };

/** A +X run into a -Y drop, joined on the x = y miter plane at the origin. */
function miteredConduit(run: number, drop: number): THREE.BufferGeometry {
  const legs = [true, false].map((horizontal): THREE.BufferGeometry => {
    const leg = new THREE.CylinderGeometry(CONDUIT_RADIUS, CONDUIT_RADIUS, 1, CONDUIT_SIDES);
    // Keep the free-end cap only. Both rings use (x, x, z) at the elbow,
    // stretching the profile along the bisector like Curve to Mesh's Miter Scale.
    const pos = leg.getAttribute('position');
    const normal = leg.getAttribute('normal');
    const elbowCapNormalY = horizontal ? -1 : 1;
    const indices = leg.index!.array.filter((i): boolean => normal.getY(i) !== elbowCapNormalY);
    leg.setIndex(new THREE.BufferAttribute(indices, 1));
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      if (horizontal) {
        pos.setXY(i, pos.getY(i) > 0 ? -run : x, x);
        normal.setXY(i, -normal.getY(i), normal.getX(i));
      } else {
        pos.setY(i, pos.getY(i) > 0 ? x : -drop);
      }
    }
    return leg;
  });
  const geometry = mergeSimple(legs);
  for (const leg of legs) leg.dispose();
  return geometry;
}

const ROOM_FIXTURE_MAP = new Map<string, RoomFixture[]>(
  Object.entries(ROOM_FIXTURES).filter(
    (entry): entry is [string, RoomFixture[]] => entry[1] !== undefined
  )
);

/** Build kit geometry from a room's authored fixtures. Goods follow the
 * surface they sit on; the furniture does not depend on any cosmetic draws. */
export function furnishRoom(A: Assembler, id: string, r: RoomSpec): void {
  const fixtures = ROOM_FIXTURE_MAP.get(id);
  if (!fixtures) throw new Error(`[world] missing authored fixtures for room ${id}`);
  const { x0, x1, z0, z1, y, h } = r;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const sides = [
    { x: cx, z: z0, tx: 1, tz: 0, nx: 0, nz: 1, yaw: 0 },
    { x: x1, z: cz, tx: 0, tz: 1, nx: -1, nz: 0, yaw: Math.PI / 2 },
    { x: cx, z: z1, tx: 1, tz: 0, nx: 0, nz: -1, yaw: 0 },
    { x: x0, z: cz, tx: 0, tz: -1, nx: 1, nz: 0, yaw: Math.PI / 2 },
  ];
  const point = (side: number, along: number, offset: number): [number, number] => {
    const s = sides[side];
    const out = offset + (onEnvelope(r, side) ? 0 : PARTITION_THICKNESS / 2);
    return [s.x + s.tx * along + s.nx * out, s.z + s.tz * along + s.nz * out];
  };
  /** Yaw that turns a prop's front away from the wall. */
  const facing = (side: number): number => Math.atan2(sides[side].nx, sides[side].nz);
  const backed = (
    side: number,
    x: number,
    z: number,
    half: number,
    y0: number,
    y1: number
  ): boolean => {
    const t = side % 2 === 0 ? x : z;
    return wallBacking(r, side, t - half, t + half, y0, y1);
  };
  for (const f of fixtures) {
    switch (f[0]) {
      case 'prop': {
        const [, ...prop] = f;
        setProp(A, prop, cx, y, cz);
        break;
      }
      case 'shelf': {
        const [, side, along, height, width, goods] = f;
        const [x, z] = point(side, along, 0.15);
        const sy = y + height;
        if (
          inDoorway(r, x, z) ||
          inVoid(r, x, z) ||
          !backed(side, x, z, width / 2 + 0.03, sy - 0.2, sy + 0.22)
        )
          throw new Error(`[world] ${id} shelf on side ${side} has lost its wall or clearance`);
        A.putS('wall_shelf', x, sy, z, facing(side), width / SHELF_LENGTH, 1, 1);
        for (const good of goods) setProp(A, good, x, sy, z);
        break;
      }
      case 'counter': {
        const [, footprint, goods] = f;
        const top = shopCounter(A, r, footprint);
        const [x, z] = footprint;
        for (const good of goods) setProp(A, good, x, top, z);
        break;
      }
      case 'bench': {
        const [, goods] = f;
        if (inDoorway(r, cx, cz, 1.6)) throw new Error(`[world] ${id} workbench blocks a doorway`);
        A.put('workbench', cx, y, cz, Math.PI / 2);
        const top = y + 0.865;
        for (const good of goods) setProp(A, good, cx, top, cz);
        break;
      }
      case 'conduit': {
        const [, side, from, to, height, drop, boxHeight, flex] = f;
        const at = (t: number, offset: number, dy: number): [number, number, number] => {
          const [x, z] = point(side, t, offset);
          return [x, y + dy, z];
        };
        const [rx, rz] = point(side, (from + to) / 2, 0.045);
        const [dx, dz] = point(side, drop, 0.045);
        const run = Math.abs(to - from);
        if (
          inVoid(r, rx, rz) ||
          !backed(side, rx, rz, run / 2 + 0.03, y + height - 0.03, y + height + 0.03) ||
          !backed(side, dx, dz, 0.11, y + boxHeight - 0.38, y + height + 0.03)
        )
          throw new Error(`[world] ${id} conduit on side ${side} has lost its wall`);
        const { tx, tz } = sides[side];
        const rise = height - boxHeight;
        if ((drop !== from && drop !== to) || Math.min(run, rise) <= CONDUIT_RADIUS)
          throw new Error(`[world] ${id} conduit needs an endpoint drop and room for its miter`);
        const direction = Math.sign(drop - (drop === from ? to : from));
        A.addOnce(
          'metal_dark',
          miteredConduit(run, rise),
          LL(IDENT, dx, y + height, dz, Math.atan2(-tz * direction, tx * direction)),
          CONDUIT_FINISH
        );
        A.put('conduit_box', ...at(drop, 0.055, boxHeight), facing(side), 0.75);
        if (flex) {
          const pipe = A.cache(
            'conduit-flex',
            (): THREE.BufferGeometry =>
              new THREE.CylinderGeometry(CONDUIT_RADIUS, CONDUIT_RADIUS, 1, CONDUIT_SIDES)
          );
          A.add(
            'metal_dark',
            pipe,
            LL(IDENT, ...at(drop + 0.06, 0.05, boxHeight - 0.28), 0, 0.4, 0.34, 0.4),
            CONDUIT_FINISH
          );
        }
        break;
      }
      case 'lean': {
        const [, side, along, tilt, height, width, key] = f;
        const [x, z] = point(side, along, 0.06 + (Math.sin(tilt) * height) / 2);
        if (inVoid(r, x, z) || !backed(side, x, z, width / 2 + 0.04, y, y + height))
          throw new Error(`[world] ${id} leaning ${key} on side ${side} has lost its wall`);
        A.putS(
          key,
          x,
          y + (Math.cos(tilt) * height) / 2,
          z,
          facing(side),
          width / SHEET.width,
          height / SHEET.height,
          1,
          -tilt
        );
        break;
      }
      case 'joists': {
        // Evenly spaced across the short span; stair openings stay clear.
        const n = f[1];
        const alongX = x1 - x0 < z1 - z0;
        const span = (alongX ? x1 - x0 : z1 - z0) - 0.05;
        const run = alongX ? z1 - z0 : x1 - x0;
        for (let i = 1; i < n; i++) {
          const t = (i / n - 0.5) * run;
          const jx = alongX ? cx : cx + t;
          const jz = alongX ? cz + t : cz;
          if (beamHitsVoid(r, alongX, jx, jz, span)) continue;
          A.add(
            'wood_prop_dark',
            BOX(A),
            LL(IDENT, jx, y + h - 0.06, jz, alongX ? 0 : Math.PI / 2, span, 0.11, 0.065),
            { masks: [0.35, 0.6, 0.45] }
          );
        }
        break;
      }
      case 'bulb':
        hangingBulb(A, cx + f[1], y + h - 0.05, cz + f[2], f[3]);
        break;
      case 'living-drape': {
        const [, near, seed] = f;
        const g = clothGeometry(1.7, 1.1, {
          segX: 8,
          segY: 7,
          sag: 0.04,
          wrinkle: 0.05,
          thickness: 0.0036,
          fray: 0.02,
          bow: -1,
          seed,
        });
        A.addOnce(
          'fabric_red',
          g,
          LL(IDENT, cx - 0.4, y + 1.65, near ? z0 + 0.09 : z1 - 0.09, near ? 0 : Math.PI),
          { masks: [0.3, 0.4, 0.2] }
        );
        break;
      }
      case 'wall-drape': {
        const [, side, along, height, w, drop, key, seed] = f;
        const [x, z] = point(side, along, 0.05);
        const { yaw } = sides[side];
        const g = clothGeometry(w, drop, {
          segX: 6,
          segY: 7,
          sag: 0.1,
          wrinkle: 0.09,
          thickness: 0.003,
          fray: 0.014,
          seed,
        });
        A.addOnce(key, g, LL(IDENT, x, y + height, z, yaw), { masks: [0.35, 0.6, 0.3] });
        A.add(
          'metal_dark',
          BOX_FINE(A),
          LL(IDENT, x, y + height + 0.34, z, yaw, 0.02, 0.02, 0.05),
          {
            masks: [0.7, 0.5, 0],
          }
        );
        break;
      }
      case 'ruin': {
        const [, dx, dz, radius] = f;
        rubbleMound(A, keyedRng('room-ruin', id, dx, dz), cx + dx, y, cz + dz, radius, 22);
        break;
      }
      case 'ruin-drape': {
        const [, dx, dz, yaw, seed] = f;
        const g = clothGeometry(1.4, 1.1, {
          segX: 7,
          segY: 7,
          sag: 0.24,
          wrinkle: 0.075,
          twist: 0.08,
          fray: 0.02,
          seed,
        });
        A.addOnce(
          'fabric_cream',
          g,
          LL(IDENT, cx + dx, y + 0.035, cz + dz, yaw, 1, 1, 1, -Math.PI / 2),
          { masks: [0.4, 0.7, 0.3], visualOnly: true }
        );
        break;
      }
    }
  }
}
