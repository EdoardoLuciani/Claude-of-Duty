import * as THREE from 'three';

import { STATE } from './agent-state.ts';
import type { Agent } from './agent.ts';
import { INFANTRY } from './capabilities.ts';
import type { SurfaceNav } from './nav.ts';

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

/** Notices a soldier making no progress and moves it: a sidestep first, then an unseen rollback. */
export class StuckRecovery {
  stuckTimer: number = 0;
  stuckHits: number = 0;
  noProgressTime: number = 0;
  readonly progressPos: THREE.Vector3;
  outcome: string | null = null;
  attempts: number = 0;
  active: boolean = false;
  private time: number = 0;
  wait: number = 0;
  noRouteTime: number = 0;
  count: number = 0;
  readonly origin: THREE.Vector3;
  readonly safePosition: THREE.Vector3;
  private safeNav: SurfaceNav | null = null;
  safeSurface: number = 0;
  private safeVersion: number = -1;
  relocations: number = 0;
  lastRollback: { t: number; from: THREE.Vector3Tuple; to: THREE.Vector3Tuple } | null = null;

  constructor(private readonly agent: Agent) {
    this.progressPos = agent.position.clone();
    this.origin = agent.position.clone();
    this.safePosition = agent.position.clone();
  }

  /** Bounded, physically executable local steps. Never snap across a seam. */
  sidestep(out: THREE.Vector3): THREE.Vector3 | null {
    const { agent } = this;
    const grid = agent.ai.grid;
    if (!grid) return null;
    const start = grid.project(agent.position, _v2);
    const heading =
      agent.locomotion.steer.lengthSq() > 0.01
        ? Math.atan2(agent.locomotion.steer.x, agent.locomotion.steer.z)
        : agent.yaw;
    const side = agent.id % 2 ? 1 : -1;
    for (let i = 0; i < 8; i++) {
      const angle = heading + side * (Math.PI / 2 + (i * Math.PI) / 4);
      const goal = grid.sampleGround(
        agent.position.x + Math.sin(angle) * INFANTRY.recoveryDistance,
        agent.position.z + Math.cos(angle) * INFANTRY.recoveryDistance,
        agent.position.y,
        out
      );
      if (!goal || (start && grid.components.get(start) !== grid.components.get(goal))) continue;
      if (Math.hypot(out.x - agent.position.x, out.z - agent.position.z) < 0.4) continue;
      if (grid.canAttach(agent.position, out)) return out;
    }
    return null;
  }

  rememberSafePosition(): void {
    const { agent } = this;
    if (agent.climb.live) return;
    const grid = agent.ai.grid;
    if (!grid || !agent.grounded || this.count > 0 || this.active || agent.vault.active) return;
    if (
      this.safeSurface &&
      agent.position.distanceToSquared(this.safePosition) < (INFANTRY.recoveryDistance * 2) ** 2
    )
      return;
    if (!grid.canStand(agent.position, agent.radius, agent.height)) return;
    const ref = grid.project(agent.position, _v2);
    if (
      !ref ||
      (this.safeSurface &&
        (this.safeNav !== grid ||
          grid.components.get(ref) !== grid.components.get(this.safeSurface)))
    )
      return;
    this.safePosition.copy(agent.position);
    this.safeSurface = ref;
    this.safeNav = grid;
    this.safeVersion = grid.physics.staticWorld.version;
  }

  private rollback(): boolean {
    const { agent } = this;
    if (agent.climb.live) return false;
    const grid = agent.ai.grid;
    // A rebuilt collision scene invalidates the checkpoint. Surface overlap
    // alone cannot prove a capsule isn't wholly enclosed by a new solid.
    if (
      !grid ||
      !this.safeSurface ||
      this.safeNav !== grid ||
      !agent.controller ||
      this.safeVersion !== grid.physics.staticWorld.version ||
      agent.position.distanceToSquared(this.safePosition) < 0.25 ||
      !agent.ai.canRollback(agent, this.safePosition) ||
      !grid.canStand(this.safePosition, agent.radius, agent.height)
    )
      return false;
    const ref = grid.project(this.safePosition, _v2);
    if (!ref || grid.components.get(ref) !== grid.components.get(this.safeSurface)) return false;
    // Exceptional, explicitly recorded repositioning. Never normal traversal.
    const from = agent.position.toArray();
    agent.controller.teleport(this.safePosition.x, this.safePosition.y, this.safePosition.z);
    agent.position.copy(agent.controller.position);
    this.lastRollback = { t: agent.ctx.time.elapsed, from, to: agent.position.toArray() };
    agent.velocity.set(0, 0, 0);
    agent.speed = 0;
    agent.grounded = agent.controller.grounded;
    agent.peek.end();
    agent.releaseCover();
    this.count = 0;
    this.relocations++;
    this.outcome = 'relocated';
    this.progressPos.copy(agent.position);
    agent.travel.goTo(agent.travel.pendingDest);
    return true;
  }

  /** The soldier physically got somewhere: past failures no longer count against it. */
  clearFailures(): void {
    this.count = this.agent.patrol.failStreak = 0;
  }

  /** Watch from the current position afresh, on whatever surface it now stands. */
  restart(): void {
    this.safeSurface = 0;
    this.safeNav = null;
    this.progressPos.copy(this.agent.position);
    this.noProgressTime = this.noRouteTime = this.stuckTimer = this.stuckHits = 0;
    this.clearFailures();
    this.rememberSafePosition();
  }

  /** Report each step: a soldier walking into something repaths first, then recovers. */
  noteStep(blocked: boolean, dt: number): void {
    const { travel } = this.agent;
    if (!blocked) {
      this.stuckTimer = this.stuckHits = 0;
      return;
    }
    this.stuckTimer += dt;
    if (this.stuckTimer <= 1.1) return;
    this.stuckTimer = 0;
    travel.repathTimer = 0;
    this.stuckHits++;
    if (this.stuckHits >= 2) this.start();
    else if (travel.hasMoveTarget && !this.active) travel.goTo(travel.moveTarget);
  }

  start(): void {
    const { agent } = this;
    if (agent.climb.live) return;
    if (this.active || agent.travel.pathPending || this.wait > 0 || agent.vault.active) return;
    if (!this.count) this.origin.copy(agent.position);
    this.count++;
    this.attempts++;
    this.wait = INFANTRY.recoveryTimeout;
    this.stuckTimer = this.stuckHits = this.noProgressTime = this.noRouteTime = 0;
    if (this.count > INFANTRY.recoveryAttempts) {
      if (this.rollback()) return;
      // Stop retrying an unexecutable objective. The brain may choose another;
      // stranded actors keep the bounded watchdog, including visibility checks.
      this.outcome = 'failed';
      agent.travel.failExecution();
      return;
    }
    const p = this.sidestep(_v);
    this.outcome = p ? 'moving' : 'blocked';
    if (!p) return;
    agent.peek.end();
    // Keep the failed objective's owner through both successful and blocked sidesteps.
    agent.travel.stepTo(p, agent.travel.pathObjective);
    this.active = true;
    this.time = 0;
    agent.desiredSpeed = 1.5;
    agent.crouch = false;
  }

  /** Include failed starts with no remaining movement target in the watchdog. */
  update(dt: number): void {
    const { agent } = this;
    if (agent.climb.live) return;
    this.wait = Math.max(0, this.wait - dt);
    if (agent.vault.active) return;
    if (agent.combat.engaging) {
      this.noProgressTime = this.noRouteTime = 0;
      return;
    }
    if (
      this.count > 0 &&
      !this.active &&
      agent.position.distanceToSquared(this.origin) >= INFANTRY.recoveryResetDistance ** 2
    )
      this.clearFailures();
    if (!this.safeSurface || agent.position.distanceToSquared(this.progressPos) >= 0.25)
      this.rememberSafePosition();
    if (this.active) {
      this.time += dt;
      if (!agent.travel.hasMoveTarget || this.time >= INFANTRY.recoveryTimeout) {
        this.outcome =
          agent.position.distanceTo(agent.travel.moveTarget) < 0.25 ? 'arrived' : 'blocked';
        this.active = false;
        agent.travel.hasMoveTarget = false;
        agent.travel.pathLen = 0;
        this.wait = INFANTRY.recoveryTimeout;
        // A sidestep is not arrival at (or failure of) the original objective.
        if (this.outcome === 'arrived') agent.travel.goTo(agent.travel.pendingDest);
      }
      return;
    }
    const stranded =
      agent.state !== STATE.IDLE &&
      !agent.travel.hasMoveTarget &&
      agent.travel.pathObjective !== 'local' &&
      (agent.travel.pathReason === 'start-attachment' ||
        agent.travel.pathReason === 'disconnected' ||
        agent.travel.pathReason === 'execution-blocked');
    if (!stranded) this.noRouteTime = 0;
    else if (!agent.travel.pathPending) this.noRouteTime += dt;
    if (agent.position.distanceToSquared(this.progressPos) >= 0.25) {
      this.noProgressTime = 0;
      this.progressPos.copy(agent.position);
    } else if (agent.travel.hasMoveTarget && agent.desiredSpeed > 0.5) {
      // Consuming a corner or briefly waiting for steering must not erase a
      // sustained stall. Actual displacement, not nominal speed, is progress.
      this.noProgressTime += dt;
    } else if (!agent.travel.pathPending) this.noProgressTime = 0;
    if (
      this.noProgressTime >= INFANTRY.recoveryTimeout ||
      this.noRouteTime >= INFANTRY.recoveryTimeout
    ) {
      this.start();
      this.progressPos.copy(agent.position);
    }
  }
}
