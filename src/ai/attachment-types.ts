import type { Vector3, Vector3Like } from 'three';

import type { CharacterController } from '../physics/character.ts';
import type { QuerySnapshot } from '../physics/query-snapshot.ts';
import type { LadderDescriptor, LadderDirection, LadderCursor } from './ladder.ts';

export interface AttachmentOracle {
  physics: {
    gravity: number;
    MASK: { CHARACTER: number };
    checkCapsule(a: Vector3Like, b: Vector3Like, radius: number, mask: number): boolean;
  };
  _p0: Vector3;
  _p1: Vector3;
  _probe: CharacterController | null;
  stats: { endpointChecks: number; repeatedStates?: number; savedMoves?: number };
  repeatState?: boolean;
  canStand(p: Vector3Like, radius?: number, height?: number): boolean;
}
export function instrument<This, Args extends unknown[], Result>(
  original: (this: This, ...args: Args) => Result,
  stat: QueryCost
): (this: This, ...args: Args) => Result {
  return function (...args: Args): Result {
    stat.calls++;
    const start = stat.ms === null ? 0 : performance.now();
    try {
      return original.apply(this, args);
    } finally {
      if (stat.ms !== null) stat.ms += performance.now() - start;
    }
  };
}
export type LadderQueryOptions = Pick<ControllerSettings, 'radius' | 'height'> & {
  maxMoves: number;
} & Partial<Omit<ControllerSettings, 'radius' | 'height'>>;
export interface LadderQuery extends ControllerSettings {
  kind: 'ladder';
  descriptor: LadderDescriptor;
  direction: LadderDirection;
  maxMoves: number;
  cursor: LadderCursor;
  foot: Vector3Like;
}
export type QueryKey = number[] | LadderQuery;
const signed = (n: number): string => (Object.is(n, -0) ? '-0' : String(n));
/** Proof cache key: every field that affects the result, independent of object field order. */
export function queryIdentity(key: QueryKey): string {
  if (Array.isArray(key)) return key.join(',');
  const { descriptor: d, foot, cursor: c } = key,
    [p0, p1, p2, p3] = d.points;
  // prettier-ignore
  const values = [
    d.id, d.volumeIndex, d.radius, d.normal.x, d.normal.y, d.normal.z,
    p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z,
    foot.x, foot.y, foot.z, c.segment, c.distance, c.moves, c.pendingTime,
    key.maxMoves, key.radius, key.height, key.stepHeight, key.snapDistance,
    key.slopeLimit, key.maxIterations, key.mask,
  ];
  return `${key.direction},${String(key.enabled)},${values.map(signed).join(',')}`;
}
interface QueryRequest {
  id: number;
  key: QueryKey;
  actor: number;
}
export interface QueuedQuery extends QueryRequest {
  queuedAt: number;
}
export interface PlanningScope {
  actor: number;
  kind: string;
  proofs: Map<string, { id: number }>;
  started: number;
  frame: number;
  waiting: boolean;
  waitOrigin?: number[] | null;
  gapFrames: number;
  attempts: number;
  origin?: Vector3 | null;
  lastFrame: number;
  pending: boolean;
  cancelled?: boolean;
  unsent: QueryRequest[];
  used: Set<number>;
}
export interface PlanningJob {
  id: number;
  key: QueryKey;
  identity: string;
  scope: PlanningScope;
  frame: number;
  sent: number;
  generation: number;
}
export interface QueryCost {
  calls: number;
  ms: number | null;
}
export type QueryCosts = Record<string, QueryCost>;
export type QuerySample =
  | {
      type: 'query';
      actor: number | null;
      kind: string | null;
      frame: number | null;
      key?: QueryKey | null | undefined;
      ms: number;
      roundTripMs: number | null;
      queueMs: number | null;
      moves: number;
    }
  | {
      type: 'decision';
      actor: number;
      kind: string;
      frame: number;
      ms: number;
      frames: number;
      attempts: number;
      gapFrames: number;
    };
type ControllerSettings = Pick<
  CharacterController,
  | 'radius'
  | 'height'
  | 'stepHeight'
  | 'slopeLimit'
  | 'snapDistance'
  | 'maxIterations'
  | 'mask'
  | 'enabled'
>;
export interface InitMessage {
  type: 'init';
  world: QuerySnapshot;
  controller: ControllerSettings;
  gravity: number;
  mask: { CHARACTER: number };
  profile: boolean;
  repeatState: boolean;
}
export type ClientMessage =
  | InitMessage
  | { type: 'queries'; jobs: QueryRequest[] }
  | { type: 'cancel'; ids: number[] };
export type WorkerMessage =
  | { type: 'ready' }
  | { type: 'error'; message: string }
  | {
      type: 'result';
      id: number;
      value: boolean;
      ms: number;
      moves: number;
      repeatedStates?: number | undefined;
      savedMoves?: number | undefined;
      queueMs?: number | undefined;
      costs?: QueryCosts | null;
    };
