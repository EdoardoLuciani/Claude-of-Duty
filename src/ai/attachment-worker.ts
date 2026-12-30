import * as THREE from 'three';
import type { Vector3Like } from 'three';

import { CharacterController } from '../physics/character.ts';
import { restoreSnapshot } from '../physics/query-snapshot.ts';
import { MASK } from '../physics/surfaces.ts';
import type {
  AttachmentOracle,
  ClientMessage,
  LadderQuery,
  QueryRequest,
  WorkerMessage,
} from './attachment-types.ts';

// Keep worker globals local: the application tsconfig also includes DOM types.
const post = (message: WorkerMessage): void => self.postMessage(message);
import { canStand, checkAttachment } from './attachment.ts';
import { LADDER, LadderMotor } from './ladder.ts';

let nav: AttachmentOracle | undefined;
let scheduled = false,
  failed = false;
let ladderController: CharacterController | undefined;
function failure(error: unknown): void {
  failed = true;
  queues.clear();
  actors.length = 0;
  post({
    type: 'error',
    message: error instanceof Error ? (error.stack ?? error.message) : String(error),
  });
}
function checkLadder(query: LadderQuery): boolean {
  const c = ladderController!;
  c.radius = query.radius;
  c.height = query.height;
  c.setPosition(query.foot.x, query.foot.y, query.foot.z);
  c.velocity.x = c.velocity.y = c.velocity.z = 0;
  c.grounded = false;
  const motor = new LadderMotor(c, query.descriptor, query.direction, query.cursor);
  try {
    while (motor.status === 'active') motor.advance(LADDER.step);
    return motor.status === 'complete';
  } finally {
    motor.cancel();
  }
}
const queues = new Map<number, QueryRequest[]>();
const actors: number[] = [];
function newQueue(actor: number): QueryRequest[] {
  actors.push(actor);
  return [];
}
const channel = new MessageChannel();
function schedule(): void {
  if (!failed && !scheduled && actors.length) {
    scheduled = true;
    channel.port2.postMessage(0);
  }
}
channel.port1.onmessage = (): void => {
  scheduled = false;
  if (failed) return;
  const actor = actors.shift();
  if (actor === undefined) return;
  const queue = queues.get(actor);
  if (!queue) return;
  const job = queue.shift();
  if (!job || !nav) return;
  if (queue.length) actors.push(actor);
  else queues.delete(actor);
  try {
    const k = job.key;
    const value = Array.isArray(k)
      ? checkAttachment.call(
          nav,
          { x: k[0], y: k[1], z: k[2] },
          { x: k[3], y: k[4], z: k[5] },
          k[6],
          k[7],
          k[8]
        )
      : checkLadder(k);
    if (value === null) throw new Error('[ai worker] incomplete full query');
    post({ type: 'result', id: job.id, value });
  } catch (error) {
    failure(error);
  }
  schedule();
};
self.onmessage = ({ data }: MessageEvent<ClientMessage>): void => {
  if (failed) return;
  try {
    if (data.type === 'init') {
      const world = restoreSnapshot(data.world);
      const controller = new CharacterController(world, data.controller);
      ladderController = new CharacterController(world, data.controller);
      const physics = {
        staticWorld: world,
        gravity: data.gravity,
        MASK,
        checkCapsule: (a: Vector3Like, b: Vector3Like, r: number, mask: number): boolean =>
          world.overlapCapsule(a.x, a.y, a.z, b.x, b.y, b.z, r, mask) === 0,
      };
      nav = {
        physics,
        _probe: controller,
        _p0: new THREE.Vector3(),
        _p1: new THREE.Vector3(),
        canStand,
      };
      post({ type: 'ready' });
    } else if (data.type === 'queries') {
      for (const job of data.jobs) queues.getOrInsertComputed(job.actor, newQueue).push(job);
      schedule();
    } else {
      const ids = new Set(data.ids);
      for (const [actor, jobs] of queues) {
        const remaining = jobs.filter((j): boolean => !ids.has(j.id));
        if (remaining.length) queues.set(actor, remaining);
        else {
          queues.delete(actor);
          actors.splice(actors.indexOf(actor), 1);
        }
      }
    }
  } catch (error) {
    failure(error);
  }
};
