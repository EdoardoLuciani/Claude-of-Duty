import * as THREE from 'three';

import { STATE } from './agent-state.ts';
import type { Agent } from './agent.ts';
import { PATH_FAIL_WAIT, PATH_FAIL_WAIT_MAX } from './tuning.ts';

const PATROL_ALT_MAX = 2;

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

/** Walks a soldier's patrol points, wandering nearby when none can be reached. */
export class Patrol {
  points: THREE.Vector3[] | null;
  index: number = 0;
  wait: number = 0;
  failStreak: number = 0;
  holding: boolean = false;

  constructor(
    private readonly agent: Agent,
    points: THREE.Vector3[] | null
  ) {
    this.points = points;
  }

  /** Walk the patrol; idle when no point can be reached. */
  update(dt: number): void {
    const { agent } = this;
    // a route point whose path is still queued is not a route point reached:
    // taking the next one here would walk the patrol index forward for free
    if (agent.travel.pathPending) {
      agent.desiredSpeed = 1.35;
      return;
    }
    if (this.wait > 0) this.wait -= dt;
    // Only the floor-aware follower may complete an active patrol leg.
    if (agent.travel.hasMoveTarget) {
      agent.desiredSpeed = 1.35;
      return;
    }
    if (this.wait > 0) {
      agent.desiredSpeed = 0;
      return;
    }
    if (this.holding) {
      this.failStreak = 0;
      this.holding = false;
    }
    if (!this.next()) {
      if (!this.points?.length) {
        agent.setState(STATE.IDLE);
        return;
      }
      this.holding = true;
      agent.desiredSpeed = 0;
      agent.travel.hasMoveTarget = false;
      this.wait = PATH_FAIL_WAIT_MAX;
    } else {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- _pickNextPatrol() may queue a path
      agent.desiredSpeed = agent.travel.hasMoveTarget || agent.travel.pathPending ? 1.35 : 0;
    }
  }

  noteRouteFailure(): void {
    const { agent } = this;
    if (agent.travel.pathObjective !== 'patrol') return;
    this.failStreak++;
    this.wait = PATH_FAIL_WAIT;
  }

  /** Next patrol point, then a bounded local wander. False = nothing left. */
  next(): boolean {
    const { agent } = this;
    const pts = this.points;
    const n = pts?.length ?? 0;
    if (!pts || !n) return false;
    const fails = this.failStreak;
    if (fails >= n + PATROL_ALT_MAX) return false;
    if (fails >= n) {
      const alt = this.localPoint(_v2);
      if (!alt) return false;
      agent.travel.goTo(alt);
      return true;
    }
    agent.travel.goTo(pts[this.index++ % n]);
    return true;
  }

  localPoint(out: THREE.Vector3): THREE.Vector3 | null {
    const { agent } = this;
    const grid = agent.ai.grid;
    if (!grid) return null;
    const origin = _v,
      ref = grid.project(agent.position, origin);
    if (!ref) return null;
    const component = grid.components.get(ref);
    for (let tries = 0; tries < 8; tries++) {
      const ang = agent.rng.float() * Math.PI * 2;
      const d = 2.4 + agent.rng.float() * 4;
      const goal = grid.sampleGround(
        origin.x + Math.cos(ang) * d,
        origin.z + Math.sin(ang) * d,
        origin.y,
        out
      );
      if (!goal || grid.components.get(goal) !== component) continue;
      if (Math.hypot(out.x - origin.x, out.z - origin.z) < 1.6) continue;
      return out;
    }
    return null;
  }
}
