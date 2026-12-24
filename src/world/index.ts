import * as THREE from 'three';

import type { EngineContext, EngineSystems, SystemId } from '../core/context.ts';
import { hasOwn } from '../core/guards.ts';
import { luminance } from '../core/math.ts';
import type { WorldManifest } from '../core/model-metadata.ts';
import type { Rng } from '../core/rng.ts';
import { isInstancedMesh, isSingleMaterialMesh } from '../core/three-guards.ts';
import type { MaterialOptions } from '../materials/index.ts';
import { parseSurfaceName } from '../physics/surfaces.ts';
import type { StaticShadowCaster } from '../render/static-shadows-webgpu.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { loadWeaponGLTF } from '../weapons/asset-loader.ts';
import { tickStreetlightOutage } from './lighting.ts';
import { PALETTE } from './palette.ts';
import { mergeProps } from './prop-merge.ts';
import { WorldQueries } from './queries.ts';

const PROP_ATLAS_URL = 'models/props/world-props.runtime.glb';

type WorldMaterial = ReturnType<EngineSystems['materials']['get']>;

type WorldMesh = THREE.Mesh & {
  userData: THREE.Mesh['userData'] & {
    owLodDist?: number;
  };
};
function isWorldMesh(object: THREE.Object3D): object is WorldMesh {
  return object instanceof THREE.Mesh;
}

/** Runtime world loading uses committed visual/collision GLBs and manifest metadata.
 * Author map content in tools/worldgen; tools/export-world.ts owns export/collision cooking.
 * Public transforms, spawns and ladder/intel queries use the parsed manifest.
 */

export class WorldSystem {
  declare ctx: EngineContext;
  declare rng: Rng;
  declare materials: EngineSystems['materials'];
  declare renderSystem: EngineSystems['render'] | null;
  _mats: Map<keyof typeof PALETTE, WorldMaterial> = new Map();
  meshes: WorldMesh[] | null = [];
  collisionMeshes: WorldMesh[] | null = [];
  lodGroups: WorldMesh[] | null = [];
  _v: THREE.Vector3 = new THREE.Vector3();
  declare root: THREE.Group;
  declare collisionRoot: THREE.Group;
  declare _xform: THREE.Matrix4;
  declare _inv: THREE.Matrix4;
  declare buildings: WorldManifest['buildings'];
  declare spawnPoints: Array<{ position: THREE.Vector3; yaw: number; tag: string }>;
  declare bounds: THREE.Box3;
  declare stats: WorldManifest['stats'];
  declare queries: WorldQueries;
  declare intelMarkers: Array<{ id: string; tag: string; x: number; y: number; z: number }>;
  declare _collisionMaterial: THREE.MeshBasicMaterial;
  declare _outage: { elapsed: number };
  declare _streetlightPower: number;
  declare _offRestart: (() => void) | null;
  readonly practicals: { light: THREE.PointLight; day: number; night: number; street: boolean }[] =
    [];
  declare lampLens: WorldMaterial | null;
  declare _lampMix: number;
  declare _lampPower: number;
  declare _sky: EngineSystems['sky'] | null;

  static readonly id = 'world';
  static readonly deps: SystemId[] = ['materials', 'physics', 'models'];

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.rng = ctx.rng.fork(); // preserve the subsystem RNG fork order
    this.materials = ctx.get('materials');
    this.renderSystem = ctx.peek('render');

    const started = performance.now();
    const [assets, atlas] = await Promise.all([
      ctx.get('models').worldPrefetch,
      loadWeaponGLTF(this.materials.renderer, PROP_ATLAS_URL),
    ]);
    this._addPropAtlas(atlas.scene);
    const { meta, visual, collision } = assets;

    this.root = visual;
    this.root.name = 'world';
    this._xform = new THREE.Matrix4().fromArray(meta.transform);
    this._inv = this._xform.clone().invert();
    this.buildings = meta.buildings;
    this.spawnPoints = meta.spawns.map(
      (spawn): { position: THREE.Vector3; yaw: number; tag: string } => ({
        position: new THREE.Vector3().fromArray(spawn.position),
        yaw: spawn.forward ? Math.atan2(-spawn.forward[0], -spawn.forward[2]) : spawn.yaw,
        tag: spawn.tag,
      })
    );
    this.bounds = new THREE.Box3(
      new THREE.Vector3().fromArray(meta.bounds.min),
      new THREE.Vector3().fromArray(meta.bounds.max)
    );
    this.stats = meta.stats;
    this.queries = new WorldQueries(meta);
    this.intelMarkers = (meta.WORLD?.MARKERS?.INTEL ?? []).map(
      (marker): { id: string; tag: string; x: number; y: number; z: number } => ({
        id: marker.id,
        tag: marker.tag ?? marker.id,
        x: marker.position[0],
        y: marker.position[1],
        z: marker.position[2],
      })
    );

    ctx.scene.add(this.root);
    this.root.updateWorldMatrix(true, true);
    const placeholders = new Set<THREE.Material>();
    const adopt = (mesh: WorldMesh): void => {
      mesh.castShadow = mesh.userData.castShadow !== false;
      mesh.receiveShadow = mesh.userData.receiveShadow !== false;
      mesh.userData.collision = false;
      mesh.matrixAutoUpdate = false; // GLB does not persist the assembler's flag
      mesh.userData.owStatic = true;
      this.meshes!.push(mesh);
    };
    const props: THREE.InstancedMesh[] = [];
    this.root.traverse((object): void => {
      if (!isWorldMesh(object)) return;
      const palette: unknown = object.userData.palette;
      if (typeof palette !== 'string' || !hasOwn(PALETTE, palette))
        throw new Error(`[world] unknown palette on ${object.name}`);
      if (Array.isArray(object.material))
        object.material.forEach((m): Set<THREE.Material> => placeholders.add(m));
      else placeholders.add(object.material);
      object.material = this._material(palette);
      if (isInstancedMesh(object)) props.push(object);
      else adopt(object);
    });
    for (const mesh of mergeProps(props)) {
      adopt(mesh);
      this.root.add(mesh);
      const box = mesh.geometry.boundingBox!; // props are already placed in world space
      mesh.intersectsFrustum = (frustum): boolean => frustum.intersectsBox(box);
      if (mesh.userData.owLodDist) this.lodGroups!.push(mesh);
    }
    for (const mesh of props) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    props.length = 0; // the closures above share this scope and would keep every source prop
    for (const material of placeholders) material.dispose();
    this.root.matrixAutoUpdate = false;
    this.renderSystem?.setStaticShadowCasters(
      this.meshes!.flatMap((mesh): StaticShadowCaster[] => {
        if (!isSingleMaterialMesh(mesh)) return [];
        const cutout = this.materials.shadowCutout(mesh.material);
        return cutout === undefined ? [] : [{ mesh, cutout }];
      })
    );

    this.collisionRoot = collision;
    this.collisionRoot.name = 'world_collision';
    this.collisionRoot.visible = false;
    this.root.add(this.collisionRoot);
    this._collisionMaterial = new THREE.MeshBasicMaterial({ visible: false });
    const collisionPlaceholders = new Set<THREE.Material>();
    const physics = ctx.peek('physics');
    this.collisionRoot.traverse((object): void => {
      if (!isWorldMesh(object)) return;
      const surface = parseSurfaceName(object.userData.surface);
      if (Array.isArray(object.material))
        object.material.forEach((m): Set<THREE.Material> => collisionPlaceholders.add(m));
      else collisionPlaceholders.add(object.material);
      object.material = this._collisionMaterial;
      object.visible = false;
      object.matrixAutoUpdate = false;
      this.collisionMeshes!.push(object);
      physics?.addStatic(object, surface);
    });
    for (const material of collisionPlaceholders) material.dispose();
    physics?.rebuildStatic();
    this.renderSystem?.setSkyTransfer(assets.skyBytes!, this._inv);
    delete assets.skyBytes;

    this._addLights(meta.lights);
    this._outage = { elapsed: -1 };
    this._streetlightPower = 1;
    this._offRestart = ctx.events.on('game:restart', (): void => {
      this._outage.elapsed = -1;
      this.setStreetlightPower(1);
    });
    const ms = performance.now() - started;
    console.info(
      `[world] loaded in ${ms.toFixed(0)}ms — ${(this.stats.staticTris / 1000).toFixed(0)}k static tris, ` +
        `${(this.stats.instTris / 1000).toFixed(0)}k instanced tris in ${this.stats.instances} instances, ` +
        `${this.stats.drawCalls} draw calls, ${(this.stats.collideTris / 1000).toFixed(1)}k collision tris`
    );
  }

  /** The atlas GLB is one carrier triangle; only its material's maps are used. */
  _addPropAtlas(scene: THREE.Group): void {
    scene.traverse((object): void => {
      if (!isSingleMaterialMesh(object)) return;
      const { material } = object;
      if (!(material instanceof THREE.MeshStandardMaterial)) return;
      this.materials.addTextureSet('prop_atlas', {
        albedo: material.map!,
        normal: material.normalMap!,
        orm: material.roughnessMap!,
      });
      material.dispose();
      object.geometry.dispose();
    });
  }

  _material(key: keyof typeof PALETTE): WorldMaterial {
    return this._mats.getOrInsertComputed(key, (name): WorldMaterial => {
      const def = PALETTE[name];
      // Store the sunward face of slabs and walls in the shadow map. With
      // back-face depth, the receiver bias can pull a joist or trim on the
      // shaded side in front of its blocker. Leave sheet/cutout rules alone.
      const opts: MaterialOptions = def.opts;
      const masonry =
        def.surface === 'concrete' || def.surface === 'plaster' || def.surface === 'asphalt';
      return this.materials.get(
        def.name,
        masonry ? { ...opts, three: { shadowSide: THREE.FrontSide, ...opts.three } } : opts
      );
    });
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
      const light = new THREE.PointLight(color, day, entry.range, 2);
      light.position.fromArray(entry.position);
      light.castShadow = false;
      this.root.add(light);
      this.practicals.push({ light, day, night, street });
    }
    this.lampLens = this._material('lamp_lens');
    this._lampMix = -1;
    this._lampPower = -1;
    // Keep these same PointLight instances visible on WebGPU. TSL hashes light
    // IDs (not just the count): toggling the old black ballast or distance
    // culling practicals rebuilt every lit material during moving combat.
  }

  // ---------------------------------------------------------------- runtime --
  update(dt: number, ctx: EngineContext): void {
    // Distance LOD for the scatter clouds: one bounding-sphere test per batch.
    for (const mesh of this.lodGroups!) {
      const { center, radius } = mesh.geometry.boundingSphere!;
      const distance = center.distanceTo(ctx.camera.position) - radius;
      mesh.visible = distance < (mesh.userData.owLodDist ?? 0);
    }

    const sky = this._sky ?? (this._sky = ctx.peek('sky'));
    if (!ctx.config.deterministic && dt > 0 && !ctx.peek('player')?.dead) {
      this._streetlightPower = tickStreetlightOutage(this._outage, dt, sky?.timeOfDay ?? 0);
    }
    this.updatePracticalLights(sky?.sunAltitude ?? 0.6);
  }

  /** Capture/debug control; automatic outages are disabled in captures. */
  setStreetlightPower(power: number): void {
    this._streetlightPower = Math.max(0, Math.min(1, power));
    this.updatePracticalLights(this.ctx.peek('sky')?.sunAltitude ?? 0.6);
  }

  updatePracticalLights(alt: number): void {
    // Solar altitude turns lamps on at dusk; power only affects streetlights.
    const mix = 1 - Math.min(1, Math.max(0, (alt + 0.05) / 0.16));
    if (Math.abs(mix - this._lampMix) <= 0.01 && this._lampPower === this._streetlightPower) return;
    for (const { light, day, night, street } of this.practicals) {
      light.intensity = (day + (night - day) * mix) * (street ? this._streetlightPower : 1);
    }
    if (this.lampLens)
      this.lampLens.emissiveIntensity = (900 / SCENE_LUX) * mix * this._streetlightPower;
    this._lampMix = mix;
    this._lampPower = this._streetlightPower;
  }

  // ---------------------------------------------------------------- queries --
  /** Wraps `i` over the authored spawns; undefined when the manifest has none. */
  spawn(i = 0): WorldSystem['spawnPoints'][number] | undefined {
    const n = this.spawnPoints.length;
    return n ? this.spawnPoints[((i % n) + n) % n] : undefined;
  }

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

  /** True where a character can stand outdoors (street, pavement, alley). */
  isOpen(x: number, z: number, margin = 0.4): boolean {
    const p = this.worldToLevel(x, 0, z, this._v);
    return this.queries.isOpen(p.x, p.z, margin);
  }

  /** World-space ladder catch containing this point, or null. */
  ladderAt(x: number, y: number, z: number): ReturnType<WorldQueries['ladderAt']> {
    return this.queries.ladderAt(x, y, z);
  }

  // Engine teardown disposes every system, even one whose init never ran or failed.
  /* oxlint-disable typescript/no-unnecessary-condition */
  dispose(): void {
    this._offRestart?.();
    this.renderSystem?.setStaticShadowCasters([]);
    const geometries = new Set<THREE.BufferGeometry>();
    for (const mesh of this.meshes ?? []) geometries.add(mesh.geometry);
    for (const mesh of this.collisionMeshes ?? []) geometries.add(mesh.geometry);
    for (const geometry of geometries) geometry?.dispose();
    this.root?.parent?.remove(this.root);
    this._collisionMaterial?.dispose();
    this.practicals.length = 0;
    this.meshes = null;
    this.collisionMeshes = null;
    this.lodGroups = null;
  }
  /* oxlint-enable typescript/no-unnecessary-condition */
}
