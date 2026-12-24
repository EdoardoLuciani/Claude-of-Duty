import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import * as THREE from 'three';
import { type GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AttributeNode, MeshStandardNodeMaterial, type Node, TextureNode } from 'three/webgpu';
import type { NodeBuilder } from 'three/webgpu';

import { EventBus } from '../../src/core/registry.ts';
import { Health } from '../../src/player/health.ts';
import { loadArmAsset } from '../../src/weapons/arm-asset.ts';
import { addArmBloodCoordinates, createArmBlood } from '../../src/weapons/arm-blood.ts';
import { disposeWeaponLoader } from '../../src/weapons/asset-loader.ts';
import { fixture } from '../lib/fixture.ts';
import { captureMethod } from '../lib/render-fixture.ts';

const blood = createArmBlood();
// Invalid exported group references must fail at the asset boundary, not on .visible.
const invalid = new THREE.SkinnedMesh(new THREE.BufferGeometry(), []);
invalid.geometry.setIndex([0, 0, 0]);
invalid.geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0], 4));
invalid.geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0], 4));
invalid.geometry.setAttribute('tangent', new THREE.Float32BufferAttribute([1, 0, 0, 1], 4));
invalid.geometry.addGroup(0, 3, 1);
invalid.skeleton = new THREE.Skeleton([]);
const scene = new THREE.Group();
scene.add(invalid);
const parseAsync = captureMethod(GLTFLoader.prototype, 'parseAsync');
const fetchArms = globalThis.fetch;
const renderer = { hasFeature: (): boolean => true };
globalThis.fetch = Object.assign(
  (): Promise<Response> => Promise.resolve(new Response(new Uint8Array(1))),
  { preconnect: fetchArms.preconnect }
);
GLTFLoader.prototype.parseAsync = async (): Promise<GLTF> =>
  fixture<GLTF & { then?: undefined }>({ scene }, ['then']);
try {
  await assert.rejects(loadArmAsset(renderer), /Player arms: missing group material/);
} finally {
  await disposeWeaponLoader(renderer);
  globalThis.fetch = fetchArms;
  GLTFLoader.prototype.parseAsync = parseAsync;
  invalid.geometry.dispose();
  invalid.skeleton.dispose();
}
const again = createArmBlood();
assert.equal(blood.amount.value, 0, 'full-health arms start clean');
assert.deepEqual(blood.texture.image.data, again.texture.image.data, 'mask is deterministic');
const { data, width, height } = blood.texture.image;
assert(data);
assert.equal(
  createHash('sha256').update(data).digest('hex'),
  '85aa5bbbe08695b80be5223fb50a87a78d997ced48a230b68cabbcfaf7521ed6',
  'support rejection preserves every mask texel'
);
let stained = 0,
  clean = 0,
  wet = 0,
  mottled = 0;
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const alpha: number = data[(y * width + x) * 4];
    if (alpha > 32) stained++;
    if (alpha === 0) clean++;
    const i = (y * width + x) * 4;
    if (data[i + 2] > 32) {
      wet++;
      assert(alpha > 180, 'wet deposits only occur in dense blood');
    }
    if (alpha > 200 && data[i + 1] > 32 && data[i + 1] < 220) mottled++;
    if (((y + 0.5) / height) * 0.64 < 0.025)
      assert.equal(alpha, 0, 'glove/cuff stitching stays clean');
  }
}
assert(
  stained > width * height * 0.15 && stained < width * height * 0.6,
  'stains are localized, not a flat tint'
);
assert(clean > width * height * 0.35, 'substantial clean cloth remains');
assert(wet > 0 && wet < stained * 0.75, 'wet highlights are sparse, not a glossy sleeve coating');
assert(mottled > stained * 0.2, 'dense stains retain varied clot/soak colour');
assert.equal(width, 256, 'satellite droplets have enough texel resolution');
let snapshots = 0;
const events = new EventBus();
events.on('player:health', (payload): void => {
  snapshots++;
  blood.setHealthFraction(payload.fraction);
});
const hp = new Health(
  {
    camera: new THREE.PerspectiveCamera(),
    time: { elapsed: 0 },
    events,
  },
  null
);
hp.armour = 50;
hp.damage(20, null);
assert.equal(blood.amount.value, 0, 'armour-only hits leave the arms clean');
hp.armour = 0;
hp.damage(70, null);
assert.equal(blood.amount.value, 0.7, 'health events drive the mask');
assert.equal(hp.heal(50), 50);
assert(Math.abs(blood.amount.value - 0.2) < 1e-8);
const beforeReset = snapshots;
hp.reset(true);
assert.equal(
  snapshots,
  beforeReset + 1,
  'reset publishes restored health even without a death-camera event'
);
assert.equal(blood.amount.value, 0, 'full reset cleans immediately');
const version = blood.texture.version;
blood.setHealthFraction(0.3);
assert.equal(blood.amount.value, 0.7);
blood.setHealthFraction(0.8);
assert(
  Math.abs(blood.amount.value - 0.2) < 1e-8,
  '50 restored HP removes 50% of the full-scale stain'
);
assert.equal(blood.texture.version, version, 'changing health never reuploads the mask');
blood.setHealthFraction(1);
assert.equal(blood.amount.value, 0);
blood.setHealthFraction(NaN);
assert.equal(blood.amount.value, 0, 'invalid snapshots do not poison the uniform');

const material = new MeshStandardNodeMaterial();
blood.decorate(material);
assert(material.colorNode?.isNode, 'native graph modifies authored albedo');
assert(material.roughnessNode?.isNode, 'native graph modifies authored roughness');
const nodes = new Set<Node>();
material.colorNode.traverse((node): void => {
  nodes.add(node);
});
material.roughnessNode.traverse((node): void => {
  nodes.add(node);
});
assert(nodes.has(blood.amount), 'both native graphs share the live health uniform');
assert(
  [...nodes].some((node): boolean => node instanceof TextureNode && node.value === blood.texture),
  'graph samples the owned mask'
);
assert(
  [...nodes].some(
    (node): boolean =>
      node instanceof AttributeNode &&
      node.getAttributeName(fixture<NodeBuilder>({})) === 'armBloodPosition'
  ),
  'graph uses independent bind coordinates'
);
for (const [injury, limit] of [
  [0, 0],
  [0.0001, 0.000001],
  [0.01, 0.005],
  [0.7, 0.65],
  [1, 0.65],
]) {
  let peak = 0;
  for (let i = 0; i < data.length; i += 4) {
    const halo =
      THREE.MathUtils.smoothstep(
        data[i] / 255,
        Math.max(0.02, 0.82 - injury),
        Math.max(0.08, 1.08 - injury)
      ) *
      THREE.MathUtils.smoothstep(injury, 0, 0.2) *
      0.65;
    peak = Math.max(peak, halo);
  }
  assert(peak <= limit, `injury ${injury}: halo cannot jump on at nearly full health`);
  if (injury >= 0.7)
    assert(peak >= 0.64, 'meaningful injuries retain the existing absorbed-blood opacity');
}
const key = material.customProgramCacheKey();
blood.setHealthFraction(0.1);
assert.equal(material.customProgramCacheKey(), key, 'no shader permutations on damage/healing');

const source = new THREE.SkinnedMesh(new THREE.BufferGeometry());
source.geometry.setAttribute(
  'position',
  new THREE.Float32BufferAttribute([0.03, 0.01, 0.1, -0.03, 0.02, 0.4], 3)
);
source.updateMatrixWorld(true);
const left = source.geometry.clone(),
  right = source.geometry.clone();
addArmBloodCoordinates(left, source, -1);
addArmBloodCoordinates(right, source, 1);
const coords = left.getAttribute('armBloodPosition');
assert.notEqual(
  coords,
  source.geometry.getAttribute('position'),
  'mask coordinates are independently owned'
);
assert.deepEqual([...coords.array], [...source.geometry.getAttribute('position').array]);
assert.notDeepEqual(
  [...coords.array],
  [...right.getAttribute('armBloodPosition').array],
  'arms get distinct stains'
);
left.applyMatrix4(new THREE.Matrix4().makeScale(0.97, 0.97, 0.97));
assert.deepEqual(
  [...coords.array],
  [...source.geometry.getAttribute('position').array],
  'bind coordinates are unaffected by arm scale'
);
let disposed = 0;
blood.texture.addEventListener('dispose', (): void => {
  disposed++;
});
blood.texture.dispose();
assert.equal(disposed, 1, 'mask GPU resource is disposed');
again.texture.dispose();
material.dispose();
source.geometry.dispose();
left.dispose();
right.dispose();
console.log(
  'Arm blood: localized deterministic mask, proportional health, stable shader/upload, bind coordinates and disposal passed'
);
