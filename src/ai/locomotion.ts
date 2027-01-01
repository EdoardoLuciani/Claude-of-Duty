import * as THREE from 'three';

import { clamp } from '../core/math.ts';
import { EVIDENCE, STATE } from './agent-state.ts';
import type { Agent } from './agent.ts';
import { INFANTRY } from './capabilities.ts';
import type { NavLadderStep } from './nav.ts';
import { TACTICS } from './tuning.ts';

const _v = new THREE.Vector3();
const _stop = new THREE.Vector3();
/** How hard he brakes into the place he is going (m/s²). */
const BRAKING = 7;
/** How hard he pulls up to stop or turn back, and how hard he sets off (m/s²). */
const PULL_UP = 20;
const PUSH_OFF = 12;

/** Steers a soldier along its route, around teammates and through the character controller. */
export class Locomotion {
  steer: THREE.Vector3 = new THREE.Vector3();
  /** Speed the current steering asks for (m/s). */
  private want = 0;
  /** Fastest he can go and still stop where he means to (m/s). */
  private brake = Infinity;
  /** Direction he last moved in. */
  private readonly course = new THREE.Vector3();
  /** Pulling up along `course` before he stops or turns back. */
  private halting = false;

  constructor(private readonly agent: Agent) {}

  update(dt: number): void {
    const { agent } = this;
    if (agent.climb.live) {
      agent.climb.update(dt);
      return;
    }
    if (agent.vault.active) {
      agent.vault.update(dt);
      return;
    }
    const step = this.ladderStep();
    if (step) {
      if (agent.travel.pathPending || dt <= 0) return;
      const nav = agent.ai.grid,
        descriptor = nav.ladders[step.ladderId - 1];
      if (!agent.controller) {
        agent.travel.hasMoveTarget = false;
        return;
      }
      agent.climb.begin(step, descriptor, nav);
      agent.climb.update(dt);
      return;
    }
    const distance = this.followRoute();
    this.avoidTeammates();
    if (this.steer.lengthSq() > 1e-6) this.steer.normalize();
    this.face(dt);
    if (this.pullUp(dt)) {
      this.move(agent.speed * dt, dt);
      return;
    }

    // speed: ease toward the request so starts and stops have weight
    const pace = this.want * (agent.crouch ? 0.42 : 1) * (1 - agent.suppression * 0.25);
    const targetSpeed = Math.min(pace, this.brake) * this.setOff();
    const change = (targetSpeed - agent.speed) * Math.min(1, dt * 7);
    agent.speed += Math.min(change, PUSH_OFF * dt);
    if (agent.speed < 0.05) agent.speed = 0;

    // Dense corners can be closer than one running frame: never overshoot them.
    this.move(Math.min(agent.speed * dt, distance), dt);
  }

  /** A turn costs him speed. To turn back, or with nowhere left to go, he first brakes the way he
   * was going, given the room; `steer` then keeps to that line. */
  private pullUp(dt: number): boolean {
    const { agent, course, steer } = this;
    const lost = steer.lengthSq() === 0;
    // A pending proof needs him to stay where it started.
    if (lost && agent.travel.pathPending && agent.travel.waitingNav) {
      this.halting = false;
      return false;
    }
    const kept = lost ? -1 : course.dot(steer);
    if (kept >= 0) this.halting = false;
    else if (!this.halting && agent.speed > 1) {
      _stop.copy(agent.position).addScaledVector(course, agent.speed ** 2 / (2 * PULL_UP));
      const { x, y, z } = _stop;
      this.halting =
        agent.ai.grid.sampleGround(x, z, y, _stop) !== 0 && y - _stop.y < INFANTRY.stepHeight;
      if (!this.halting) agent.speed = 0;
    }
    if (this.halting) {
      agent.speed -= PULL_UP * dt;
      if (agent.speed > 0) {
        steer.copy(course);
        return true;
      }
      agent.speed = 0;
      this.halting = false;
    } else if (kept < 0.7 && course.lengthSq() > 0) agent.speed *= (1 + Math.max(0, kept)) / 2;
    course.copy(steer);
    return false;
  }

  /** The ladder that starts at the current waypoint, if any. */
  private ladderStep(): NavLadderStep | null {
    const { travel } = this.agent;
    if (!travel.hasMoveTarget) return null;
    for (const step of travel.route.ladderSteps) {
      if (step.entryIndex === travel.pathIndex) return step;
    }
    return null;
  }

  /** Steer at the current waypoint, taking the next on arrival. Returns the distance to it. */
  private followRoute(): number {
    const { agent } = this;
    const wp =
      agent.travel.hasMoveTarget && agent.travel.pathIndex < agent.travel.pathLen
        ? agent.travel.path[agent.travel.pathIndex]
        : null;
    this.steer.set(0, 0, 0);
    this.want = 0;
    this.brake = Infinity;
    let distance = Infinity;

    if (wp) {
      const to = _v.copy(wp).sub(agent.position);
      to.y = 0;
      const d = to.length();
      distance = d;
      const final = agent.travel.pathIndex === agent.travel.pathLen - 1;
      // Descending soldiers must reach the floor, not stop on the last tread.
      const radius = final
        ? agent.cover || agent.recovery.active || agent.travel.pathObjective === 'local'
          ? INFANTRY.precisionRadius
          : INFANTRY.arrivalRadius
        : Math.min(
            INFANTRY.cornerRadius,
            Math.max(0.01, wp.distanceTo(agent.travel.path[agent.travel.pathIndex + 1]) / 2)
          );
      if (d < radius && (!final || Math.abs(wp.y - agent.position.y) <= INFANTRY.arrivalHeight)) {
        agent.travel.pathIndex++;
        if (agent.travel.pathIndex >= agent.travel.pathLen) {
          agent.travel.hasMoveTarget = false;
          if (!agent.recovery.active && agent.travel.pathObjective !== 'local')
            agent.recovery.clearFailures();
        }
      } else if (d > 1e-6) {
        to.multiplyScalar(1 / d);
        this.steer.copy(to);
        this.want = agent.desiredSpeed;
        if (final) this.brake = Math.max(1, Math.sqrt(2 * BRAKING * d));
      }
    }

    // Stop the old path from leaving the pending proof's origin; collision,
    // gravity and emergency local separation remain live.
    if (agent.travel.pathPending && agent.travel.waitingNav) {
      this.want = 0;
      this.steer.set(0, 0, 0);
    }
    return distance;
  }

  /** Push off squadmates and steer around them. */
  private avoidTeammates(): void {
    const { agent } = this;
    const others = agent.ai.agents;
    for (let i = 0; i < others.length; i++) {
      const o = others[i];
      if (o === agent || !o.alive || Math.abs(o.position.y - agent.position.y) > agent.height)
        continue;
      const dx = agent.position.x - o.position.x;
      const dz = agent.position.z - o.position.z;
      const d2 = dx * dx + dz * dz;
      const rr = (agent.radius + o.radius + 0.42) ** 2;
      if (d2 > rr || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      // Yield extra spacing at a blocked doorway, not body-contact separation.
      const yieldSpace =
        (agent.recovery.stuckTimer > INFANTRY.avoidanceYieldAfter ||
          agent.controller?.touchingWall) &&
        d > agent.radius + o.radius;
      const push = (1 - d / Math.sqrt(rr)) * 1.5 * (yieldSpace ? INFANTRY.avoidanceYieldScale : 1);
      this.steer.x += (dx / d) * push;
      this.steer.z += (dz / d) * push;
      // tangential bias breaks head-on deadlocks deterministically
      this.steer.x += (-dz / d) * push * 0.35 * (agent.id % 2 ? 1 : -1);
      this.steer.z += (dx / d) * push * 0.35 * (agent.id % 2 ? 1 : -1);
      if (this.want === 0) this.want = agent.desiredSpeed * 0.35;
    }
  }

  /** In a fight he faces the threat; otherwise, where he is going. */
  private get engaged(): boolean {
    const { agent } = this;
    return (
      agent.state === STATE.COMBAT ||
      agent.state === STATE.SUPPRESSED ||
      agent.hasTarget ||
      (agent.state === STATE.ALERT &&
        agent.lastKnownKind === EVIDENCE.GUNFIRE &&
        agent.lastKnownAge < TACTICS.gunfireLock)
    );
  }

  /** Share of his pace he can use: with nothing to face, he turns before he sets off. */
  private setOff(): number {
    if (this.engaged || this.want === 0) return 1;
    const { yaw } = this.agent;
    return clamp(this.steer.x * Math.sin(yaw) + this.steer.z * Math.cos(yaw) + 0.3, 0.15, 1);
  }

  /** Look where we are going, or at the threat when engaged. */
  private face(dt: number): void {
    const { agent } = this;
    const { engaged } = this;
    const sq = agent.squad;
    const reported =
      sq?.elevated === agent && (!agent.hasTarget || agent.lastKnownKind !== EVIDENCE.VISUAL);
    const look = reported ? sq.contact : agent.lastKnown;
    if (engaged && (reported ? sq.contactAge : agent.lastKnownAge) < 8) {
      agent.targetYaw = Math.atan2(look.x - agent.position.x, look.z - agent.position.z);
    } else if (this.want > 0.2) {
      agent.targetYaw = Math.atan2(this.steer.x, this.steer.z);
    }
    agent.turnBody(agent.speed > 0.3 ? 6.5 : 3.4, dt);
  }

  /** Move `travel` metres through the character controller, noticing whatever is in the way. */
  private move(travel: number, dt: number): void {
    const { agent } = this;
    const c = agent.controller;
    if (c) {
      const g = agent.phys.gravity;
      agent.velocity.y += g * dt;
      c.setHeight(agent.crouch ? INFANTRY.crouchHeight * agent.scale : agent.height);
      c.move(this.steer.x * travel, agent.velocity.y * dt, this.steer.z * travel);
      agent.position.copy(c.position);
      agent.grounded = c.grounded;
      if (c.grounded && agent.velocity.y < 0) agent.velocity.y = 0;

      // blocked by something low: vault it
      if (c.lastMoveBlocked && agent.speed > 1.5 && agent.vault.cooldown <= 0 && agent.grounded) {
        agent.vault.tryStart();
      }
      agent.recovery.noteStep(c.lastMoveBlocked && agent.speed > 0.5, dt);
    } else {
      agent.position.x += this.steer.x * travel;
      agent.position.z += this.steer.z * travel;
    }
  }
}
