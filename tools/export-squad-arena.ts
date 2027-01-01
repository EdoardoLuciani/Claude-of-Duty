/**
 * Export the shipped map for training soldiers (tools/squad-lab) and for the game.
 *
 *   bun tools/export-squad-arena.ts [out-dir]       for training
 *   bun tools/export-squad-arena.ts --game [brains] with a trained network, for the game
 *
 * Training gets arena.bin (standing places, travel edges, body exposure between places) and
 * floorplan.json (wall slices for the replay viewer). The game gets one gzipped file that
 * src/ai/squad-map.ts reads.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { gunzipSync, gzipSync } from 'node:zlib';

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { LADDER } from '../src/ai/ladder.ts';
import { type NavRoute, SurfaceNav } from '../src/ai/nav.ts';
import { SQUAD_WEIGHTS } from '../src/ai/squad-map.ts';
import { CROUCHED_EYE } from '../src/ai/tuning.ts';
import { isMesh } from '../src/core/three-guards.ts';
import { PhysicsSystem } from '../src/physics/index.ts';
import { parseSurfaceName } from '../src/physics/surfaces.ts';

const GAME = process.argv[2] === '--game';
const SPACING = 1.5;
const RUN = 4.4;
/** Further than any soldier looks. */
const SIGHT = 85;
const TOP = 14;
const EYES = [1.62, CROUCHED_EYE];
/** Head, chest and hips of a standing body; head and chest of a crouched one. */
const BODY = [
  [1.62, 1.2, 0.85],
  [1.02, 0.62],
];
const SLICES = [1.3, 4.7, 7.8];

interface Place {
  p: THREE.Vector3;
  component: number;
}

const out = GAME ? 'public/models/squads' : (process.argv[2] ?? '.cache/squad-lab');
const dir = join(import.meta.dir, '../public/models/world');
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- tools/validate-world-assets.ts validates the baked metadata.
const level = JSON.parse(readFileSync(join(dir, 'level.json'), 'utf8')) as {
  assets: { collision: string; nav: string };
  buildings: { spec: { id: string; x: number; z: number; w: number; d: number }; roofY: number }[];
  transform: number[];
  bounds: { max: number[] };
  spawns: { position: [number, number, number] }[];
};
const AREA = { x0: -85, x1: level.bounds.max[0], z0: -85, z1: level.bounds.max[2] };
const unzip = (name: string): Buffer => gunzipSync(readFileSync(join(dir, name)));
const { scene } = await new GLTFLoader().parseAsync(
  new Uint8Array(unzip(level.assets.collision)).buffer,
  ''
);
scene.updateMatrixWorld(true);
const physics = new PhysicsSystem();
scene.traverse((o): void => {
  // Windows stop bodies but not sight.
  if (isMesh(o)) physics.addStatic(o, parseSurfaceName(o.userData.surface ?? 'concrete'));
});
physics.rebuildStatic();
const nav = await SurfaceNav.load(unzip(level.assets.nav), physics);

// Places: a regular grid over every walkable floor.
const places: Place[] = [];
for (let x = AREA.x0; x <= AREA.x1; x += SPACING)
  for (let z = AREA.z0; z <= AREA.z1; z += SPACING) {
    let y = TOP;
    while (y > -1) {
      const floor = physics.groundHeight(x, z, y);
      if (!Number.isFinite(floor)) break;
      const p = new THREE.Vector3();
      const surface = nav.sampleGround(x, z, floor, p);
      if (surface && !places.some((q): boolean => q.p.distanceToSquared(p) < 0.5))
        places.push({ p, component: nav.components.get(surface)! });
      y = floor - 0.4;
    }
  }

// Routes over ladders fail here: they need the game's worker. Ladders are added below.
const route: NavRoute = { points: [], ladderSteps: [] };
function walk(a: Place, b: Place): number {
  const n = nav.findRoute(a.p, b.p, route, {});
  const path = route.points;
  let length = n ? a.p.distanceTo(path[0]) : Infinity;
  for (let i = 1; i < n; i++) length += path[i - 1].distanceTo(path[i]);
  return length;
}
interface Edge {
  a: number;
  b: number;
  length: number;
  ladder: boolean;
}
/** Walking edges from place `a` to later places. */
function edgesFrom(a: number): Edge[] {
  const found: Edge[] = [];
  for (let b = a + 1; b < places.length; b++) {
    const A = places[a],
      B = places[b];
    const flat = Math.hypot(A.p.x - B.p.x, A.p.z - B.p.z),
      rise = Math.abs(A.p.y - B.p.y);
    // Neighbours on a floor, or the two ends of a flight of stairs.
    if (!(rise < 1.2 ? flat < SPACING * 1.6 : rise < 3.6 && flat < 7)) continue;
    const length = walk(A, B);
    if (length <= (rise < 1.2 ? flat * 1.35 + 0.4 : 11))
      found.push({ a, b, length, ladder: false });
  }
  return found;
}
const from = new THREE.Vector3(),
  to = new THREE.Vector3();
/** Exposed body samples: [place in `rows`][eye stance][body stance][seen place]. */
function exposureFrom(rows: readonly number[], kept: readonly number[]): Uint8Array {
  const n = kept.length;
  const seen = new Uint8Array(rows.length * 4 * n);
  let o = 0;
  for (const a of rows)
    for (const eye of EYES)
      for (const body of BODY)
        for (let b = 0; b < n; b++, o++) {
          if (places[kept[a]].p.distanceToSquared(places[kept[b]].p) > SIGHT * SIGHT) continue;
          from.copy(places[kept[a]].p).y += eye;
          for (const h of body) {
            to.copy(places[kept[b]].p).y += h;
            if (a === b || physics.lineOfSight(from, to, physics.MASK.SIGHT)) seen[o]++;
          }
        }
  return seen;
}

/** Tenths of a second from each place in `rows` to every place, at a run (ladders climbed). */
function travelFrom(rows: readonly number[], n: number, edges: readonly Edge[]): Uint8Array {
  const near = Array.from({ length: n }, (): [number, number][] => []);
  for (const e of edges) {
    const time = e.ladder ? e.length / LADDER.speed + 1 : e.length / RUN;
    near[e.a].push([e.b, time]);
    near[e.b].push([e.a, time]);
  }
  const all = new Uint8Array(rows.length * n);
  rows.forEach((start, r): void => {
    const time = new Float64Array(n).fill(Infinity);
    time[start] = 0;
    // Places wait in 50 ms buckets, so the cheapest is always next.
    const buckets: number[][] = [[start]];
    for (let b = 0; b < buckets.length; b++)
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- sparse array
      for (const p of buckets[b] ?? [])
        for (const [q, step] of near[p]) {
          const next = time[p] + step;
          if (next >= time[q] || next >= 25.5) continue;
          time[q] = next;
          (buckets[Math.floor(next * 20)] ??= []).push(q);
        }
    time.forEach((t, p): void => {
      all[r * n + p] = Math.min(255, Math.round(t * 10));
    });
  });
  return all;
}

// Every worker rebuilds the same places, then answers for its share of the rows.
type Job =
  | { edges: number[] }
  | { rows: number[]; kept: number[] }
  | { rows: number[]; places: number; links: Edge[] };
if (!isMainThread) {
  parentPort!.on('message', (job: Job): void => {
    parentPort!.postMessage(
      'edges' in job
        ? job.edges.flatMap(edgesFrom)
        : 'links' in job
          ? travelFrom(job.rows, job.places, job.links)
          : exposureFrom(job.rows, job.kept)
    );
  });
  await new Promise((): void => {});
}
const workers = Array.from(
  { length: Math.max(1, Math.floor(availableParallelism() / 2)) },
  (): Worker => new Worker(import.meta.path, { argv: process.argv.slice(2) })
);
const share = (n: number, w: number): number[] =>
  Array.from({ length: n }, (_, i): number => i).filter((i): boolean => i % workers.length === w);
const ask = <T>(job: (w: number) => Job): Promise<T[]> =>
  Promise.all(
    workers.map(
      (worker, w): Promise<T> =>
        new Promise((resolve, reject): void => {
          worker.once('message', resolve);
          worker.once('error', reject);
          worker.postMessage(job(w));
        })
    )
  );
let edges = (await ask<Edge[]>((w): Job => ({ edges: share(places.length, w) })))
  .flat()
  .sort((p, q): number => p.a - q.a || p.b - q.b);
for (const d of nav.ladders) {
  const nearest = (p: { x: number; y: number; z: number }): [number, number] => {
    let best = -1,
      distance = 4;
    const from: Place = { p: new THREE.Vector3().copy(p), component: 0 };
    for (let i = 0; i < places.length; i++) {
      if (places[i].p.distanceTo(from.p) >= distance) continue;
      const length = walk(from, places[i]);
      if (length < distance) [best, distance] = [i, length];
    }
    return [best, distance];
  };
  const [a, da] = nearest(d.points[0]),
    [b, db] = nearest(d.points[3]);
  if (a >= 0 && b >= 0)
    edges.push({ a, b, length: da + db + (d.points[3].y - d.points[0].y), ladder: true });
}

// Keep what the enemies can reach from their first spawn point inside the area.
const group = places.map((_, i): number => i);
const root = (i: number): number => {
  while (group[i] !== i) i = group[i] = group[group[i]];
  return i;
};
for (const e of edges) group[root(e.a)] = root(e.b);
const spawn = new THREE.Vector3().fromArray(level.spawns[0].position);
const main = root(
  places.reduce(
    (best, { p }, i): number =>
      p.distanceToSquared(spawn) < places[best].p.distanceToSquared(spawn) ? i : best,
    0
  )
);
const index = new Map<number, number>();
for (let i = 0; i < places.length; i++) if (root(i) === main) index.set(i, index.size);
const kept = [...index.keys()].map((i): Place => places[i]);
edges = edges
  .filter((e): boolean => index.has(e.a) && index.has(e.b))
  .map((e): Edge => ({ ...e, a: index.get(e.a)!, b: index.get(e.b)! }));

const n = kept.length;
const ids = [...index.keys()];
const shares = await ask<Uint8Array>((w): Job => ({ rows: share(n, w), kept: ids }));

// Which building footprint a place is in, so results can say "W5 roof".
const inverse = new THREE.Matrix4().fromArray(level.transform).invert();
const buildings = level.buildings.map((b): string => b.spec.id);
const inside = kept.map(({ p }): number => {
  const q = p.clone().applyMatrix4(inverse);
  return level.buildings.findIndex(
    ({ spec }): boolean =>
      Math.abs(q.x - spec.x) <= spec.w / 2 && Math.abs(q.z - spec.z) <= spec.d / 2
  );
});

mkdirSync(out, { recursive: true });
if (GAME) {
  // One byte per pair: two bits for each eye and body stance.
  const exposure = new Uint8Array(n * n),
    travel = new Uint8Array(n * n);
  const times = await ask<Uint8Array>((w): Job => ({ rows: share(n, w), places: n, links: edges }));
  shares.forEach((seen, w): void =>
    share(n, w).forEach((a, i): void => {
      for (let k = 0; k < 4; k++)
        for (let b = 0; b < n; b++) exposure[a * n + b] |= seen[(i * 4 + k) * n + b] << (k * 2);
      travel.set(times[w].subarray(i * n, (i + 1) * n), a * n);
    })
  );
  const brain = readFileSync(process.argv[3] ?? 'tools/squad-lab/brains.bin').subarray(
    0,
    SQUAD_WEIGHTS * 4
  );
  const parts = [
    new Uint32Array([n, edges.length, SQUAD_WEIGHTS]),
    new Float32Array(kept.flatMap(({ p }): number[] => p.toArray())),
    new Uint32Array(edges.flatMap((e): number[] => [e.a, e.b])),
    new Float32Array(
      edges.map((e): number => (e.ladder ? e.length / LADDER.speed + 1 : e.length / RUN))
    ),
    brain,
    new Uint8Array(edges.map((e): number => (e.ladder ? 1 : 0))),
    new Uint8Array(inside.map((b): number => (b >= 0 ? 1 : 0))),
    exposure,
    travel,
  ];
  const file = gzipSync(
    Buffer.concat(
      parts.map((p): Uint8Array => new Uint8Array(p.buffer, p.byteOffset, p.byteLength))
    )
  );
  writeFileSync(join(out, 'squads.bin.gz'), file);
  console.info(
    `${n} of ${places.length} places, ${edges.length} edges, ${edges.filter((e): boolean => e.ladder).length} ladders, ${(file.length / 1e6).toFixed(1)} MB`
  );
  process.exit(0);
}
// Stored as [eye stance][body stance][from][to].
const exposure = new Uint8Array(4 * n * n);
shares.forEach((seen, w): void =>
  share(n, w).forEach((a, i): void => {
    for (let k = 0; k < 4; k++)
      exposure.set(seen.subarray((i * 4 + k) * n, (i * 4 + k + 1) * n), (k * n + a) * n);
  })
);
const bytes = new DataView(new ArrayBuffer(8 + n * 16 + edges.length * 16));
let o = 0;
const u32 = (v: number): void => bytes.setUint32((o += 4) - 4, v, true);
const f32 = (v: number): void => bytes.setFloat32((o += 4) - 4, v, true);
u32(n);
u32(edges.length);
kept.forEach(({ p }, i): void => {
  f32(p.x);
  f32(p.y);
  f32(p.z);
  u32(inside[i] + 1);
});
for (const e of edges) {
  u32(e.a);
  u32(e.b);
  f32(e.length);
  u32(e.ladder ? 1 : 0);
}
writeFileSync(join(out, 'arena.bin'), Buffer.concat([new Uint8Array(bytes.buffer), exposure]));

const plan = SLICES.map((): number[][] => []);
const tri = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
scene.traverse((o): void => {
  if (!isMesh(o)) return;
  const { geometry } = o;
  const position = geometry.getAttribute('position');
  const count = geometry.index?.count ?? position.count;
  for (let i = 0; i < count; i += 3) {
    for (let k = 0; k < 3; k++)
      tri[k]
        .fromBufferAttribute(position, geometry.index?.getX(i + k) ?? i + k)
        .applyMatrix4(o.matrixWorld);
    SLICES.forEach((y, s): void => {
      const cut: number[] = [];
      for (let k = 0; k < 3; k++) {
        const p = tri[k],
          q = tri[(k + 1) % 3];
        if (p.y < y === q.y < y) continue;
        const t = (y - p.y) / (q.y - p.y);
        cut.push(p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t);
      }
      if (cut.length !== 4 || Math.hypot(cut[0] - cut[2], cut[1] - cut[3]) < 0.12) return;
      const mx = (cut[0] + cut[2]) / 2,
        mz = (cut[1] + cut[3]) / 2;
      if (mx < AREA.x0 || mx > AREA.x1 || mz < AREA.z0 || mz > AREA.z1) return;
      plan[s].push(cut.map((v): number => Math.round(v * 100) / 100));
    });
  }
});
writeFileSync(
  join(out, 'floorplan.json'),
  JSON.stringify({ area: AREA, slices: SLICES, plan, buildings, ladderSpeed: LADDER.speed })
);
const floors = new Map<string, number>();
kept.forEach(({ p }, i): void => {
  const key = `${buildings[inside[i]] ?? 'outside'} y${p.y.toFixed(0)}`;
  floors.set(key, (floors.get(key) ?? 0) + 1);
});
console.info(
  `${n} of ${places.length} places, ${edges.length} edges, ${edges.filter((e): boolean => e.ladder).length} ladders, ${plan.map((p): number => p.length).join('/')} wall cuts`
);
console.info(Object.fromEntries([...floors].sort((a, b): number => b[1] - a[1])));
process.exit(0);
