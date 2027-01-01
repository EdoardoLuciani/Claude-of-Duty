import * as THREE from 'three';

import { GRENADE_FUSE, GRENADE_RADIUS } from '../core/grenades.ts';
import type { Agent } from './agent.ts';
import { THROW_POINT, THROW_RELEASE } from './poses.ts';

/** How fast the others may run into the blast before it goes off (m/s). */
const CLOSE_SPEED = 4.6;

const _v = new THREE.Vector3();
const _v3 = new THREE.Vector3();

/** A soldier's single grenade, never thrown near the others. */
export class GrenadeThrow {
  held: boolean = true;
  /** Seconds until the grenade leaves his hand, or 0. */
  private windup = 0;
  private readonly target = new THREE.Vector3();

  constructor(private readonly agent: Agent) {}

  unsafe(target: THREE.Vector3): boolean {
    const { agent } = this;
    const from = this.hand();
    const land = _v3;
    if (agent.ai.predictGrenadeLand(from, target, land) < 0) return true;
    if (agent.position.distanceToSquared(land) < GRENADE_RADIUS * GRENADE_RADIUS) return true;
    const r2 = (GRENADE_RADIUS + GRENADE_FUSE * CLOSE_SPEED) ** 2;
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
    if (this.windup <= 0) return;
    // A climb or a vault takes the arm back, and the grenade with it.
    if (!this.agent.animator.throwing) {
      this.windup = 0;
      return;
    }
    this.windup -= dt;
    if (this.windup <= 0) this.release();
  }

  private release(): void {
    const { agent, target } = this;
    // Another soldier can have run into the way since.
    if (this.unsafe(target) || !agent.ai.throwGrenade(agent, this.hand(), target)) return;
    this.held = false;
    agent.ctx.events.emit('ai:bark', {
      kind: 'grenade',
      position: agent.position,
      voice: agent.id,
    });
  }
}
