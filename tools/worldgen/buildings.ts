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
import { fbm3, keyedRng, runoffStreak } from './util.ts';

interface StairFlight extends StairOptions {
  floor: number;
  x: number;
  z: number;
  w?: number;
  ry?: number;
  run?: number;
  landing?: boolean;
}
interface ExteriorStair extends StairOptions {
  side: number;
  doorX: number;
  toFloor?: number;
  fromFloor?: number;
  run?: number;
  w?: number;
  dir?: number;
  out?: number;
  endRail?: boolean;
}
interface StairHole extends RectXZ {
  rails?: ('east' | 'west' | 'north' | 'south')[];
  railKey?: string;
}
interface RoomPlan {
  walls: [number, number, number, number, (number | null)?][];
  furnish?: ({ id: string } & RectXZ)[];
}
type BayKind = 'blank' | 'door' | 'shop' | 'window' | 'arch' | 'balconyDoor' | 'ragged';
export interface BuildingSpec {
  id: string;
  x: number;
  z: number;
  w: number;
  d: number;
  t?: number;
  floors?: number;
  enterable?: boolean;
  interiorFloors?: number;
  plinthH?: number;
  damage?: number | undefined;
  wallKey?: string;
  stairFlights?: StairFlight[];
  exteriorStairs?: ExteriorStair[];
  groundH?: number;
  upperH?: number;
  streetSide?: number;
  secondarySide?: number;
  plinthKey?: string;
  parapetKey?: string;
  parapetH?: number;
  parapet?: boolean;
  setback?: { from: number; depth: number; side?: number };
  arches?: boolean;
  balconies?: [
    side: number,
    floor: number,
    bay: number,
    depth: number,
    railing: 'concrete' | 'metal',
  ][];
  ruin?: boolean;
  shutterKey?: string;
  roofProps?: number;
  roofAccess?: boolean;
  collapseDebris?: [x: number, z: number];
  bayKinds?: Partial<
    Record<number, Partial<Record<number, Partial<Record<number, 'balconyDoor'>>>>>
  >;
  stairHoles?: Partial<Record<number, StairHole>>;
  ladders?: {
    floor?: number;
    w?: number;
    along?: number;
    wall?: 'west' | 'east' | 'south' | 'north';
    key?: string;
    catchInset?: number;
    radius?: number;
  }[];
  rooms?: RoomPlan[];
  wallCuts?: { side: number; f: number; x: number; w?: number; h?: number }[];
}
interface Terrace {
  cx: number;
  cz: number;
  sx: number;
  sz: number;
  y: number;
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
interface FacadeContext {
  side: number;
  f: number;
  y: number;
  h: number;
  t: number;
  wallKey: string;
  streetSide: number;
  floors: number;
}
interface FacadeOpening extends WallOpening {
  kind: string;
  reserved?: boolean;
}
export interface TraversableOpening {
  kind: 'door' | 'shop';
  side: number;
  w: number;
  from: [number, number, number];
  to: [number, number, number];
}
export interface BuildingInfo {
  spec: BuildingSpec;
  terraces?: Terrace[];
  roofSpec?: FloorBounds;
  floorY: number[];
  floorYs: number[];
  roofY: number;
  top: number;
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
    kind: string;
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
    floor: number;
    bay: number;
    x: number;
    y: number;
    w: number;
    d: number;
    pm: THREE.Matrix4;
  }>;
  windows: Array<{
    side: number;
    f: number;
    state: string;
    x: number;
    y: number;
    w: number;
    h: number;
    pm: THREE.Matrix4;
  }>;
  awnings: Array<{ side: number; x: number; y: number; w: number; pm: THREE.Matrix4 }>;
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

const SIDE = [
  { ry: 0, n: [0, 0, -1] },
  { ry: -Math.PI / 2, n: [1, 0, 0] },
  { ry: Math.PI, n: [0, 0, 1] },
  { ry: Math.PI / 2, n: [-1, 0, 0] },
];

const _pm = new THREE.Matrix4();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

/** True when a centred patch of half-size (hw, hh) overlaps a facade opening. */
function inOpening(
  x: number,
  y: number,
  hw: number,
  hh: number,
  openings: WallOpening[],
  pad = 0
): boolean {
  for (const o of openings) {
    if (Math.abs(x - o.x) < o.w / 2 + hw + pad && Math.abs(y - o.y) < o.h / 2 + hh + pad)
      return true;
  }
  return false;
}

function panelMatrix(
  spec: Pick<BuildingSpec, 'x' | 'z' | 'w' | 'd'>,
  side: number,
  y: number
): THREE.Matrix4 {
  const { x, z, w, d } = spec;
  const s = SIDE[side];
  let px = x;
  let pz = z;
  if (side === 0) pz = z - d / 2;
  else if (side === 2) pz = z + d / 2;
  else if (side === 1) px = x + w / 2;
  else px = x - w / 2;
  _e.set(0, s.ry, 0);
  _q.setFromEuler(_e);
  _p.set(px, y, pz);
  _s.set(1, 1, 1);
  return _pm.compose(_p, _q, _s);
}

const JOINERY = ['joinery_teal', 'joinery_green', 'joinery_blue', 'wood_dark'] as const;

const sideLen = (spec: Pick<BuildingSpec, 'w' | 'd'>, side: number): number =>
  side === 0 || side === 2 ? spec.w : spec.d;
const interiorFloorCount = (spec: BuildingSpec): number =>
  spec.enterable ? (spec.interiorFloors ?? spec.floors!) : 0;
const floorIsEnterable = (spec: BuildingSpec, floor: number): boolean =>
  floor < interiorFloorCount(spec);
function occupiedFloorCount(spec: BuildingSpec): number {
  const n = interiorFloorCount(spec);
  let top = 0;
  for (const fl of spec.stairFlights ?? []) top = Math.max(top, fl.floor + 2);
  return Math.min(spec.floors ?? n, Math.max(n, top));
}
function sinkAdds(A: Assembler): GeometrySink {
  return {
    cache: (id: string, fn: () => THREE.BufferGeometry): THREE.BufferGeometry => A.cache(id, fn),
    add(): void {},
    addOnce(): void {},
  };
}
/**
 * Per-floor footprint. `spec.setback = { from, depth, side? }` pulls every floor
 * at or above `from` back from one face, leaving a roof terrace over the floor
 * below — the standard Mediterranean/Levantine form, and the thing that lets
 * afternoon sun down onto the street instead of walling it into shade.
 */
type FloorBounds = Pick<BuildingSpec, 'x' | 'z' | 'w' | 'd'>;

function floorBounds(spec: BuildingSpec, f: number): FloorBounds {
  const sb = spec.setback;
  if (!sb || f < sb.from) return spec;
  const d = sb.depth;
  const side = sb.side ?? spec.streetSide ?? 0;
  return {
    x: side === 1 ? spec.x - d / 2 : side === 3 ? spec.x + d / 2 : spec.x,
    z: side === 0 ? spec.z + d / 2 : side === 2 ? spec.z - d / 2 : spec.z,
    w: side === 1 || side === 3 ? spec.w - d : spec.w,
    d: side === 0 || side === 2 ? spec.d - d : spec.d,
  };
}

/** Perimeter base course with every ground-floor opening subtracted. */
function openPlinth(
  A: Assembler,
  spec: BuildingSpec,
  info: BuildingInfo,
  t: number,
  height: number,
  key: string
): void {
  for (let side = 0; side < 4; side++) {
    const len = sideLen(spec, side);
    const holes = info.facadeOpenings
      .filter(
        (opening): boolean =>
          !opening.reserved && opening.side === side && opening.f === 0 && opening.y0 < height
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
    const pm = panelMatrix(spec, side, 0).clone();
    for (const [a, b] of segments) {
      A.add(
        key,
        BOX(A),
        LL(pm, (a + b) / 2, (height - BED) / 2, 0, 0, b - a, height + BED, t + 0.14),
        {
          masks: [0.2, 0.45, 0.25],
        }
      );
    }
    // Threshold stones: the floor stops at the wall's inner face, the pavement at its outer one.
    for (const o of info.facadeOpenings) {
      if (o.reserved || o.side !== side || o.f !== 0 || o.y0 > 0.16) continue;
      A.add('limestone', BOX(A), LL(pm, o.localX, 0.06, t / 2 - 0.02, 0, o.w, 0.2, t + 0.04), {
        masks: [0.3, 0.35, 0.2],
      });
    }
  }
}

/** The strip of roof left exposed by a setback: slab, coping and a parapet. */
function terrace(A: Assembler, spec: BuildingSpec, y: number): Terrace {
  const sb = spec.setback!;
  const side = sb.side ?? spec.streetSide ?? 0;
  const d = sb.depth;
  const horiz = side === 1 || side === 3;
  const sign = side === 1 || side === 2 ? 1 : -1;
  const cx = horiz ? spec.x + sign * (spec.w / 2 - d / 2) : spec.x;
  const cz = horiz ? spec.z : spec.z + sign * (spec.d / 2 - d / 2);
  const sx = horiz ? d : spec.w;
  const sz = horiz ? spec.d : d;
  // Slightly raised to cover the uneven tops of the walls below, which are thicker than the parapet.
  A.add('roof_screed', BOX(A), LL(IDENT, cx, y - 0.105, cz, 0, sx + 0.08, 0.26, sz + 0.08), {
    masks: [0.45, 0.3, 0.15],
  });
  // parapet along the exposed edge, low enough to fight over from the terrace
  const ph = 0.92;
  const px = horiz ? spec.x + sign * (spec.w / 2 - 0.11) : spec.x;
  const pz = horiz ? spec.z : spec.z + sign * (spec.d / 2 - 0.11);
  A.add(
    spec.wallKey ?? 'plaster_cream',
    BOX(A),
    LL(IDENT, px, y + ph / 2, pz, 0, horiz ? 0.22 : spec.w + 0.1, ph, horiz ? spec.d + 0.1 : 0.22),
    {
      masks: [0.1, 0.25, 0.1],
    }
  );
  const run = (horiz ? spec.d : spec.w) / 2 + 0.1;
  addRun(A, 'coping', LL(IDENT, px, y + ph, pz, horiz ? Math.PI / 2 : 0).clone(), -run, run, 0);
  // the returns at each end of the terrace
  for (const s of [-1, 1]) {
    const ex = horiz ? cx : spec.x + s * (spec.w / 2 - 0.11);
    const ez = horiz ? spec.z + s * (spec.d / 2 - 0.11) : cz;
    A.add(
      spec.wallKey ?? 'plaster_cream',
      BOX(A),
      LL(IDENT, ex, y + ph / 2, ez, 0, horiz ? d : 0.22, ph, horiz ? 0.22 : d),
      {
        masks: [0.1, 0.25, 0.1],
      }
    );
  }
  return { cx, cz, sx, sz, y };
}

/**
 * @returns {object} anchors for the dressing pass:
 *   { facades:[{side, x, y, ry, wx, wz, nx, nz}], roof:{...}, balconies:[] }
 */
export function buildBuilding(A: Assembler, spec: BuildingSpec): BuildingInfo {
  const rng = keyedRng('building', spec.id);
  const t = spec.t ?? 0.34;
  const floors = spec.floors ?? 3;
  const groundH = spec.groundH ?? 3.45;
  const upperH = spec.upperH ?? 3.05;
  const wallKey = spec.wallKey ?? 'plaster_cream';
  const streetSide = spec.streetSide ?? 0;
  const info: BuildingInfo = {
    spec,
    floorY: [],
    floorYs: [0],
    balconies: [],
    roofY: 0,
    windows: [],
    awnings: [],
    facadeOpenings: [],
    traversable: [],
    ladders: [],
    top: 0,
  };

  // ---------------------------------------------------------------- plinth --
  // A base course everywhere: catches the ground grime band and stops the walls
  // reading as slabs dropped on a plane. It stands too little proud to survive collision
  // simplification, so it must stay within the light bake's 6 cm depth tolerance.
  const plinthH = spec.plinthH ?? 0.42;
  if (!spec.enterable) {
    A.add(
      spec.plinthKey ?? 'ashlar',
      BOX(A),
      LL(
        IDENT,
        spec.x,
        (plinthH - BED) / 2,
        spec.z,
        0,
        spec.w + 0.08,
        plinthH + BED,
        spec.d + 0.08
      ),
      { masks: [0.2, 0.45, 0.25] }
    );
  }

  let y = 0;
  info.terraces = [];
  // Full floor datum up front: a facade needs every floor height — including
  // the roof — to know which bays an exterior stair crosses.
  for (let f = 0; f < floors; f++)
    info.floorYs.push(info.floorYs[f] + (f === 0 ? groundH : upperH));
  for (let f = 0; f < floors; f++) {
    const h = f === 0 ? groundH : upperH;
    const fs = floorBounds(spec, f);
    info.floorY.push(y);
    for (let side = 0; side < 4; side++) {
      const facadeRng = keyedRng('facade', spec.id, f, side);
      buildFacade(A, facadeRng, spec, fs, info, { side, f, y, h, t, wallKey, streetSide, floors });
    }
    // ---- floor / ceiling slab of the NEXT level ----
    y += h;
    if (f < floors - 1) {
      interiorSlab(A, spec, floorBounds(spec, f + 1), y, t, f + 1);
      // the setback happens on top of this floor: dress the exposed strip
      if (spec.setback && f + 1 === spec.setback.from) {
        info.terraces.push(terrace(A, spec, y));
      }
    }
  }
  if (spec.balconies && info.balconies.length !== spec.balconies.length)
    throw new Error(`[world] ${spec.id} has duplicate or out-of-range balcony bays`);
  info.roofY = y;
  info.top = y;
  if (spec.enterable) {
    openPlinth(A, spec, info, t, plinthH, spec.plinthKey ?? 'ashlar');
  }

  // ------------------------------------------------------------------ roof --
  const ts = floorBounds(spec, floors - 1);
  interiorSlab(A, spec, ts, y, t, floors, true);
  if (spec.parapet !== false) {
    parapet(A, spec.parapetKey ?? wallKey, ts.x, ts.z, ts.w + 0.1, ts.d + 0.1, y, rng, {
      h: spec.parapetH ?? 0.78,
      t: 0.22,
      gaps: roofGapsFromStairs(spec, info),
    });
  }
  info.roofSpec = ts;

  // ----------------------------------------------------------- interiors ---
  if (spec.enterable) {
    buildInterior(A, spec, info, t, groundH, upperH, floors);
    buildExteriorStairs(A, spec, info);
    const accessibleFloors = occupiedFloorCount(spec);
    if (accessibleFloors < floors) {
      // Back unauthored upper rooms with a dark core.
      const top = floorBounds(spec, floors - 1);
      const inset = 2.0;
      const cw = Math.max(1.0, top.w - inset * 2);
      const cd = Math.max(1.0, top.d - inset * 2);
      const base = info.floorY[accessibleFloors];
      const coreH = Math.max(0.5, y - base - 0.45);
      A.add('interior_shell', BOX(A), LL(IDENT, top.x, base + coreH / 2, top.z, 0, cw, coreH, cd), {
        masks: [0.1, 0.95, 0.9],
      });
    }
  } else {
    // Non-enterable: a dark core so windows read as depth, not as a hole into
    // a lit empty shell.
    // Sized off the SMALLEST floor plate so a setback never leaves the core
    // poking out through an upper wall.
    const top = floorBounds(spec, floors - 1);
    const inset = 2.0;
    const cw = Math.max(1.0, top.w - inset * 2);
    const cd = Math.max(1.0, top.d - inset * 2);
    // Stop the core short of the roof slab: coplanar faces z-fight, and a dark
    // core showing through the roof turns every rooftop into a grey blotch.
    const coreH = Math.max(0.5, y - 0.45);
    // `interior_shell`, not white plaster: seen through a doorway or a blown-out
    // hole a bright core reads as a sheet of paper taped behind the opening.
    A.add('interior_shell', BOX(A), LL(IDENT, top.x, coreH / 2, top.z, 0, cw, coreH, cd), {
      masks: [0.1, 0.95, 0.9],
    });
    for (let f = 0; f < floors; f++) {
      const fs = floorBounds(spec, f);
      const fy = f === 0 ? 0.1 : info.floorY[f];
      A.add(
        'floor_concrete',
        BOX(A),
        LL(IDENT, fs.x, fy - 0.06, fs.z, 0, fs.w - t * 2, 0.16, fs.d - t * 2),
        { masks: [0.2, 0.8, 0.6] }
      );
    }
  }

  // ------------------------------------------------------------- drainpipe --
  // A downpipe has to die into the wall it is clipped to. On a setback face the
  // wall STOPS at the terrace, so a pipe run to the main roof height carries on
  // three metres into open sky and reads as a floating mast — which is exactly
  // what it was doing. Clamp the top to the parapet of whatever surface is
  // actually above the pipe.
  const dpSide = streetSide;
  const pmD = panelMatrix(spec, dpSide, 0);
  const len = sideLen(spec, dpSide);
  const sbSide = spec.setback ? (spec.setback.side ?? streetSide) : -1;
  const dpTop =
    sbSide === dpSide ? (info.floorY[spec.setback!.from] ?? info.roofY) + 0.55 : info.roofY + 0.4;
  // Step in from the corner stones until the run clears every opening and balcony.
  const across = [
    ...info.facadeOpenings.filter((o): boolean => o.side === dpSide && !o.reserved),
    ...info.balconies
      .filter(({ side }): boolean => side === dpSide)
      .map(({ x, w }): { localX: number; w: number } => ({ localX: x, w })),
  ];
  for (const end of rng.float() < 0.6 ? [-1, 1] : [-1]) {
    for (let inset = 0.62; inset < 3; inset += 0.1) {
      const x = end * (len / 2 - inset);
      if (across.some((o): boolean => Math.abs(x - o.localX) < o.w / 2 + 0.34)) continue;
      drainpipe(A, pmD.clone(), x, dpTop, dpTop);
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
  const fy = info.floorYs[f];
  const fyNext = info.floorYs[f + 1];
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
  bounds: FloorBounds,
  info: BuildingInfo,
  ctx: FacadeContext
): void {
  const { side, f, y, h, t, wallKey, streetSide, floors } = ctx;
  const len = sideLen(bounds, side);
  const pm = panelMatrix(bounds, side, y).clone();
  const street = side === streetSide;
  const secondary = spec.secondarySide === side;
  const openFace = street || secondary;

  const bays = Math.max(1, Math.round(len / 3.05));
  const bw = len / bays;
  const openings: FacadeOpening[] = [];
  const stonework = keyedRng('stonework', spec.id).pick(['window_stone', 'window_band'] as const);
  const deco: (() => unknown)[] = [];

  const ruinTop = spec.ruin && f === floors - 1;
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
    const pushOpening = (o: FacadeOpening): void => {
      o.reserved = reserved;
      openings.push(o);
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
      if (ruinTop && kind !== 'blank' && rng.float() < 0.5) kind = 'ragged';
    }

    // A balcony door without a slab, e.g. onto a terrace.
    const override = spec.bayKinds?.[side]?.[f]?.[b];
    const deck = spec.balconies?.find(
      ([s, floor, bay]): boolean => s === side && floor === f && bay === b
    );
    if (deck && suppressed)
      throw new Error(
        `[world] ${spec.id} balcony conflicts with an obstruction at ${side}/${f}/${b}`
      );
    if (deck || override) kind = 'balconyDoor';

    switch (kind) {
      case 'door': {
        const usable = floorIsEnterable(spec, f);
        // Leave headroom for the controller's 0.42 m step sweep.
        const doorH = usable ? 2.7 : 2.16;
        const o = { x: bx, y: doorH / 2, w: usable ? 1.8 : 1.12, h: doorH, kind };
        pushOpening(o);
        deco.push((): WallOpening => {
          return doorUnit(kitA, pm, o, {
            t,
            // Rest usable leaves against the inner return, outside traversal.
            open: usable ? Math.PI / 2 : 0,
            stone: true,
            leafStyle: rng.pick(['door_plank', 'door_panel']),
            leafKey: rng.pick(JOINERY),
          });
        });
        if (usable && !reserved) {
          info.traversable.push({
            kind: 'door',
            side,
            w: o.w,
            from: [...worldOf(pm, bx, 0, -1.15)],
            to: [...worldOf(pm, bx, 0, 1.15)],
          });
        }
        break;
      }
      case 'shop': {
        if (kit?.[0] !== 'shop')
          throw new Error(`[world] ${spec.id} shop needs an authored frontage bay`);
        const sw = Math.min(bw - 0.75, 3.1);
        const o = { x: bx, y: 1.32, w: sw, h: 2.58, kind };
        pushOpening(o);
        const [, access, canopy] = kit;
        const usable = typeof access !== 'number';
        if (usable && !floorIsEnterable(spec, f))
          throw new Error(`[world] ${spec.id} shop access needs an enterable floor`);
        const drop = typeof access === 'number' ? access : 0;
        deco.push((): WallOpening => shopfront(kitA, pm, o, rng, { t, drop, counter: !usable }));
        if (access === 'entry' && !reserved) {
          info.traversable.push({
            kind: 'shop',
            side,
            w: o.w,
            from: [...worldOf(pm, bx, 0, -1.15)],
            to: [...worldOf(pm, bx, 0, 1.15)],
          });
        }
        if (canopy && suppressed)
          throw new Error(
            `[world] ${spec.id} awning conflicts with an obstruction at ${side}/${f}/${b}`
          );
        if (canopy) {
          const [depth, supports] = canopy;
          const aw = sw + 0.5;
          const awY = o.y + o.h / 2 + 0.55;
          const clothRng = keyedRng('awning-cloth', spec.id, side, f, b);
          deco.push((): ReturnType<typeof awning> =>
            awning(A, pm, bx, awY, aw, clothRng, {
              depth,
              key: clothRng.pick(['fabric_red', 'fabric_teal', 'fabric_cream']),
              legs: supports === 'posts',
            })
          );
          info.awnings.push({ side, x: bx, y: awY, w: aw, pm });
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
          kind,
          ...(arched ? { arch: 0.62 } : {}),
        };
        pushOpening(o);
        const broken = details
          ? details.includes('broken')
          : rng.float() < (arched ? 0.2 : (spec.damage ?? 0.15) * 1.6);
        const st =
          authored?.[2] ??
          (broken && !arched
            ? 'open'
            : windowState(rng, f, spec.damage ?? 0.15, { allowLit: !openFace || f > 0 }));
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
            t,
            broken,
            state: st,
            back: !walkable,
            grille: details
              ? details.includes('grille')
              : !arched && f === 0 && st !== 'boarded' && rng.float() < 0.55,
            shutters: details
              ? details.includes('shutters')
              : !arched && f > 0 && (st === 'shuttered' || rng.float() < 0.4),
            shutterKey: spec.shutterKey ?? windowRng.pick(JOINERY),
            curtain:
              st === 'curtain' ||
              (!authored && (arched || st === 'glazed') && windowRng.float() < 0.3),
            surround: arched ? 'window_arch' : openFace ? stonework : 'window_band',
          });
        });
        if (!reserved) info.windows.push({ side, f, x: bx, y: o.y, w, h: height, pm, state: st });
        break;
      }
      case 'balconyDoor': {
        const ww = Math.min(room, 1.15);
        const o = { x: bx, y: 1.12, w: ww, h: 2.24, kind };
        pushOpening(o);
        if (walkable && !reserved) {
          // Floor the wall's thickness, running on under the slabs inside and outside.
          A.add('floor_concrete', BOX(A), LL(pm, bx, -0.105, t * 0.5, 0, o.w, 0.2, t * 2), {
            masks: [0.3, 0.55, 0.35],
          });
        }
        const bwid = Math.min(bw - 0.35, 2.6);
        deco.push((): void => {
          doorUnit(kitA, pm, o, {
            t,
            open: walkable ? Math.PI / 2 : 0,
            stone: true,
            leafStyle: 'door_panel',
            leafKey: rng.pick(JOINERY),
          });
          if (!deck) return;
          const [, , , depth, railing] = deck;
          // The slab continues the floor, just under the door sill.
          const balY = 0.03;
          balcony(A, pm, bx, balY, bwid, { depth, railing, key: wallKey });
          info.balconies.push({ side, floor: f, bay: b, x: bx, y: balY, w: bwid, d: depth, pm });
        });
        break;
      }
      case 'ragged': {
        const o = {
          x: bx,
          y: h * 0.48,
          w: Math.min(bw - 0.4, 2.2),
          h: h * 0.6,
          ragged: 0.22,
          kind,
        };
        pushOpening(o);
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
      kind: o.kind,
      localX: o.x,
      x: wp[0],
      z: wp[2],
      w: o.w,
      y0: wp[1] - o.h / 2,
      y1: wp[1] + o.h / 2,
      // Kept for furnishing to see the authored wall.
      reserved: !!o.reserved,
    });
  }
  let wallHoles = openings.filter((o): boolean => !o.reserved);
  if (cut) {
    const ch = cut.h ?? 2.7;
    const cw = cut.w ?? 1.8;
    wallHoles = wallHoles.filter((o): boolean => Math.abs(o.x - cut.x) >= bw * 0.5);
    wallHoles.push({ x: cut.x, y: ch / 2, w: cw, h: ch, kind: 'door' });
    // A sill over the uneven top of the wall below.
    A.add('limestone', BOX(A), LL(pm, cut.x, 0, t / 2, 0, cw, 0.03, t + 0.04), {
      masks: [0.5, 0.4, 0.2],
    });
  }

  // ---- the wall itself ----
  const dmg = spec.damage ?? 0.2;
  const isTop = f === floors - 1;
  facadeWall(A, pm, {
    w: len,
    h: isTop ? h - 0.04 : h, // the roof slab covers the top
    t,
    key: wallKey,
    openings: wallHoles,
    rng,
    warp: 0.02,
    paint: ({ x, y: wy, z, out }): void => {
      // extra grime toward the base of the ground floor and under the eaves
      const base = f === 0 ? Math.max(0, 1 - wy / 1.4) : 0;
      const n = fbm3(x * 0.7, wy * 0.7, z * 0.7, 2);
      out[0] = Math.min(1, out[0] * 0.5 + dmg * 0.5);
      out[1] = Math.min(1, out[1] + base * base * 0.55 * (0.5 + n));
      out[2] = Math.min(1, out[2] + base * base * 0.4);
    },
  });

  for (const fn of deco) fn();

  // ---- rain runoff below every opening and ledge --------------------------
  // The world knows where the water comes off: sills, shopfront heads, awning
  // bars and balcony slabs. A facade with no runs below its openings reads as
  // freshly painted, which is the one thing a street like this never is.
  // Its own stream, so tuning the weathering never re-rolls the facade.
  const wr = keyedRng('runoff', spec.id, f, side);
  // Keep visible stains on solid render, including beside authored wall cuts.
  const addRunoff = (g: THREE.BufferGeometry, x: number, y: number, depth: number): void => {
    g.computeBoundingBox();
    const { min, max } = g.boundingBox!;
    if (
      inOpening(
        x + (min.x + max.x) / 2,
        y + (min.y + max.y) / 2,
        (max.x - min.x) / 2,
        (max.y - min.y) / 2,
        wallHoles,
        0.02
      )
    ) {
      g.dispose();
      return;
    }
    A.addOnce(wallKey, g, LL(pm, x, y, depth, 0, 1, 1, 1));
  };
  for (const o of openings) {
    if (o.kind === 'ragged' || o.reserved) continue;
    // A cut replaced this bay's opening: the run off the removed window's sill
    // would hang across it and, cooked into collision, read as an invisible wall.
    if (cut && Math.abs(o.x - cut.x) < bw * 0.5) continue;
    const sillY = o.y - o.h / 2;
    // Not every sill sheds the same amount, and a couple are bone dry.
    if (wr.float() < 0.22) continue;
    const run = Math.min(wr.range(0.7, 1.8), Math.max(0.25, sillY - 0.12));
    const g = runoffStreak(wr, o.w * wr.range(0.6, 1.0), run, {
      amount: wr.range(0.72, 1.0),
    });
    addRunoff(g, o.x + wr.range(-0.1, 0.1), sillY - 0.03, -0.012);
    // a second, narrower run off one corner of the sill: water finds a low spot
    if (wr.float() < 0.55) {
      const sgn = wr.float() < 0.5 ? -1 : 1;
      const run2 = Math.min(wr.range(0.5, 1.3), Math.max(0.2, sillY - 0.1));
      const g2 = runoffStreak(wr, wr.range(0.1, 0.22), run2, {
        amount: wr.range(0.8, 1.0),
        cols: 3,
      });
      addRunoff(g2, o.x + sgn * o.w * wr.range(0.32, 0.5), sillY - 0.02, -0.013);
    }
  }
  // and one long run off the string course / cornice per open facade
  if (openFace && wr.float() < 0.8) {
    const g = runoffStreak(wr, wr.range(0.18, 0.4), wr.range(1.0, 1.8), {
      amount: wr.range(0.78, 1.0),
      cols: 4,
    });
    addRunoff(g, wr.range(-len / 2 + 0.4, len / 2 - 0.4), h - 0.16, -0.012);
  }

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
    const base = f === 0 ? (spec.plinthH ?? 0.42) : 0;
    const top = h - (isTop ? 0.28 : 0.18);
    const pairs = Math.round((top - base) / 0.62);
    const rise = (top - base) / pairs;
    for (let i = 0; i < pairs; i++)
      addModule(A, 'quoin', LL(pm, half, base + i * rise, 0, 0, 1, rise / 0.62, 1));
  }

  // ---- bullet pocks, clustered where somebody took cover ----
  if (A.has('pock')) {
    const bursts = Math.round(dmg * 6) + (openFace ? 2 : 0);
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
        if (inOpening(px, py, 0, 0, wallHoles, 0.05)) continue;
        // Just proud of the render. The pock is a raised-rim crater now, not a
        // solid cone, so burying the origin 4 mm inside the wall (which is what
        // hid the old cone's base) would sink the whole thing out of sight.
        const wp = worldOf(pm, px, py, 0.0015);
        const s = rng.range(0.55, 1.5);
        A.putS('pock', wp[0], wp[1], wp[2], SIDE[side].ry + Math.PI, s, s, rng.range(0.5, 1.2));
        rng.float(); // Keep the seeded placement sequence after removing the grime draw.
      }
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
  t: number,
  level: number,
  roof = false
): void {
  const iw = bounds.w - t * 2;
  const id = bounds.d - t * 2;
  const key = roof ? 'roof_screed' : 'floor_concrete';
  const hole = spec.enterable ? (spec.stairHoles?.[level] ?? null) : null;
  const thick = roof ? 0.26 : 0.2;
  // [inset, top, thickness]: a roof runs on over the wall tops, which are thicker than the parapet
  const layers = roof
    ? [
        [0.02, y, 0.1],
        [t, y - 0.1, thick - 0.1],
      ]
    : [[t, y, thick]];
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
  const fromY = info.floorYs[fl.fromFloor ?? 0] ?? 0;
  const toY = info.floorYs[fl.toFloor ?? 1] ?? info.floorYs[info.floorYs.length - 1];
  const steps = Math.max(6, Math.round((toY - fromY) / 0.19));
  const run = fl.run ?? 0.275;
  const sw = fl.w ?? 1.05;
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
    gaps.push({
      side: fl.side,
      x: fl.side === 0 || fl.side === 2 ? wp[0] : wp[2],
      w: g.landW + 0.9,
    });
  }
  return gaps;
}

function buildExteriorStairs(A: Assembler, spec: BuildingSpec, info: BuildingInfo): void {
  for (const fl of spec.exteriorStairs ?? []) {
    const g = exteriorFlight(info, fl);
    const wall = panelMatrix(floorBounds(spec, 0), fl.side, 0).clone();
    const key = fl.key ?? 'concrete';
    _e.set(0, g.dir > 0 ? Math.PI / 2 : -Math.PI / 2, 0);
    _q.setFromEuler(_e);
    _p.set(fl.doorX - g.dir * g.D, g.fromY, -(g.sw / 2) - g.out);
    _s.set(1, 1, 1);
    const flight = wall.clone().multiply(new THREE.Matrix4().compose(_p, _q, _s));
    stairRun(A, flight, 0, 0, 0, g.sw, g.steps, g.rise, g.run, {
      key,
      railing: fl.railing,
      railKey: fl.railKey,
      postEvery: fl.postEvery,
      midRail: fl.midRail,
    });
    // Cross the facade thickness and run on under the interior slab, including roofs.
    const inward = (spec.t ?? 0.34) * 2;
    A.add(
      key,
      BOX(A),
      LL(wall, g.landX, g.toY - 0.075, (inward - g.landD) / 2, 0, g.landW, 0.14, g.landD + inward),
      {
        masks: [0.55, 0.5, 0.25],
      }
    );
    const rk = { railKey: fl.railKey ?? 'metal_rust' };
    _e.set(0, Math.PI / 2, 0);
    _q.setFromEuler(_e);
    _p.set(g.landX - g.landW / 2, g.toY, -g.landD);
    railFence(A, wall.clone().multiply(new THREE.Matrix4().compose(_p, _q, _s)), g.landW, rk);
    if (fl.endRail !== false) {
      _e.set(0, 0, 0);
      _q.setFromEuler(_e);
      _p.set(g.landX + (g.dir * g.landW) / 2, g.toY, -g.landD);
      railFence(A, wall.clone().multiply(new THREE.Matrix4().compose(_p, _q, _s)), g.landD, rk);
    }
  }
}

function buildLadders(A: Assembler, spec: BuildingSpec, info: BuildingInfo, t: number): void {
  for (const ld of spec.ladders ?? []) {
    const f = ld.floor ?? 0;
    const fs = floorBounds(spec, f);
    const iw = fs.w - t * 2;
    const id = fs.d - t * 2;
    const x0 = fs.x - iw / 2;
    const z0 = fs.z - id / 2;
    const y0 = info.floorY[f] + (f === 0 && spec.interiorFloors ? 0.16 : 0);
    const y1 = info.roofY;
    const w = ld.w ?? 0.56;
    const along = ld.along ?? 0.2;
    const wall = ld.wall ?? 'west';
    let ox, oz, ry, nx, nz;
    if (wall === 'west') {
      ox = x0;
      oz = z0 + along * id;
      ry = Math.PI / 2;
      nx = 1;
      nz = 0;
    } else if (wall === 'east') {
      ox = x0 + iw;
      oz = z0 + along * id;
      ry = -Math.PI / 2;
      nx = -1;
      nz = 0;
    } else if (wall === 'south') {
      ox = x0 + along * iw;
      oz = z0;
      ry = 0;
      nx = 0;
      nz = 1;
    } else {
      ox = x0 + along * iw;
      oz = z0 + id;
      ry = Math.PI;
      nx = 0;
      nz = -1;
    }
    _e.set(0, ry, 0);
    _q.setFromEuler(_e);
    _p.set(ox, y0, oz);
    _s.set(1, 1, 1);
    ladderRun(A, new THREE.Matrix4().compose(_p, _q, _s), y1 - y0, { w, key: ld.key });
    // Rungs project .075 m from the wall: .46 leaves .025 m beyond the .36 m
    // standing capsule, so climbing never relies on collision simplification
    // happening to drop the rungs. Roof hatches are .86 m deep to match.
    const catchInset = ld.catchInset ?? 0.46;
    info.ladders.push({
      x: ox + nx * catchInset,
      z: oz + nz * catchInset,
      y0,
      y1,
      radius: ld.radius ?? 0.42,
      nx,
      nz,
    });
  }
}

function fenceHole(A: Assembler, hole: StairHole, y: number): void {
  const dz = hole.z1 - hole.z0;
  const dx = hole.x1 - hole.x0;
  for (const side of hole.rails ?? []) {
    let len = dz;
    if (side === 'east') {
      _e.set(0, 0, 0);
      _p.set(hole.x1, y, hole.z0);
    } else if (side === 'west') {
      _e.set(0, Math.PI, 0);
      _p.set(hole.x0, y, hole.z1);
    } else if (side === 'north') {
      _e.set(0, -Math.PI / 2, 0);
      _p.set(hole.x1, y, hole.z1);
      len = dx;
    } else if (side === 'south') {
      _e.set(0, Math.PI / 2, 0);
      _p.set(hole.x0, y, hole.z0);
      len = dx;
    } else throw new Error(`fenceHole: unknown side ${String(side)}`);
    _q.setFromEuler(_e);
    _s.set(1, 1, 1);
    railFence(A, new THREE.Matrix4().compose(_p, _q, _s), len, { railKey: hole.railKey });
  }
}

// ============================================================= interiors ====
function buildInterior(
  A: Assembler,
  spec: BuildingSpec,
  info: BuildingInfo,
  t: number,
  groundH: number,
  upperH: number,
  floors: number
): void {
  const it = PARTITION_THICKNESS;
  const g0 = floorBounds(spec, 0);
  const groundFloorY = spec.interiorFloors ? 0.16 : Math.max(0.13, spec.plinthH ?? 0.42);

  // Share one floor datum between the slab, furnishing and traversal.
  A.add(
    'floor_concrete',
    BOX(A),
    LL(IDENT, g0.x, groundFloorY - 0.07, g0.z, 0, g0.w - t * 2, 0.14, g0.d - t * 2),
    { masks: [0.3, 0.6, 0.4] }
  );

  const rooms = spec.rooms ?? [];
  const accessibleFloors = occupiedFloorCount(spec);
  for (let f = 0; f < accessibleFloors; f++) {
    // Room plans are normalised, so they follow a setback automatically.
    const fs = floorBounds(spec, f);
    const iw = fs.w - t * 2;
    const id = fs.d - t * 2;
    const x0 = fs.x - iw / 2;
    const z0 = fs.z - id / 2;
    const fy = info.floorY[f] + (f === 0 ? groundFloorY : 0);
    const fh = f === 0 ? groundH - groundFloorY : upperH;
    // partitions for this floor
    const plan = rooms[f] ?? rooms[rooms.length - 1] ?? null;
    const partitions = [];
    const doors = info.traversable.map((opening): { x: number; z: number } => ({
      x: (opening.from[0] + opening.to[0]) / 2,
      z: (opening.from[2] + opening.to[2]) / 2,
    }));
    if (plan) {
      for (const wall of plan.walls) {
        const [ax, az, bx, bz, doorAt] = wall;
        const wx0 = x0 + ax * iw;
        const wz0 = z0 + az * id;
        const wx1 = x0 + bx * iw;
        const wz1 = z0 + bz * id;
        partitions.push({ x0: wx0, z0: wz0, x1: wx1, z1: wz1 });
        const len = Math.hypot(wx1 - wx0, wz1 - wz0);
        const ry = Math.atan2(wx1 - wx0, wz1 - wz0) - Math.PI / 2;
        _e.set(0, ry, 0);
        _q.setFromEuler(_e);
        _p.set(
          (wx0 + wx1) / 2 - Math.sin(ry) * (it / 2),
          fy,
          (wz0 + wz1) / 2 - Math.cos(ry) * (it / 2)
        );
        _s.set(1, 1, 1);
        const pm = new THREE.Matrix4().compose(_p, _q, _s);
        const rng = keyedRng('partition', spec.id, f, ax, az, bx, bz);
        const holes = [];
        if (doorAt !== undefined && doorAt !== null) {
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
          doorUnit(A, pm, hole, { t: it, leaf: false });
        }
      }
    }

    // ---- stairs rising out of this floor ----
    for (const fl of spec.stairFlights ?? []) {
      if (fl.floor !== f) continue;
      const base = info.floorY[f] + (f === 0 ? groundFloorY : 0);
      const climb = (info.floorY[f + 1] ?? info.roofY) - base;
      const steps = Math.max(6, Math.round(climb / 0.19));
      const rise = climb / steps;
      const run = fl.run ?? 0.275;
      const sw = fl.w ?? 1.2;
      _e.set(0, fl.ry ?? 0, 0);
      _q.setFromEuler(_e);
      _p.set(x0 + fl.x * iw, base, z0 + fl.z * id);
      _s.set(1, 1, 1);
      const pm = new THREE.Matrix4().compose(_p, _q, _s);
      stairRun(A, pm, 0, 0, 0, sw, steps, rise, run, {
        key: 'concrete_dark',
        railing: fl.railing,
        carriage: fl.carriage,
        railKey: fl.railKey,
        postEvery: fl.postEvery,
        midRail: fl.midRail,
      });
      const D = steps * run;
      const H = steps * rise;
      if (fl.landing !== false) {
        A.add('concrete_dark', BOX(A), LL(pm, 0, H - 0.1, D + 0.55, 0, sw + 0.1, 0.2, 1.1), {
          masks: [0.4, 0.5, 0.3],
        });
      }
    }

    const hole = spec.stairHoles?.[f];
    if (hole) fenceHole(A, hole, fy);

    // furnishing
    if (plan?.furnish) {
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
  }

  buildLadders(A, spec, info, t);

  const roofHole = spec.stairHoles?.[floors];
  if (roofHole) fenceHole(A, roofHole, info.roofY);

  // roof access: a stair penthouse box with an open doorway
  if (spec.roofAccess && roofHole) {
    const rng = keyedRng('roof-access', spec.id);
    const px = (roofHole.x0 + roofHole.x1) / 2;
    const pz = roofHole.z1 + 1.35;
    const y = info.roofY;
    for (let side = 0; side < 4; side++) {
      const pm = panelMatrix({ x: px, z: pz, w: 2.4, d: 2.6 }, side, y).clone();
      const holes = side === 0 || side === 2 ? [{ x: 0, y: 1.08, w: 1.05, h: 2.16 }] : [];
      facadeWall(A, pm, {
        w: side === 0 || side === 2 ? 2.4 : 2.6,
        h: 2.5,
        t: 0.22,
        key: spec.wallKey ?? 'plaster_cream',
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
