import * as THREE from 'three';

import { makeHitRecord } from '../physics/math.ts';
import type { Agent } from './agent.ts';
import { NAV_CANCELLED, NAV_PENDING } from './attachment-queries.ts';
import { LADDER, LadderMotor, ladderPhase, ladderTraversalPoint } from './ladder.ts';
import type { LadderCursor, LadderDescriptor } from './ladder.ts';
import type { NavLadderStep, SurfaceNav } from './nav.ts';
import { PATH_FAIL_WAIT, PATH_FAIL_WAIT_MAX } from './tuning.ts';

interface LiveLadder {
  step: NavLadderStep;
  descriptor: LadderDescriptor;
  nav: SurfaceNav;
  motor: LadderMotor | null;
  cursor: LadderCursor;
  travel: number;
  retry: number;
  wait: number;
  claimed: boolean;
  deferred: boolean;
  aligned: boolean;
  finished: boolean;
  hold: THREE.Vector3 | null;
  status: 'approach' | 'waiting' | 'proof' | 'climbing' | 'blocked';
}

/** Claims a ladder, aligns with it, climbs, and clears the landing for the next soldier. */
export class LadderClimb {
  live: LiveLadder | null = null;
  private readonly hit = makeHitRecord();
  private readonly span = [new THREE.Vector3(), new THREE.Vector3()] as const;

  constructor(private readonly agent: Agent) {}

  /** Leave walking and combat for the ladder `step` of the current route. */
  begin(step: NavLadderStep, descriptor: LadderDescriptor, nav: SurfaceNav): void {
    const { agent } = this;
    this.live = {
      step,
      descriptor,
      nav,
      motor: null,
      cursor: { segment: 0, distance: 0, moves: 0, pendingTime: 0 },
      travel: 0,
      retry: 0,
      wait: 0,
      claimed: false,
      deferred: false,
      aligned: false,
      finished: false,
      hold: null,
      status: 'approach',
    };
    agent.peek.end();
    agent.releaseCover();
    agent.combat.engaging = false;
    agent.recovery.active = false;
    agent.travel.pathPending = false;
  }

  release(): void {
    const { agent } = this;
    const l = this.live;
    if (!l) return;
    l.motor?.cancel();
    l.nav.worker?.cancel(`${agent.id}:ladder`);
    agent.ai.releaseLadder(agent);
    this.live = null;
    agent.animator.setClimb(false, 0, 'up', 'align');
  }

  /** Never infer a resume from a failed motor's stale cursor. */
  private resumeCursor(l: LiveLadder): boolean {
    const { agent } = this;
    const c = agent.controller;
    if (!c) return false;
    for (let segment = 0; segment < 3; segment++) {
      const a = ladderTraversalPoint(l.descriptor, l.step.direction, segment),
        b = ladderTraversalPoint(l.descriptor, l.step.direction, segment + 1);
      const dx = b.x - a.x,
        dy = b.y - a.y,
        dz = b.z - a.z;
      const span = Math.hypot(dx, dy, dz),
        p = c.position;
      const distance = ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / span;
      if (distance < 0 || distance > span) continue;
      if (
        Math.hypot(
          p.x - a.x - (dx * distance) / span,
          p.y - a.y - (dy * distance) / span,
          p.z - a.z - (dz * distance) / span
        ) > 1e-6
      )
        continue;
      l.cursor = { segment, distance, pendingTime: 0, moves: 0 };
      return true;
    }
    return false;
  }

  private supported(
    x = this.agent.controller!.position.x,
    y = this.agent.controller!.position.y,
    z = this.agent.controller!.position.z
  ): boolean {
    const { agent } = this;
    const c = agent.controller;
    if (!c) return false;
    return (
      c.world.overlapCapsule(
        x,
        y + c.radius,
        z,
        x,
        y + c.height - c.radius,
        z,
        c.radius,
        c.mask,
        0
      ) === 0 &&
      c.world.sweepCapsule(
        x,
        y + c.radius,
        z,
        x,
        y + c.height - c.radius,
        z,
        c.radius,
        0,
        -1,
        0,
        LADDER.supportDistance,
        c.mask,
        this.hit
      ) &&
      this.hit.ny >= c.cosSlope
    );
  }

  /** Supported landing motion only; the shaft still belongs exclusively to LadderMotor. */
  private landingClear(to: THREE.Vector3): boolean {
    const { agent } = this;
    const c = agent.controller!,
      p = c.position;
    const dx = to.x - p.x,
      dy = to.y - p.y,
      dz = to.z - p.z;
    const distance = Math.hypot(dx, dy, dz);
    if (distance > 2.5 || !this.supported()) return false;
    this.span[0].copy(p);
    this.span[1].copy(to);
    if (!agent.ai.capsulePathClear(agent, this.span)) return false;
    if (
      distance > 1e-6 &&
      c.world.sweepCapsule(
        p.x,
        c.p0y,
        p.z,
        p.x,
        c.p1y,
        p.z,
        c.radius,
        dx / distance,
        dy / distance,
        dz / distance,
        distance,
        c.mask,
        this.hit
      )
    )
      return false;
    const samples = Math.max(1, Math.ceil(distance / 0.08));
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      if (!this.supported(p.x + dx * t, p.y + dy * t, p.z + dz * t)) return false;
    }
    return true;
  }

  private moveLanding(to: THREE.Vector3, dt: number): boolean {
    const { agent } = this;
    const c = agent.controller!,
      p = c.position;
    const dx = to.x - p.x,
      dy = to.y - p.y,
      dz = to.z - p.z;
    const distance = Math.hypot(dx, dy, dz);
    if (distance <= 1e-6) return true;
    if (!this.landingClear(to)) return false;
    const step = c.stepHeight,
      snap = c.snapDistance,
      y = p.y;
    c.stepHeight = c.snapDistance = 0;
    try {
      const t = Math.min(1, (1.5 * Math.min(dt, 0.1)) / distance);
      c.move(dx * t, dy * t, dz * t);
    } finally {
      c.stepHeight = step;
      c.snapDistance = snap;
    }
    this.live!.travel += Math.abs(c.position.y - y);
    agent.position.copy(c.position);
    agent.grounded = c.grounded;
    return agent.position.distanceTo(to) <= 1e-6;
  }

  private findHold(l: LiveLadder): THREE.Vector3 | null {
    const { agent } = this;
    const p = l.descriptor.points[(l.step.direction === 'up') !== l.finished ? 0 : 3];
    const { x, z } = l.descriptor.normal;
    const to = this.span[1];
    // Wait farther out than an exiting owner, leaving room for both on narrow landings.
    for (const distance of l.finished ? [1, 0.8] : [2, 1.6]) {
      for (const inset of [0, -0.4, 0.4, 0.8, 1.2]) {
        for (let side = 0; side < 3; side++) {
          const dx = side === 0 ? z : side === 1 ? -z : x;
          const dz = side === 0 ? -x : side === 1 ? x : z;
          to.set(
            p.x + dx * distance + x * inset,
            agent.position.y,
            p.z + dz * distance + z * inset
          );
          if (agent.ai.ladderHoldingClear(agent, l.descriptor, to) && this.landingClear(to))
            return to.clone();
        }
      }
    }
    return null;
  }

  private finish(l: LiveLadder): void {
    const { agent } = this;
    agent.travel.pathIndex = l.step.exitIndex + 1;
    this.release();
    agent.recovery.safeSurface = 0;
    agent.recovery.safeNav = null;
    agent.recovery.progressPos.copy(agent.position);
    agent.recovery.noProgressTime =
      agent.recovery.noRouteTime =
      agent.recovery.stuckTimer =
      agent.recovery.stuckHits =
        0;
    agent.recovery.count = agent.patrol.failStreak = 0;
    agent.navStart.nav = agent.navGoal.nav = null;
    agent.recovery.rememberSafePosition();
    agent.travel.hasMoveTarget = agent.travel.pathIndex < agent.travel.pathLen;
    agent.travel.repathTimer = 0;
    if (l.deferred) agent.travel.goTo(agent.travel.pendingDest);
  }

  private pose(l: LiveLadder): void {
    const { agent } = this;
    agent.animator.setClimb(
      !l.hold && !l.finished,
      l.travel,
      l.step.direction,
      l.motor?.phase ?? ladderPhase(l.cursor.segment)
    );
  }

  update(dt: number): void {
    const { agent } = this;
    const l = this.live,
      c = agent.controller;
    if (!l || !c || dt <= 0) return;
    agent.targetVisible = false;
    agent.targetSample = -1;
    agent.position.copy(c.position);
    agent.wantFire = false;
    agent.aimWeight = 0;
    agent.crouch = false;
    agent.speed = agent.desiredSpeed = 0;
    agent.velocity.set(0, 0, 0);
    agent.rifle.fireBlock = 'ladder';
    agent.combatAction = 'ladder';
    agent.yaw = agent.targetYaw = Math.atan2(-l.descriptor.normal.x, -l.descriptor.normal.z);
    this.pose(l);
    // A replacement navigator cannot authorize this retained route/descriptor.
    if (
      agent.ai.grid !== l.nav ||
      c.world !== l.nav.physics.staticWorld ||
      c.world.dirty ||
      !c.world.nodeCount ||
      !c.world.triCount
    ) {
      l.motor?.cancel();
      l.nav.worker?.cancel(`${agent.id}:ladder`);
      l.status = 'blocked';
      return;
    }
    l.retry = Math.max(0, l.retry - dt);
    if (l.finished) {
      l.status = 'waiting';
      if (!agent.ai.ladderBusy(agent, l.descriptor)) {
        const exit = this.span[1].copy(l.descriptor.points[l.step.direction === 'up' ? 3 : 0]);
        if (!l.hold || this.moveLanding(exit, dt)) this.finish(l);
        return;
      }
      if (!l.hold) {
        if (l.retry > 0) return;
        l.hold = this.findHold(l);
        l.retry = PATH_FAIL_WAIT;
      }
      l.deferred = true;
      if (!l.hold || !this.moveLanding(l.hold, dt)) return;
      if (l.claimed) {
        agent.ai.releaseLadder(agent);
        l.claimed = false;
      }
      return;
    }
    if (l.hold && !this.moveLanding(l.hold, dt)) return;
    if (!l.claimed) {
      if (l.retry > 0) return;
      l.retry = PATH_FAIL_WAIT;
      if (!agent.ai.claimLadder(agent, l.descriptor)) {
        l.status = 'waiting';
        if (
          !l.hold &&
          agent.ai.ladderBusy(agent, l.descriptor) &&
          !agent.ai.ladderHoldingClear(agent, l.descriptor, agent.position)
        ) {
          l.hold = this.findHold(l);
          if (!l.hold) {
            // Unmounted and supported: abandon this approach, never strand a shaft owner.
            this.release();
            agent.travel.stop();
            agent.patrol.noteRouteFailure();
            agent.recovery.wait = PATH_FAIL_WAIT;
          }
        }
        return;
      }
      l.hold = null;
      l.claimed = true;
      l.status = 'approach';
      l.retry = 0;
    }
    // Live height-aware occupancy covers the whole corridor before each synchronous
    // bounded native-motor batch (and each fine-alignment move).
    // No time is fed to the motor while blocked; cursor and pose remain frozen.
    if (!agent.ai.ladderClear(agent, l.descriptor)) {
      l.wait = Math.min(PATH_FAIL_WAIT_MAX, l.wait + dt);
      if (l.wait >= PATH_FAIL_WAIT_MAX) l.status = 'blocked';
      return;
    }
    l.wait = 0;
    if (!l.motor && !l.aligned) {
      if (l.retry > 0) return;
      c.setHeight(agent.height);
      if (c.height !== agent.height || !this.supported()) {
        l.status = 'blocked';
        l.retry = PATH_FAIL_WAIT;
        return;
      }
      const p = l.descriptor.points[l.step.direction === 'up' ? 0 : 3];
      const dx = p.x - c.position.x,
        dy = p.y - c.position.y,
        dz = p.z - c.position.z;
      const distance = Math.hypot(dx, dy, dz);
      if (distance > 1e-6) {
        this.span[1].copy(p);
        this.moveLanding(this.span[1], dt);
        if (agent.position.distanceTo(this.span[1]) >= distance - 1e-9) l.retry = PATH_FAIL_WAIT;
        this.pose(l);
        return;
      }
      l.aligned = true;
      l.status = 'proof';
    }
    if (l.motor?.status === 'active') {
      const y = c.position.y,
        status = l.motor.advance(dt);
      l.travel += Math.abs(c.position.y - y);
      agent.position.copy(c.position);
      agent.grounded = c.grounded;
      this.pose(l);
      if (status === 'complete') {
        l.finished = true;
        if (!agent.ai.ladderBusy(agent, l.descriptor)) this.finish(l);
        return;
      }
      if (status === 'active') {
        l.status = 'climbing';
        return;
      }
      l.cursor = { ...l.motor.cursor };
      l.motor = null;
      l.status = 'blocked';
      l.retry = PATH_FAIL_WAIT;
      return;
    }
    if (l.motor) {
      l.cursor = { ...l.motor.cursor };
      l.motor = null;
    }
    if (l.retry > 0) return;
    l.retry = PATH_FAIL_WAIT;
    // Fresh full-budget proof from actual foot, exact geometry and current
    // settings. Off-trajectory native failures remain explicitly fail-closed.
    if (!this.resumeCursor(l)) {
      l.status = 'blocked';
      return;
    }
    const worker = l.nav.worker;
    if (!worker || c.height !== agent.height) {
      l.status = 'blocked';
      return;
    }
    const result = worker.run(
      agent.id,
      'ladder',
      (): boolean =>
        worker.checkLadder(l.descriptor, l.step.direction, agent.position, l.cursor, {
          radius: c.radius,
          height: c.height,
          stepHeight: c.stepHeight,
          snapDistance: c.snapDistance,
          slopeLimit: c.slopeLimit,
          maxIterations: c.maxIterations,
          mask: c.mask,
          enabled: c.enabled,
        }),
      agent.position
    );
    if (result === NAV_PENDING || result === NAV_CANCELLED) {
      l.status = 'proof';
      return;
    }
    if (!result) {
      l.status = 'blocked';
      return;
    }
    l.motor = new LadderMotor(c, l.descriptor, l.step.direction, l.cursor);
    l.status = l.motor.status === 'active' ? 'climbing' : 'blocked';
    this.pose(l);
  }
}
