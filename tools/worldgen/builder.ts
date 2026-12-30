import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

import type { MaterialOptions } from '../../src/materials/index.ts';
import { LIBRARY } from '../../src/materials/library.ts';
import type { MaterialName } from '../../src/materials/library.ts';
import type { SurfaceName } from '../../src/physics/surfaces.ts';
import { PALETTE } from '../../src/world/palette.ts';
import { CELL_METRES } from '../../src/world/prop-merge.ts';
import { compact } from './pack.ts';
import type { Impact } from './pack.ts';
import { Accum, trs } from './util.ts';
import type { AssemblyOptions } from './util.ts';

export interface PrototypeSpec {
  geo: THREE.BufferGeometry;
  visualOnly?: boolean;
  key: string;
  /** Impact surface; defaults to the palette's. */
  surface?: SurfaceName;
  ballisticSurface?: SurfaceName;
  sheetThickness?: number;
  /** Radius in metres of the dust piled against the base of every grounded instance. */
  skirt?: number;
  castShadow?: boolean;
  maxDist?: number;
}
interface Prototype extends PrototypeSpec {
  matrices: THREE.Matrix4[];
}

interface Finish {
  name: MaterialName;
  opts: MaterialOptions;
  surface: SurfaceName;
  ballisticSurface?: SurfaceName;
  sheetThickness?: number;
}
const FINISHES: Partial<Record<string, Finish>> = PALETTE;

function finish(key: string): Finish {
  const found = FINISHES[key];
  if (!found) throw new Error(`[world] unknown palette key "${key}"`);
  return found;
}

/** What a bullet or foot meets, for the collision bake. */
function impact(
  key: string,
  { surface, ballisticSurface, sheetThickness }: Partial<Impact> = {}
): Impact {
  const base = finish(key);
  return {
    surface: surface ?? base.surface,
    ballisticSurface: ballisticSurface ?? surface ?? base.ballisticSurface ?? base.surface,
    sheetThickness: sheetThickness ?? base.sheetThickness ?? 0,
  };
}

/** Whether a finish samples mesh UVs, in metres, instead of projecting along world axes. */
const meshMapped = (key: string): boolean => {
  const { mat }: { mat: MaterialOptions } = LIBRARY[finish(key).name];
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

/** Only split batches worth a draw per cell. */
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
  return Array.from(cells.values(), (corners): THREE.BufferGeometry =>
    compact(geo, Uint32Array.from(corners))
  );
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

export class Assembler {
  /** LEVEL -> WORLD, set by setTransform. */
  readonly xform = new THREE.Matrix4();
  ry = 0;
  /** Filled by interiors.ts: where a bare bulb wants a point light. */
  readonly interiorLights: THREE.Vector3Like[] = [];
  readonly stats = { staticTris: 0, instTris: 0, instances: 0, drawCalls: 0 };
  readonly _protos = new Map<string, Prototype>();
  private identity = true;
  private readonly materials = new Map<string, THREE.Material>();
  private readonly batches = new Map<string, Accum>(); // by palette key
  private readonly geometries = new Map<string, THREE.BufferGeometry>();

  // -------------------------------------------------------------- transform --
  /**
   * Place LEVEL space into WORLD space. The map is authored around a street
   * running down -Z; the transform rotates and offsets it so the street lies on
   * the canonical camera axis. Baking it into every vertex, instance matrix
   * and light (rather than rotating a parent Object3D) keeps physics,
   * culling and the world-space triplanar materials honest.
   */
  setTransform(ry: number, tx: number, tz: number): void {
    trs(this.xform, tx, 0, tz, ry);
    this.identity = false;
    this.ry = ry;
  }

  /** Compose the level transform onto a level-space matrix (shared scratch). */
  private toWorld(matrix: THREE.Matrix4): THREE.Matrix4 {
    return this.identity ? matrix : _xm.copy(this.xform).multiply(matrix);
  }

  /** A stand-in the game replaces by `palette`; finishes share it where their GLB needs match. */
  private material(key: string): THREE.Material {
    const { name, opts } = finish(key);
    const vertexColors = !!opts.vertexMasks;
    return this.materials.getOrInsertComputed(
      `${name}|${vertexColors}`,
      (): THREE.Material => new THREE.MeshStandardMaterial({ name, vertexColors })
    );
  }

  // --------------------------------------------------------- static batch --
  /** Merge a transformed geometry into the batch for `key`. */
  add(
    key: string,
    geo: THREE.BufferGeometry,
    matrix: THREE.Matrix4 | null = null,
    opts: AssemblyOptions | null = null
  ): void {
    this.batches
      .getOrInsertComputed(key, (): Accum => new Accum(meshMapped(key)))
      .add(geo, matrix ? this.toWorld(matrix) : this.identity ? null : this.xform, opts);
  }

  /** Geometry cache for kit pieces that repeat (window frames, sills, steps). */
  cache(key: string, factory: () => THREE.BufferGeometry): THREE.BufferGeometry {
    return this.geometries.getOrInsertComputed(key, factory);
  }

  // ------------------------------------------------------------ instanced --
  /** The assembler owns `geo` from here on; rendering, support and collision all use it. */
  proto(id: string, spec: PrototypeSpec): void {
    this._protos.set(id, { ...spec, matrices: [] });
  }

  /** Add an instance of a prototype with the given transform. */
  place(id: string, matrix: THREE.Matrix4): void {
    const p = this._protos.get(id);
    if (!p) throw new Error(`[world] no prop prototype "${id}"`);
    p.matrices.push(this.toWorld(matrix).clone());
  }

  /** Place with loose transform arguments — the common case. */
  put(id: string, x: number, y: number, z: number, ry = 0, s = 1): void {
    this.putS(id, x, y, z, ry, s, s, s);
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
  ): void {
    this.place(id, trs(_m, x, y, z, ry, sx, sy, sz, rx, rz));
  }

  /** Pile dust around the base of every upright prop with a skirt, unless the prop stands on
   * another one. A toppled prop's origin is off the ground, so it gets none. */
  dust(): void {
    const protos = [...this._protos.values()];
    const solids = protos.flatMap(({ geo, visualOnly, matrices }): THREE.Box3[] => {
      if (visualOnly) return [];
      geo.computeBoundingBox();
      return matrices.map((matrix): THREE.Box3 => geo.boundingBox!.clone().applyMatrix4(matrix));
    });
    const fillets = this._protos.get('dust_skirt')!.matrices;
    const base = new THREE.Vector3();
    const scale = new THREE.Vector3();
    for (const { skirt, matrices } of protos) {
      if (!skirt) continue;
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
          trs(new THREE.Matrix4(), x, y + 0.01, z, (x * 2.7 + z * 1.9) % 6.283, r, 1, r)
        );
      }
    }
  }

  // ------------------------------------------------------------- finalize --
  /** Build visuals, and the solid subset for collision cooking. Both share geometry. */
  finalize(root: THREE.Object3D, collisionSource: THREE.Object3D): void {
    // --- merged static geometry ---
    for (const [key, acc] of this.batches) {
      const source = acc.build();
      pack(source, key);
      const geo = mergeVertices(source);
      const material = this.material(key);
      const name = `world_${key}`;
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
        const collider = new THREE.Mesh(
          new THREE.BufferGeometry()
            .setAttribute('position', geo.getAttribute('position'))
            .setAttribute('_solid', geo.getAttribute('_solid'))
            .setIndex(new THREE.BufferAttribute(physical, 1)),
          material
        );
        collider.name = name;
        Object.assign(collider.userData, impact(key));
        collisionSource.add(collider);
      }
      geo.deleteAttribute('_solid');
      this.stats.staticTris += indices.length / 3;
      for (const cell of splitCells(geo)) {
        const mesh = new THREE.Mesh(cell, material);
        mesh.name = name;
        mesh.userData.palette = key;
        root.add(mesh);
        this.stats.drawCalls++;
      }
    }
    this.batches.clear(); // frees the merged geometry before the nav and light bakes

    // --- instanced props ---
    for (const [id, p] of this._protos) {
      const n = p.matrices.length;
      if (n === 0) continue;
      pack(p.geo, p.key);
      const mesh = new THREE.InstancedMesh(p.geo, this.material(p.key), n);
      mesh.name = `prop_${id}`;
      for (const [i, matrix] of p.matrices.entries()) mesh.setMatrixAt(i, matrix);
      if (!p.visualOnly) {
        const collider = mesh.clone();
        Object.assign(collider.userData, impact(p.key, p));
        collisionSource.add(collider);
      }
      mesh.userData.palette = p.key;
      mesh.userData.castShadow = p.castShadow !== false;
      if (p.maxDist) mesh.userData.owLodDist = p.maxDist;
      root.add(mesh);
      this.stats.drawCalls++;
      this.stats.instances += n;
      this.stats.instTris += (p.geo.index!.count / 3) * n;
    }
  }
}
