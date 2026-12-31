/** World randomness is keyed per element: editing one building never re-rolls another. */
import { setDefaultTimeout, test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';
import { OBB } from 'three/addons/math/OBB.js';

import { buildWorld } from '#worldgen/build';
import { Assembler } from '#worldgen/builder';
import type { BuildingInfo } from '#worldgen/buildings';
import { facadeWall } from '#worldgen/kit';
import { BUILDINGS } from '#worldgen/level/layout';
import { keyedRng, paintMasks } from '#worldgen/util';

import { makeHitRecord } from '../../src/physics/math.ts';
import { StaticWorld } from '../../src/physics/static-world.ts';
import { LAYER } from '../../src/physics/surfaces.ts';
import { mergeProps } from '../../src/world/prop-merge.ts';

// With an empty .cache/blender, the first test to need a mesh bakes it in Blender.
setDefaultTimeout(30_000);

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
function emitted(): {
  pieces: Map<string, Piece>;
  w2Openings: BuildingInfo['facadeOpenings'];
  protos: Assembler['_protos'];
} {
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
  const A = new Assembler();
  // Record merged pieces without merging them: nothing reads the batches here.
  const unsupported = new Set(
    seatProbes.map((origin): THREE.Raycaster => new THREE.Raycaster(origin, down, 0, 0.06))
  );
  const seat = new THREE.Mesh(undefined, new THREE.MeshBasicMaterial());
  A.add = (key, geo, matrix): void => {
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
    for (const m of proto.matrices) record(id, proto.geo, m);
  }
  return {
    pieces: out,
    protos: A._protos,
    w2Openings: w2.facadeOpenings.filter((opening): boolean => opening.f < 2),
  };
}

test('editing one building never re-rolls another', (): void => {
  // W2 has facades, an interior stair, furnished rooms, a ladder and roof dressing.
  const spec = BUILDINGS.find((building): boolean => building.id === 'W2');
  assert(spec);
  const { pieces: before, w2Openings: beforeOpenings } = emitted();
  const { secondarySide = 0 } = spec;
  spec.secondarySide = 2; // changes the finish and the draw count of W2's side facades
  const { pieces: after, w2Openings: afterOpenings } = emitted();
  spec.secondarySide = secondarySide;
  assert.deepEqual(afterOpenings, beforeOpenings, 'a finish cannot change playable bays');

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
      add(_key, geo): void {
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
      rng: keyedRng('facade'),
      warp: 0.02,
    }
  );

  // Runtime merging draws every kind of prop in a map cell once, transformed as it was placed.
  const material = new THREE.MeshStandardMaterial();
  const geometry = paintMasks(new THREE.BoxGeometry(2, 2, 2), ({ out }): void => {
    out[0] = 0.25;
    out[1] = 0.5;
    out[2] = 0.75;
  });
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
});

test('hard props never pass through each other', (): void => {
  const { protos } = emitted();
  const DEPTH = 0.02;
  // Bags, debris and leaves lie in heaps; aerials, wheels and covers are set into their mounts.
  const interlocking =
    /sandbag|shard|rebar|plank|brick|rubble|weeds|shrub|frond|aerial|wheel|blanket|cover|grate/;
  const world = new StaticWorld();
  const mesh = new THREE.Mesh();
  mesh.matrixWorldAutoUpdate = false;
  const props: {
    id: string;
    object: number;
    matrix: THREE.Matrix4;
    box: OBB;
    edges: Float32Array;
  }[] = [];
  for (const [id, { geo, visualOnly, matrices }] of protos) {
    if (visualOnly || interlocking.test(id)) continue;
    geo.computeBoundingBox();
    mesh.geometry = geo;
    const edges = new Float32Array(new THREE.EdgesGeometry(geo, 1).getAttribute('position').array);
    for (const matrix of matrices) {
      mesh.matrixWorld.copy(matrix);
      const obb = new OBB().fromBox3(geo.boundingBox!).applyMatrix4(matrix);
      obb.halfSize.subScalar(DEPTH / 2);
      props.push({ id, object: world.addMesh(mesh, 'concrete'), matrix, box: obb, edges });
    }
  }
  world.build();

  const hit = makeHitRecord();
  const from = new THREE.Vector3();
  const along = new THREE.Vector3();
  const crossing = new THREE.Box3();
  const size = new THREE.Vector3();
  /** Grow `crossing` by the points where the edges of `a` pass through `b`. */
  const cross = (a: (typeof props)[number], b: (typeof props)[number]): void => {
    for (let i = 0; i < a.edges.length; i += 6) {
      from.fromArray(a.edges, i).applyMatrix4(a.matrix);
      along
        .fromArray(a.edges, i + 3)
        .applyMatrix4(a.matrix)
        .sub(from);
      const length = along.length();
      along.divideScalar(length);
      if (
        world.raycast(
          ...from.toArray(),
          ...along.toArray(),
          length,
          LAYER.STATIC,
          hit,
          -1,
          b.object
        )
      )
        crossing.expandByPoint(from.addScaledVector(along, hit.t));
    }
  };
  const overlaps: string[] = [];
  for (const [i, a] of props.entries())
    for (const b of props.slice(i + 1)) {
      if (!a.box.intersectsOBB(b.box)) continue;
      crossing.makeEmpty();
      cross(a, b);
      cross(b, a);
      crossing.getSize(size);
      if (Math.min(size.y, Math.max(size.x, size.z)) <= DEPTH) continue;
      const at = crossing
        .getCenter(from)
        .toArray()
        .map((v): string => v.toFixed(2));
      overlaps.push(`${a.id} through ${b.id} at ${at.join(', ')}`);
    }
  assert.deepEqual(overlaps, [], 'props pass through each other');
});

// Decorative pieces and prototypes with visualOnly stay out of the collision bake.
test('visual-only pieces stay out of the collision bake', (): void => {
  const assembler = new Assembler();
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
});
