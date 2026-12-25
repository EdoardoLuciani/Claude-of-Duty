import * as THREE from 'three';

import type { Rng } from '../../src/core/rng.ts';
import { kitModule } from './blender-meshes.ts';
import type { Assembler } from './builder.ts';
import { STREET } from './level/layout.ts';
import type { ClothOptions, MaskPainter, WallOpening, WallPanelOptions } from './util.ts';
import {
  chamferBox,
  clothGeometry,
  fbm3,
  plainBox,
  quad,
  rockGeometry,
  tubeY,
  wallPanel,
} from './util.ts';

export interface GeometrySink {
  cache: Assembler['cache'];
  add(...args: Parameters<Assembler['add']>): void;
  addOnce(...args: Parameters<Assembler['addOnce']>): void;
}
export interface FacadeSpec extends WallPanelOptions {
  w: number;
  h: number;
  t: number;
  key: string;
  openings?: WallOpening[];
  warp?: number;
  paint?: MaskPainter;
}
export type WindowState = 'boarded' | 'open' | 'shuttered' | 'ajar' | 'curtain' | 'lit' | 'glazed';
interface WindowOptions {
  t?: number;
  frameKey?: string;
  depth?: number;
  state?: WindowState;
  broken?: boolean;
  back?: boolean;
  backSet?: number;
  noGlass?: boolean;
  /** Masonry round the opening. */
  surround?: 'window_stone' | 'window_band' | 'window_arch';
  grille?: boolean;
  shutters?: boolean;
  shutterKey?: string;
  curtain?: boolean;
  curtainKey?: string;
}
interface DoorOptions {
  t?: number;
  frameKey?: string;
  /** Dressed stone doorcase on the outer face. */
  stone?: boolean;
  leaf?: boolean;
  leafStyle?: 'door_plank' | 'door_panel';
  leafKey?: string;
  open?: number;
}
interface ShopOptions {
  t?: number;
  drop?: number;
  counter?: boolean;
}
export interface ParapetGap {
  side: number;
  x: number;
  w?: number;
}
interface ParapetSide {
  side: number;
  sx: number;
  sz: number;
  sw: number;
  sd: number;
  axis: string;
}
export interface StairOptions {
  key?: string | undefined;
  nosing?: number;
  carriage?: boolean | undefined;
  railing?: 'left' | 'right' | 'both' | boolean | undefined;
  postEvery?: number | undefined;
  railKey?: string | undefined;
  midRail?: boolean | undefined;
}
interface StripedClothOptions extends ClothOptions {
  bands?: number;
  skipBand?: number;
  masks?: [number, number, number];
}
interface AwningOptions {
  depth?: number;
  key?: string;
  key2?: string;
  slope?: number;
  keys?: string[];
  legs?: boolean;
}

/**
 * WORLD — the modular building kit.
 *
 * Panel space for every facade element: x along the wall (centred), y up from
 * the floor line, z from 0 at the OUTER face to +t at the inner face. The
 * caller supplies `pm`, the matrix that puts panel space into level space, and
 * every element composes onto it — so a window knows how deep its own reveal is
 * and can put a sill, a frame, shutters and a grille at the right depth without
 * the caller doing trigonometry.
 */

const _m = new THREE.Matrix4();
const _mm = new THREE.Matrix4();
/** Shared identity for elements authored straight in level space. */
export const IDENT = new THREE.Matrix4();

// A tiny allocation-light path for the common case (no rotation).
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
function LL(
  pm: THREE.Matrix4,
  x: number,
  y: number,
  z: number,
  ry = 0,
  sx = 1,
  sy = 1,
  sz = 1,
  rx = 0,
  rz = 0
): THREE.Matrix4 {
  _e.set(rx, ry, rz);
  _q.setFromEuler(_e);
  _p.set(x, y, z);
  _s.set(sx, sy, sz);
  _mm.compose(_p, _q, _s);
  return _m.copy(pm).multiply(_mm);
}

export const BOX = (A: GeometrySink): THREE.BufferGeometry =>
  A.cache('box:0.012', (): THREE.BufferGeometry => chamferBox(1, 1, 1, 0.012));
export const BOX_FINE = (A: GeometrySink): THREE.BufferGeometry =>
  A.cache('box:0.004', (): THREE.BufferGeometry => chamferBox(1, 1, 1, 0.004));
export const BOX_SOFT = (A: GeometrySink): THREE.BufferGeometry =>
  A.cache('box:0.03', (): THREE.BufferGeometry => chamferBox(1, 1, 1, 0.03));
/** 12-tri box for thin members (see util.plainBox). */
export const BOX_THIN = (A: GeometrySink): THREE.BufferGeometry =>
  A.cache('box:plain', (): THREE.BufferGeometry => plainBox());
/** Single unit quad for glass panes and painted markings. */
export const PANE = (A: GeometrySink): THREE.BufferGeometry =>
  A.cache('pane', (): THREE.BufferGeometry => quad(1, 1));
/**
 * Centimetre-rounded size for cache keys. Cached shapes are built from the
 * rounded key, never from whichever caller happened to create the entry first,
 * so editing one building cannot reshape a leaf on another.
 */
const cm = (v: number): number => Math.round(v * 100) / 100;

// ================================================================= modules ==
/** Finishes for a module's slots (`frame`, `leaf`), or replacements for its own keys. */
type Finishes = Partial<Record<string, string>>;

/** Resize along one axis by moving everything past the middle outwards, so mouldings, corner
 * stones and bars keep their section. */
function refit(
  position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  axis: 0 | 1,
  from: number,
  to: number
): void {
  const core = from * 0.3;
  const grow = (to - from) / 2;
  for (let i = 0; i < position.count; i++) {
    const v = position.getComponent(i, axis);
    const next = Math.abs(v) <= core ? (v * (core + grow)) / core : v + Math.sign(v) * grow;
    position.setComponent(i, axis, next);
  }
}

/** Add a Blender-authored module, refitted to `w` x `h` when it was drawn for an opening. */
export function addModule(
  A: GeometrySink,
  name: string,
  matrix: THREE.Matrix4,
  keys: Finishes = {},
  [w, h]: [w?: number, h?: number] = [],
  opts: { visualOnly?: boolean } = {}
): void {
  const { size, parts } = kitModule(name);
  const width = cm(w ?? size?.[0] ?? 0);
  const height = cm(h ?? size?.[1] ?? 0);
  for (const [i, { key, solid, geo }] of parts.entries()) {
    const fitted =
      !size || (width === size[0] && height === size[1])
        ? geo
        : A.cache(`${name}:${i}:${width}:${height}`, (): THREE.BufferGeometry => {
            const copy = geo.clone();
            const position = copy.getAttribute('position');
            refit(position, 0, size[0], width);
            refit(position, 1, size[1], height);
            return copy;
          });
    A.add(keys[key] ?? key, fitted, matrix, { visualOnly: opts.visualOnly ?? !solid });
  }
}

/** Repeat a one-metre module along panel x between `x0` and `x1`. */
export function addRun(
  A: GeometrySink,
  name: string,
  pm: THREE.Matrix4,
  x0: number,
  x1: number,
  y: number,
  z = 0,
  keys: Finishes = {}
): void {
  const unit = kitModule(name).size![0];
  const n = Math.max(1, Math.round((x1 - x0) / unit));
  const step = (x1 - x0) / n;
  for (let i = 0; i < n; i++)
    addModule(A, name, LL(pm, x0 + (i + 0.5) * step, y, z, 0, step / unit, 1, 1), keys);
}

// ============================================================== facade wall ==
/**
 * A facade panel with real openings. Returns the list of openings so the
 * caller can hang props (AC units, laundry, awnings) off them.
 *
 * spec: { w, h, t, key, openings:[{x,y,w,h,arch,kind}], top, rng }
 */
export function facadeWall(A: GeometrySink, pm: THREE.Matrix4, spec: FacadeSpec): WallOpening[] {
  const { w, h, t, key, openings = [], rng } = spec;
  const geo = wallPanel(w, h, t, openings, {
    bevel: spec.bevel ?? 0.022,
    rng,
    top: spec.top ?? 'flat',
    raggedAmp: spec.raggedAmp ?? 0.5,
    jag: spec.jag ?? 0,
    curveSegments: 7,
  });
  // Nothing perfectly flat: bow the face by a few millimetres.
  const warpAmp = spec.warp ?? 0.018;
  if (warpAmp > 0) {
    const pa = geo.getAttribute('position');
    const front = pa.getZ(0),
      back = pa.getZ(geo.groups[0].count - 1);
    // Move the cap rings and the matching rim vertices, regardless of their
    // normals. The inner bevel edges stay seated on the straight reveals.
    for (let i = 0; i < pa.count; i++) {
      const z = pa.getZ(i);
      if (z !== front && z !== back) continue;
      const x = pa.getX(i);
      const y = pa.getY(i);
      const d = (fbm3(x * 0.5 + 3.7, y * 0.42 + 1.3, 0.5, 2) - 0.5) * warpAmp * 2;
      pa.setZ(i, z + d);
    }
    geo.computeVertexNormals();
    geo.computeBoundingBox();
  }
  // Accum.add expects an OPTIONS object, not a bare callback: passing the
  // function straight through silently dropped every facade's base-grime paint.
  A.addOnce(key, geo, pm, spec.paint ? { paint: spec.paint } : null);

  return openings;
}

// =================================================================== window ==
/**
 * The per-window states. A facade where every opening is the same glazed panel
 * is the single loudest tell of procedural architecture — real streets have
 * open windows, boarded windows, shuttered windows and the odd lit room, and the
 * variation is what makes the wall read as a building people live in.
 *
 * `windowState(rng, f, damage)` picks one; `buildFacade` hands it straight to
 * `windowUnit`, which turns it into geometry.
 */
export function windowState(
  rng: Rng,
  floor = 1,
  damage = 0.2,
  opts: { allowLit?: boolean } = {}
): WindowState {
  const r = rng.float();
  // Ground-floor openings are shopfronts and barred windows, not open sashes;
  // upper floors are where laundry, shutters and open casements live.
  const upper = floor > 0;
  if (r < 0.07 + damage * 0.25) return 'boarded';
  if (r < 0.2 + damage * 0.5) return 'open';
  if (upper && r < 0.42) return 'shuttered';
  if (upper && r < 0.52) return 'ajar';
  if (r < 0.6) return 'curtain';
  if (opts.allowLit !== false && r < 0.66) return 'lit';
  return 'glazed';
}

/**
 * Window unit: masonry surround, casement (glazed, open or blown out), optional shutters /
 * grille / curtain — and, crucially, a DARK INTERIOR BACKING PLANE set back behind the glass.
 *
 * That backing is what separates a window from a rectangle of paint. The glass
 * sits at `depth` inside the reveal as a low-roughness specular sheet that picks
 * up the sky; 15-25 cm behind it sits a `window_void` plane at ~0.03 linear
 * albedo. From the street you therefore see: a bright sky glint on the pane, a
 * dark core behind it, and the reveal shadow crossing the two at a different
 * parallax as the camera moves.
 */
export function windowUnit<T extends WallOpening>(
  A: GeometrySink,
  pm: THREE.Matrix4,
  o: T,
  rng: Rng,
  opts: WindowOptions = {}
): T {
  const t = opts.t ?? 0.34;
  const frameKey = opts.frameKey ?? 'wood_dark';
  const depth = opts.depth ?? t * 0.62; // how far in from the outer face
  const w = o.w;
  const h = o.h;
  const x = o.x;
  const y = o.y;
  const state = opts.state ?? (opts.broken ? 'open' : 'glazed');
  const broken = opts.broken ?? state === 'open';
  const boarded = state === 'boarded';
  const open = state === 'open' || state === 'ajar';
  const lit = state === 'lit';
  const box = BOX_THIN(A);

  // ---- the dark room behind the opening -----------------------------------
  // Set back from the glass so the reveal shadows onto it and the two planes
  // parallax against each other. `back:false` is for enterable buildings, which
  // have a real furnished room behind the wall already.
  if (opts.back !== false) {
    const bd = depth + (open ? 0.26 : (opts.backSet ?? 0.19));
    // Slightly oversized so the reveal never shows daylight round the edge.
    A.add(
      lit ? 'window_glow' : 'window_void',
      PANE(A),
      LL(pm, x, y, bd, 0, w + 0.14, h + 0.14, 1),
      {
        masks: lit ? [0.2, 0.4, 0.1] : [0.15, 0.9, 0.95],
      }
    );
    // A sliver of side wall inside the opening: gives the void a second value
    // and a real corner rather than reading as one flat card.
    if (!boarded) {
      A.add('window_void', box, LL(pm, x - w / 2 - 0.03, y, bd - 0.09, 0, 0.05, h + 0.1, 0.2), {
        masks: [0.1, 0.95, 1.0],
      });
      A.add('window_void', box, LL(pm, x, y + h / 2 + 0.03, bd - 0.09, 0, w + 0.1, 0.05, 0.2), {
        masks: [0.1, 0.95, 1.0],
      });
    }
  }

  // Boards replace the joinery; an open casement keeps its frame and swings its sashes in.
  const frame = LL(pm, x, y, depth).clone();
  const finish = { frame: frameKey, window_glass: broken ? 'window_void' : 'window_glass' };
  if (open) {
    addModule(A, 'casement_frame', frame, finish, [w, h]);
    // A walkable room (`back:false`) gets no swung leaves: they are collision at head height
    // across its routes.
    if (opts.back !== false) {
      const sw = cm(w / 2 - 0.06);
      const swing = (side: 1 | -1, angle: number): void => {
        const yaw = side < 0 ? -angle : Math.PI + angle;
        const hinge = LL(pm, x + side * (w / 2 - 0.05), y, depth + 0.02, yaw).clone();
        addModule(A, 'sash', LL(hinge, sw / 2, 0, 0), finish, [sw, h - 0.12]);
      };
      swing(-1, rng.range(0.75, 1.35));
      if (state === 'open' || rng.float() < 0.4) swing(1, rng.range(0.75, 1.35));
    }
  } else if (!boarded) {
    addModule(A, 'casement', frame, finish, [w, h]);
  }

  // ---- plywood board nailed over the opening ------------------------------
  if (boarded) {
    const n = rng.int(3, 5);
    for (let i = 0; i < n; i++) {
      const bh = (h + 0.05) / n;
      A.add(
        'plywood',
        box,
        LL(
          pm,
          x + rng.range(-0.04, 0.04),
          y - (h + 0.05) / 2 + (i + 0.5) * bh,
          depth - 0.05,
          0,
          w - 0.02,
          bh - 0.012,
          0.026,
          0,
          rng.range(-0.02, 0.02)
        ),
        { masks: [0.75, 0.55, 0.25] }
      );
    }
    // a gap left at the top where a board is missing, showing the dark room
    if (rng.float() < 0.5) {
      A.add('metal_rust', box, LL(pm, x, y + h / 2 - 0.1, depth - 0.08, 0, w * 0.5, 0.03, 0.02), {
        masks: [0.9, 0.6, 0],
      });
    }
  }

  if (broken && !opts.noGlass) {
    // a few shards still in the frame
    for (let i = 0; i < 3; i++) {
      const sw = rng.range(0.08, 0.26);
      A.add(
        'glass',
        box,
        LL(
          pm,
          x + rng.range(-w / 2 + 0.1, w / 2 - 0.1),
          y + h / 2 - sw * rng.range(0.4, 0.9),
          depth,
          0,
          sw,
          sw * rng.range(0.6, 1.4),
          0.01,
          0,
          rng.range(-0.5, 0.5)
        ),
        { visualOnly: true }
      );
    }
  }

  addModule(A, opts.surround ?? 'window_band', LL(pm, x, y, 0), {}, [w, h]);
  if (opts.grille) addModule(A, 'grille', LL(pm, x, y, 0), {}, [w, h]);

  // shutters: shut for the afternoon, or folded back at whatever angle the wind left them
  if (opts.shutters) {
    const keys = { leaf: opts.shutterKey ?? 'joinery_blue' };
    const sw = cm(w / 2 - 0.01);
    for (const side of [-1, 1]) {
      const shut = state === 'shuttered' || rng.float() < 0.35;
      const angle = shut ? 0 : rng.range(2.2, 3.0);
      const hinge = LL(pm, x + (side * w) / 2, y, -0.075, side * angle).clone();
      addModule(A, 'shutter', LL(hinge, (-side * sw) / 2, 0, 0), keys, [sw, h - 0.03]);
    }
  }

  // Curtains on playable windows must also occlude AI sight.
  if (opts.curtain) {
    const c = clothGeometry(w * 0.92, h * 0.95, {
      segX: 7,
      segY: 7,
      sag: 0.05,
      wrinkle: 0.055,
      twist: 0.05,
      fray: 0.012,
      rng,
    });
    A.addOnce(
      opts.curtainKey ?? 'fabric_cream',
      c,
      LL(pm, x + w * 0.03, y, depth + 0.09, 0, 1, 1, 1),
      { masks: [0.1, 0.35, 0.1], visualOnly: opts.back !== false }
    );
  }
  return o;
}

/** Minimal geometry merge for kit sub-parts (all chamferBox, same attributes). */
export function mergeSimple(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let vc = 0;
  let ic = 0;
  for (const g of list) {
    vc += g.getAttribute('position').count;
    ic += g.index ? g.index.count : g.getAttribute('position').count;
  }
  const pos = new Float32Array(vc * 3);
  const nrm = new Float32Array(vc * 3);
  const uv = new Float32Array(vc * 2);
  const col = new Float32Array(vc * 3);
  const idx = vc > 65535 ? new Uint32Array(ic) : new Uint16Array(ic);
  let vo = 0;
  let io = 0;
  for (const g of list) {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const u = g.getAttribute('uv');
    const c = g.getAttribute('color');
    pos.set(p.array, vo * 3);
    if (n) nrm.set(n.array, vo * 3);
    if (u) uv.set(u.array, vo * 2);
    if (c) col.set(c.array, vo * 3);
    if (g.index) {
      const a = g.index.array;
      for (let i = 0; i < a.length; i++) idx[io + i] = vo + a[i];
      io += a.length;
    } else {
      for (let i = 0; i < p.count; i++) idx[io + i] = vo + i;
      io += p.count;
    }
    vo += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

// ===================================================================== door ==
export function doorUnit<T extends WallOpening>(
  A: GeometrySink,
  pm: THREE.Matrix4,
  o: T,
  opts: DoorOptions = {}
): T {
  const { x, y, w, h } = o;
  const t = opts.t ?? 0.34;
  const box = BOX(A);
  const frameKey = opts.frameKey ?? 'wood_dark';
  // Outside, stone dresses the opening and the casing stands back in the reveal.
  const deep = opts.stone ? 0.12 : t + 0.04;
  const casing = { masks: [0.5, 0.3, 0.15] as [number, number, number] };
  A.add(frameKey, box, LL(pm, x - w / 2 - 0.03, y, t * 0.5, 0, 0.09, h + 0.1, deep), casing);
  A.add(frameKey, box, LL(pm, x + w / 2 + 0.03, y, t * 0.5, 0, 0.09, h + 0.1, deep), casing);
  A.add(frameKey, box, LL(pm, x, y + h / 2 + 0.06, t * 0.5, 0, w + 0.15, 0.11, deep), casing);
  if (opts.stone) addModule(A, 'door_stone', LL(pm, x, y, 0), {}, [w, h]);
  else
    A.add(
      'limestone',
      BOX_SOFT(A),
      LL(pm, x, y - h / 2 + 0.03, t * 0.5 - 0.02, 0, w + 0.1, 0.06, t),
      { masks: [0.5, 0.4, 0.2] }
    );
  if (opts.leaf !== false) {
    const angle = opts.open ?? 0;
    const leafW = cm(w - 0.06);
    // hinge at the left jamb: rotate about the hinge, not the centre
    const hinge = LL(pm, x - leafW / 2, y, t * 0.45, -angle).clone();
    addModule(
      A,
      opts.leafStyle ?? 'door_plank',
      LL(hinge, leafW / 2, 0, 0),
      { leaf: opts.leafKey ?? 'joinery_teal' },
      [leafW, cm(h) - 0.06]
    );
  }
  return o;
}

// =============================================================== shopfront ==
/** Wide ground-floor opening with a roller shutter part-way down. */
export function shopfront<T extends WallOpening>(
  A: GeometrySink,
  pm: THREE.Matrix4,
  o: T,
  rng: Rng,
  opts: ShopOptions = {}
): T {
  const t = opts.t ?? 0.34;
  const { x, y, w, h } = o;
  const box = BOX(A);
  const paint = { leaf: rng.pick(['joinery_teal', 'joinery_green', 'joinery_blue', 'wood_dark']) };
  addModule(A, 'shop', LL(pm, x, y, 0), paint, [w, h]);
  const drop = opts.drop ?? rng.range(0.15, 0.85);
  if (drop > 0.02) {
    const head = y + h / 2 - 0.16;
    const fall = h * drop;
    const rows = Math.max(1, Math.round(fall / 0.4));
    const steel = { leaf: rng.pick(['metal_blue', 'metal_green', 'metal_rust']) };
    for (let i = 0; i < rows; i++) {
      const at = LL(pm, x, head - ((i + 0.5) * fall) / rows, 0.06, 0, 1, fall / rows / 0.4, 1);
      addModule(A, 'roller', at, steel, [w - 0.06, 0.4]);
    }
    addModule(A, 'roller_foot', LL(pm, x, head - fall, 0.06), {}, [w - 0.06, 0.1]);
  }
  // stall counter in the opening
  if (opts.counter !== false) {
    A.add('wood_dark', box, LL(pm, x, 0.42, t + 0.28, 0, w * 0.82, 0.08, 0.7), {
      masks: [0.8, 0.5, 0.2],
    });
    A.add('wood_dark', box, LL(pm, x - w * 0.34, 0.21, t + 0.28, 0, 0.09, 0.42, 0.62), {
      masks: [0.7, 0.6, 0.3],
    });
    A.add('wood_dark', box, LL(pm, x + w * 0.34, 0.21, t + 0.28, 0, 0.09, 0.42, 0.62), {
      masks: [0.7, 0.6, 0.3],
    });
  }

  return o;
}

// ================================================================= balcony ==
export function balcony(
  A: GeometrySink,
  pm: THREE.Matrix4,
  x: number,
  y: number,
  w: number,
  { depth: d, key, railing }: { depth: number; key: string; railing: 'concrete' | 'metal' }
): void {
  addModule(A, 'balcony', LL(pm, x, y + 0.125, 0, 0, 1, 1, d / 1.2), {}, [w, 1.2]);
  // Panel frames of the three open sides, each running left to right as seen from outside.
  const sides: [frame: THREE.Matrix4, length: number][] = [
    [LL(pm, x, y + 0.125, -d + 0.06).clone(), w - 0.08],
    [LL(pm, x - w / 2 + 0.04, y + 0.125, -d / 2 + 0.03, Math.PI / 2).clone(), d - 0.06],
    [LL(pm, x + w / 2 - 0.04, y + 0.125, -d / 2 + 0.03, -Math.PI / 2).clone(), d - 0.06],
  ];
  for (const [frame, length] of sides) {
    if (railing === 'metal') {
      addRun(A, 'railing', frame, -length / 2, length / 2, 0);
      continue;
    }
    A.add(key, BOX(A), LL(frame, 0, 0.38, 0.05, 0, length, 0.76, 0.1), {
      masks: [0.1, 0.3, 0.15],
    });
    addRun(A, 'balustrade', frame, -length / 2, length / 2, 0);
    A.add('limestone', BOX_SOFT(A), LL(frame, 0, 0.82, 0.04, 0, length + 0.1, 0.1, 0.22), {
      masks: [0.5, 0.2, 0.1],
    });
  }
  if (railing === 'metal')
    for (const side of [-1, 1])
      addModule(A, 'newel', LL(pm, x + side * (w / 2 - 0.04), y + 0.125, -d + 0.06));
}

// ================================================================= parapet ==
/** Roof edge wall with a coping course and scupper gaps. */
export function parapet(
  A: GeometrySink,
  key: string,
  cx: number,
  cz: number,
  w: number,
  d: number,
  y: number,
  rng: Rng,
  opts: { h?: number; t?: number; gaps?: ParapetGap[] } = {}
): number {
  const h = opts.h ?? 0.72;
  const t = opts.t ?? 0.24;
  const box = BOX(A);
  const sides = [
    { side: 0, sx: cx, sz: cz - d / 2 + t / 2, sw: w, sd: t, axis: 'x' },
    { side: 2, sx: cx, sz: cz + d / 2 - t / 2, sw: w, sd: t, axis: 'x' },
    { side: 3, sx: cx - w / 2 + t / 2, sz: cz, sw: t, sd: d, axis: 'z' },
    { side: 1, sx: cx + w / 2 - t / 2, sz: cz, sw: t, sd: d, axis: 'z' },
  ];
  const pmI = IDENT;
  for (let i = 0; i < sides.length; i++) {
    const s = sides[i];
    const jitter = rng.range(-0.05, 0.05);
    const gap = (opts.gaps ?? []).find((g): boolean => g.side === s.side);
    const segs = gap ? splitParapet(s, gap) : [[s.sx, s.sz, s.sw, s.sd]];
    for (const [sx, sz, sw, sd] of segs) {
      if (sw < 0.08 || sd < 0.08) continue;
      pmI.identity();
      A.add(key, box, LL(pmI, sx, y + (h + jitter) / 2, sz, 0, sw, h + jitter, sd), {
        masks: [0.1, 0.25, 0.1],
      });
      const half = Math.max(sw, sd) / 2 + 0.045;
      const line = LL(pmI, sx, y + h + jitter, sz, s.axis === 'x' ? 0 : Math.PI / 2).clone();
      addRun(A, 'coping', line, -half, half, 0);
    }
  }
  return y + h;
}

function splitParapet(s: ParapetSide, gap: ParapetGap): number[][] {
  const half = (gap.w ?? 1.6) / 2;
  const alongX = s.axis === 'x';
  const a = alongX ? s.sx - s.sw / 2 : s.sz - s.sd / 2;
  const b = alongX ? s.sx + s.sw / 2 : s.sz + s.sd / 2;
  const g0 = Math.max(a, gap.x - half);
  const g1 = Math.min(b, gap.x + half);
  if (g1 <= g0) return [[s.sx, s.sz, s.sw, s.sd]];
  const out = [];
  if (g0 - a > 0.08)
    out.push(alongX ? [(a + g0) / 2, s.sz, g0 - a, s.sd] : [s.sx, (a + g0) / 2, s.sw, g0 - a]);
  if (b - g1 > 0.08)
    out.push(alongX ? [(g1 + b) / 2, s.sz, b - g1, s.sd] : [s.sx, (g1 + b) / 2, s.sw, b - g1]);
  return out;
}

// =================================================================== stairs ==
/** A straight flight. Origin at the bottom step's front-centre, climbing +Z. */
export function stairRun(
  A: GeometrySink,
  pm: THREE.Matrix4,
  x: number,
  y: number,
  z: number,
  w: number,
  steps: number,
  rise: number,
  run: number,
  opts: StairOptions = {}
): { top: number; endZ: number } {
  const key = opts.key ?? 'concrete';
  const box = BOX(A);
  const nosing = opts.nosing ?? 0.024;
  const H = steps * rise;
  const D = steps * run;
  const ang = Math.atan2(H, D);
  const len = Math.hypot(H, D);
  for (let i = 0; i < steps; i++) {
    A.add(
      key,
      box,
      LL(pm, x, y + (i + 0.5) * rise, z + (i + 0.5) * run - nosing / 2, 0, w, rise, run + nosing),
      {
        masks: [0.7, 0.35, 0.15],
      }
    );
  }
  if (opts.carriage !== false) {
    for (const sx of [-1, 1]) {
      A.add(
        key,
        box,
        LL(pm, x + sx * (w / 2 - 0.03), y + H / 2 - 0.06, z + D / 2, 0, 0.06, 0.22, len, -ang),
        { masks: [0.55, 0.5, 0.25] }
      );
    }
  }
  if (opts.railing) {
    const bar = BOX_THIN(A);
    const postEvery = opts.postEvery ?? 3;
    const railKey = opts.railKey ?? 'metal_rust';
    const hx = w / 2 - 0.05;
    for (const sx of [-1, 1]) {
      if (opts.railing === 'right' && sx < 0) continue;
      if (opts.railing === 'left' && sx > 0) continue;
      A.add(
        railKey,
        bar,
        LL(pm, x + sx * hx, y + H / 2 + 0.95, z + D / 2, 0, 0.045, 0.045, len, -ang),
        {
          masks: [0.75, 0.4, 0.15],
        }
      );
      if (opts.midRail) {
        A.add(
          railKey,
          bar,
          LL(pm, x + sx * hx, y + H / 2 + 0.45, z + D / 2, 0, 0.035, 0.035, len, -ang),
          {
            masks: [0.75, 0.4, 0.15],
          }
        );
      }
      for (let i = 0; i < steps; i += postEvery) {
        A.add(
          'metal_rust',
          bar,
          LL(pm, x + sx * hx, y + i * rise + 0.5, z + (i + 0.5) * run, 0, 0.03, 1.0, 0.03),
          {
            masks: [0.9, 0.5, 0],
          }
        );
      }
    }
  }
  return { top: y + H, endZ: z + D };
}

/** Wall ladder. Origin at the bottom centre; climbs +Y. Stiles at ±X, rungs across X, 6 cm off the wall. */
export function ladderRun(
  A: GeometrySink,
  pm: THREE.Matrix4,
  h: number,
  opts: { w?: number; key?: string | undefined } = {}
): void {
  const w = opts.w ?? 0.56;
  const key = opts.key ?? 'metal_rust';
  const bar = BOX_THIN(A);
  const n = Math.max(4, Math.round(h / 0.28));
  const rise = h / n;
  for (const sx of [-1, 1]) {
    A.add(key, bar, LL(pm, sx * (w / 2), h / 2, 0.06, 0, 0.04, h, 0.04), {
      masks: [0.8, 0.4, 0.15],
    });
  }
  for (let i = 1; i < n; i++) {
    A.add(key, bar, LL(pm, 0, i * rise, 0.06, 0, w, 0.03, 0.03), {
      masks: [0.75, 0.4, 0.15],
    });
  }
}

/** Open balustrade along local +Z from the origin. */
export function railFence(
  A: GeometrySink,
  pm: THREE.Matrix4,
  length: number,
  opts: { h?: number; spacing?: number; railKey?: string | undefined } = {}
): void {
  const h = opts.h ?? 0.95;
  const spacing = opts.spacing ?? 0.32;
  const railKey = opts.railKey ?? 'wood_dark';
  const bar = BOX_THIN(A);
  const n = Math.max(2, Math.round(length / spacing) + 1);
  for (let i = 0; i < n; i++) {
    const z = (i / (n - 1)) * length;
    A.add('metal_rust', bar, LL(pm, 0, h / 2, z, 0, 0.035, h, 0.035), { masks: [0.9, 0.5, 0] });
  }
  A.add(railKey, bar, LL(pm, 0, h, length / 2, 0, 0.05, 0.05, length + 0.04), {
    masks: [0.75, 0.4, 0.15],
  });
  A.add(railKey, bar, LL(pm, 0, h * 0.48, length / 2, 0, 0.035, 0.035, length + 0.04), {
    masks: [0.75, 0.4, 0.15],
  });
}

// ================================================================= canopies ==
/**
 * A striped cloth canopy. Real market awnings are woven or sewn from bands, and
 * a single flat colour is the fastest way to make fabric read as a tarpaulin —
 * so this splits one continuous catenary surface into alternating colour strips.
 *
 * @param {Array<string>} keys  two or three palette keys to alternate
 * @param {THREE.Matrix4} m     transform for the whole canopy
 */
export function stripedCloth(
  A: GeometrySink,
  keys: string[],
  m: THREE.Matrix4,
  w: number,
  h: number,
  opts: StripedClothOptions = {}
): void {
  const bands = opts.bands ?? Math.max(3, Math.round(w / 0.38));
  const rng = opts.rng ?? null;
  const seed = (rng ?? { float: (): number => 0.5 }).float() * 30;
  const segX = Math.max(2, Math.round(24 / bands));
  // `skipBand` tears one strip out of an old tarp: the gap, and the fact that
  // the neighbouring bands then read as separate pieces of cloth, is worth more
  // than any amount of texture on an intact rectangle.
  const skip = opts.skipBand ?? -1;
  const masks = opts.masks ?? [0.3, 0.5, 0.15];
  for (let i = 0; i < bands; i++) {
    if (i === skip) continue;
    const u0 = i / bands;
    const u1 = (i + 1) / bands;
    const g = clothGeometry(w, h, {
      segX: opts.segX ?? segX,
      segY: opts.segY ?? 6,
      sag: opts.sag ?? 0.14,
      wrinkle: opts.wrinkle ?? 0.03,
      bulge: opts.bulge ?? 0.04,
      twist: opts.twist ?? 0,
      thickness: opts.thickness ?? 0.0024,
      hem: opts.hem ?? 1,
      fray: opts.fray ?? 0,
      uRange: [u0, u1],
      seed,
    });
    // per-band weathering: sewn-together strips never age at the same rate
    const gv = rng ? rng.range(0.85, 1.18) : 1;
    A.addOnce(keys[i % keys.length], g, m, {
      masks: [masks[0], Math.min(1, masks[1] * gv), masks[2]],
    });
  }
}

// ================================================================== awning ==
/** Fabric awning over a shopfront: sloped cloth, scalloped edge, steel poles. */
export function awning(
  A: GeometrySink,
  pm: THREE.Matrix4,
  x: number,
  y: number,
  w: number,
  rng: Rng | null,
  opts: AwningOptions = {}
): { x: number; y: number; w: number; d: number } {
  const d = opts.depth ?? 1.5;
  const key = opts.key ?? 'fabric_red';
  const slope = opts.slope ?? 0.32;
  // the cloth is authored in XY; tip it to the awning slope
  const keys = opts.keys ?? [key, opts.key2 ?? 'fabric_cream'];
  const slack = rng ? rng.range(0.85, 1.45) : 1;
  stripedCloth(
    A,
    keys,
    LL(pm, x, y - slope * 0.5, -d / 2, 0, 1, 1, 1, -Math.PI / 2 + slope),
    w,
    d,
    {
      segY: 6,
      sag: 0.11 * slack,
      wrinkle: 0.026 * slack,
      bulge: 0.055 * slack,
      thickness: 0.0026,
      rng,
      masks: [0.2, 0.45, 0.15],
    }
  );
  // valance hanging off the front edge, scalloped and frayed along the bottom
  stripedCloth(A, keys, LL(pm, x, y - slope - 0.13, -d, 0, 1, 1, 1), w, 0.26, {
    segY: 3,
    sag: 0.05 * slack,
    wrinkle: 0.026 * slack,
    bulge: 0,
    thickness: 0.0026,
    fray: 0.018,
    rng,
    masks: [0.3, 0.5, 0.2],
  });
  // frame
  const bar = BOX_THIN(A);
  for (const sx of [-1, 1]) {
    A.add(
      'metal_rust',
      bar,
      LL(
        pm,
        x + sx * (w / 2 - 0.05),
        y - slope * 0.5,
        -d / 2,
        0,
        0.04,
        0.04,
        d,
        -Math.atan2(slope, d)
      ),
      {
        masks: [0.9, 0.5, 0],
      }
    );
    if (opts.legs) {
      A.add(
        'metal_rust',
        bar,
        LL(pm, x + sx * (w / 2 - 0.05), (y - slope) / 2, -d + 0.05, 0, 0.045, y - slope, 0.045),
        {
          masks: [0.9, 0.55, 0],
        }
      );
    }
  }
  A.add('metal_rust', bar, LL(pm, x, y - slope, -d + 0.03, 0, w, 0.04, 0.04), {
    masks: [0.9, 0.5, 0],
  });
  return { x, y, w, d };
}

// ================================================================ pipework ==
export function drainpipe(
  A: GeometrySink,
  pm: THREE.Matrix4,
  x: number,
  yTop: number,
  h: number,
  opts: { r?: number; key?: string; z?: number } = {}
): void {
  const r = opts.r ?? 0.055;
  const key = opts.key ?? 'metal_rust';
  const pipe = A.cache(`pipe:${r.toFixed(3)}`, (): THREE.BufferGeometry =>
    tubeY(r, 1, { radial: 8 })
  );
  const z = opts.z ?? -r - 0.02;
  // Straight sections share an axis and overlap the swept outlet at the foot.
  const segs = Math.max(2, Math.round(h / 1.6));
  const shoeHeight = Math.min(0.45, h * 0.25);
  let y = yTop - h + shoeHeight - 0.02;
  for (let i = 0; i < segs; i++) {
    const sh = (h - shoeHeight + 0.02) / segs;
    A.add(key, pipe, LL(pm, x, y, z, 0, 1, sh, 1), {
      masks: [0.85, 0.6, 0.1],
    });
    A.add(key, pipe, LL(pm, x, y + sh - 0.03, z, 0, 1.22, 0.075, 1.22), { masks: [0.9, 0.7, 0.2] });
    y += sh;
  }
  // The old tilted straight cylinder began behind the pipe and pointed UP.
  // Sweep a real elbow down/out from the shared axis, with an open discharge.
  const shoe = A.cache(`pipe-shoe:${r}:${shoeHeight}`, (): THREE.TubeGeometry => {
    // Keep the mouth above the sidewalk instead of burying it in the kerb.
    const outletY = Math.min(shoeHeight * 0.5, STREET.walkH + r * 1.5);
    const curve = new THREE.CubicBezierCurve3(
      new THREE.Vector3(0, shoeHeight, 0),
      new THREE.Vector3(0, outletY, 0),
      new THREE.Vector3(0, outletY, -0.1),
      new THREE.Vector3(0, outletY, -0.25)
    );
    return new THREE.TubeGeometry(curve, 12, r, 8, false);
  });
  if (!(shoe instanceof THREE.TubeGeometry)) throw new TypeError('invalid cached pipe geometry');
  A.add(key, shoe, LL(pm, x, yTop - h, z), { masks: [0.85, 0.7, 0.3] });
  // Give only the elbow an inward-facing wall; the shared metal stays FrontSide.
  const inner = A.cache(`pipe-shoe-inner:${r}:${shoeHeight}`, (): THREE.TubeGeometry => {
    const g = new THREE.TubeGeometry(shoe.parameters.path, 12, r * 0.94, 8, false);
    const indices = g.index!.array,
      normals = g.getAttribute('normal').array;
    for (let i = 0; i < indices.length; i += 3) {
      const swap = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = swap;
    }
    for (let i = 0; i < normals.length; i++) normals[i] = -normals[i];
    return g;
  });
  A.add(key, inner, LL(pm, x, yTop - h, z), { masks: [0.2, 0.8, 0.65] });
  const rim = A.cache(`pipe-rim:${r}`, (): THREE.RingGeometry =>
    new THREE.RingGeometry(r * 0.94, r, 8).rotateY(Math.PI)
  );
  const mouth = shoe.parameters.path.getPoint(1);
  A.add(key, rim, LL(pm, x, yTop - h + mouth.y, z + mouth.z), { masks: [0.9, 0.7, 0.3] });
  // A rainwater head at the top. Without it the pipe simply stops in mid-air,
  // which is what makes a downpipe read as a floating mast rather than as
  // plumbing that goes somewhere.
  A.add(key, BOX_FINE(A), LL(pm, x, yTop - 0.09, z - 0.01, 0, 0.2, 0.2, 0.17), {
    masks: [0.85, 0.65, 0.25],
  });
  A.add('metal_dark', BOX_FINE(A), LL(pm, x, yTop + 0.02, z - 0.01, 0, 0.24, 0.03, 0.2), {
    masks: [0.9, 0.55, 0.2],
  });
  // and the stain the overflow leaves down the render beside it
  A.add(key, BOX_FINE(A), LL(pm, x, yTop - 0.24, z * 0.35, 0, 0.09, 0.3, 0.02), {
    masks: [0.2, 1.0, 0.6],
  });
  // brackets
  for (let i = 1; i < segs; i++) {
    A.add(
      'metal_dark',
      BOX_FINE(A),
      LL(pm, x, yTop - h + (i * h) / segs, z * 0.45, 0, 0.16, 0.03, Math.abs(z) * 0.9),
      {
        masks: [0.9, 0.6, 0.2],
      }
    );
  }
}

// ================================================================== rubble ==
/** Rubble mound: a low pile of masonry chunks and dust. */
export function rubbleMound(
  A: GeometrySink,
  rng: Rng,
  x: number,
  y: number,
  z: number,
  radius: number,
  count: number,
  opts: { key?: string } = {}
): void {
  const key = opts.key ?? 'concrete';
  for (let i = 0; i < count; i++) {
    const a = rng.float() * Math.PI * 2;
    const rr = Math.sqrt(rng.float()) * radius;
    const s = rng.range(0.09, 0.3) * (1 - rr / radius / 1.6);
    const g = rockGeometry(rng, s, 0, 0.75);
    A.addOnce(
      key,
      g,
      LL(
        IDENT,
        x + Math.cos(a) * rr,
        y + s * 0.3,
        z + Math.sin(a) * rr,
        rng.float() * 6.28,
        1,
        1,
        1,
        rng.range(-0.4, 0.4),
        rng.range(-0.4, 0.4)
      ),
      { masks: [0.3, 0.75, 0.45], visualOnly: true }
    );
  }
}

// --------------------------------------------------------------- utilities --
const _wp: [number, number, number] = [0, 0, 0];
/** Transform a panel-space point to level space (returns a shared triple). */
export function worldOf(
  pm: THREE.Matrix4,
  x: number,
  y: number,
  z: number
): [number, number, number] {
  _p.set(x, y, z).applyMatrix4(pm);
  _wp[0] = _p.x;
  _wp[1] = _p.y;
  _wp[2] = _p.z;
  return _wp;
}

/** Extract the Y rotation baked into a panel matrix. */
export function ryOf(pm: THREE.Matrix4): number {
  const e = pm.elements;
  return Math.atan2(e[8], e[10]);
}

export { LL };
