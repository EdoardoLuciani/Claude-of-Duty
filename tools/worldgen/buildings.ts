import * as THREE from 'three';

import type { Rng } from '../../src/core/rng.ts';
import type { Assembler } from './builder.ts';
import { furnishRoom, PARTITION_THICKNESS } from './interiors.ts';
import type { GeometrySink, ParapetGap, StairOptions } from './kit.ts';
import {
  addModule,
  addRun,
  awning,
  balcony,
  BED,
  BOX,
  doorUnit,
  drainpipe,
  facadeWall,
  IDENT,
  JOINERY,
  ladderRun,
  LL,
  parapet,
  railFence,
  rubbleMound,
  shopfront,
  stairRun,
  windowState,
  windowUnit,
  worldOf,
} from './kit.ts';
import { FRONTAGES } from './level/frontages.ts';
import type { RectXZ, WallOpening } from './util.ts';
import { fbm3, keyedRng, trs } from './util.ts';

interface StairFlight extends StairOptions {
  floor: number;
  x: number;
  z: number;
  w: number;
}
interface ExteriorStair extends StairOptions {
  key?: string;
  side: number;
  doorX: number;
  w: number;
  toFloor?: number;
  fromFloor?: number;
  run?: number;
  dir?: number;
  out?: number;
  endRail?: boolean;
}
interface StairHole extends RectXZ {
  rails: ('east' | 'west' | 'north' | 'south')[];
  railKey?: string;
}
interface RoomPlan {
  walls: [number, number, number, number, number?][];
  furnish: ({ id: string } & RectXZ)[];
}
type BayKind = 'blank' | 'door' | 'shop' | 'window' | 'arch' | 'balconyDoor' | 'ragged';
export interface BuildingSpec {
  id: string;
  x: number;
  z: number;
  w: number;
  d: number;
  floors: number;
  enterable?: boolean | undefined;
  /** Furnished storeys; every floor of an enterable building when omitted. */
  interiorFloors?: number | undefined;
  damage: number;
  wallKey: string;
  stairFlights?: StairFlight[] | undefined;
  exteriorStairs?: ExteriorStair[] | undefined;
  streetSide: number;
  secondarySide?: number;
  /**
   * Metres by which every upper floor steps back from the +X street face, leaving a roof
   * terrace over the ground floor — the standard Mediterranean/Levantine form, and the thing
   * that lets afternoon sun down onto the street instead of walling it into shade.
   */
  setback?: number;
  arches?: boolean;
  balconies?: [
    side: number,
    floor: number,
    bay: number,
    depth: number,
    railing: 'concrete' | 'metal',
  ][];
  ruin?: boolean;
  roofAccess?: boolean;
  collapseDebris?: [x: number, z: number];
  /** Balcony doors without a slab, e.g. onto a terrace; floor and bay are zero-based. */
  terraceDoors?: [side: number, floor: number, bay: number][];
  stairHoles?: Record<number, StairHole>;
  /** Up to the roof from an upper floor, on the west wall unless `wall` says east. */
  ladders?: { floor: number; along: number; wall?: 'east'; key?: string }[];
  /** By floor; the last one repeats upwards. */
  rooms?: RoomPlan[];
  wallCuts?: { side: number; f: number; x: number; w: number; h: number }[];
}
interface FlightInfo {
  fromY: number;
  toY: number;
  steps: number;
  rise: number;
  run: number;
  D: number;
  sw: number;
  dir: number;
  out: number;
  landW: number;
  landX: number;
  landD: number;
}
interface FacadeOpening extends WallOpening {
  reserved: boolean;
}
interface TraversableOpening {
  kind: 'door' | 'shop';
  side: number;
  w: number;
  from: readonly [number, number, number];
  to: readonly [number, number, number];
}
export interface BuildingInfo {
  spec: BuildingSpec;
  /** Footprint of the top floor. */
  roofSpec: FloorBounds;
  floorY: number[];
  roofY: number;
  traversable: TraversableOpening[];
  ladders: Array<{
    x: number;
    z: number;
    y0: number;
    y1: number;
    radius: number;
    nx: number;
    nz: number;
  }>;
  facadeOpenings: Array<{
    side: number;
    f: number;
    localX: number;
    x: number;
    z: number;
    w: number;
    y0: number;
    y1: number;
    reserved: boolean;
  }>;
  balconies: Array<{
    side: number;
    x: number;
    y: number;
    w: number;
    pm: THREE.Matrix4;
  }>;
  awnings: Array<{ x: number; y: number; pm: THREE.Matrix4 }>;
}

/**
 * WORLD — building assembly.
 *
 * A building is a footprint, a floor count and a per-side facade programme. The
 * generator walks each side in ~3 m bays and picks a kit element per bay per
 * floor (shopfront, door, window, arched window, balcony door, blank), then
 * dresses it: plinth, string courses, sills, lintels, shutters, drainpipes,
 * spalled render, bullet damage, roof parapet and roof clutter anchors.
 *
 * Sides are indexed 0:-Z 1:+X 2:+Z 3:-X. Every side gets a panel matrix whose
 * local +Z points INTO the building, so kit elements can work in a single
 * consistent panel space (see kit.ts).
 */

/** Yaw of the panel standing on each side. */
const SIDE_YAW = [0, -Math.PI / 2, Math.PI, Math.PI / 2];

const WALL = 0.34;
const GROUND_H = 3.45;
const UPPER_H = 3.05;
const PLINTH_H = 0.42;
const storeyH = (f: number): number => (f === 0 ? GROUND_H : UPPER_H);

/** True when a point lies within `pad` of a facade opening. */
function inOpening(x: number, y: number, openings: WallOpening[], pad: number): boolean {
  return openings.some(
    (o): boolean => Math.abs(x - o.x) < o.w / 2 + pad && Math.abs(y - o.y) < o.h / 2 + pad
  );
}

function panelMatrix(
  spec: Pick<BuildingSpec, 'x' | 'z' | 'w' | 'd'>,
  side: number,
  y: number
): THREE.Matrix4 {
  const { x, z, w, d } = spec;
  let px = x;
  let pz = z;
  if (side === 0) pz = z - d / 2;
  else if (side === 2) pz = z + d / 2;
  else if (side === 1) px = x + w / 2;
  else px = x - w / 2;
  return trs(new THREE.Matrix4(), px, y, pz, SIDE_YAW[side]);
}

const sideLen = (spec: Pick<BuildingSpec, 'w' | 'd'>, side: number): number =>
  side === 0 || side === 2 ? spec.w : spec.d;
const interiorFloorCount = (spec: BuildingSpec): number =>
  spec.enterable ? (spec.interiorFloors ?? spec.floors) : 0;
const floorIsEnterable = (spec: BuildingSpec, floor: number): boolean =>
  floor < interiorFloorCount(spec);
function occupiedFloorCount(spec: BuildingSpec): number {
  const n = interiorFloorCount(spec);
  let top = 0;
  for (const fl of spec.stairFlights ?? []) top = Math.max(top, fl.floor + 2);
  return Math.min(spec.floors, Math.max(n, top));
}
function sinkAdds(A: Assembler): GeometrySink {
  return {
    cache: (id: string, fn: () => THREE.BufferGeometry): THREE.BufferGeometry => A.cache(id, fn),
    add(): void {},
  };
}
type FloorBounds = Pick<BuildingSpec, 'x' | 'z' | 'w' | 'd'>;

/** Per-floor footprint, after any setback. */
function floorBounds(spec: BuildingSpec, f: number): FloorBounds {
  const { x, z, w, d, setback } = spec;
  return setback && f > 0 ? { x: x - setback / 2, z, w: w - setback, d } : spec;
}

/** Perimeter base course with every ground-floor opening subtracted. */
function openPlinth(A: Assembler, spec: BuildingSpec, info: BuildingInfo): void {
  for (let side = 0; side < 4; side++) {
    const len = sideLen(spec, side);
    const holes = info.facadeOpenings
      .filter(
        (opening): boolean =>
          !opening.reserved && opening.side === side && opening.f === 0 && opening.y0 < PLINTH_H
      )
      .map((opening): number[] => [
        opening.localX - opening.w / 2 - 0.08,
        opening.localX + opening.w / 2 + 0.08,
      ])
      .sort((a, b): number => a[0] - b[0]);
    let cursor = -len / 2;
    const segments = [];
    for (const hole of holes) {
      const h0 = Math.max(-len / 2, hole[0]);
      const h1 = Math.min(len / 2, hole[1]);
      if (h0 > cursor + 0.02) segments.push([cursor, h0]);
      cursor = Math.max(cursor, h1);
    }
    if (cursor < len / 2 - 0.02) segments.push([cursor, len / 2]);
    const pm = panelMatrix(spec, side, 0);
    for (const [a, b] of segments) {
      A.add(
        'ashlar',
        BOX(A),
        LL(pm, (a + b) / 2, (PLINTH_H - BED) / 2, 0, 0, b - a, PLINTH_H + BED, WALL + 0.14),
        {
          masks: [0.2, 0.45, 0.25],
        }
      );
    }
    // Threshold stones: the floor stops at the wall's inner face, the pavement at its outer one.
    for (const o of info.facadeOpenings) {
      if (o.reserved || o.side !== side || o.f !== 0 || o.y0 > 0.16) continue;
      A.add(
        'limestone',
        BOX(A),
        LL(pm, o.localX, 0.06, WALL / 2 - 0.02, 0, o.w, 0.2, WALL + 0.04),
        {
          masks: [0.3, 0.35, 0.2],
        }
      );
    }
  }
}

/** The strip of roof left exposed by a setback: slab, coping and a parapet. */
function terrace(A: Assembler, spec: BuildingSpec, depth: number, y: number): void {
  const { x, z, w, d, wallKey } = spec;
  const cx = x + (w / 2 - depth / 2);
  // Slightly raised to cover the uneven tops of the walls below, which are thicker than the parapet.
  A.add('roof_screed', BOX(A), LL(IDENT, cx, y - 0.105, z, 0, depth + 0.08, 0.26, d + 0.08), {
    masks: [0.45, 0.3, 0.15],
  });
  // parapet along the exposed edge, low enough to fight over from the terrace
  const ph = 0.92;
  const px = x + (w / 2 - 0.11);
  A.add(wallKey, BOX(A), LL(IDENT, px, y + ph / 2, z, 0, 0.22, ph, d + 0.1), {
    masks: [0.1, 0.25, 0.1],
  });
  const run = d / 2 + 0.1;
  addRun(A, 'coping', LL(IDENT, px, y + ph, z, Math.PI / 2).clone(), -run, run, 0);
  // the returns at each end of the terrace
  for (const s of [-1, 1]) {
    A.add(wallKey, BOX(A), LL(IDENT, cx, y + ph / 2, z + s * (d / 2 - 0.11), 0, depth, ph, 0.22), {
      masks: [0.1, 0.25, 0.1],
    });
  }
}

export function buildBuilding(A: Assembler, spec: BuildingSpec): BuildingInfo {
  const rng = keyedRng('building', spec.id);
  const { floors, setback } = spec;
  // Every floor height up front: a facade needs them all, and the roof's, to know which bays an
  // exterior stair crosses.
  const floorY: number[] = [];
  let y = 0;
  for (let f = 0; f < floors; f++) {
    floorY.push(y);
    y += storeyH(f);
  }
  const top = floorBounds(spec, floors - 1);
  const info: BuildingInfo = {
    spec,
    roofSpec: top,
    floorY,
    roofY: y,
    balconies: [],
    awnings: [],
    facadeOpenings: [],
    traversable: [],
    ladders: [],
  };

  // ---------------------------------------------------------------- plinth --
  // A base course everywhere: catches the ground grime band and stops the walls
  // reading as slabs dropped on a plane. It stands too little proud to survive collision
  // simplification, so it must stay within the light bake's 6 cm depth tolerance.
  if (!spec.enterable) {
    A.add(
      'ashlar',
      BOX(A),
      LL(
        IDENT,
        spec.x,
        (PLINTH_H - BED) / 2,
        spec.z,
        0,
        spec.w + 0.08,
        PLINTH_H + BED,
        spec.d + 0.08
      ),
      { masks: [0.2, 0.45, 0.25] }
    );
  }

  for (let f = 0; f < floors; f++) {
    for (let side = 0; side < 4; side++)
      buildFacade(A, keyedRng('facade', spec.id, f, side), spec, info, side, f);
    // ---- floor / ceiling slab of the NEXT level ----
    if (f < floors - 1) {
      interiorSlab(A, spec, floorBounds(spec, f + 1), floorY[f + 1], f + 1);
      if (setback && f === 0) terrace(A, spec, setback, floorY[1]);
    }
  }
  if (spec.balconies && info.balconies.length !== spec.balconies.length)
    throw new Error(`[world] ${spec.id} has duplicate or out-of-range balcony bays`);
  if (spec.enterable) openPlinth(A, spec, info);

  // ------------------------------------------------------------------ roof --
  interiorSlab(A, spec, top, y, floors, true);
  const gaps = roofGapsFromStairs(spec, info);
  parapet(A, spec.wallKey, top.x, top.z, top.w + 0.1, top.d + 0.1, y, rng, gaps);

  // ----------------------------------------------------------- interiors ---
  if (spec.enterable) {
    buildInterior(A, spec, info);
    buildExteriorStairs(A, spec, info);
  }
  const occupied = occupiedFloorCount(spec);
  if (occupied < floors) {
    // A dark core in the closed storeys, so windows read as depth, not as a hole into a lit
    // empty shell. Not white plaster: seen through a doorway or a blown-out hole a bright core
    // reads as a sheet of paper taped behind the opening. Sized off the SMALLEST floor plate so
    // a setback never leaves it poking out through an upper wall, and stopped short of the roof
    // slab, because coplanar faces z-fight.
    const base = floorY[occupied];
    const coreH = y - base - 0.45;
    A.add(
      'interior_shell',
      BOX(A),
      LL(IDENT, top.x, base + coreH / 2, top.z, 0, top.w - 4, coreH, top.d - 4),
      { masks: [0.1, 0.95, 0.9] }
    );
  }
  if (!spec.enterable) {
    for (let f = 0; f < floors; f++) {
      const fs = floorBounds(spec, f);
      const fy = f === 0 ? 0.1 : floorY[f];
      A.add(
        'floor_concrete',
        BOX(A),
        LL(IDENT, fs.x, fy - 0.06, fs.z, 0, fs.w - WALL * 2, 0.16, fs.d - WALL * 2),
        { masks: [0.2, 0.8, 0.6] }
      );
    }
  }

  // ------------------------------------------------------------- drainpipe --
  // A downpipe has to die into the wall it is clipped to, and on a setback face the wall STOPS
  // at the terrace: clamp the top to the parapet of whatever is actually above the pipe.
  const { streetSide } = spec;
  const pmD = panelMatrix(spec, streetSide, 0);
  const len = sideLen(spec, streetSide);
  const dpTop = setback ? floorY[1] + 0.55 : y + 0.4;
  // Step in from the corner stones until the run clears every opening and balcony.
  const across = [
    ...info.facadeOpenings.filter((o): boolean => o.side === streetSide && !o.reserved),
    ...info.balconies
      .filter(({ side }): boolean => side === streetSide)
      .map(({ x, w }): { localX: number; w: number } => ({ localX: x, w })),
  ];
  for (const end of rng.float() < 0.6 ? [-1, 1] : [-1]) {
    for (let inset = 0.62; inset < 3; inset += 0.1) {
      const x = end * (len / 2 - inset);
      if (across.some((o): boolean => Math.abs(x - o.localX) < o.w / 2 + 0.34)) continue;
      drainpipe(A, pmD, x, dpTop);
      break;
    }
  }

  return info;
}

// =============================================================== facades ====
/**
 * Bay indices an exterior stair run occupies at this floor's height. A flight
 * runs diagonally along the facade, so without this its treads are drawn across
 * the windows and doors they pass. Only the run from 0.1 m above this floor to
 * the next counts, leaving the landing itself clear.
 */
function stairReservedBays(
  spec: BuildingSpec,
  side: number,
  f: number,
  info: BuildingInfo,
  len: number,
  bw: number,
  bays: number
): Set<number> {
  const set = new Set<number>();
  if (!spec.exteriorStairs?.length) return set;
  const fy = info.floorY[f];
  const fyNext = info.floorY[f + 1] ?? info.roofY;
  for (const fl of spec.exteriorStairs) {
    if (fl.side !== side) continue;
    const g = exteriorFlight(info, fl);
    if (g.toY <= fy + 0.1 || g.fromY >= fyNext) continue;
    const bottomX = fl.doorX - g.dir * g.D;
    const at = (yy: number): number => bottomX + g.dir * ((yy - g.fromY) / (g.toY - g.fromY)) * g.D;
    const xa = at(Math.max(g.fromY, fy + 0.1));
    const xb = at(Math.min(g.toY, fyNext));
    const lo = Math.min(xa, xb);
    const hi = Math.max(xa, xb);
    // A flight that starts on an upper floor lands on the flight below it: that
    // bay keeps its door, so the first steps stand in the opening they are
    // reached through rather than against a blank wall.
    const startBay = (fl.fromFloor ?? 0) > 0 ? Math.floor((bottomX + len / 2) / bw) : -1;
    for (let b = 0; b < bays; b++) {
      if (b === startBay) continue;
      const bx = -len / 2 + (b + 0.5) * bw;
      if (bx + bw / 2 > lo && bx - bw / 2 < hi) set.add(b);
    }
  }
  return set;
}

function buildFacade(
  A: Assembler,
  rng: Rng,
  spec: BuildingSpec,
  info: BuildingInfo,
  side: number,
  f: number
): void {
  const { damage, wallKey, streetSide } = spec;
  const h = storeyH(f);
  const bounds = floorBounds(spec, f);
  const len = sideLen(bounds, side);
  const pm = panelMatrix(bounds, side, info.floorY[f]);
  const openFace = side === streetSide || side === spec.secondarySide;

  const bays = Math.max(1, Math.round(len / 3.05));
  const bw = len / bays;
  const openings: FacadeOpening[] = [];
  const stonework = keyedRng('stonework', spec.id).pick(['window_stone', 'window_band'] as const);
  const deco: (() => void)[] = [];

  const cut = spec.wallCuts?.find((c): boolean => c.side === side && c.f === f);
  const reservedBays = stairReservedBays(spec, side, f, info, len, bw, bays);
  // A walkable room stands behind this floor's windows (not a dark backing card).
  const walkable = f < occupiedFloorCount(spec);
  const frontage = FRONTAGES[`${spec.id}/${f}/${side}`];
  if ((walkable || (f === 0 && openFace) || frontage) && frontage?.length !== bays)
    throw new Error(
      `[world] ${spec.id} floor ${f} side ${side} needs ${bays} authored frontage bays`
    );

  for (let b = 0; b < bays; b++) {
    const bx = -len / 2 + (b + 0.5) * bw;
    const reserved = reservedBays.has(b);
    // A reserved bay still runs its facade element, but the adds land in a
    // sink; its opening is left out of the cut and the damage passes.
    // A reserved or cut bay keeps its opening but builds no kit geometry.
    const suppressed = reserved || (!!cut && Math.abs(bx - cut.x) < bw * 0.5);
    const kitA = suppressed ? sinkAdds(A) : A;
    const passage = (kind: 'door' | 'shop', w: number): void => {
      if (reserved) return;
      const from = [...worldOf(pm, bx, 0, -1.15)] as const;
      info.traversable.push({ kind, side, w, from, to: [...worldOf(pm, bx, 0, 1.15)] });
    };
    // edge bays keep more solid wall so corners stay strong
    const room = Math.min(bw - 1.0, 2.6);
    const bay = frontage?.[b];
    const kit = typeof bay === 'string' ? undefined : bay;
    let kind: BayKind = typeof bay === 'string' ? bay : (kit?.[0] ?? 'blank');
    // Only sealed/backdrop facades without an authored row may roll openings.
    if (!bay) {
      if (rng.float() < (openFace ? 0.88 : f === 0 ? 0.4 : 0.6))
        kind = spec.arches && f === 1 ? 'arch' : 'window';
    }

    const here = ([s, floor, bay]: readonly [number, number, number, ...unknown[]]): boolean =>
      s === side && floor === f && bay === b;
    const deck = spec.balconies?.find(here);
    if (deck && suppressed)
      throw new Error(
        `[world] ${spec.id} balcony conflicts with an obstruction at ${side}/${f}/${b}`
      );
    if (deck || spec.terraceDoors?.some(here)) kind = 'balconyDoor';

    switch (kind) {
      case 'door': {
        const usable = floorIsEnterable(spec, f);
        // Leave headroom for the controller's 0.42 m step sweep.
        const doorH = usable ? 2.7 : 2.16;
        const o = { x: bx, y: doorH / 2, w: usable ? 1.8 : 1.12, h: doorH, reserved };
        openings.push(o);
        deco.push((): void =>
          doorUnit(kitA, pm, o, {
            t: WALL,
            leaf: {
              // Rest usable leaves against the inner return, outside traversal.
              open: usable ? Math.PI / 2 : 0,
              style: rng.pick(['door_plank', 'door_panel']),
              key: rng.pick(JOINERY),
            },
          })
        );
        if (usable) passage('door', o.w);
        break;
      }
      case 'shop': {
        if (kit?.[0] !== 'shop')
          throw new Error(`[world] ${spec.id} shop needs an authored frontage bay`);
        const sw = Math.min(bw - 0.75, 3.1);
        const o = { x: bx, y: 1.32, w: sw, h: 2.58, reserved };
        openings.push(o);
        const [, access, canopy] = kit;
        const usable = typeof access !== 'number';
        if (usable && !floorIsEnterable(spec, f))
          throw new Error(`[world] ${spec.id} shop access needs an enterable floor`);
        const drop = typeof access === 'number' ? access : 0;
        deco.push((): void => shopfront(kitA, pm, o, rng, { t: WALL, drop, counter: !usable }));
        if (access === 'entry') passage('shop', o.w);
        if (canopy && suppressed)
          throw new Error(
            `[world] ${spec.id} awning conflicts with an obstruction at ${side}/${f}/${b}`
          );
        if (canopy) {
          const [depth, supports] = canopy;
          const aw = sw + 0.5;
          const awY = o.y + o.h / 2 + 0.55;
          const clothRng = keyedRng('awning-cloth', spec.id, side, f, b);
          deco.push((): void =>
            awning(A, pm, bx, awY, aw, clothRng, {
              depth,
              keys: [clothRng.pick(['fabric_red', 'fabric_teal', 'fabric_cream']), 'fabric_cream'],
              legs: supports === 'posts',
            })
          );
          info.awnings.push({ x: bx, y: awY, pm });
        }
        break;
      }
      case 'window':
      case 'arch': {
        const authored = kit?.[0] === kind ? kit : undefined;
        const details = authored?.slice(3);
        const arched = kind === 'arch';
        const w = authored?.[1] ?? Math.min(room, arched ? 1.35 : rng.range(1.05, 1.3));
        const height = arched ? 1.9 : f === 0 ? 1.62 : 1.48;
        const o = {
          x: bx,
          y: arched ? 1.95 : (f === 0 ? 1.05 : 0.95) + height / 2,
          w,
          h: height,
          reserved,
          ...(arched ? { arch: 0.62 } : {}),
        };
        openings.push(o);
        const broken = details
          ? details.includes('broken')
          : rng.float() < (arched ? 0.2 : damage * 1.6);
        const st =
          authored?.[2] ??
          (broken && !arched ? 'open' : windowState(rng, f, damage, !openFace || f > 0));
        const windowRng = authored ? keyedRng('window-dress', spec.id, f, side, b) : rng;
        // Sealed rooms that are shut up for the afternoon watch the street through an oriel.
        const oriel = details
          ? details.includes('oriel')
          : !arched && f > 0 && !walkable && (st === 'shuttered' || windowRng.float() < 0.12);
        deco.push((): void => {
          if (oriel) {
            const leaf = keyedRng('oriel', spec.id).pick(['wood_dark', 'joinery_teal', 'wood']);
            addModule(kitA, 'mashrabiya', LL(pm, bx, o.y, 0), { leaf });
            return;
          }
          windowUnit(kitA, pm, o, windowRng, {
            t: WALL,
            broken,
            state: st,
            back: !walkable,
            grille: details
              ? details.includes('grille')
              : !arched && f === 0 && st !== 'boarded' && rng.float() < 0.55,
            shutters: details
              ? details.includes('shutters')
              : !arched && f > 0 && (st === 'shuttered' || rng.float() < 0.4),
            shutterKey: windowRng.pick(JOINERY),
            curtain:
              st === 'curtain' ||
              (!authored && (arched || st === 'glazed') && windowRng.float() < 0.3),
            surround: arched ? 'window_arch' : openFace ? stonework : 'window_band',
          });
        });
        break;
      }
      case 'balconyDoor': {
        const ww = Math.min(room, 1.15);
        const o = { x: bx, y: 1.12, w: ww, h: 2.24, reserved };
        openings.push(o);
        if (walkable && !reserved) {
          // Floor the wall's thickness, running on under the slabs inside and outside.
          A.add('floor_concrete', BOX(A), LL(pm, bx, -0.105, WALL * 0.5, 0, o.w, 0.2, WALL * 2), {
            masks: [0.3, 0.55, 0.35],
          });
        }
        const bwid = Math.min(bw - 0.35, 2.6);
        deco.push((): void => {
          doorUnit(kitA, pm, o, {
            t: WALL,
            leaf: {
              open: walkable ? Math.PI / 2 : 0,
              style: 'door_panel',
              key: rng.pick(JOINERY),
            },
          });
          if (!deck) return;
          const [, , , depth, railing] = deck;
          // The slab continues the floor, just under the door sill.
          const balY = 0.03;
          balcony(A, pm, bx, balY, bwid, { depth, railing, key: wallKey });
          info.balconies.push({ side, x: bx, y: balY, w: bwid, pm });
        });
        break;
      }
      case 'ragged': {
        openings.push({
          x: bx,
          y: h * 0.48,
          w: Math.min(bw - 0.4, 2.2),
          h: h * 0.6,
          ragged: 0.22,
          reserved,
        });
        break;
      }
      default:
        break;
    }
  }

  for (const o of openings) {
    const wp = worldOf(pm, o.x, o.y, 0);
    info.facadeOpenings.push({
      side,
      f,
      localX: o.x,
      x: wp[0],
      z: wp[2],
      w: o.w,
      y0: wp[1] - o.h / 2,
      y1: wp[1] + o.h / 2,
      // Kept for furnishing to see the authored wall.
      reserved: o.reserved,
    });
  }
  let wallHoles: WallOpening[] = openings.filter((o): boolean => !o.reserved);
  if (cut) {
    wallHoles = wallHoles.filter((o): boolean => Math.abs(o.x - cut.x) >= bw * 0.5);
    wallHoles.push({ x: cut.x, y: cut.h / 2, w: cut.w, h: cut.h });
    // A sill over the uneven top of the wall below.
    A.add('limestone', BOX(A), LL(pm, cut.x, 0, WALL / 2, 0, cut.w, 0.03, WALL + 0.04), {
      masks: [0.5, 0.4, 0.2],
    });
  }

  // ---- the wall itself ----
  const isTop = f === spec.floors - 1;
  facadeWall(A, pm, {
    w: len,
    h: isTop ? h - 0.04 : h, // the roof slab covers the top
    t: WALL,
    key: wallKey,
    openings: wallHoles,
    rng,
    warp: 0.02,
    paint: ({ x, y: wy, z, out }): void => {
      // extra grime toward the base of the ground floor and under the eaves
      const base = f === 0 ? Math.max(0, 1 - wy / 1.4) : 0;
      const n = fbm3(x * 0.7, wy * 0.7, z * 0.7, 2);
      out[0] = Math.min(1, out[0] * 0.5 + damage * 0.5);
      out[1] = Math.min(1, out[1] + base * base * 0.55 * (0.5 + n));
      out[2] = Math.min(1, out[2] + base * base * 0.4);
    },
  });

  for (const fn of deco) fn();

  // ---- string course between floors, cornice under the parapet ----
  const half = len / 2;
  if (!isTop) {
    if (openFace || rng.float() < 0.5) addRun(A, 'string', pm, -half - 0.05, half + 0.05, h - 0.09);
  } else {
    if (openFace) addRun(A, 'cornice', pm, -half - 0.1, half + 0.1, h - 0.12);
    else addRun(A, 'string', pm, -half - 0.05, half + 0.05, h - 0.09);
  }
  // ---- dressed corner at the panel's +x end ----
  if (openFace || (side + 3) % 4 === streetSide) {
    const base = f === 0 ? PLINTH_H : 0;
    const top = h - (isTop ? 0.28 : 0.18);
    const pairs = Math.round((top - base) / 0.62);
    const rise = (top - base) / pairs;
    for (let i = 0; i < pairs; i++)
      addModule(A, 'quoin', LL(pm, half, base + i * rise, 0, 0, 1, rise / 0.62, 1));
  }

  // ---- bullet pocks, clustered where somebody took cover ----
  const bursts = Math.round(damage * 6) + (openFace ? 2 : 0);
  for (let i = 0; i < bursts; i++) {
    const cx = rng.range(-len / 2 + 0.4, len / 2 - 0.4);
    const cy = rng.range(0.5, Math.min(h - 0.4, 3.0));
    const n = rng.int(3, 9);
    for (let j = 0; j < n; j++) {
      const px = cx + rng.gauss() * 0.45;
      const py = cy + rng.gauss() * 0.32;
      if (Math.abs(px) > len / 2 - 0.15) continue;
      if (py < 0.15 || py > h - 0.15) continue;
      // skip pocks that would land inside an opening
      if (inOpening(px, py, wallHoles, 0.05)) continue;
      // Just proud of the render. The pock is a raised-rim crater now, not a
      // solid cone, so burying the origin 4 mm inside the wall (which is what
      // hid the old cone's base) would sink the whole thing out of sight.
      const wp = worldOf(pm, px, py, 0.0015);
      const s = rng.range(0.55, 1.5);
      A.putS('pock', wp[0], wp[1], wp[2], SIDE_YAW[side] + Math.PI, s, s, rng.range(0.5, 1.2));
      rng.float(); // Keep the seeded placement sequence after removing the grime draw.
    }
  }
}

// ================================================================= slabs ====
/** Floor slab for one level, with the stairwell void left open. */
function interiorSlab(
  A: Assembler,
  spec: BuildingSpec,
  bounds: FloorBounds,
  y: number,
  level: number,
  roof = false
): void {
  const iw = bounds.w - WALL * 2;
  const id = bounds.d - WALL * 2;
  const key = roof ? 'roof_screed' : 'floor_concrete';
  const hole = spec.stairHoles?.[level];
  const thick = roof ? 0.26 : 0.2;
  // [inset, top, thickness]: a roof runs on over the wall tops, which are thicker than the parapet
  const layers = roof
    ? [
        [0.02, y, 0.1],
        [WALL, y - 0.1, thick - 0.1],
      ]
    : [[WALL, y, thick]];
  for (const [inset, top, height] of layers) {
    const x0 = bounds.x - bounds.w / 2 + inset;
    const x1 = bounds.x + bounds.w / 2 - inset;
    const z0 = bounds.z - bounds.d / 2 + inset;
    const z1 = bounds.z + bounds.d / 2 - inset;
    // picture-frame decomposition around the void
    const parts = hole
      ? [
          [x0, z0, x1, hole.z0],
          [x0, hole.z1, x1, z1],
          [x0, hole.z0, hole.x0, hole.z1],
          [hole.x1, hole.z0, x1, hole.z1],
        ]
      : [[x0, z0, x1, z1]];
    for (const [ax, az, bx, bz] of parts) {
      const w = bx - ax;
      const d = bz - az;
      if (w < 0.05 || d < 0.05) continue;
      const [cx, cz] = [(ax + bx) / 2, (az + bz) / 2];
      A.add(key, BOX(A), LL(IDENT, cx, top - height / 2, cz, 0, w, height, d), {
        masks: roof ? [0.45, 0.25, 0.12] : [0.3, 0.55, 0.35],
      });
      if (roof) continue;
      // the boards the joists carry, so a ceiling is not the floor above seen from below
      A.add('wood', BOX(A), LL(IDENT, cx, y - thick - 0.006, cz, 0, w, 0.012, d), {
        masks: [0.2, 0.5, 0.3],
        visualOnly: true,
      });
    }
  }
  // exposed ceiling beams / joists under the slab, seen from inside
  if (!roof && level <= interiorFloorCount(spec)) {
    const n = Math.max(2, Math.round(id / 1.5));
    const xL = bounds.x - iw / 2;
    const xR = bounds.x + iw / 2;
    for (let i = 0; i < n; i++) {
      const bz = bounds.z - id / 2 + ((i + 0.5) / n) * id;
      const spans =
        hole && bz > hole.z0 - 0.08 && bz < hole.z1 + 0.08
          ? [
              [xL, hole.x0],
              [hole.x1, xR],
            ]
          : [[xL, xR]];
      for (const [ax, bx] of spans) {
        const jw = bx - ax;
        if (jw < 0.2) continue;
        A.add(
          'wood_dark',
          BOX(A),
          LL(IDENT, (ax + bx) / 2, y - thick - 0.08, bz, 0, jw, 0.16, 0.13),
          {
            masks: [0.4, 0.6, 0.5],
          }
        );
      }
    }
  }
}

function exteriorFlight(info: BuildingInfo, fl: ExteriorStair): FlightInfo {
  const fromY = info.floorY[fl.fromFloor ?? 0];
  const toY = info.floorY[fl.toFloor ?? 1] ?? info.roofY;
  const steps = Math.max(6, Math.round((toY - fromY) / 0.19));
  const run = fl.run ?? 0.275;
  const sw = fl.w;
  const dir = fl.dir ?? 1;
  const out = fl.out ?? 0.08;
  const landW = 1.2;
  return {
    fromY,
    toY,
    steps,
    rise: (toY - fromY) / steps,
    run,
    D: steps * run,
    sw,
    dir,
    out,
    landW,
    landX: fl.doorX + dir * (landW / 2),
    landD: sw + out,
  };
}

function roofGapsFromStairs(spec: BuildingSpec, info: BuildingInfo): ParapetGap[] {
  const gaps = [];
  for (const fl of spec.exteriorStairs ?? []) {
    const g = exteriorFlight(info, fl);
    if (Math.abs(g.toY - info.roofY) > 0.01) continue;
    const wp = worldOf(panelMatrix(floorBounds(spec, 0), fl.side, 0), g.landX, 0, 0);
    gaps.push({ side: fl.side, x: wp[0], w: g.landW + 0.9 });
  }
  return gaps;
}

function buildExteriorStairs(A: Assembler, spec: BuildingSpec, info: BuildingInfo): void {
  for (const fl of spec.exteriorStairs ?? []) {
    const g = exteriorFlight(info, fl);
    const wall = panelMatrix(spec, fl.side, 0);
    const key = fl.key ?? 'concrete';
    const flight = LL(
      wall,
      fl.doorX - g.dir * g.D,
      g.fromY,
      -(g.sw / 2) - g.out,
      g.dir > 0 ? Math.PI / 2 : -Math.PI / 2
    ).clone();
    stairRun(A, flight, key, g.sw, g.steps, g.rise, g.run, fl);
    // Cross the facade thickness and run on under the interior slab, including roofs.
    const inward = WALL * 2;
    A.add(
      key,
      BOX(A),
      LL(wall, g.landX, g.toY - 0.075, (inward - g.landD) / 2, 0, g.landW, 0.14, g.landD + inward),
      {
        masks: [0.55, 0.5, 0.25],
      }
    );
    const railKey = fl.railKey ?? 'metal_rust';
    const edge = LL(wall, g.landX - g.landW / 2, g.toY, -g.landD, Math.PI / 2).clone();
    railFence(A, edge, g.landW, railKey);
    if (fl.endRail !== false) {
      const end = LL(wall, g.landX + (g.dir * g.landW) / 2, g.toY, -g.landD).clone();
      railFence(A, end, g.landD, railKey);
    }
  }
}

function buildLadders(A: Assembler, spec: BuildingSpec, info: BuildingInfo): void {
  for (const { floor, along, wall, key } of spec.ladders ?? []) {
    const fs = floorBounds(spec, floor);
    const iw = fs.w - WALL * 2;
    const id = fs.d - WALL * 2;
    const x0 = fs.x - iw / 2;
    const x = wall === 'east' ? x0 + iw : x0;
    const z = fs.z - id / 2 + along * id;
    const nx = wall === 'east' ? -1 : 1;
    const y0 = info.floorY[floor];
    const y1 = info.roofY;
    const foot = trs(new THREE.Matrix4(), x, y0, z, (nx * Math.PI) / 2);
    ladderRun(A, foot, y1 - y0, 0.56, key);
    // Rungs project .075 m from the wall: .46 leaves .025 m beyond the .36 m
    // standing capsule, so climbing never relies on collision simplification
    // happening to drop the rungs. Roof hatches are .86 m deep to match.
    info.ladders.push({ x: x + nx * 0.46, z, y0, y1, radius: 0.42, nx, nz: 0 });
  }
}

function fenceHole(A: Assembler, { x0, x1, z0, z1, rails, railKey }: StairHole, y: number): void {
  const edges = {
    east: [x1, z0, 0, z1 - z0],
    west: [x0, z1, Math.PI, z1 - z0],
    north: [x1, z1, -Math.PI / 2, x1 - x0],
    south: [x0, z0, Math.PI / 2, x1 - x0],
  };
  for (const side of rails) {
    const [x, z, ry, length] = edges[side];
    railFence(A, trs(new THREE.Matrix4(), x, y, z, ry), length, railKey);
  }
}

// ============================================================= interiors ====
function buildInterior(A: Assembler, spec: BuildingSpec, info: BuildingInfo): void {
  const it = PARTITION_THICKNESS;
  const groundFloorY = spec.interiorFloors ? 0.16 : PLINTH_H;

  // Share one floor datum between the slab, furnishing and traversal.
  A.add(
    'floor_concrete',
    BOX(A),
    LL(IDENT, spec.x, groundFloorY - 0.07, spec.z, 0, spec.w - WALL * 2, 0.14, spec.d - WALL * 2),
    { masks: [0.3, 0.6, 0.4] }
  );

  const rooms = spec.rooms!;
  const accessibleFloors = occupiedFloorCount(spec);
  for (let f = 0; f < accessibleFloors; f++) {
    // Room plans are normalised, so they follow a setback automatically.
    const fs = floorBounds(spec, f);
    const iw = fs.w - WALL * 2;
    const id = fs.d - WALL * 2;
    const x0 = fs.x - iw / 2;
    const z0 = fs.z - id / 2;
    const fy = info.floorY[f] + (f === 0 ? groundFloorY : 0);
    const fh = f === 0 ? GROUND_H - groundFloorY : UPPER_H;
    // partitions for this floor
    const plan = rooms[Math.min(f, rooms.length - 1)];
    const partitions = [];
    const doors = info.traversable.map((opening): { x: number; z: number } => ({
      x: (opening.from[0] + opening.to[0]) / 2,
      z: (opening.from[2] + opening.to[2]) / 2,
    }));
    for (const wall of plan.walls) {
      const [ax, az, bx, bz, doorAt] = wall;
      const wx0 = x0 + ax * iw;
      const wz0 = z0 + az * id;
      const wx1 = x0 + bx * iw;
      const wz1 = z0 + bz * id;
      partitions.push({ x0: wx0, z0: wz0, x1: wx1, z1: wz1 });
      const len = Math.hypot(wx1 - wx0, wz1 - wz0);
      const ry = Math.atan2(wx1 - wx0, wz1 - wz0) - Math.PI / 2;
      const pm = trs(
        new THREE.Matrix4(),
        (wx0 + wx1) / 2 - Math.sin(ry) * (it / 2),
        fy,
        (wz0 + wz1) / 2 - Math.cos(ry) * (it / 2),
        ry
      );
      const rng = keyedRng('partition', spec.id, f, ax, az, bx, bz);
      const holes = [];
      if (doorAt !== undefined) {
        holes.push({ x: -len / 2 + doorAt * len, y: 1.18, w: 1.05, h: 2.36 });
        doors.push({ x: wx0 + (wx1 - wx0) * doorAt, z: wz0 + (wz1 - wz0) * doorAt });
      }
      facadeWall(A, pm, {
        w: len,
        // Stop inside the slab above, or the wall's top shows as a strip in the next floor.
        h: fh - 0.1,
        t: it,
        key: 'plaster_white',
        openings: holes,
        rng,
        warp: 0.012,
        paint: ({ y, out }): void => {
          const base = Math.max(0, 1 - y / 1.1);
          out[1] = Math.min(1, out[1] + base * base * 0.5);
          out[2] = Math.min(1, out[2] + base * base * 0.35);
        },
      });
      for (const hole of holes) {
        doorUnit(A, pm, hole, { t: it });
      }
    }

    // ---- stairs rising out of this floor ----
    for (const fl of spec.stairFlights ?? []) {
      if (fl.floor !== f) continue;
      const climb = (info.floorY[f + 1] ?? info.roofY) - fy;
      const steps = Math.max(6, Math.round(climb / 0.19));
      const pm = trs(new THREE.Matrix4(), x0 + fl.x * iw, fy, z0 + fl.z * id, 0);
      stairRun(A, pm, 'concrete_dark', fl.w, steps, climb / steps, 0.275, fl);
    }

    const hole = spec.stairHoles?.[f];
    if (hole) fenceHole(A, hole, fy);

    // furnishing
    const used = new Set<string>();
    for (const r of plan.furnish) {
      const roomId = `${spec.id}/${f}/${r.id}`;
      if (used.has(roomId)) throw new Error(`[world] duplicate furnished room ${roomId}`);
      used.add(roomId);
      furnishRoom(A, roomId, {
        x0: x0 + r.x0 * iw,
        z0: z0 + r.z0 * id,
        x1: x0 + r.x1 * iw,
        z1: z0 + r.z1 * id,
        y: fy,
        h: fh,
        envelope: { x0, z0, x1: x0 + iw, z1: z0 + id },
        facadeOpenings: info.facadeOpenings.filter((opening): boolean => opening.f === f),
        partitions,
        doors,
        voids: Object.values(spec.stairHoles ?? {}),
      });
    }
  }

  buildLadders(A, spec, info);

  const roofHole = spec.stairHoles?.[spec.floors];
  if (roofHole) fenceHole(A, roofHole, info.roofY);

  // roof access: a stair penthouse box with an open doorway
  if (spec.roofAccess && roofHole) {
    const rng = keyedRng('roof-access', spec.id);
    const px = (roofHole.x0 + roofHole.x1) / 2;
    const pz = roofHole.z1 + 1.35;
    const y = info.roofY;
    for (let side = 0; side < 4; side++) {
      const pm = panelMatrix({ x: px, z: pz, w: 2.4, d: 2.6 }, side, y);
      const holes = side === 0 || side === 2 ? [{ x: 0, y: 1.08, w: 1.05, h: 2.16 }] : [];
      facadeWall(A, pm, {
        w: side === 0 || side === 2 ? 2.4 : 2.6,
        h: 2.5,
        t: 0.22,
        key: spec.wallKey,
        openings: holes,
        rng,
        warp: 0.015,
      });
    }
    A.add('limestone', BOX(A), LL(IDENT, px, y + 2.6, pz, 0, 2.7, 0.2, 2.9), {
      masks: [0.5, 0.45, 0.2],
    });
  }
}

/** Loose fragments around the fixed collapse site. */
export function dressCollapse(A: Assembler, info: BuildingInfo, x: number, z: number): void {
  rubbleMound(A, keyedRng('collapse', info.spec.id), x, info.floorY.at(-1)!, z, 2.1);
}
