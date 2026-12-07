/** World randomness is keyed per element: editing one building never re-rolls another. */
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { buildWorld } from '#worldgen/build';
import { Assembler } from '#worldgen/builder';
import type { BuildingInfo } from '#worldgen/buildings';
import { facadeWall } from '#worldgen/kit';
import { BUILDINGS } from '#worldgen/level/layout';
import { fillMasks } from '#worldgen/util';

import { isInstancedMesh, isMesh } from '../../src/core/three-guards.ts';
import { installPropCulling } from '../../src/world/prop-culling.ts';

const box = new THREE.Box3();
const identity = new THREE.Matrix4();
const down = new THREE.Vector3(0, -1, 0);
const seatProbes = [
  new THREE.Vector3(-9.984, 3.62, -8.674), // W2 bucket
  new THREE.Vector3(5.611, 3.62, 16.262), // E1 bucket
  new THREE.Vector3(-4.041, 9.72, -48.289), // BS3 carton
];

/** Every merged piece and surviving instance as `key min max` -> { n, x, z }. */
type Piece = { n: number; x: number; z: number };
function emitted(): { pieces: Map<string, Piece>; w2Openings: BuildingInfo['facadeOpenings'] } {
  const out = new Map<string, Piece>();
  const record = (key: string, geo: THREE.BufferGeometry, matrix?: THREE.Matrix4 | null): void => {
    if (!geo.boundingBox) geo.computeBoundingBox();
    assert(geo.boundingBox);
    box.copy(geo.boundingBox);
    if (matrix) box.applyMatrix4(matrix);
    const k = `${key} ${box.min
      .toArray()
      .map((v): string => v.toFixed(4))
      .join(',')} ${box.max
      .toArray()
      .map((v): string => v.toFixed(4))
      .join(',')}`;
    const piece = out.getOrInsertComputed(k, (): Piece => ({ n: 0, x: box.min.x, z: box.min.z }));
    piece.n++;
  };
  const A = new Assembler({
    materials: { get: (name): THREE.Material => Object.assign(new THREE.Material(), { name }) },
  });
  // Record merged pieces without merging them: nothing reads the batches here.
  const unsupported = new Set(
    seatProbes.map((origin): THREE.Raycaster => new THREE.Raycaster(origin, down, 0, 0.06))
  );
  const seat = new THREE.Mesh(undefined, new THREE.MeshBasicMaterial());
  A.add = (key, geo, matrix): Assembler => {
    record(key, geo, matrix);
    seat.geometry = geo;
    seat.matrixWorld.copy(matrix ?? identity);
    for (const probe of unsupported) {
      if (
        box.max.y >= probe.ray.origin.y - probe.far &&
        probe.ray.intersectsBox(box) &&
        probe.intersectObject(seat, false).length
      )
        unsupported.delete(probe);
    }
    return A;
  };
  const w2 = buildWorld(A).find((info): boolean => info.spec.id === 'W2');
  assert(w2);
  assert.equal(unsupported.size, 0, 'baked balcony props keep a physical seat');
  for (const id of ['tyre', 'tyre_small']) {
    const visual = A._protos.get(id)?.visualGeo;
    assert(visual);
    visual.computeBoundingBox();
    assert(visual.boundingBox);
    const { min, max } = visual.boundingBox;
    seat.geometry = visual;
    seat.matrixWorld.identity();
    const ray = new THREE.Raycaster(new THREE.Vector3(max.x * 0.74, max.y + 1, 0), down);
    const hit = ray.intersectObject(seat, false)[0];
    assert(hit && hit.point.y > (min.y + max.y) / 2, `${id}: top sidewall faces outward`);
  }
  seat.material.dispose();
  // Instances after clutter clearance, so culling differences count too.
  for (const [id, proto] of A._protos) {
    assert(proto.geo, 'unfinalized prototypes retain their geometry');
    for (const m of proto.matrices) record(id, proto.geo, m);
  }
  return { pieces: out, w2Openings: w2.facadeOpenings.filter((opening): boolean => opening.f < 2) };
}

// W2 has facades, an interior stair, furnished rooms, a ladder and roof dressing.
const spec = BUILDINGS.find((building): boolean => building.id === 'W2');
assert(spec);
const { pieces: before, w2Openings: beforeOpenings } = emitted();
const damage = spec.damage;
spec.damage = (damage ?? 0.2) + 0.25; // changes the draw count of every W2 facade
const { pieces: after, w2Openings: afterOpenings } = emitted();
spec.damage = damage;
assert.deepEqual(afterOpenings, beforeOpenings, 'weathering cannot change playable bays');

const near = ({ x, z }: Piece): boolean =>
  Math.abs(x - spec.x) < spec.w / 2 + 3 && Math.abs(z - spec.z) < spec.d / 2 + 3;
let local = 0;
const leaked: string[] = [];
for (const k of new Set([...before.keys(), ...after.keys()])) {
  const a = before.get(k);
  const b = after.get(k);
  if (a?.n === b?.n) continue;
  const piece = a ?? b;
  assert(piece);
  if (near(piece)) local++;
  else leaked.push(k);
}
assert.ok(local > 0, 'the edit changes W2 itself');
assert.deepEqual(leaked.slice(0, 5), [], `${leaked.length} pieces changed outside W2`);

// Aligned window bottoms can produce collinear hole bridges in the cap. Check
// the deformed geometry: every cap, bevel and reveal edge must have a mate.
facadeWall(
  {
    cache(): never {
      throw Error('the facade must own its geometry');
    },
    add(): void {},
    addOnce(_key, geo): void {
      const pos = geo.getAttribute('position');
      const edgeUse = new Map<string, number>();
      const vertex = (i: number): string => `${pos.getX(i)},${pos.getY(i)},${pos.getZ(i)}`;
      for (let i = 0; i < pos.count; i += 3) {
        for (let k = 0; k < 3; k++) {
          const a = vertex(i + k),
            b = vertex(i + ((k + 1) % 3));
          const edge = a < b ? `${a}:${b}` : `${b}:${a}`;
          edgeUse.set(edge, (edgeUse.get(edge) ?? 0) + 1);
        }
      }
      assert(
        [...edgeUse.values()].every((n): boolean => n === 2),
        'warped facade has a crack'
      );
      geo.dispose();
    },
  },
  identity,
  {
    w: 14,
    h: 3.45,
    t: 0.34,
    key: 'plaster_cream',
    openings: [
      { x: -5.6, y: 1.86, w: 1.074, h: 1.62 },
      { x: 2.8, y: 1.86, w: 1.169, h: 1.62 },
    ],
  }
);

// Folded and instanced props keep the same geometry masks, with no diffuse tint.
const material = new THREE.MeshStandardMaterial();
const assembler = new Assembler({ materials: { get: (): THREE.Material => material } });
const geometry = fillMasks(new THREE.BoxGeometry(), 0.25, 0.5, 0.75);
assembler.addOnce('metal_blue', fillMasks(new THREE.BoxGeometry(), 0, 0, 0));
assembler.proto('folded', { key: 'metal_blue', geo: geometry.clone(), batchVisual: true });
assembler.proto('instanced', { key: 'metal_blue', geo: geometry });
assembler.put('folded', 2, 0, 0);
assembler.put('instanced', 4, 0, 0);
const visual = new THREE.Group();
const canonical = new THREE.Group();
assembler.finalize(visual, canonical);
const batch = visual.getObjectByName('world_metal_blue');
const instance = visual.getObjectByName('prop_instanced');
assert(visual.children.length === 2 && isMesh(batch));
assert(isInstancedMesh(instance) && instance.instanceColor === null);
assert(!batch.geometry.hasAttribute('_batchtint'));
const foldedMasks = batch.geometry.getAttribute('color');
const instanceMasks = instance.geometry.getAttribute('color');
assert.deepEqual(foldedMasks.array.slice(-instanceMasks.array.length), instanceMasks.array);
const collider = canonical.getObjectByName('prop_folded');
assert(isInstancedMesh(collider) && collider.count === 1);
const transform = new THREE.Matrix4();
collider.getMatrixAt(0, transform);
assert.deepEqual(new THREE.Vector3().setFromMatrixPosition(transform).toArray(), [2, 0, 0]);
assembler.dispose();

// The street between props is empty; the scaled prop overhanging its cell isn't.
const parent = new THREE.Group();
parent.position.set(40, 0, -20);
parent.rotation.y = Math.PI / 2;
const props = new THREE.InstancedMesh(new THREE.BoxGeometry(2, 2, 2), material, 2);
props.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, -15));
props.setMatrixAt(1, new THREE.Matrix4().makeScale(1, 1, 3).setPosition(0, 0, 15));
parent.add(props);
parent.updateMatrixWorld();
const streetSlice = (x: number): THREE.Frustum =>
  new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().makeOrthographic(x - 0.1, x + 0.1, 2, -2, 1, 30)
  );
assert(props.intersectsFrustum(streetSlice(40)), 'batch sphere spans the street');
installPropCulling(props);
assert(!props.intersectsFrustum(streetSlice(40)), 'empty street does not submit a draw');
assert(props.intersectsFrustum(streetSlice(25)), 'first prop remains visible');
assert(props.intersectsFrustum(streetSlice(57.5)), 'rotated, scaled overhang remains visible');
props.geometry.dispose();
props.dispose();
material.dispose();
