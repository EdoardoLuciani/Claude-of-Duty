/** World randomness is keyed per element: editing one building never re-rolls another. */
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { buildWorld } from '#worldgen/build';
import { Assembler } from '#worldgen/builder';
import type { BuildingInfo } from '#worldgen/buildings';
import { facadeWall } from '#worldgen/kit';
import { BUILDINGS } from '#worldgen/level/layout';

import { mergeProps } from '../../src/world/prop-merge.ts';

const box = new THREE.Box3();
const identity = new THREE.Matrix4();
const down = new THREE.Vector3(0, -1, 0);
const seatProbes = [
  new THREE.Vector3(-10.02, 3.505, -8.809), // W2 bucket
  new THREE.Vector3(5.611, 3.53, 16.262), // E1 bucket
  new THREE.Vector3(-4.041, 9.605, -48.289), // BS3 carton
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
    const visual = A._protos.get(id)?.geo;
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

// Runtime merging draws every kind of prop in a map cell once, transformed as it was placed.
const material = new THREE.MeshStandardMaterial();
const geometry = new THREE.BoxGeometry(2, 2, 2);
const color = new THREE.BufferAttribute(
  new Float32Array(geometry.getAttribute('position').count * 3),
  3
);
for (let i = 0; i < color.count; i++) color.setXYZ(i, 0.25, 0.5, 0.75);
geometry.setAttribute('color', color);
const placed = (
  castShadow: boolean,
  ...matrices: THREE.Matrix4[]
): THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> => {
  const prop = new THREE.InstancedMesh(geometry, material, matrices.length);
  for (const [i, matrix] of matrices.entries()) prop.setMatrixAt(i, matrix);
  Object.assign(prop.userData, { palette: 'prop', castShadow });
  return prop;
};
const turned = new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(5, 1, 5);
const merged = mergeProps([
  placed(true, turned, new THREE.Matrix4().makeTranslation(500, 1, 5)),
  placed(true, new THREE.Matrix4().makeScale(1, 1, 3).setPosition(9, 1, 9)),
  placed(false, turned),
]);
assert.equal(merged.length, 3, 'a draw per map cell, with shadowless clutter apart');
const [cell, far] = merged;
assert.deepEqual(cell.geometry.boundingBox!.min.toArray(), [4, 0, 4]);
assert.deepEqual(cell.geometry.boundingBox!.max.toArray(), [10, 2, 12]);
assert.equal(far.geometry.getIndex()!.count, geometry.getIndex()!.count);
const masks = geometry.getAttribute('color').array;
assert.deepEqual(cell.geometry.getAttribute('color').array.slice(masks.length), masks);
const facing = new THREE.Vector3().fromBufferAttribute(cell.geometry.getAttribute('normal'), 0);
assert(facing.distanceTo(new THREE.Vector3(0, 0, -1)) < 1e-3, 'normals turn with the prop');
material.dispose();

// Decorative pieces and prototypes with visualOnly stay out of the collision bake.
{
  const materials = {
    get: (name: string): THREE.Material => new THREE.MeshBasicMaterial({ name }),
  };
  const assembler = new Assembler({ materials });
  const unit = new THREE.BoxGeometry();
  const offset = new THREE.Matrix4().makeTranslation(3, 0, 0);
  assembler.add('plaster_sand', unit);
  assembler.add('plaster_sand', unit, offset, { visualOnly: true });
  assembler.proto('detail', { key: 'plaster_sand', geo: unit.clone(), visualOnly: true });
  assembler.place('detail', new THREE.Matrix4().makeTranslation(6, 0, 0));
  const visible = new THREE.Group();
  const physical = new THREE.Group();
  assembler.finalize(visible, physical);
  visible.updateMatrixWorld(true);
  physical.updateMatrixWorld(true);
  for (const x of [0, 3, 6]) {
    const ray = new THREE.Raycaster(new THREE.Vector3(x, 2, 0), new THREE.Vector3(0, -1, 0));
    assert(ray.intersectObject(visible).length, 'every piece renders');
    assert.equal(ray.intersectObject(physical).length > 0, x === 0, 'only the wall collides');
  }
  unit.dispose();
  assembler.dispose();
}
