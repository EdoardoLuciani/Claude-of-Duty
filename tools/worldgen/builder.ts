import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

import type { MaterialOptions } from '../../src/materials/index.ts';
import { LIBRARY } from '../../src/materials/library.ts';
import type { MaterialName } from '../../src/materials/library.ts';
import type { SurfaceName } from '../../src/physics/surfaces.ts';
import { PALETTE as WORLD_PALETTE } from './palette.ts';
import { Accum, trs } from './util.ts';
import type { AssemblyOptions } from './util.ts';
export type { AssemblyOptions } from './util.ts';

export interface PrototypeSpec {
  geo: THREE.BufferGeometry;
  visualOnly?: boolean;
  key: string;
  /** Impact surface; defaults to the palette's. */
  surface?: SurfaceName;
  ballisticSurface?: SurfaceName;
  sheetThickness?: number;
  skirt?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  maxDist?: number;
}
export interface Prototype {
  id: string;
  geo: THREE.BufferGeometry | null;
  visualOnly: boolean;
  key: string;
  surface: SurfaceName;
  ballisticSurface: SurfaceName;
  sheetThickness: number;
  skirt: number;
  castShadow: boolean;
  receiveShadow: boolean;
  maxDist: number;
  matrices: THREE.Matrix4[];
}
export interface AssemblyMaterials {
  get(name: string, opts: MaterialOptions): THREE.Material;
}

const PALETTE: Partial<
  Record<
    string,
    {
      name: MaterialName;
      opts: MaterialOptions;
      surface: SurfaceName;
      ballisticSurface?: SurfaceName;
      sheetThickness?: number;
    }
  >
> = WORLD_PALETTE;

/** Whether a finish samples mesh UVs, in metres, instead of projecting along world axes. */
const meshMapped = (key: string): boolean => {
  const { mat }: { mat: MaterialOptions } = LIBRARY[PALETTE[key]!.name];
  return mat.uvMode === 'mesh';
};

/** Pack a finished mesh for shipping: bytes for normals and masks, and UVs only where sampled. */
function pack(geo: THREE.BufferGeometry, key: string): void {
  const bytes = (name: string, out: Int8Array | Uint8Array, scale: number): void => {
    const { array } = geo.getAttribute(name);
    for (let i = 0; i < out.length; i++) out[i] = Math.round(array[i] * scale);
    geo.setAttribute(name, new THREE.BufferAttribute(out, 3, true));
  };
  const { count } = geo.getAttribute('position');
  bytes('normal', new Int8Array(count * 3), 127);
  if (geo.hasAttribute('color')) bytes('color', new Uint8Array(count * 3), 255);
  if (!meshMapped(key)) geo.deleteAttribute('uv');
}

/** Same cells as the props (`src/world/prop-merge.ts`), and only for batches worth a draw each. */
const CELL_METRES = 48;
const SPLIT_TRIANGLES = 30_000;

/** Divide a city-wide batch by map cell so that views cull what is behind them. */
function splitCells(geo: THREE.BufferGeometry): THREE.BufferGeometry[] {
  const index = geo.index!.array;
  if (index.length < SPLIT_TRIANGLES * 3) return [geo];
  const position = geo.getAttribute('position');
  const cells = new Map<string, number[]>();
  for (let i = 0; i < index.length; i += 3) {
    const corners = [index[i], index[i + 1], index[i + 2]];
    const cell = (axis: number): number =>
      Math.floor(
        corners.reduce((sum, v): number => sum + position.getComponent(v, axis), 0) /
          (3 * CELL_METRES)
      );
    cells.getOrInsertComputed(`${cell(0)},${cell(2)}`, (): number[] => []).push(...corners);
  }
  return Array.from(cells.values(), (corners): THREE.BufferGeometry => {
    const used = new Map<number, number>();
    const local = corners.map((v): number => used.getOrInsertComputed(v, (): number => used.size));
    const part = new THREE.BufferGeometry().setIndex(local);
    for (const [name, { array, itemSize, normalized }] of Object.entries(geo.attributes)) {
      const out = array.slice(0, used.size * itemSize);
      for (const [from, to] of used)
        for (let k = 0; k < itemSize; k++) out[to * itemSize + k] = array[from * itemSize + k];
      part.setAttribute(name, new THREE.BufferAttribute(out, itemSize, normalized));
    }
    return part;
  });
}

/**
 * WORLD — the assembler.
 *
 * Every world builder writes into this assembler instead of touching the scene.
 * Static geometry is merged by palette and repeated props become instanced
 * meshes. Meshoptimizer derives collision from the resulting visual scene.
 */
const _m = new THREE.Matrix4();
const _xm = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _one = new THREE.Vector3(1, 1, 1);
const _UP = new THREE.Vector3(0, 1, 0);

export class Assembler {
  declare materials: AssemblyMaterials;
  declare xform: THREE.Matrix4;
  declare _identity: boolean;
  declare stats: { staticTris: number; instTris: number; instances: number; drawCalls: number };
  declare _mats: Map<string, THREE.Material>;
  declare _static: Map<string, Accum>;
  declare _protos: Map<string, Prototype>;
  declare _geoCache: Map<string, THREE.BufferGeometry>;
  private readonly collisionGeometries: THREE.BufferGeometry[] = [];
  declare meshes: THREE.Mesh[];
  declare interiorLights: THREE.Vector3Like[];
  declare ry: number | undefined;
  constructor({ materials }: { materials: AssemblyMaterials }) {
    this.materials = materials;
    this._mats = new Map(); // palette key -> THREE.Material
    this._static = new Map(); // palette key -> Accum
    this._protos = new Map(); // id -> prototype and instance transforms
    this._geoCache = new Map(); // kit piece key -> BufferGeometry
    this.meshes = [];
    /**
     * LEVEL -> WORLD. The map is authored around a street running down -Z, then
     * placed in the world so the canonical hero camera looks straight along it.
     * Baking the transform in here (rather than rotating a parent Object3D)
     * keeps every merged vertex, instance matrix, light and LOD bounding sphere
     * in true world space — physics, culling and the
     * world-space triplanar materials all stay honest.
     */
    this.xform = new THREE.Matrix4();
    this._identity = true;
    /** Filled by interiors.ts: where a bare bulb wants a point light. */
    this.interiorLights = [];
    this.stats = { staticTris: 0, instTris: 0, instances: 0, drawCalls: 0 };
  }

  // -------------------------------------------------------------- transform --
  /**
   * Place LEVEL space into WORLD space. The map is authored around a street
   * running down -Z; the transform rotates and offsets it so the street lies on
   * the canonical camera axis. Baking it into every vertex, instance matrix
   * and light (rather than rotating a parent Object3D) keeps physics,
   * culling and the world-space triplanar materials honest.
   */
  setTransform(ry: number, tx = 0, tz = 0): this {
    _q.setFromAxisAngle(_UP, ry);
    _v.set(tx, 0, tz);
    _one.set(1, 1, 1);
    this.xform.compose(_v, _q, _one);
    this._identity = ry === 0 && tx === 0 && tz === 0;
    this.ry = ry;
    return this;
  }

  /** Compose the level transform onto a level-space matrix (shared scratch). */
  _x(matrix?: THREE.Matrix4 | null): THREE.Matrix4 | null {
    if (this._identity) return matrix ?? null;
    if (!matrix) return this.xform;
    return _xm.copy(this.xform).multiply(matrix);
  }

  // ------------------------------------------------------------- materials --
  mat(key: string): THREE.Material {
    let m = this._mats.get(key);
    if (m) return m;
    const def = PALETTE[key];
    if (!def) {
      console.warn(`[world] unknown palette key "${key}"`);
      return this.mat('concrete');
    }
    m = this.materials.get(def.name, def.opts);
    this._mats.set(key, m);
    return m;
  }

  surfaceOf(key: string): SurfaceName {
    return PALETTE[key]?.surface ?? 'concrete';
  }

  // --------------------------------------------------------- static batch --
  /** Merge a transformed geometry into the batch for `key`. */
  add(
    key: string,
    geo: THREE.BufferGeometry,
    matrix: THREE.Matrix4 | null = null,
    opts: AssemblyOptions | null = null
  ): this {
    const a = this._static.getOrInsertComputed(
      key,
      (name): Accum => new Accum(`world:${name}`, meshMapped(name))
    );
    a.add(geo, this._x(matrix), opts);
    return this;
  }

  /** Convenience: a transformed box merged into the static batch. */
  addBox(
    key: string,
    geo: THREE.BufferGeometry,
    x: number,
    y: number,
    z: number,
    ry = 0,
    sx = 1,
    sy = 1,
    sz = 1,
    opts: AssemblyOptions | null = null
  ): this {
    return this.add(key, geo, trs(_m, x, y, z, ry, sx, sy, sz), opts);
  }

  /**
   * Geometry cache for kit pieces that repeat (window frames, sills, steps).
   * Merged data is copied, so everything here is freed by releaseCache() once
   * the level is built.
   */
  cache(key: string, factory: () => THREE.BufferGeometry): THREE.BufferGeometry {
    return this._geoCache.getOrInsertComputed(key, factory);
  }

  /** Merge a one-off geometry and free it immediately. */
  addOnce(
    key: string,
    geo: THREE.BufferGeometry,
    matrix: THREE.Matrix4 | null = null,
    opts: AssemblyOptions | null = null
  ): this {
    this.add(key, geo, matrix, opts);
    geo.dispose();
    return this;
  }

  releaseCache(): void {
    for (const g of this._geoCache.values()) g.dispose();
    this._geoCache.clear();
  }

  // ------------------------------------------------------------ instanced --
  /**
   * @param {string} id
   * The assembler owns `geo` from here on; rendering, support and collision all use it.
   */
  proto(id: string, spec: PrototypeSpec): void {
    if (this._protos.has(id)) return;
    this._protos.set(id, {
      id,
      geo: spec.geo,
      visualOnly: spec.visualOnly ?? false,
      key: spec.key,
      surface: spec.surface ?? this.surfaceOf(spec.key),
      ballisticSurface:
        spec.ballisticSurface ??
        spec.surface ??
        PALETTE[spec.key]?.ballisticSurface ??
        this.surfaceOf(spec.key),
      sheetThickness: spec.sheetThickness ?? PALETTE[spec.key]?.sheetThickness ?? 0,
      /**
       * Radius, in metres, of the swept dust fillet to drop under every grounded
       * instance of this prototype. Nothing in the frame currently
       * touches anything: a crate meets the road on a razor-straight polygon
       * edge with no darkening, no piled grit and no transition, which is what
       * makes props read as decals pasted on. A low mound of the ground's own
       * material against the base fixes it geometrically (so the AO pass and
       * the sun both see it) rather than by painting a shadow.
       */
      skirt: spec.skirt ?? 0,
      castShadow: spec.castShadow !== false,
      receiveShadow: spec.receiveShadow !== false,
      maxDist: spec.maxDist ?? 0,
      matrices: [],
    });
  }

  has(id: string): boolean {
    return this._protos.has(id);
  }

  /** Add an instance of a prototype with the given transform. */
  place(id: string, matrix: THREE.Matrix4): this {
    const p = this._protos.get(id);
    if (!p) {
      console.warn(`[world] no prop prototype "${id}"`);
      return this;
    }
    p.matrices.push(this._x(matrix)!.clone());
    return this;
  }

  /** Place with loose transform arguments — the common case. */
  put(id: string, x: number, y: number, z: number, ry = 0, s = 1): this {
    return this.putS(id, x, y, z, ry, s, s, s);
  }

  /** Pile dust around the base of every upright prop with a skirt, unless the prop stands on
   * another one. A toppled prop's origin is off the ground, so it gets none. */
  dust(): void {
    const protos = [...this._protos.values()];
    const solids = protos.flatMap(({ geo, visualOnly, matrices }): THREE.Box3[] => {
      if (!geo || visualOnly) return [];
      geo.computeBoundingBox();
      return matrices.map((matrix): THREE.Box3 => geo.boundingBox!.clone().applyMatrix4(matrix));
    });
    const fillets = this._protos.get('dust_skirt')!.matrices;
    const base = new THREE.Vector3();
    const scale = new THREE.Vector3();
    for (const { skirt, matrices } of protos) {
      if (skirt === 0) continue;
      for (const matrix of matrices) {
        scale.setFromMatrixScale(matrix);
        if (matrix.elements[5] < 0.9 * scale.y) continue;
        const { x, y, z } = base.setFromMatrixPosition(matrix);
        const stacked = solids.some(
          ({ min, max }): boolean =>
            min.y < y - 0.1 &&
            Math.abs(max.y - y) < 0.2 &&
            min.x < x &&
            x < max.x &&
            min.z < z &&
            z < max.z
        );
        if (stacked) continue;
        const r = skirt * scale.x;
        // Placed matrices already carry the level transform.
        fillets.push(
          trs(new THREE.Matrix4(), x, y + 0.004, z, (x * 2.7 + z * 1.9) % 6.283, r, 1, r)
        );
      }
    }
  }

  putS(
    id: string,
    x: number,
    y: number,
    z: number,
    ry: number,
    sx: number,
    sy: number,
    sz: number,
    rx = 0,
    rz = 0
  ): this {
    trs(_m, x, y, z, ry, sx, sy, sz, rx, rz);
    return this.place(id, _m);
  }

  // ------------------------------------------------------------- finalize --
  /** Build visuals; optionally emit the solid subset for collision cooking.
   * Both outputs borrow this assembler's geometry/materials until disposal. */
  finalize(root: THREE.Object3D, collisionSource: THREE.Object3D | null = null): this {
    // --- merged static geometry ---
    for (const [key, acc] of this._static) {
      if (acc.empty) continue;
      const source = acc.build();
      pack(source, key);
      const geo = mergeVertices(source);
      source.dispose();
      const mesh = new THREE.Mesh(geo, this.mat(key));
      mesh.name = `world_${key}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.userData.surface = this.surfaceOf(key);
      mesh.userData.palette = key;
      mesh.userData.ballisticSurface = PALETTE[key]?.ballisticSurface ?? this.surfaceOf(key);
      mesh.userData.sheetThickness = PALETTE[key]?.sheetThickness ?? 0;
      mesh.userData.collision = false; // cooked into a separate derived asset
      mesh.updateMatrix();
      if (collisionSource) {
        const indices = geo.index!.array;
        let count = indices.length;
        for (const [start, end] of acc.visualRanges) count -= end - start;
        if (count > 0) {
          // Same index width as the render geometry, which shares its positions.
          const physical =
            indices instanceof Uint32Array ? new Uint32Array(count) : new Uint16Array(count);
          let offset = 0;
          let cursor = 0;
          for (const [start, end] of acc.visualRanges) {
            physical.set(indices.subarray(cursor, start), offset);
            offset += start - cursor;
            cursor = end;
          }
          physical.set(indices.subarray(cursor), offset);
          // Index ranges survive the render weld; the cooker owns the physics weld.
          const geometry = new THREE.BufferGeometry()
            .setAttribute('position', geo.getAttribute('position'))
            .setAttribute('_solid', geo.getAttribute('_solid'))
            .setIndex(new THREE.BufferAttribute(physical, 1));
          const collider = mesh.clone();
          collider.geometry = geometry;
          this.collisionGeometries.push(geometry);
          collisionSource.add(collider);
        }
      }
      geo.deleteAttribute('_solid');
      acc.visualRanges.length = 0;
      this.stats.staticTris += geo.index!.count / 3;
      const cells = splitCells(geo);
      for (const cell of cells) {
        const part = mesh.clone();
        part.geometry = cell;
        root.add(part);
        this.meshes.push(part);
        this.stats.drawCalls++;
      }
      if (cells[0] !== geo) geo.dispose();
    }

    // --- instanced props ---
    for (const p of this._protos.values()) {
      const n = p.matrices.length;
      if (n === 0) {
        p.geo!.dispose();
        p.geo = null;
        continue;
      }
      const geo = p.geo!;
      pack(geo, p.key);
      const im = new THREE.InstancedMesh(geo, this.mat(p.key), n);
      im.name = `prop_${p.id}`;
      im.castShadow = p.castShadow;
      im.receiveShadow = p.receiveShadow;
      im.matrixAutoUpdate = false;
      im.userData.surface = p.surface;
      im.userData.palette = p.key;
      im.userData.ballisticSurface = p.ballisticSurface;
      im.userData.sheetThickness = p.sheetThickness;
      im.userData.castShadow = p.castShadow;
      im.userData.receiveShadow = p.receiveShadow;
      im.userData.collision = false;
      if (p.maxDist > 0) im.userData.owLodDist = p.maxDist;
      for (let i = 0; i < n; i++) im.setMatrixAt(i, p.matrices[i]);
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      im.updateMatrix();
      if (collisionSource && !p.visualOnly) collisionSource.add(im.clone());
      root.add(im);
      this.meshes.push(im);
      this.stats.drawCalls++;
      this.stats.instances += n;
      this.stats.instTris += (geo.index!.count / 3) * n;
      p.matrices.length = 0;
    }

    return this;
  }

  dispose(): void {
    this.releaseCache();
    for (const m of this.meshes) {
      // instanced meshes share a prototype geometry — the prototype frees it
      if (!(m instanceof THREE.InstancedMesh)) m.geometry?.dispose();
      m.parent?.remove(m);
    }
    this.meshes.length = 0;
    for (const geo of this.collisionGeometries) geo.dispose();
    this.collisionGeometries.length = 0;
    for (const p of this._protos.values()) {
      p.geo?.dispose();
    }
    this._protos.clear();
    this._static.clear();
  }
}
