import type { Vector3, Vector3Like } from 'three';

import { querySnapshot } from '../physics/query-snapshot.ts';
import { ATTACHMENT_DEADLINE_MS, AttachmentConnection } from './attachment-connection.ts';
import { queryIdentity } from './attachment-types.ts';
import type {
  ClientMessage,
  LadderQuery,
  PlanningJob,
  PlanningScope,
  QueryKey,
  WorkerMessage,
} from './attachment-types.ts';
import type { LadderCursor, LadderDescriptor, LadderDirection } from './ladder.ts';
import type { SurfaceNav } from './nav.ts';

export const NAV_PENDING = Symbol('navigation pending');
export const NAV_CANCELLED = Symbol('navigation superseded');
const MAX_PROOFS = 512,
  MAX_JOBS = 256;

// Only static boolean proofs cross the thread boundary. A pending attempt may
// discover more independent checks, but callers MUST NOT commit its output.
// Every retry runs current scoring, visibility, endpoints and claims again.
export class AttachmentQueries {
  scopes = new Map<string, PlanningScope>();
  jobs = new Map<number, PlanningJob>();
  proofs = new Map<string, boolean>();
  current: PlanningScope | null = null;
  private connection: AttachmentConnection | null = null;
  error: Error | null = null;
  nav: SurfaceNav;
  workerFactory: () => Worker;
  nextId = 0;
  ready = false;
  paused = false;
  disposed = false;
  frame = 0;
  constructor(
    nav: SurfaceNav,
    {
      workerFactory = (): Worker =>
        new Worker(new URL('./attachment-worker.ts', import.meta.url), { type: 'module' }),
    }: { workerFactory?: () => Worker } = {}
  ) {
    this.nav = nav;
    this.workerFactory = workerFactory;
  }
  get worker(): Worker | null {
    return this.connection?.worker ?? null;
  }
  get active(): boolean {
    return this.current !== null;
  }
  get pending(): boolean {
    return this.current?.pending === true;
  }
  /** Runs once, before any query: static collision is final when navigation loads. */
  async start(): Promise<void> {
    const world = this.nav.physics.staticWorld,
      c = this.nav._probe;
    try {
      if (!c || c.world !== world)
        throw new Error('[ai worker] controller collision world mismatch');
      const current = (): boolean => !this.disposed && !this.error;
      const data = await querySnapshot(world, current);
      if (!data || !current()) return;
      const controller = {
        radius: c.radius,
        height: c.height,
        stepHeight: c.stepHeight,
        slopeLimit: c.slopeLimit,
        snapDistance: c.snapDistance,
      };
      const connection = (this.connection = new AttachmentConnection(
        this.workerFactory(),
        {
          type: 'init',
          world: data.snapshot,
          controller,
          gravity: this.nav.physics.gravity,
        },
        data.transfer,
        (message): void => this.receive(message),
        (error): Error => this.failure(error)
      ));
      await connection.initialized;
      if (current()) this.ready = true;
    } catch (error) {
      if (!this.disposed) throw this.failure(error);
    }
  }
  private closeConnection(): void {
    this.ready = false;
    this.connection?.close();
    this.connection = null;
  }
  private send(message: ClientMessage): void {
    if (!this.connection?.worker)
      throw this.failure(new Error('[ai worker] missing initialized worker'));
    this.connection.send(message);
  }
  update(frame: number, alive: Set<number>): void {
    this.frame = frame;
    if (this.error) throw this.error;
    const now = performance.now();
    for (const [key, scope] of this.scopes) {
      if (!alive.has(scope.actor) || frame - scope.lastFrame > 120) this.cancel(key);
    }
    for (const job of this.jobs.values())
      if (now - job.sent > ATTACHMENT_DEADLINE_MS)
        throw this.failure(new Error('[ai worker] query deadline exceeded'));
  }
  run<T>(
    actor: number,
    kind: string,
    fn: () => T,
    origin: Vector3 | null = null
  ): T | typeof NAV_PENDING | typeof NAV_CANCELLED {
    if (this.error) throw this.error;
    if (this.current) throw new Error('[ai worker] nested planning scope');
    if (this.paused) return NAV_PENDING;
    if (!this.ready) return NAV_PENDING;
    const key = `${actor}:${kind}`;
    let scope = this.scopes.get(key);
    if (!scope) {
      scope = {
        actor,
        proofs: new Map(),
        waiting: false,
        lastFrame: this.frame,
        pending: false,
        unsent: [],
        used: new Set(),
      };
      this.scopes.set(key, scope);
    }
    // Do not chase a moving origin forever. The request is superseded, not
    // physically impossible. Callers retain their action and normal retry policy.
    const previous = scope.waitOrigin;
    if (
      scope.waiting &&
      previous &&
      (!origin || previous[0] !== origin.x || previous[1] !== origin.y || previous[2] !== origin.z)
    ) {
      this.cancel(key);
      return NAV_CANCELLED;
    }
    if (!scope.waiting) scope.waitOrigin = null;
    scope.origin = origin;
    scope.lastFrame = this.frame;
    scope.pending = false;
    scope.unsent.length = 0;
    scope.used.clear();
    this.current = scope;
    let value;
    try {
      value = fn();
    } catch (error) {
      this.cancel(key);
      throw error;
    } finally {
      this.current = null;
    }
    const obsolete = [];
    for (const [id, job] of this.jobs)
      if (job.scope === scope && !scope.used.has(id)) {
        obsolete.push(id);
        this.jobs.delete(id);
        scope.proofs.delete(job.identity);
      }
    if (obsolete.length) this.send({ type: 'cancel', ids: obsolete });
    if (scope.unsent.length) this.send({ type: 'queries', jobs: scope.unsent });
    // fn() may have queued requests.
    if (scope.pending) {
      scope.waiting = true;
      return NAV_PENDING;
    }
    scope.waiting = false;
    return value;
  }
  request(
    from: Vector3Like,
    to: Vector3Like,
    radius: number,
    height: number,
    maxSteps: number,
    immediate: (() => boolean | null) | null = null
  ): boolean {
    const key = [from.x, from.y, from.z, to.x, to.y, to.z, radius, height, maxSteps];
    return this.submit(key, from, immediate);
  }
  // Static full ladder proof; no immediate/main-thread motor fallback.
  checkLadder(
    descriptor: LadderDescriptor,
    direction: LadderDirection,
    foot: Vector3Like,
    cursor: Readonly<LadderCursor>,
    radius: number,
    height: number
  ): boolean {
    // Copy the live foot and cursor: the key outlives this call.
    const key: LadderQuery = {
      descriptor,
      direction,
      foot: { x: foot.x, y: foot.y, z: foot.z },
      cursor: { ...cursor },
      radius,
      height,
    };
    return this.submit(key, foot);
  }
  submit(
    key: QueryKey,
    from: Vector3Like,
    immediate: (() => boolean | null) | null = null
  ): boolean {
    const scope = this.current;
    if (!scope) throw new Error('[ai worker] query outside planning scope');
    const identity = queryIdentity(key),
      known = this.proofs.get(identity),
      proof = scope.proofs.get(identity);
    if (known !== undefined) return known;
    if (!proof && immediate) {
      const value = immediate();
      if (value !== null) {
        this.remember(identity, value);
        return value;
      }
    }
    scope.pending = true;
    if (from === scope.origin) scope.waitOrigin = [from.x, from.y, from.z];
    if (proof) {
      scope.used.add(proof.id);
      return false;
    }
    if (this.jobs.size >= MAX_JOBS) return false;
    const id = ++this.nextId,
      job = {
        id,
        key,
        identity,
        scope,
        sent: performance.now(),
      };
    scope.proofs.set(identity, { id });
    this.jobs.set(id, job);
    scope.used.add(id);
    scope.unsent.push({ id, key, actor: scope.actor });
    return false;
  }
  receive(message: Extract<WorkerMessage, { type: 'result' }>): void {
    if (this.disposed || this.error) return;
    const job = this.jobs.get(message.id);
    if (!job) return;
    this.jobs.delete(job.id);
    job.scope.proofs.delete(job.identity);
    this.remember(job.identity, message.value);
  }
  remember(key: string, value: boolean): void {
    if (this.proofs.size === MAX_PROOFS && !this.proofs.has(key)) {
      const first = this.proofs.keys().next().value;
      if (first !== undefined) this.proofs.delete(first);
    }
    this.proofs.set(key, value);
  }
  cancel(key: string): void {
    const scope = this.scopes.get(key);
    if (!scope) return;
    const ids = [];
    for (const [id, job] of this.jobs)
      if (job.scope === scope) {
        ids.push(id);
        this.jobs.delete(id);
      }
    if (ids.length && this.connection) this.send({ type: 'cancel', ids });
    this.scopes.delete(key);
  }
  failure(error: unknown): Error {
    this.error ??= error instanceof Error ? error : new Error(String(error));
    this.closeConnection();
    this.clear();
    return this.error;
  }
  clear(): void {
    for (const key of this.scopes.keys()) this.cancel(key);
    this.proofs.clear();
  }
  dispose(): void {
    this.disposed = true;
    this.closeConnection();
    this.clear();
  }
}
