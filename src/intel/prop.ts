import {
  type BufferGeometry,
  Color,
  type Group,
  type Material,
  type Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
} from 'three';

import type { EngineContext } from '../core/context.ts';
import { loadGLTF, prefetchAssets } from '../core/gltf-loader.ts';
import { isSingleMaterialMesh } from '../core/three-guards.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { INTEL } from './tuning.ts';

const INTEL_CASE_URL = 'models/props/intel-case.runtime.glb';

/** Boot-only: start the download the intel system claims in init. */
export function prefetchIntelCase(): void {
  prefetchAssets([INTEL_CASE_URL]);
}

export async function loadIntelScene(ctx: EngineContext): Promise<Group> {
  return (await loadGLTF(ctx.get('render').renderer, INTEL_CASE_URL)).scene;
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
  beacon: MeshBasicMaterial;
}

/** Pooled clones share the GLB's geometry and finishes. */
export function makeKit(scene: Group): IntelKit {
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
  body.castShadow = lidMesh.castShadow = true;
  const lens = mesh(lid, 'INTEL_BEACON');
  const leds = mesh(root, 'INTEL_LEDS');
  const beacon = new MeshBasicMaterial({
    color: new Color(0xff0802).multiplyScalar(INTEL.beaconDim),
  });
  const status = new MeshBasicMaterial({
    color: new Color(0x53ffb1).multiplyScalar(2_000 / SCENE_LUX),
  });
  beacon.name = 'Intel beacon pulse';
  status.name = 'Intel status LEDs';
  lens.material = beacon;
  leds.material = status;
  return { root, beacon };
}

export function makeCrate(kit: IntelKit): Object3D & { lid: Object3D; spark: Object3D } {
  const root = kit.root.clone(true);
  const lid = node(root, 'INTEL_HINGE');
  const spark = node(root, 'INTEL_SPARK');
  root.visible = false;
  root.name = 'intel-cache';
  return Object.assign(root, { lid, spark });
}
