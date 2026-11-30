import type { Vector3, Vector3Like } from 'three';

import type { CharacterController } from '../physics/character.ts';
import type { QuerySnapshot } from '../physics/query-snapshot.ts';
import type { LADDER_MOTOR_VERSION } from './ladder.ts';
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
  motorVersion: typeof LADDER_MOTOR_VERSION;
  descriptor: LadderDescriptor;
  direction: LadderDirection;
  maxMoves: number;
  cursor: LadderCursor;
  foot: Vector3Like;
}
export type QueryKey = number[] | LadderQuery;
// Upper bound on controller iterations for one ladder proof.
export const LADDER_QUERY_MAX_ITERATIONS = 32;
export function queryIdentity(key: QueryKey): string {
  return Array.isArray(key)
    ? key.join(',')
    : JSON.stringify(key, (_name, value: unknown): unknown =>
        typeof value === 'number' && Object.is(value, -0) ? '-0' : value
      );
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
