import type { Vector3, Vector3Like } from 'three';

import type { CharacterController } from '../physics/character.ts';
import type { QuerySnapshot } from '../physics/query-snapshot.ts';
import type { LadderCursor, LadderDescriptor, LadderDirection } from './ladder.ts';

export interface AttachmentOracle {
  physics: {
    gravity: number;
    MASK: { CHARACTER: number };
    checkCapsule(a: Vector3Like, b: Vector3Like, radius: number, mask: number): boolean;
  };
  _p0: Vector3;
  _p1: Vector3;
  _probe: CharacterController | null;
  canStand(p: Vector3Like, radius?: number, height?: number): boolean;
}
export interface LadderQuery {
  descriptor: LadderDescriptor;
  direction: LadderDirection;
  cursor: LadderCursor;
  foot: Vector3Like;
  radius: number;
  height: number;
}
export type QueryKey = number[] | LadderQuery;
/** Proof cache key: every field that affects the result, independent of object field order. */
export function queryIdentity(key: QueryKey): string {
  if (Array.isArray(key)) return key.join(',');
  const { descriptor, foot, cursor: c } = key;
  // prettier-ignore
  return [
    key.direction, descriptor.id, foot.x, foot.y, foot.z,
    c.segment, c.distance, c.moves, c.pendingTime, key.radius, key.height,
  ].join(',');
}
export interface QueryRequest {
  id: number;
  key: QueryKey;
  actor: number;
}
export interface PlanningScope {
  actor: number;
  proofs: Map<string, { id: number }>;
  waiting: boolean;
  waitOrigin?: number[] | null;
  origin?: Vector3 | null;
  lastFrame: number;
  pending: boolean;
  unsent: QueryRequest[];
  used: Set<number>;
}
export interface PlanningJob {
  id: number;
  key: QueryKey;
  identity: string;
  scope: PlanningScope;
  sent: number;
}
export interface InitMessage {
  type: 'init';
  world: QuerySnapshot;
  controller: Pick<
    CharacterController,
    'radius' | 'height' | 'stepHeight' | 'slopeLimit' | 'snapDistance'
  >;
  gravity: number;
}
export type ClientMessage =
  InitMessage | { type: 'queries'; jobs: QueryRequest[] } | { type: 'cancel'; ids: number[] };
export type WorkerMessage =
  | { type: 'ready' }
  | { type: 'error'; message: string }
  | { type: 'result'; id: number; value: boolean };
