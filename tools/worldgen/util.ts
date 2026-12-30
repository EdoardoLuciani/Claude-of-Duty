import * as THREE from 'three';

import { Rng } from '../../src/core/rng.ts';

export interface RectXZ {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}
/** One vertex handed to a mask painter. Reused across vertices: never retain it. */
interface MaskSample {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  /** The vertex masks, preloaded with their current values; write the new ones here. */
  out: number[];
}
export type MaskPainter = (vertex: MaskSample) => void;
export interface AssemblyOptions {
  /** Render-only: left out of the collision bake. */
  visualOnly?: boolean;
  masks?: [wear: number, grime: number, ao: number];
  paint?: MaskPainter;
}
export interface WallOpening {
  x: number;
  y: number;
  w: number;
  h: number;
  arch?: number;
  ragged?: number;
}
interface ClothOptions {
  segX: number;
  segY: number;
  sag: number;
  wrinkle: number;
  /** Phase of the ripples and creases. */
  seed: number;
  twist?: number;
  bulge?: number;
  /**
   * Cut a spanwise slice [u0,u1] out of the cloth while keeping the parent's
   * catenary, so an awning can be built from alternating colour strips that
   * still share one continuous surface.
   */
  uRange?: [number, number];
  /** Cloth gauge in metres: canvas ~2 mm, a rug or tarp ~3 mm. */
  thickness?: number;
  /** Ragged / scalloped bottom edge amplitude, in metres. */
  fray?: number;
}

/**
 * WORLD — geometry toolkit.
 *
 * The shapes built in code: chamfered boxes, extruded wall panels with real
 * openings, prisms, cloth grids, tubes and noise-deformed rocks. Modelled
 * pieces come from Blender through blender-meshes.ts.
 *
 * Two conventions that the rest of the world compiler relies on:
 *
 *  1. A geometry's `color` attribute is a *mask* (zero when absent), matching the
 *     materials contract: r = edge wear, g = grime, b = extra AO. Builders
 *     author these analytically (chamfer strips get wear, undersides and
 *     reveals get grime + AO) because curvature detection cannot know that the
 *     bottom of a wall is where the wind piles dust.
 *  2. Geometry is authored in local space and merged with a matrix, so the
 *     whole level collapses into a handful of draw calls.
 */

// ---------------------------------------------------------------- scratch --
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _n = new THREE.Vector3();
const _nm = new THREE.Matrix3();
const _sample: MaskSample = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, out: [0, 0, 0] };

/** Load the shared painter sample; its masks are filled separately. */
function sample(x: number, y: number, z: number, nx: number, ny: number, nz: number): MaskSample {
  _sample.x = x;
  _sample.y = y;
  _sample.z = z;
  _sample.nx = nx;
  _sample.ny = ny;
  _sample.nz = nz;
  return _sample;
}

// ----------------------------------------------------------------- random --
/** FNV-1a hash of a stable name. */
function stableSeed(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * A random stream owned by one named element (`'facade', id, floor, side`).
 * Every element draws only from its own stream, so editing, adding or removing
 * one element never re-rolls any other.
 */
export function keyedRng(...parts: (string | number)[]): Rng {
  return new Rng(stableSeed(parts.join(':')));
}

// ------------------------------------------------------------------ noise --
/** Deterministic 3D value hash in [0,1). No Math.random anywhere. */
function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(Math.round(x * 1013) ^ 0x27d4eb2d, 0x85ebca6b);
  h = Math.imul(h ^ Math.round(y * 1619), 0xc2b2ae35);
  h = Math.imul(h ^ Math.round(z * 31337), 0x27d4eb2f);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function fade(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Smooth value noise, period ~1 unit. */
function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const xf = fade(x - xi);
  const yf = fade(y - yi);
  const zf = fade(z - zi);
  let acc = 0;
  for (let dz = 0; dz < 2; dz++) {
    const wz = dz ? zf : 1 - zf;
    for (let dy = 0; dy < 2; dy++) {
      const wy = dy ? yf : 1 - yf;
      for (let dx = 0; dx < 2; dx++) {
        const wx = dx ? xf : 1 - xf;
        acc += hash3(xi + dx, yi + dy, zi + dz) * wx * wy * wz;
      }
    }
  }
  return acc;
}

export function fbm3(x: number, y: number, z: number, octaves = 3): number {
  let a = 0.5;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise3(x, y, z) * a;
    norm += a;
    a *= 0.5;
    x *= 2.03;
    y *= 2.01;
    z *= 1.97;
  }
  return sum / norm;
}

// ----------------------------------------------------------------- matrix --
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

/** Compose a matrix without allocating at the call site. */
export function trs(
  out: THREE.Matrix4,
  x: number,
  y: number,
  z: number,
  ry: number,
  sx = 1,
  sy = sx,
  sz = sx,
  rx = 0,
  rz = 0
): THREE.Matrix4 {
  _e.set(rx, ry, rz);
  _q.setFromEuler(_e);
  _p.set(x, y, z);
  _s.set(sx, sy, sz);
  return out.compose(_p, _q, _s);
}

/** An unshared copy of `geo` box-mapped in metres, with u along its longest side so timber
 * grain and brushed metal follow the member, shifted so no two pieces match. */
function alongGrain(geo: THREE.BufferGeometry, matrix: THREE.Matrix4 | null): THREE.BufferGeometry {
  const flat = geo.index ? geo.toNonIndexed() : geo.clone();
  flat.computeBoundingBox();
  const size = flat.boundingBox!.getSize(new THREE.Vector3());
  const scale = matrix
    ? new THREE.Vector3().setFromMatrixScale(matrix)
    : new THREE.Vector3(1, 1, 1);
  size.multiply(scale);
  const at = matrix ? new THREE.Vector3().setFromMatrixPosition(matrix) : new THREE.Vector3();
  const shift = [hash3(at.x, at.y, at.z), hash3(at.z, at.x, at.y)];
  const axes = (['x', 'y', 'z'] as const).toSorted((a, b): number => size[b] - size[a]);
  const position = flat.getAttribute('position');
  const uv = new Float32Array(position.count * 2);
  const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i < position.count; i += 3) {
    corners.forEach((corner, k): THREE.Vector3 =>
      corner.fromBufferAttribute(position, i + k).multiply(scale)
    );
    _n.subVectors(corners[1], corners[0]).cross(_v0.subVectors(corners[2], corners[0]));
    const facing = axes.reduce((a, b): 'x' | 'y' | 'z' =>
      Math.abs(_n[b]) > Math.abs(_n[a]) ? b : a
    );
    const [along, across] = axes.filter((axis): boolean => axis !== facing);
    corners.forEach((corner, k): void => {
      uv[(i + k) * 2] = corner[along] + shift[0] * 8;
      uv[(i + k) * 2 + 1] = corner[across] + shift[1] * 8;
    });
  }
  flat.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return flat;
}

/** An unshared chamfered box whose bevel stays in proportion to its thinnest side. Stretched with
 * the box, a slab's bevel would eat decimetres off its corners and edges. */
function evenChamfer(
  geo: THREE.BufferGeometry,
  bevel: number,
  matrix: THREE.Matrix4
): THREE.BufferGeometry {
  const box = geo.clone();
  const scale = new THREE.Vector3().setFromMatrixScale(matrix);
  const width = bevel * Math.min(scale.x, scale.y, scale.z);
  const position = box.getAttribute('position');
  const normal = box.getAttribute('normal');
  for (let i = 0; i < position.count; i++) {
    for (const [axis, size] of scale.toArray().entries()) {
      const v = position.getComponent(i, axis);
      if (Math.abs(v) < 0.5) position.setComponent(i, axis, Math.sign(v) * (0.5 - width / size));
    }
    _n.fromBufferAttribute(normal, i).multiply(scale).normalize();
    normal.setXYZ(i, _n.x, _n.y, _n.z);
  }
  return box;
}

// ------------------------------------------------------------ accumulator --
/**
 * Merges transformed geometries into one indexed BufferGeometry.
 * Attributes: position, normal, uv, color(masks).
 */
export class Accum {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  solid: number[] = [];
  solidCount = 0;
  idx: number[] = [];
  readonly visualRanges: [start: number, end: number][] = [];
  /** `timber` batches get metre UVs whose u follows each piece's longest side. */
  constructor(readonly timber = false) {}

  add(
    geo: THREE.BufferGeometry,
    matrix: THREE.Matrix4 | null = null,
    opts: AssemblyOptions | null = null
  ): void {
    const bevel: unknown = geo.userData.chamfer;
    if (matrix && typeof bevel === 'number') geo = evenChamfer(geo, bevel, matrix);
    if (this.timber && !geo.userData.metreUVs) geo = alongGrain(geo, matrix);
    const pa = geo.getAttribute('position');
    const na = geo.getAttribute('normal');
    const ua = geo.getAttribute('uv');
    const ca = geo.getAttribute('color');
    const sa = geo.getAttribute('_solid');
    const solidBase = this.solidCount;
    let solidCount = 1;
    const index = geo.getIndex();
    const base = this.pos.length / 3;
    const masks = opts?.masks ?? null;
    const paint = opts?.paint ?? null;
    const out = _sample.out;

    if (matrix) _nm.getNormalMatrix(matrix);

    for (let i = 0; i < pa.count; i++) {
      _v0.fromBufferAttribute(pa, i);
      if (matrix) _v0.applyMatrix4(matrix);
      _n.fromBufferAttribute(na, i);
      if (matrix) _n.applyMatrix3(_nm).normalize();
      this.pos.push(_v0.x, _v0.y, _v0.z);
      this.nrm.push(_n.x, _n.y, _n.z);
      this.uv.push(ua.getX(i), ua.getY(i));

      let r = ca ? ca.getX(i) : 0;
      let g = ca ? ca.getY(i) : 0;
      let b = ca ? ca.getZ(i) : 0;
      if (masks) {
        r = Math.max(r, masks[0]);
        g = Math.max(g, masks[1]);
        b = Math.max(b, masks[2]);
      }
      if (paint) {
        out[0] = r;
        out[1] = g;
        out[2] = b;
        paint(sample(_v0.x, _v0.y, _v0.z, _n.x, _n.y, _n.z));
        r = out[0];
        g = out[1];
        b = out[2];
      }
      this.col.push(r, g, b);
      const solid = sa ? sa.getX(i) : 0;
      solidCount = Math.max(solidCount, solid + 1);
      this.solid.push(solidBase + solid);
    }

    this.solidCount += solidCount;
    const start = this.idx.length;
    if (index) for (const i of index.array) this.idx.push(base + i);
    else for (let i = 0; i < pa.count; i++) this.idx.push(base + i);
    const end = this.idx.length;
    if (opts?.visualOnly) {
      const last = this.visualRanges.at(-1);
      if (last?.[1] === start) last[1] = end;
      else this.visualRanges.push([start, end]);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    // Keep each submitted kit solid identifiable after material batching, even
    // when face warping separates seams. Compound Accums retain their IDs.
    g.setAttribute('_solid', new THREE.Float32BufferAttribute(this.solid, 1));
    g.setIndex(
      this.pos.length / 3 > 65535
        ? new THREE.Uint32BufferAttribute(this.idx, 1)
        : new THREE.Uint16BufferAttribute(this.idx, 1)
    );
    return g;
  }
}

// ------------------------------------------------------------ mask helpers --
/** Rewrite a geometry's mask attribute from a callback. Local space. */
export function paintMasks(geo: THREE.BufferGeometry, fn: MaskPainter): THREE.BufferGeometry {
  const pa = geo.getAttribute('position');
  const na = geo.getAttribute('normal');
  let ca = geo.getAttribute('color');
  if (!ca) {
    ca = new THREE.Float32BufferAttribute(new Float32Array(pa.count * 3), 3);
    geo.setAttribute('color', ca);
  }
  const out = _sample.out;
  for (let i = 0; i < pa.count; i++) {
    out[0] = ca.getX(i);
    out[1] = ca.getY(i);
    out[2] = ca.getZ(i);
    fn(sample(pa.getX(i), pa.getY(i), pa.getZ(i), na.getX(i), na.getY(i), na.getZ(i)));
    ca.setXYZ(i, out[0], out[1], out[2]);
  }
  return geo;
}

// -------------------------------------------------------------- chamfered --
/**
 * A chamfered box. Real edges catch a specular highlight and give the vertex
 * masks somewhere to put edge wear; a stock BoxGeometry cannot.
 */
export function chamferBox(bevel: number): THREE.BufferGeometry {
  // vertex(cornerIndex, faceAxis) -> position
  const signs: number[][] = [];
  for (let i = 0; i < 8; i++) signs.push([i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]);
  const vert = (ci: number, axis: number): number[] => {
    const s = signs[ci];
    const p = [0, 0, 0];
    for (let a = 0; a < 3; a++) p[a] = s[a] * (a === axis ? 0.5 : 0.5 - bevel);
    return p;
  };

  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];

  const addPoly = (pts: number[][], wear: number): void => {
    // Orient outward: the box is centred on the origin, so the centroid tells
    // us which way is out.
    _v0.set(pts[0][0], pts[0][1], pts[0][2]);
    _v1.set(pts[1][0], pts[1][1], pts[1][2]);
    _v2.set(pts[2][0], pts[2][1], pts[2][2]);
    _n.copy(_v1).sub(_v0).cross(_v2.clone().sub(_v0));
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const p of pts) {
      cx += p[0];
      cy += p[1];
      cz += p[2];
    }
    cx /= pts.length;
    cy /= pts.length;
    cz /= pts.length;
    if (_n.x * cx + _n.y * cy + _n.z * cz < 0) pts = pts.slice().reverse();
    _v0.set(pts[0][0], pts[0][1], pts[0][2]);
    _v1.set(pts[1][0], pts[1][1], pts[1][2]);
    _v2.set(pts[2][0], pts[2][1], pts[2][2]);
    _n.copy(_v1).sub(_v0).cross(_v2.clone().sub(_v0)).normalize();
    for (let t = 1; t < pts.length - 1; t++) {
      const tri = [pts[0], pts[t], pts[t + 1]];
      for (const p of tri) {
        pos.push(p[0], p[1], p[2]);
        nrm.push(_n.x, _n.y, _n.z);
        // Planar-ish uv off the dominant axis so mesh-uv materials still work.
        const ax =
          Math.abs(_n.x) > Math.abs(_n.y)
            ? Math.abs(_n.x) > Math.abs(_n.z)
              ? 0
              : 2
            : Math.abs(_n.y) > Math.abs(_n.z)
              ? 1
              : 2;
        uv.push(ax === 0 ? p[2] : p[0], ax === 1 ? p[2] : p[1]);
        col.push(wear, _n.y < -0.5 ? 0.35 : 0, _n.y < -0.4 ? 0.35 : 0);
      }
    }
  };

  // 6 faces
  for (let axis = 0; axis < 3; axis++) {
    for (const sa of [-1, 1]) {
      const corners = [];
      for (let ci = 0; ci < 8; ci++) if (signs[ci][axis] === sa) corners.push(ci);
      // order the four corners around the face
      const a1 = (axis + 1) % 3;
      const a2 = (axis + 2) % 3;
      corners.sort((p, q): number => {
        const ap = Math.atan2(signs[p][a2], signs[p][a1]);
        const aq = Math.atan2(signs[q][a2], signs[q][a1]);
        return ap - aq;
      });
      addPoly(
        corners.map((ci): number[] => vert(ci, axis)),
        0.06
      );
    }
  }
  // 12 edge strips
  for (let a = 0; a < 3; a++) {
    for (let bx = a + 1; bx < 3; bx++) {
      for (const sa of [-1, 1]) {
        for (const sb of [-1, 1]) {
          const cs = [];
          for (let ci = 0; ci < 8; ci++)
            if (signs[ci][a] === sa && signs[ci][bx] === sb) cs.push(ci);
          addPoly([vert(cs[0], a), vert(cs[0], bx), vert(cs[1], bx), vert(cs[1], a)], 1.0);
        }
      }
    }
  }
  // 8 corner triangles
  for (let ci = 0; ci < 8; ci++) addPoly([vert(ci, 0), vert(ci, 1), vert(ci, 2)], 1.0);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.userData.chamfer = bevel;
  return g;
}

// ------------------------------------------------------------ wall panels --
/**
 * Rectangular hole spec for wallPanel:
 *   { x, y, w, h, arch?:0..1, ragged?:number }
 * x/y is the hole centre in panel space (panel spans -w/2..w/2, 0..h).
 */
function holePath(o: WallOpening, rng: Rng): THREE.Path {
  const p = new THREE.Path();
  const x0 = o.x - o.w / 2;
  const x1 = o.x + o.w / 2;
  const y0 = o.y - o.h / 2;
  const y1 = o.y + o.h / 2;
  if (o.ragged) {
    // Blown-out opening: irregular polygon around the nominal rect.
    const n = 18;
    const R = o.ragged;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const t = (i / n) * Math.PI * 2;
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      const rx = (x1 - x0) / 2;
      const ry = (y1 - y0) / 2;
      // square-ish superellipse so it still reads as a window hole
      const c = Math.cos(t);
      const s = Math.sin(t);
      const k = 1 / Math.max(Math.abs(c), Math.abs(s)) ** 0.85;
      const j = 1 + rng.range(-R, R);
      pts.push([cx + c * k * rx * j, cy + s * k * ry * j]);
    }
    p.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) p.lineTo(pts[i][0], pts[i][1]);
    p.closePath();
    return p;
  }
  if (o.arch! > 0) {
    const r = (o.w / 2) * o.arch!;
    const yA = y1 - r;
    p.moveTo(x0, y0);
    p.lineTo(x1, y0);
    p.lineTo(x1, yA);
    // pointed-ish arch: two quadratics meeting at the apex reads Levantine
    p.quadraticCurveTo(x1, y1, o.x, y1);
    p.quadraticCurveTo(x0, y1, x0, yA);
    p.lineTo(x0, y0);
  } else {
    p.moveTo(x0, y0);
    p.lineTo(x1, y0);
    p.lineTo(x1, y1);
    p.lineTo(x0, y1);
  }
  p.closePath();
  return p;
}

// Earcut can bridge successive holes with collinear edges of different lengths.
// The cap still covers the plane, but its T-junctions open when vertices are
// displaced (and can crack at raster precision even without displacement).
// Reuse the actual rim/cap vertices when splitting, before the facade is warped.
function stitchWallCaps(geo: THREE.ExtrudeGeometry): void {
  const pos = geo.getAttribute('position');
  const uv = geo.getAttribute('uv');
  const [caps, sides] = geo.groups;
  const rings = new Map<number, Map<string, number>>();
  for (const i of [0, caps.count - 1]) rings.set(pos.getZ(i), new Map());
  for (let i = 0; i < pos.count; i++) {
    const ring = rings.get(pos.getZ(i));
    if (ring) ring.set(`${pos.getX(i)},${pos.getY(i)}`, i);
  }
  const vertices: number[] = [];
  const split = (ring: Map<string, number>, a: number, b: number, c: number): void => {
    for (let edge = 0; edge < 3; edge++, [a, b, c] = [b, c, a]) {
      const ax = pos.getX(a),
        ay = pos.getY(a);
      const dx = pos.getX(b) - ax,
        dy = pos.getY(b) - ay;
      const span = Math.hypot(dx, dy);
      if (span <= 2e-6) continue;
      for (const p of ring.values()) {
        const px = pos.getX(p),
          py = pos.getY(p);
        if (px === pos.getX(c) && py === pos.getY(c)) continue;
        const x = px - ax,
          y = py - ay;
        const along = (x * dx + y * dy) / span;
        if (along <= 1e-6 || along >= span - 1e-6 || Math.abs(x * dy - y * dx) > 1e-6 * span)
          continue;
        split(ring, a, p, c);
        split(ring, p, b, c);
        return;
      }
    }
    vertices.push(a, b, c);
  };
  for (let i = 0; i < caps.count; i += 3) {
    const ring = rings.get(pos.getZ(i))!;
    split(ring, i, i + 1, i + 2);
  }
  if (vertices.length === caps.count) return;
  const positions: number[] = [],
    uvs: number[] = [];
  for (const i of vertices) {
    const x = pos.getX(i),
      y = pos.getY(i);
    positions.push(x, y, pos.getZ(i));
    uvs.push(x, y); // ExtrudeGeometry's planar cap UVs, even for reused rim vertices.
  }
  for (let i = sides.start; i < pos.count; i++) {
    positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    uvs.push(uv.getX(i), uv.getY(i));
  }
  sides.start = caps.count = vertices.length;
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.deleteAttribute('normal');
}

/** A wider bevel simplifies into tilted collision slivers. */
export const WALL_BEVEL = 0.008;

/**
 * A wall panel: a slab of real thickness with real holes, extruded so every
 * opening has depth and a chamfered reveal.
 *
 * @param {number} w   panel width  (x, centred)
 * @param {number} h   panel height (y, from 0 up)
 * @param {number} t   thickness    (z, from 0 to t)
 * @param {Array}  openings  those standing on the floor notch the outline; the rest are holes
 */
export function wallPanel(
  w: number,
  h: number,
  t: number,
  openings: WallOpening[],
  rng: Rng
): THREE.ExtrudeGeometry {
  const bevel = WALL_BEVEL;
  const curveSegments = 7;
  const shape = new THREE.Shape();
  const x0 = -w / 2;
  const x1 = w / 2;
  shape.moveTo(x0, 0);
  // As a hole, a doorway would keep a lip of bevel across its threshold.
  for (const o of openings.toSorted((a, b): number => a.x - b.x)) {
    const path = holePath(o, rng);
    if (o.ragged || o.y - o.h / 2 > 0.001) shape.holes.push(path);
    else
      for (const { x, y } of path.getPoints(curveSegments).reverse().slice(0, -1))
        shape.lineTo(x, Math.max(0, y));
  }
  shape.lineTo(x1, 0);
  shape.lineTo(x1, h);
  shape.lineTo(x0, h);
  shape.lineTo(x0, 0);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.02, t - bevel * 2),
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: 0,
    bevelSegments: 1,
    curveSegments,
    steps: 1,
  });
  geo.translate(0, 0, bevel);
  stitchWallCaps(geo);
  geo.computeVertexNormals();

  // Masks: reveals (normals in the panel plane) get crevice grime + AO, the
  // bottom of the wall gets the dirt splash, chamfers get wear.
  paintMasks(geo, ({ x, y, z, ny, nz, out }): void => {
    const face = Math.abs(nz);
    const reveal = 1 - face;
    const n = fbm3(x * 2.3, y * 2.1, z * 2.7, 2);
    out[0] = Math.min(1, reveal * 0.55 * (0.4 + n) + Math.max(0, ny) * 0.3);
    out[1] = Math.min(1, reveal * 0.42 * (0.5 + n) + Math.max(0, -ny) * 0.55);
    out[2] = Math.min(1, reveal * 0.4 + Math.max(0, -ny) * 0.4);
  });
  return geo;
}

/** Noise-deformed rock / masonry chunk, a metre across. */
export function rockGeometry(rng: Rng, detail: number, squash: number): THREE.IcosahedronGeometry {
  const g = new THREE.IcosahedronGeometry(0.5, detail);
  const pa = g.getAttribute('position');
  const seed = rng.float() * 40;
  for (let i = 0; i < pa.count; i++) {
    _v0.fromBufferAttribute(pa, i);
    const n = fbm3(_v0.x * 7 + seed, _v0.y * 7 + seed, _v0.z * 7 + seed, 2);
    const f = 0.62 + n * 0.72;
    // faceted, not blobby: quantise the radius a little
    _v0.multiplyScalar(f);
    _v0.y *= squash;
    pa.setXYZ(i, _v0.x, _v0.y, _v0.z);
  }
  g.computeVertexNormals();
  return g;
}

/**
 * Hanging / draped cloth.
 *
 * Cloth is NOT a plane. A zero-thickness quad reads as rigid glass the instant
 * you see it edge-on — the edge goes to nothing, the front and the back are the
 * same surface, and no amount of texture rescues it. So this builds a real
 * double shell: a deformed mid-surface, offset ±half-thickness along its own
 * normal, closed by a rim strip that thickens into a rolled hem at the free
 * edges. 2 mm of thickness and a 6 mm hem bead is the whole difference between
 * fabric and a pane of coloured glass.
 *
 * Deformation is catenary sag + wind ripple + sharp triangle-wave creases
 * (a sine reads as jelly; cloth creases), with an optional frayed bottom edge.
 * Crease troughs and the hem get baked AO/grime so the surface is never flat.
 */
export function clothGeometry(
  w: number,
  h: number,
  {
    segX,
    segY,
    sag,
    wrinkle,
    seed,
    twist = 0,
    bulge = 0,
    uRange: [u0, u1] = [0, 1],
    thickness = 0.0022,
    fray = 0,
  }: ClothOptions
): THREE.BufferGeometry {
  const sw = w * (u1 - u0); // slice width
  const nx = segX + 1;
  const ny = segY + 1;
  const nv = nx * ny;

  const P = new Float32Array(nv * 3);
  const N = new Float32Array(nv * 3);
  const UV = new Float32Array(nv * 2);
  const HT = new Float32Array(nv); // half thickness per vertex
  const AO = new Float32Array(nv); // crease occlusion per vertex

  // triangle wave in -1..1: creases have corners, sines do not
  const tri = (t: number): number => {
    const f = ((t % 1) + 1) % 1;
    return f < 0.5 ? f * 4 - 1 : 3 - f * 4;
  };

  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const uu = i / segX; // 0..1 across this slice
      const u = u0 + uu * (u1 - u0); // 0..1 across the parent cloth
      const v = j / segY; // 0 = bottom hem, 1 = the line it hangs from
      let x = (u - 0.5) * w;
      let y = (v - 0.5) * h;
      // catenary along the top edge, released as it descends
      const cat = Math.cosh((u - 0.5) * 2.2) - 1;
      let z = -cat * sag * (1 - v * 0.35);
      z += Math.sin(v * 7.1 + u * 3.3 + seed) * wrinkle * (0.4 + u * (1 - u) * 3);
      z += Math.sin(u * 11.3 + seed * 2) * wrinkle * 0.5 * v;
      // folds: sharp, and deepest where the cloth hangs loose at the bottom
      const cr = tri(u * 2.6 + v * 1.15 + seed * 0.37);
      z += cr * wrinkle * 0.85 * (0.4 + 0.6 * (1 - v));
      z -= bulge * Math.sin(u * Math.PI) * Math.sin(v * Math.PI);
      y -= cat * sag * 0.5;
      x += twist * (v - 0.5) * Math.sin(u * 4 + seed);
      if (j === 0 && fray > 0) {
        // scalloped / frayed hem: the bottom edge is never a ruled line
        y -= fray * (0.3 + 0.7 * Math.abs(Math.sin(u * 8.7 + seed * 1.7)));
        x += fray * 0.35 * Math.sin(u * 15.3 + seed);
      }
      P[k * 3] = x;
      P[k * 3 + 1] = y;
      P[k * 3 + 2] = z;
      UV[k * 2] = u * w;
      UV[k * 2 + 1] = v * h;
      // the hem: a rolled bead at the bottom, a narrower one at the other edges
      const dBottom = v * h;
      const dTop = (1 - v) * h;
      const dSide = Math.min(uu, 1 - uu) * sw;
      const band = Math.max(
        Math.max(0, 1 - dBottom / 0.045),
        0.55 * Math.max(0, 1 - Math.min(dTop, dSide) / 0.03)
      );
      HT[k] = thickness * 0.5 * (1 + 2.8 * band * band);
      AO[k] = Math.max(0, -cr) * 0.4 + band * 0.3;
    }
  }

  // mid-surface normals from grid tangents
  const tu = [0, 0, 0];
  const tv = [0, 0, 0];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const i0 = i > 0 ? i - 1 : i;
      const i1 = i < nx - 1 ? i + 1 : i;
      const j0 = j > 0 ? j - 1 : j;
      const j1 = j < ny - 1 ? j + 1 : j;
      for (let c = 0; c < 3; c++) {
        tu[c] = P[(j * nx + i1) * 3 + c] - P[(j * nx + i0) * 3 + c];
        tv[c] = P[(j1 * nx + i) * 3 + c] - P[(j0 * nx + i) * 3 + c];
      }
      const nxv = tu[1] * tv[2] - tu[2] * tv[1];
      const nyv = tu[2] * tv[0] - tu[0] * tv[2];
      const nzv = tu[0] * tv[1] - tu[1] * tv[0];
      const l = Math.hypot(nxv, nyv, nzv) || 1;
      N[k * 3] = nxv / l;
      N[k * 3 + 1] = nyv / l;
      N[k * 3 + 2] = nzv / l;
    }
  }

  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const push = (
    px: number,
    py: number,
    pz: number,
    nx2: number,
    ny2: number,
    nz2: number,
    u2: number,
    v2: number,
    wear: number,
    grime: number,
    ao: number
  ): number => {
    pos.push(px, py, pz);
    nrm.push(nx2, ny2, nz2);
    uv.push(u2, v2);
    col.push(wear, grime, ao);
    return pos.length / 3 - 1;
  };

  // --- the two shells ---
  for (let s = 0; s < 2; s++) {
    const sign = s === 0 ? 1 : -1;
    const base = pos.length / 3;
    for (let k = 0; k < nv; k++) {
      const o = HT[k] * sign;
      // the back of a hanging cloth is dustier and never gets sun
      const grime = s === 0 ? AO[k] * 0.5 : 0.28 + AO[k] * 0.5;
      push(
        P[k * 3] + N[k * 3] * o,
        P[k * 3 + 1] + N[k * 3 + 1] * o,
        P[k * 3 + 2] + N[k * 3 + 2] * o,
        N[k * 3] * sign,
        N[k * 3 + 1] * sign,
        N[k * 3 + 2] * sign,
        UV[k * 2],
        UV[k * 2 + 1],
        AO[k] * 0.5,
        grime,
        AO[k] * (s === 0 ? 1 : 1.3)
      );
    }
    for (let j = 0; j < segY; j++) {
      for (let i = 0; i < segX; i++) {
        const a = base + j * nx + i;
        const b = a + 1;
        const c = a + nx;
        const d = c + 1;
        if (sign > 0) idx.push(a, b, d, a, d, c);
        else idx.push(a, d, b, a, c, d);
      }
    }
  }

  // --- rim strip: the hem, which is what gives the edge a silhouette ---
  const loop = [];
  for (let i = 0; i < nx - 1; i++) loop.push(i);
  for (let j = 0; j < ny - 1; j++) loop.push(j * nx + (nx - 1));
  for (let i = nx - 1; i > 0; i--) loop.push((ny - 1) * nx + i);
  for (let j = ny - 1; j > 0; j--) loop.push(j * nx);
  for (let e = 0; e < loop.length; e++) {
    const ka = loop[e];
    const kb = loop[(e + 1) % loop.length];
    const ax = P[ka * 3];
    const ay = P[ka * 3 + 1];
    const az = P[ka * 3 + 2];
    const bx = P[kb * 3];
    const by = P[kb * 3 + 1];
    const bz = P[kb * 3 + 2];
    // outward = edge x normal (the rim faces away from the cloth)
    const ex = bx - ax;
    const ey = by - ay;
    const ez = bz - az;
    const mnx = (N[ka * 3] + N[kb * 3]) * 0.5;
    const mny = (N[ka * 3 + 1] + N[kb * 3 + 1]) * 0.5;
    const mnz = (N[ka * 3 + 2] + N[kb * 3 + 2]) * 0.5;
    let ox = ey * mnz - ez * mny;
    let oy = ez * mnx - ex * mnz;
    let oz = ex * mny - ey * mnx;
    const ol = Math.hypot(ox, oy, oz) || 1;
    ox /= ol;
    oy /= ol;
    oz /= ol;
    const q = [];
    for (const [k, sgn] of [
      [ka, 1],
      [ka, -1],
      [kb, -1],
      [kb, 1],
    ]) {
      const o = HT[k] * sgn;
      q.push(
        push(
          P[k * 3] + N[k * 3] * o,
          P[k * 3 + 1] + N[k * 3 + 1] * o,
          P[k * 3 + 2] + N[k * 3 + 2] * o,
          ox,
          oy,
          oz,
          UV[k * 2],
          UV[k * 2 + 1],
          0.45,
          0.3 + AO[k] * 0.4,
          Math.min(1, AO[k] + 0.2)
        )
      );
    }
    idx.push(q[0], q[1], q[2], q[0], q[2], q[3]);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.userData.metreUVs = true;
  return g;
}

/** Sagging cable / rope / wire between two points, as a thin tube. */
export function catenaryTube(
  from: number[],
  to: number[],
  sagAmt: number,
  radius: number,
  jitter: number
): THREE.TubeGeometry {
  const seg = 14;
  const pts = [];
  const K = Math.cosh(1.5) - 1;
  for (let i = 0; i <= seg; i++) {
    const t = i / seg;
    // Weathering can perturb a span, never its authored attachment points.
    const sway = jitter * Math.sin(t * Math.PI);
    // normalised catenary droop: 0 at the ends, 1 at mid-span
    const droop = (Math.cosh(1.5) - Math.cosh((t - 0.5) * 3)) / K;
    pts.push(
      new THREE.Vector3(
        from[0] + (to[0] - from[0]) * t + (fbm3(i * 3.1, 1.2, 4.4, 2) - 0.5) * sway,
        from[1] + (to[1] - from[1]) * t - sagAmt * droop,
        from[2] + (to[2] - from[2]) * t + (fbm3(i * 2.7, 8.2, 1.4, 2) - 0.5) * sway
      )
    );
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, seg, radius, 4, false);
}
