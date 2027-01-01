import * as THREE from 'three';

import { GRENADE_FUSE, GRENADE_RADIUS } from '../core/grenades.ts';
import { EVIDENCE } from './agent-state.ts';
import type { Agent } from './agent.ts';
import { GRENADE_CLOSE_SPEED } from './intent.ts';
import { THROW_POINT, THROW_RELEASE } from './poses.ts';

const _v = new THREE.Vector3();
const _v3 = new THREE.Vector3();

/** A soldier's single grenade: when to throw it, and never onto its own squad. */
export class GrenadeThrow {
  cooldown: number;
  held: boolean = true;
  /** Seconds until the grenade leaves his hand, or 0. */
  private windup = 0;
  private readonly target = new THREE.Vector3();

  constructor(private readonly agent: Agent) {
    this.cooldown = agent.rng.range(9, 22);
  }

  tryThrow(target: THREE.Vector3, dist: number): void {
    const { agent } = this;
    const sq = agent.squad;
    const flush = !!(sq?.wantFlush && this.held);
    if (
      this.held &&
      this.windup <= 0 &&
      !agent.animator.reloading &&
      agent.hasTarget &&
      agent.lastKnownKind === EVIDENCE.VISUAL &&
      this.cooldown <= 0 &&
      dist > (flush ? 6 : 8) &&
      dist < (flush ? 30 : 26) &&
      agent.lastKnownAge < 1.5
    ) {
      if (this.unsafe(target)) {
        this.cooldown = 0.45;
        if (flush) sq.flushFails++;
      } else if (!sq || sq.requestGrenade()) {
        this.launch(target);
      }
    }
  }

  unsafe(target: THREE.Vector3): boolean {
    const { agent } = this;
    const from = this.hand();
    const land = _v3;
    if (agent.ai.predictGrenadeLand(from, target, land) < 0) return true;
    if (agent.position.distanceToSquared(land) < GRENADE_RADIUS * GRENADE_RADIUS) return true;
    const r2 = (GRENADE_RADIUS + GRENADE_FUSE * GRENADE_CLOSE_SPEED) ** 2;
    const agents = agent.ai.agents;
    for (let i = 0; i < agents.length; i++) {
      const o = agents[i];
      if (o === agent || !o.alive) continue;
      if (o.position.distanceToSquared(land) < r2) return true;
    }
    return false;
  }

  /** Where the grenade leaves his hand. */
  private hand(): THREE.Vector3 {
    const { position, yaw, scale } = this.agent;
    return _v
      .fromArray(THROW_POINT)
      .multiplyScalar(scale)
      .applyAxisAngle(THREE.Object3D.DEFAULT_UP, yaw)
      .add(position);
  }

  /** Start the throw; the grenade flies once the arm comes over. */
  launch(target: THREE.Vector3): void {
    this.target.copy(target);
    this.windup = THROW_RELEASE;
    this.agent.animator.throwGrenade();
  }

  update(dt: number): void {
    this.cooldown -= dt;
    if (this.windup <= 0) return;
    // A climb or a vault takes the arm back, and the grenade with it.
    if (!this.agent.animator.throwing) {
      this.callOff();
      return;
    }
    this.windup -= dt;
    if (this.windup <= 0) this.release();
  }

  private callOff(): void {
    this.windup = 0;
    this.cooldown = 0.45;
    this.agent.squad?.returnGrenade();
  }

  private release(): void {
    const { agent, target } = this;
    // A squadmate can have run into the way since.
    if (this.unsafe(target) || !agent.ai.throwGrenade(agent, this.hand(), target)) {
      this.callOff();
      return;
    }
    if (agent.squad) agent.squad.flushFails = 0;
    this.cooldown = agent.rng.range(16, 34);
    this.held = false;
    agent.ctx.events.emit('ai:bark', {
      kind: 'grenade',
      position: agent.position,
      voice: agent.id,
    });
  }
}
