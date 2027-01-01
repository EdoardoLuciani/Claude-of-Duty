/**
 * Export what soldiers know about the shipped map for the game (src/ai/squad-map.ts) and for
 * training (tools/squad-lab).
 */
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { gzipSync } from 'node:zlib';

import * as THREE from 'three';

import { LADDER } from '../src/ai/ladder.ts';
import { type NavRoute, SurfaceNav } from '../src/ai/nav.ts';
import { CROUCHED_EYE, RUN_SPEED } from '../src/ai/squad-map.ts';
import { packSquadMap } from './lib/squad-map-format.ts';
import { loadCollision, physicsFor, readLevel, readLevelFile } from './lib/world-collision.ts';
import { writeAtomic } from './lib/write-atomic.ts';

const SPACING = 1.5;
/** Further than any soldier looks. */
const SIGHT = 85;
const TOP = 14;
const EYES = [1.62, CROUCHED_EYE];
/** Head, chest and hips of a standing body; head and chest of a crouched one. */
const BODY = [
  [1.62, 1.2, 0.85],
  [1.02, 0.62],
];

const level = readLevel(),
  { buildings = [] } = level;
const AREA = { x0: -85, x1: level.bounds.max[0], z0: -85, z1: level.bounds.max[2] };
// Windows stop bodies but not sight.
const physics = physicsFor(await loadCollision(level));
if (!level.assets.nav) throw new Error('the world has no navigation mesh');
const nav = await SurfaceNav.load(readLevelFile(level.assets.nav), physics);

// Places: a regular grid over every walkable floor.
const places: THREE.Vector3[] = [];
for (let x = AREA.x0; x <= AREA.x1; x += SPACING)
  for (let z = AREA.z0; z <= AREA.z1; z += SPACING) {
    let y = TOP;
    while (y > -1) {
      const floor = physics.groundHeight(x, z, y);
      if (!Number.isFinite(floor)) break;
      const p = new THREE.Vector3();
      if (
        nav.sampleGround(x, z, floor, p) &&
        !places.some((q): boolean => q.distanceToSquared(p) < 0.5)
      )
        places.push(p);
      y = floor - 0.4;
    }
  }

// Routes over ladders fail here: they need the game's worker. Ladders are added below.
const route: NavRoute = { points: [], ladderSteps: [] };
function walk(a: THREE.Vector3, b: THREE.Vector3): number {
  const n = nav.findRoute(a, b, route, {});
  const path = route.points;
  let length = n ? a.distanceTo(path[0]) : Infinity;
  for (let i = 1; i < n; i++) length += path[i - 1].distanceTo(path[i]);
  return length;
}
interface Edge {
  a: number;
  b: number;
  /** Seconds at a run, or climbing. */
  time: number;
  ladder: boolean;
}
/** Walking edges from place `a` to later places. */
function edgesFrom(a: number): Edge[] {
  const found: Edge[] = [];
  for (let b = a + 1; b < places.length; b++) {
    const A = places[a],
      B = places[b];
    const flat = Math.hypot(A.x - B.x, A.z - B.z),
      rise = Math.abs(A.y - B.y);
    // Neighbours on a floor, or the two ends of a flight of stairs.
    if (!(rise < 1.2 ? flat < SPACING * 1.6 : rise < 3.6 && flat < 7)) continue;
    const length = walk(A, B);
    if (length <= (rise < 1.2 ? flat * 1.35 + 0.4 : 11))
      found.push({ a, b, time: length / RUN_SPEED, ladder: false });
  }
  return found;
}
const from = new THREE.Vector3(),
  to = new THREE.Vector3();
/** What is visible from each place in `rows`: two bits for each eye and body stance. */
function exposureFrom(rows: readonly number[], kept: readonly number[]): Uint8Array {
  const n = kept.length;
  const seen = new Uint8Array(rows.length * n);
  for (const [r, a] of rows.entries())
    for (const [e, eye] of EYES.entries())
      for (let b = 0; b < n; b++) {
        const A = places[kept[a]],
          B = places[kept[b]];
        if (A.distanceToSquared(B) > SIGHT * SIGHT) continue;
        from.copy(A).y += eye;
        for (const [k, body] of BODY.entries())
          for (const h of body) {
            to.copy(B).y += h;
            if (a === b || physics.lineOfSight(from, to, physics.MASK.SIGHT))
              seen[r * n + b] += 1 << ((e * 2 + k) * 2);
          }
      }
  return seen;
}

/** Tenths of a second from each place in `rows` to every place, at a run (ladders climbed). */
function travelFrom(rows: readonly number[], n: number, edges: readonly Edge[]): Uint8Array {
  const near = Array.from({ length: n }, (): [number, number][] => []);
  for (const { a, b, time } of edges) {
    near[a].push([b, time]);
    near[b].push([a, time]);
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
  (): Worker => new Worker(import.meta.path)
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
    const from = new THREE.Vector3().copy(p);
    for (let i = 0; i < places.length; i++) {
      if (places[i].distanceTo(from) >= distance) continue;
      const length = walk(from, places[i]);
      if (length < distance) [best, distance] = [i, length];
    }
    return [best, distance];
  };
  const [a, da] = nearest(d.points[0]),
    [b, db] = nearest(d.points[3]);
  const length = da + db + (d.points[3].y - d.points[0].y);
  if (a >= 0 && b >= 0) edges.push({ a, b, time: length / LADDER.speed + 1, ladder: true });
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
    (best, p, i): number =>
      p.distanceToSquared(spawn) < places[best].distanceToSquared(spawn) ? i : best,
    0
  )
);
const index = new Map<number, number>();
for (let i = 0; i < places.length; i++) if (root(i) === main) index.set(i, index.size);
const ids = [...index.keys()];
const kept = ids.map((i): THREE.Vector3 => places[i]);
edges = edges
  .filter((e): boolean => index.has(e.a) && index.has(e.b))
  .map((e): Edge => ({ ...e, a: index.get(e.a)!, b: index.get(e.b)! }));

const n = kept.length;
/** A table of every pair of places, its rows shared out. */
async function table(job: (rows: number[]) => Job): Promise<Uint8Array> {
  const all = new Uint8Array(n * n);
  for (const [w, part] of (await ask<Uint8Array>((w): Job => job(share(n, w)))).entries())
    for (const [i, row] of share(n, w).entries())
      all.set(part.subarray(i * n, (i + 1) * n), row * n);
  return all;
}
const exposure = await table((rows): Job => ({ rows, kept: ids }));
const travel = await table((rows): Job => ({ rows, places: n, links: edges }));

// Which building footprint a place is in, counted from 1; 0 outdoors.
const inverse = new THREE.Matrix4().fromArray(level.transform).invert();
const building = kept.map((p): number => {
  const q = p.clone().applyMatrix4(inverse);
  return (
    buildings.findIndex(
      ({ spec }): boolean =>
        Math.abs(q.x - spec.x) <= spec.w / 2 && Math.abs(q.z - spec.z) <= spec.d / 2
    ) + 1
  );
});

const file = gzipSync(
  packSquadMap({
    pos: kept.flatMap((p): number[] => p.toArray()),
    edges,
    building,
    exposure,
    travel,
  })
);
writeAtomic('public/models/squads/squads.bin.gz', file);
console.info(
  `${n} of ${places.length} places, ${edges.length} edges, ${edges.filter((e): boolean => e.ladder).length} ladders, ${(file.length / 1e6).toFixed(1)} MB`
);
process.exit(0);
