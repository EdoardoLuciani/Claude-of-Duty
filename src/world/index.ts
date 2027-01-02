import * as THREE from 'three';

import type { EngineContext, EngineSystems, SystemId } from '../core/context.ts';
import { loadGLTF, prefetchAssets } from '../core/gltf-loader.ts';
import { hasOwn } from '../core/guards.ts';
import { DEG, luminance } from '../core/math.ts';
import type { WorldManifest } from '../core/model-metadata.ts';
import { isInstancedMesh, isSingleMaterialMesh } from '../core/three-guards.ts';
import { SURFACES_URL } from '../materials/index.ts';
import type { SurfaceMaps } from '../materials/params.ts';
import { parseSurfaceName } from '../physics/surfaces.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { tickStreetlightOutage } from './lighting.ts';
import { PALETTE } from './palette.ts';
import { mergeProps } from './prop-merge.ts';
import { WorldQueries } from './queries.ts';

const PROP_ATLAS_URL = 'models/props/world-props.runtime.glb';
/** Boot-only: start the downloads the material and world systems claim in init. */
export function prefetchWorldTextures(): void {
  prefetchAssets([SURFACES_URL, PROP_ATLAS_URL]);
}

type WorldMaterial = ReturnType<EngineSystems['materials']['get']>;

type WorldMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material>;

/** Runtime world loading uses committed visual/collision GLBs and manifest metadata.
 * Author map content in tools/worldgen; tools/export-world.ts owns export/collision cooking.
 * Public transforms, spawns and ladder/intel queries use the parsed manifest.
 */

export class WorldSystem {
  declare materials: EngineSystems['materials'];
  meshes: WorldMesh[] = [];
  _v: THREE.Vector3 = new THREE.Vector3();
  declare root: THREE.Group;
  declare _xform: THREE.Matrix4;
  declare _inv: THREE.Matrix4;
  declare buildings: WorldManifest['buildings'];
  declare spawnPoints: Array<{ position: THREE.Vector3; yaw: number }>;
  declare bounds: THREE.Box3;
  declare stats: WorldManifest['stats'];
  declare queries: WorldQueries;
  declare intelMarkers: Array<{ id: string; x: number; y: number; z: number }>;
  readonly _outage: { elapsed: number } = { elapsed: -1 };
  _streetlightPower: number = 1;
  readonly practicals: {
    light: THREE.PointLight | THREE.SpotLight;
    day: number;
    night: number;
    street: boolean;
  }[] = [];
  declare lampLens: WorldMaterial;
  _lampMix: number = -1;
  _lampPower: number = -1;

  static readonly id = 'world';
  static readonly deps: SystemId[] = ['materials', 'physics', 'models'];

  async init(ctx: EngineContext): Promise<void> {
    ctx.rng.fork(); // preserve the subsystem RNG fork order
    this.materials = ctx.get('materials');
    const render = ctx.get('render');

    const started = performance.now();
    const [assets, atlas] = await Promise.all([
      ctx.get('models').worldPrefetch,
      loadGLTF(this.materials.renderer, PROP_ATLAS_URL),
    ]);
    this.materials.addCarriers(atlas.scene, (material): [string, SurfaceMaps] => [
      'prop_atlas',
      {
        albedo: material.map!,
        normal: material.normalMap!,
        orm: material.roughnessMap!,
        metres: 1,
      },
    ]);
    const { meta, visual } = assets;

    this.root = visual;
    this.root.name = 'world';
    this._xform = new THREE.Matrix4().fromArray(meta.transform);
    this._inv = this._xform.clone().invert();
    this.buildings = meta.buildings;
    this.spawnPoints = meta.spawns.map((spawn): { position: THREE.Vector3; yaw: number } => ({
      position: new THREE.Vector3().fromArray(spawn.position),
      yaw: spawn.forward ? Math.atan2(-spawn.forward[0], -spawn.forward[2]) : spawn.yaw,
    }));
    this.bounds = new THREE.Box3(
      new THREE.Vector3().fromArray(meta.bounds.min),
      new THREE.Vector3().fromArray(meta.bounds.max)
    );
    this.stats = meta.stats;
    this.queries = new WorldQueries(meta);
    this.intelMarkers = (meta.WORLD?.MARKERS?.INTEL ?? []).map(
      (marker): { id: string; x: number; y: number; z: number } => ({
        id: marker.id,
        x: marker.position[0],
        y: marker.position[1],
        z: marker.position[2],
      })
    );

    ctx.scene.add(this.root);
    this.root.updateWorldMatrix(true, true);
    const adopt = (mesh: WorldMesh): void => {
      mesh.castShadow = mesh.userData.castShadow !== false;
      mesh.matrixAutoUpdate = false; // GLB does not persist the assembler's flag
      this.meshes.push(mesh);
    };
    const props: THREE.InstancedMesh<THREE.BufferGeometry, WorldMaterial>[] = [];
    this.root.traverse((object): void => {
      if (!isSingleMaterialMesh(object)) return;
      const palette: unknown = object.userData.palette;
      if (typeof palette !== 'string' || !hasOwn(PALETTE, palette))
        throw new Error(`[world] unknown palette on ${object.name}`);
      const mesh = Object.assign(object, { material: this._material(palette) });
      if (isInstancedMesh(mesh)) props.push(mesh);
      else adopt(mesh);
    });
    for (const mesh of mergeProps(props)) {
      adopt(mesh);
      this.root.add(mesh);
    }
    for (const mesh of props) mesh.removeFromParent();
    props.length = 0; // the closures above share this scope and would keep every source prop
    this.root.matrixAutoUpdate = false;
    render.setStaticWorld(this.meshes);

    const physics = ctx.get('physics');
    assets.collision!.traverse((object): void => {
      if (!isSingleMaterialMesh(object)) return;
      physics.addStatic(object, parseSurfaceName(object.userData.surface));
    });
    assets.collision = undefined;
    physics.rebuildStatic();
    render.setSkyTransfer(assets.skyBytes!, this._inv);
    assets.skyBytes = undefined;

    this._addLights(meta.lights);
    ctx.events.on('game:restart', (): void => {
      this._outage.elapsed = -1;
      this._streetlightPower = 1;
      this.updatePracticalLights(ctx.get('sky').sunAltitude);
    });
    const ms = performance.now() - started;
    console.info(
      `[world] loaded in ${ms.toFixed(0)}ms — ${(this.stats.staticTris / 1000).toFixed(0)}k static tris, ` +
        `${(this.stats.instTris / 1000).toFixed(0)}k instanced tris in ${this.stats.instances} instances, ` +
        `${this.stats.drawCalls} draw calls, ${(this.stats.collideTris / 1000).toFixed(1)}k collision tris`
    );
  }

  _material(key: keyof typeof PALETTE): WorldMaterial {
    const { name, opts } = PALETTE[key];
    return this.materials.get(name, opts);
  }

  // ----------------------------------------------------------------- lights --
  /**
   * Punctual lights the world owns: the bare bulbs inside the enterable
   * buildings (what makes an interior read as lived-in against cool skylight)
   * and the street lamps, which only draw power after dusk.
   */
  _addLights(data: WorldManifest['lights']): void {
    for (const entry of data) {
      const color = new THREE.Color().fromArray(entry.color);
      color.multiplyScalar(1 / luminance(color.r, color.g, color.b));
      const day = entry.dayCd / SCENE_LUX;
      const night = entry.nightCd / SCENE_LUX;
      const street = entry.kind !== 'interior';
      const light = street
        ? new THREE.SpotLight(color, day, entry.range, 70 * DEG, 0.55, 2)
        : new THREE.PointLight(color, day, entry.range, 2);
      light.position.fromArray(entry.position);
      if (entry.ceiling) light.userData.ceiling = entry.ceiling;
      this.root.add(light);
      if (light instanceof THREE.SpotLight) {
        light.target.position.set(0, -1, 0);
        light.add(light.target);
      }
      this.practicals.push({ light, day, night, street });
    }
    this.lampLens = this._material('lamp_lens');
  }

  // ---------------------------------------------------------------- runtime --
  update(dt: number, ctx: EngineContext): void {
    const sky = ctx.get('sky');
    if (!ctx.config.deterministic && dt > 0 && !ctx.get('player').dead) {
      this._streetlightPower = tickStreetlightOutage(this._outage, dt, sky.hour);
    }
    this.updatePracticalLights(sky.sunAltitude);
  }

  updatePracticalLights(alt: number): void {
    // Solar altitude turns lamps on at dusk; power only affects streetlights.
    const mix = 1 - Math.min(1, Math.max(0, (alt + 0.05) / 0.16));
    if (Math.abs(mix - this._lampMix) <= 0.01 && this._lampPower === this._streetlightPower) return;
    for (const { light, day, night, street } of this.practicals) {
      light.intensity = (day + (night - day) * mix) * (street ? this._streetlightPower : 1);
    }
    this.lampLens.emissiveIntensity = (900 / SCENE_LUX) * mix * this._streetlightPower;
    this._lampMix = mix;
    this._lampPower = this._streetlightPower;
  }

  // ---------------------------------------------------------------- queries --
  levelToWorld(x: number, y: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(x, y, z).applyMatrix4(this._xform);
  }

  worldToLevel(x: number, y: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(x, y, z).applyMatrix4(this._inv);
  }

  /** Analytic floor height. Physics owns the exact answer; this is a hint. */
  groundHeight(x: number, z: number): number {
    const p = this.worldToLevel(x, 0, z, this._v);
    return this.queries.groundY(p.x, p.z);
  }

  /** Code of the building whose footprint is nearest the world-space point, as on the minimap. */
  nearestBuilding(x: number, z: number): string {
    const p = this.worldToLevel(x, 0, z, this._v);
    let code = '';
    let best = Infinity;
    for (const { spec } of this.buildings ?? []) {
      const dx = Math.max(0, Math.abs(p.x - spec.x) - spec.w / 2);
      const dz = Math.max(0, Math.abs(p.z - spec.z) - spec.d / 2);
      const d = dx * dx + dz * dz;
      if (d >= best) continue;
      best = d;
      code = spec.id;
    }
    return code;
  }

  /** World-space ladder catch containing this point, or null. */
  ladderAt(x: number, y: number, z: number): ReturnType<WorldQueries['ladderAt']> {
    return this.queries.ladderAt(x, y, z);
  }
}
