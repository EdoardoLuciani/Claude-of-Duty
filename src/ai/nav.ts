import {
  Detour,
  importNavMesh,
  init,
  NavMeshQuery,
  QueryFilter,
  Raw,
} from '@recast-navigation/core';
import * as THREE from 'three';

import type { AttachmentQueries } from './attachment-queries.ts';
import { INFANTRY, vaultPoint } from './capabilities.ts';
import type { LadderDescriptor, LadderDirection } from './ladder.ts';
import { mergeLadderComponents, NAV_LADDER_FLAG, NAV_PROFILE, unpackNav } from './nav-format.ts';
import type { PathSolveOutcome } from './path-result.ts';
const EXTENTS = Object.freeze({ x: 1.2, y: INFANTRY.stepHeight, z: 1.2 });
// Cross-map upper-floor routes exhaust 12k nodes; retain a finite cap and
// the shared two-solves/frame scheduler rather than accepting partial paths.
const MAX_NODES = 24000,
  MAX_PATH = 2048;
import type { PhysicsSystem } from '../physics/index.ts';
import { canStand, checkAttachment, WALK_STEP } from './attachment.ts';
type NavController = ReturnType<PhysicsSystem['createCharacter']>;
interface NavMeta {
  ladders: readonly LadderDescriptor[];
  bounds?: { min: number[]; max: number[] };
}
export interface NavCache {
  nav: SurfaceNav | null;
  position: THREE.Vector3;
  point: THREE.Vector3;
  ref: number;
  radius: number;
  height: number;
}
export interface NavActor {
  navStart?: NavCache | null;
  navGoal?: NavCache | null;
}
export interface NavLadderStep {
  entryIndex: number;
  exitIndex: number;
  ladderId: number;
  direction: LadderDirection;
}
export interface NavRoute {
  points: THREE.Vector3[];
  ladderSteps: NavLadderStep[];
}
interface LadderLink {
  descriptor: LadderDescriptor;
  lowerRef: number;
  upperRef: number;
}

/** One offline-baked surface authority. No grid, online bake or fallback solver. */
export class SurfaceNav {
  physics!: PhysicsSystem;
  mesh!: ReturnType<typeof importNavMesh>['navMesh'];
  components!: Map<number, number>;
  meta!: NavMeta;
  query!: NavMeshQuery;
  readonly stats = { queries: 0 };
  _probe!: NavController;
  readonly ladders: readonly LadderDescriptor[];
  readonly ladderLinks = new Map<number, LadderLink>();
  readonly walkingComponents: Map<number, number>;
  readonly routeFilter: QueryFilter;
  private readonly staged: NavRoute = { points: [], ladderSteps: [] };
  worker: AttachmentQueries | null = null;
  private static initPromise: Promise<void> | undefined;

  private static ready(): Promise<void> {
    // Recast's guard only covers completed init, not concurrent calls.
    return (this.initPromise ??= init());
  }

  static prefetch(): Promise<void> {
    const ready = this.ready();
    // Observe early rejection without swallowing it for load().
    void ready.catch((): void => {});
    return ready;
  }

  static async load(
    buffer: ArrayBuffer | ArrayBufferView,
    physics: PhysicsSystem
  ): Promise<SurfaceNav> {
    const bake = unpackNav(buffer);
    await this.ready();
    const { navMesh } = importNavMesh(bake.nav);
    try {
      return new SurfaceNav(
        physics,
        navMesh,
        bake.componentRecords,
        bake.walkingComponents,
        bake.meta
      );
    } catch (error) {
      navMesh.destroy();
      throw error;
    }
  }

  lastOutcome: PathSolveOutcome = 'invalid';
  lastReason: string | null = null;
  startSurface: number = 0;
  goalSurface: number = 0;
  resolvedFloor: number = NaN;
  _a: THREE.Vector3 = new THREE.Vector3();
  _b: THREE.Vector3 = new THREE.Vector3();
  _sample: THREE.Vector3 = new THREE.Vector3();
  _arc: THREE.Vector3 = new THREE.Vector3();
  _p0: THREE.Vector3 = new THREE.Vector3();
  _p1: THREE.Vector3 = new THREE.Vector3();
  _source: THREE.Vector3 = new THREE.Vector3();

  constructor(
    physics: PhysicsSystem,
    mesh: ReturnType<typeof importNavMesh>['navMesh'],
    componentRecords: DataView,
    walkingComponents: Map<number, number>,
    meta: NavMeta
  ) {
    this.physics = physics;
    this.mesh = mesh;
    this.meta = meta;
    this.query = new NavMeshQuery(mesh, { maxNodes: MAX_NODES });
    this.query.defaultFilter.excludeFlags = NAV_LADDER_FLAG;
    this.routeFilter = new QueryFilter();
    this.walkingComponents = walkingComponents;
    this.ladders = meta.ladders;
    this.bindLadders();
    this.components = mergeLadderComponents(componentRecords, walkingComponents, this.ladderLinks);
    // Reuse one real controller for short attachment checks, never a per-request
    // character allocation or a simulation of the entire route. Not a game actor.
    this._probe = physics.createCharacter({
      radius: NAV_PROFILE.radius,
      height: NAV_PROFILE.height,
      stepHeight: INFANTRY.stepHeight,
      slopeLimit: INFANTRY.slopeRadians,
    });
  }

  // Native import reconnects tiles. Resolve the live ground refs for route execution.
  private bindLadders(): void {
    for (let i = 0; i < this.mesh.getMaxTiles(); i++) {
      const tile = this.mesh.getTile(i),
        h = tile.header();
      if (!h) continue;
      for (let k = 0; k < h.offMeshConCount(); k++) {
        const connection = tile.offMeshCons(k),
          descriptor = this.ladders[connection.userId() - 1];
        const ref = this.mesh.getPolyRefBase(tile) + connection.poly(),
          poly = tile.polys(connection.poly());
        const ends = [0, 0];
        for (
          let link = poly.firstLink();
          link !== Detour.DT_NULL_LINK;
          link = tile.links(link).next()
        ) {
          const l = tile.links(link);
          ends[l.edge()] = l.ref();
        }
        this.ladderLinks.set(ref, { descriptor, lowerRef: ends[0], upperRef: ends[1] });
      }
    }
  }

  // Read-only diagnostics: nearest baked surface, not a physical attachment.
  inspect(p: THREE.Vector3): ReturnType<NavMeshQuery['findNearestPoly']> {
    return this.query.findNearestPoly(p, { halfExtents: EXTENTS });
  }

  canStand(
    p: THREE.Vector3,
    radius: number = NAV_PROFILE.radius,
    height: number = NAV_PROFILE.height
  ): boolean {
    return canStand.call(this, p, radius, height);
  }

  canAttach(
    from: THREE.Vector3,
    to: THREE.Vector3,
    radius: number = NAV_PROFILE.radius,
    height: number = NAV_PROFILE.height,
    maxSteps = 80
  ): boolean {
    if (this.worker?.active) {
      // Both native zero-move gates: probeGround never moves, and the first
      // loop test also accepts fitting feet within .12m. Keep all budgets.
      const distance = Math.hypot(to.x - from.x, to.z - from.z);
      if (
        (distance < 0.001 || (maxSteps > 0 && distance < 0.12)) &&
        Math.abs(to.y - from.y) <= INFANTRY.arrivalHeight &&
        this.canStand(from, radius, height) &&
        this.canStand(to, radius, height)
      )
        return true;
      // One native settling move may prove a tiny live-origin step; otherwise
      // send its full budget to the worker. Never prefix static/long candidates.
      const immediate =
        from === this.worker.current?.origin && distance < 0.12
          ? (): boolean | null => checkAttachment.call(this, from, to, radius, height, maxSteps, 1)
          : null;
      return this.worker.request(from, to, radius, height, maxSteps, immediate);
    }
    return this._checkAttachment(from, to, radius, height, maxSteps);
  }

  _checkAttachment(
    from: THREE.Vector3,
    to: THREE.Vector3,
    radius: number,
    height: number,
    maxSteps: number
  ): boolean {
    const result = checkAttachment.call(this, from, to, radius, height, maxSteps);
    if (result === null) throw new Error('[nav] complete attachment unexpectedly yielded');
    return result;
  }

  /** Contain opportunistic hops, not planned off-mesh routes. Both ends must
   * retain standing navigation, and the entire arc must execute through collision. */
  canVault(from: THREE.Vector3, to: THREE.Vector3, continuation: THREE.Vector3 | null): boolean {
    const start = this.project(from, this._a),
      end = this.project(to, this._b, null, true);
    if (
      !start ||
      !end ||
      this.walkingComponents.get(start) !== this.walkingComponents.get(end) ||
      !this.canStand(from) ||
      !this.canStand(to) ||
      Math.hypot(to.x - from.x, to.z - from.z) > INFANTRY.vaultDistance + 0.01
    )
      return false;
    const c = this._probe;
    c.radius = NAV_PROFILE.radius;
    c.height = NAV_PROFILE.height;
    c.setPosition(from.x, from.y, from.z);
    c.probeGround();
    const steps = Math.ceil(INFANTRY.vaultDuration * 60);
    for (let i = 1; i <= steps; i++) {
      vaultPoint(from, to, i / steps, this._arc);
      c.move(this._arc.x - c.position.x, this._arc.y - c.position.y, this._arc.z - c.position.z);
      if (this._arc.distanceToSquared(c.position) > 0.05 ** 2) return false;
    }
    return !!continuation && this.lineOfWalk(to, continuation);
  }

  /** Attach actual feet to a nearby surface, including the physical short link.
   * Cache ownership and pose are checked. A moved actor tries its last polygon
   * first; unchanged goals (including failures) skip probes. */
  project(
    p: THREE.Vector3,
    out: THREE.Vector3,
    cache: NavCache | null = null,
    goal = false
  ): number {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return 0;
    if (p === out) {
      this._source.copy(p);
      p = this._source;
    }
    const bounds = this.meta.bounds;
    if (
      bounds &&
      (p.x < bounds.min[0] - EXTENTS.x ||
        p.x > bounds.max[0] + EXTENTS.x ||
        p.z < bounds.min[2] - EXTENTS.z ||
        p.z > bounds.max[2] + EXTENTS.z ||
        p.y < bounds.min[1] - EXTENTS.y ||
        p.y > bounds.max[1] + EXTENTS.y)
    )
      return 0;
    const radius = cache?.radius ?? NAV_PROFILE.radius,
      height = cache?.height ?? NAV_PROFILE.height;
    if (cache?.nav === this && cache.position.distanceToSquared(p) < 1e-10) {
      out.set(cache.point.x, cache.point.y, cache.point.z);
      return cache.ref;
    }
    let ref = 0,
      point: THREE.Vector3Like | null = null;
    if (cache?.nav === this && cache.ref) {
      const n = this.query.closestPointOnPoly(cache.ref, p);
      if (n.success && n.isPointOverPoly && Math.abs(n.closestPoint.y - p.y) <= EXTENTS.y) {
        ref = cache.ref;
        point = n.closestPoint;
      }
    }
    if (!ref) {
      const n = this.query.findNearestPoly(p, { halfExtents: EXTENTS });
      if (n.success && n.nearestRef) {
        ref = n.nearestRef;
        point = n.nearestPoint;
      }
    }
    if (
      ref &&
      point &&
      this.components.has(ref) &&
      Math.abs(point.y - p.y) <= EXTENTS.y &&
      Math.hypot(point.x - p.x, point.z - p.z) <= EXTENTS.x
    ) {
      out.set(point.x, point.y, point.z);
      if (!(goal ? this.canAttach(out, p, radius, height) : this.canAttach(p, out, radius, height)))
        ref = 0;
    } else ref = 0;
    if (cache && !this.worker?.pending) {
      cache.nav = this;
      cache.position.copy(p);
      cache.point.set(out.x, out.y, out.z);
      cache.ref = ref;
    }
    return ref;
  }

  /** Convert a sampled/evidence height to feet, then use the same attachment rule. */
  sampleGround(x: number, z: number, y: number, out: THREE.Vector3): number {
    const floor = this.physics.groundHeight(x, z, y + INFANTRY.stepHeight);
    if (
      !Number.isFinite(floor) ||
      floor > y + INFANTRY.stepHeight ||
      floor < y - NAV_PROFILE.height
    )
      return 0;
    this._sample.set(x, floor + 0.008, z);
    return this.project(this._sample, out);
  }

  /** Call inside worker.run; pending/failure preserves ALL out vectors and
   * traversal metadata. Never run a full ladder oracle on this thread. */
  findRoute(from: THREE.Vector3, to: THREE.Vector3, out: NavRoute, actor: NavActor): number {
    this.stats.queries++;
    this.lastOutcome = 'invalid';
    this.lastReason = 'start-attachment';
    this.resolvedFloor = NaN;
    this.startSurface = this.project(from, this._a, actor.navStart);
    this.goalSurface = this.project(to, this._b, actor.navGoal, true);
    let n = 0;
    const staged = this.staged;
    staged.ladderSteps.length = 0;
    if (this.startSurface && this.goalSurface) {
      this.resolvedFloor = this._b.y;
      this.lastOutcome = 'unreachable';
      this.lastReason = 'disconnected';
      if (this.components.get(this.startSurface) === this.components.get(this.goalSurface)) {
        const path = this.query.findPath(this.startSurface, this.goalSurface, this._a, this._b, {
          maxPathPolys: MAX_PATH,
          filter: this.routeFilter,
        });
        try {
          if (path.status & Detour.DT_OUT_OF_NODES) this.lastReason = 'search-limit';
          else if (path.status & Detour.DT_BUFFER_TOO_SMALL) this.lastReason = 'path-limit';
          else if (
            !path.success ||
            path.status & Detour.DT_PARTIAL_RESULT ||
            !path.polys.size ||
            path.polys.get(path.polys.size - 1) !== this.goalSurface
          )
            this.lastReason = 'partial-path';
          else {
            let valid = true,
              legStart = this._a,
              corridorStart = 0;
            const radius = actor.navStart?.radius ?? NAV_PROFILE.radius,
              height = actor.navStart?.height ?? NAV_PROFILE.height;
            const append = (p: THREE.Vector3Like): number => {
              (staged.points[n] ??= new THREE.Vector3()).copy(p);
              return n++;
            };
            const walkingLeg = (end: THREE.Vector3, corridorEnd: number): boolean => {
              const refs: number[] = [];
              for (let k = corridorStart; k < corridorEnd; k++) refs.push(path.polys.get(k));
              if (!refs.length) return false;
              const leg = this.query.findStraightPath(legStart, end, refs, {
                maxStraightPathPoints: MAX_PATH,
              });
              try {
                if (
                  !leg.success ||
                  leg.status &
                    (Detour.DT_PARTIAL_RESULT |
                      Detour.DT_BUFFER_TOO_SMALL |
                      Detour.DT_OUT_OF_NODES) ||
                  !leg.straightPathCount ||
                  !(
                    leg.straightPathFlags.get(leg.straightPathCount - 1) &
                    Detour.DT_STRAIGHTPATH_END
                  )
                )
                  return false;
                for (let k = 0; k < leg.straightPathCount; k++)
                  append({
                    x: leg.straightPath.get(k * 3),
                    y: leg.straightPath.get(k * 3 + 1),
                    z: leg.straightPath.get(k * 3 + 2),
                  });
                return true;
              } finally {
                leg.straightPath.destroy();
                leg.straightPathFlags.destroy();
                leg.straightPathRefs.destroy();
              }
            };
            this.lastReason = 'ladder-attachment';
            // Pinned Detour may omit offmesh flags when a portal equals the
            // straight start/end. The complete corridor is authoritative.
            for (let i = 0; i < path.polys.size; i++) {
              const ref = path.polys.get(i);
              if (this.mesh.getTileAndPolyByRef(ref).poly.getType() === 0) continue;
              const link = this.ladderLinks.get(ref),
                previous = i > 0 ? path.polys.get(i - 1) : 0;
              const direction =
                link && previous === link.lowerRef
                  ? 'up'
                  : link && previous === link.upperRef
                    ? 'down'
                    : null;
              if (
                !link ||
                !direction ||
                !this.worker?.active ||
                i + 1 >= path.polys.size ||
                path.polys.get(i + 1) !== (direction === 'up' ? link.upperRef : link.lowerRef)
              ) {
                valid = false;
                break;
              }
              const d = link.descriptor,
                a = new THREE.Vector3().copy(d.points[direction === 'up' ? 0 : 3]);
              const b = new THREE.Vector3().copy(d.points[direction === 'up' ? 3 : 0]);
              const native = this.mesh.getOffMeshConnectionPolyEndPoints(previous, ref);
              const start = new THREE.Vector3().copy(native.start),
                end = new THREE.Vector3().copy(native.end);
              // Unknown stops before dependent proofs; all use original budgets.
              if (
                !native.success ||
                !this.canAttach(start, a, radius, height) ||
                !this.worker.checkLadder(
                  d,
                  direction,
                  a,
                  { segment: 0, distance: 0, moves: 0, pendingTime: 0 },
                  radius,
                  height
                ) ||
                !this.canAttach(b, end, radius, height) ||
                !walkingLeg(start, i)
              ) {
                valid = false;
                break;
              }
              const entryIndex = append(a),
                exitIndex = append(b);
              append(end);
              staged.ladderSteps.push({ entryIndex, exitIndex, ladderId: d.id, direction });
              legStart = end;
              corridorStart = i + 1;
            }
            if (valid && !walkingLeg(this._b, path.polys.size)) {
              valid = false;
              this.lastReason = 'partial-path';
            }
            if (valid && !this.worker?.pending) {
              // The start and actual requested goal were independently attached.
              (staged.points[n++] ??= new THREE.Vector3()).copy(to);
              for (let i = 0; i < n; i++)
                (out.points[i] ??= new THREE.Vector3()).copy(staged.points[i]);
              out.points.length = n;
              out.ladderSteps.length = 0;
              for (const step of staged.ladderSteps) out.ladderSteps.push({ ...step });
              this.lastOutcome = 'success';
              this.lastReason = 'complete';
            } else n = 0;
          }
        } finally {
          path.polys.destroy();
        }
      }
    } else if (this.startSurface) this.lastReason = 'goal-attachment';
    // An unfinished endpoint proof has not spent a path solve. Preserve the
    // two completed-attempts/frame contract used by callers and diagnostics.
    if (this.worker?.pending) this.stats.queries--;
    return n;
  }

  /** Check a straight vault continuation, not a second path solve. */
  lineOfWalk(from: THREE.Vector3, to: THREE.Vector3): boolean {
    const a = this.project(from, this._a),
      b = this.project(to, this._b, null, true);
    if (!a || !b || this.walkingComponents.get(a) !== this.walkingComponents.get(b)) return false;
    const hit = this.query.raycast(a, this._a, this._b);
    const steps = Math.max(80, Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / WALK_STEP) + 1);
    // The pinned wrapper omits the visited-polygons buffer (maxPath=0).
    // Detour still traces the full ray; only that unused output is truncated.
    return (
      hit.success &&
      !(hit.status & (Detour.DT_PARTIAL_RESULT | Detour.DT_OUT_OF_NODES)) &&
      (!(hit.status & Detour.DT_BUFFER_TOO_SMALL) || hit.maxPath === 0) &&
      hit.t >= 1 &&
      this.canAttach(from, to, NAV_PROFILE.radius, NAV_PROFILE.height, steps)
    );
  }

  dispose(): void {
    this.worker?.dispose();
    Raw.destroy(this.query.defaultFilter.raw);
    Raw.destroy(this.routeFilter.raw);
    this.query.destroy();
    this.mesh.destroy();
  }
}
