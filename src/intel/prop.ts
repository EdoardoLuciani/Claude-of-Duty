import {
  type BufferGeometry,
  Color,
  type Group,
  type Material,
  type Mesh,
  MeshStandardMaterial,
  type Object3D,
  type Texture,
} from 'three';
import { materialColor } from 'three/tsl';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';

import type { EngineContext, SystemId } from '../core/context.ts';
import { disposeMaterials } from '../core/dispose-materials.ts';
import { loadGLTF } from '../core/gltf-loader.ts';
import { samplePackedSurface } from '../core/packed-surface.ts';
import { isSingleMaterialMesh, isTexture } from '../core/three-guards.ts';
import { autoDimmer } from '../render/pre-gain.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { INTEL } from './tuning.ts';

const INTEL_CASE_URL = 'models/props/intel-case.runtime.glb';

/** Queues the case ahead of the weapons, which close the shared loader. The intel system
 * takes over what it loads. */
export class IntelModel {
  scene!: Promise<Group>;

  static readonly id = 'intelModel';
  static readonly deps: SystemId[] = ['render', 'world'];

  init(ctx: EngineContext): void {
    this.scene = loadGLTF(ctx.get('render').renderer, INTEL_CASE_URL).then(
      ({ scene }): Group => scene
    );
    this.scene.catch((): void => {}); // The intel system awaits it later and reports the failure.
  }
}

function node(parent: Object3D, name: string): Object3D {
  const found = parent.children.find((child): boolean => child.name === name);
  if (!found) throw new Error(`[intel] missing ${name} under ${parent.name}`);
  return found;
}

function mesh(parent: Object3D, name: string): Mesh<BufferGeometry, Material> {
  const object = node(parent, name);
  if (!isSingleMaterialMesh(object)) throw new Error(`[intel] expected mesh ${object.name}`);
  return object;
}

interface IntelKit {
  root: Object3D;
  beacon: MeshBasicNodeMaterial;
  dispose(): void;
}

/** Own one GLB's resources; pooled clones share all geometry and finishes. */
export function makeKit(scene: Group): IntelKit {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  scene.traverse((object): void => {
    if (!isSingleMaterialMesh(object)) return;
    geometries.add(object.geometry);
    materials.add(object.material);
    for (const value of Object.values(object.material)) if (isTexture(value)) textures.add(value);
  });
  const dispose = (): void => {
    for (const geometry of geometries) geometry.dispose();
    geometries.clear();
    disposeMaterials({ materials, textures });
  };
  try {
    const root = node(scene, 'INTEL_CASE');
    const lid = node(root, 'INTEL_HINGE');
    node(root, 'INTEL_SPARK');
    const body = mesh(root, 'INTEL_BODY');
    const lidMesh = mesh(lid, 'INTEL_LID');
    const finish = body.material;
    if (
      !(finish instanceof MeshStandardMaterial) ||
      lidMesh.material !== finish ||
      !finish.map ||
      !finish.roughnessMap ||
      finish.roughnessMap !== finish.metalnessMap
    ) {
      throw new Error('[intel] expected a shared PBR finish with color and packed surface maps');
    }
    // The world renderer patches node materials with local indirect lighting.
    const material = new MeshStandardNodeMaterial().copy(finish);
    samplePackedSurface(material);
    body.material = lidMesh.material = material;
    materials.add(material);
    for (const solid of [body, lidMesh]) solid.castShadow = solid.receiveShadow = true;
    const lens = mesh(lid, 'INTEL_BEACON');
    const leds = mesh(root, 'INTEL_LEDS');
    const beacon = new MeshBasicNodeMaterial({
      color: new Color(0xff0802).multiplyScalar(INTEL.beaconDim),
    });
    beacon.colorNode = materialColor.mul(autoDimmer(INTEL.beaconBright));
    const statusPeak = 2_000 / SCENE_LUX;
    const status = new MeshBasicNodeMaterial({
      color: new Color(0x53ffb1).multiplyScalar(statusPeak),
    });
    status.colorNode = materialColor.mul(autoDimmer(statusPeak));
    beacon.name = 'Intel beacon pulse';
    status.name = 'Intel status LEDs';
    materials.add(beacon).add(status);
    lens.material = beacon;
    leds.material = status;
    return { root, beacon, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function makeCrate(kit: IntelKit): Object3D & { lid: Object3D; spark: Object3D } {
  const root = kit.root.clone(true);
  const lid = node(root, 'INTEL_HINGE');
  const spark = node(root, 'INTEL_SPARK');
  root.visible = false;
  root.name = 'intel-cache';
  return Object.assign(root, { lid, spark });
}
