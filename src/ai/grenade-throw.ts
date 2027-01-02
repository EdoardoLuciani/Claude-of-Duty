import * as THREE from 'three';

import type { Agent } from './agent.ts';
import { THROW_POINT, THROW_RELEASE } from './poses.ts';

const _v = new THREE.Vector3();
const _v3 = new THREE.Vector3();

/** A soldier's single grenade. */
export class GrenadeThrow {
  held: boolean = true;
  /** Seconds until the grenade leaves his hand, or 0. */
  private windup = 0;
  private readonly target = new THREE.Vector3();

  constructor(private readonly agent: Agent) {}

  private reaches(target: THREE.Vector3): boolean {
    return this.agent.ai.predictGrenadeLand(this.hand(), target, _v3) >= 0;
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

  /** Start the throw unless something is in the way; the grenade flies once the arm comes over. */
  launch(target: THREE.Vector3): void {
    if (!this.reaches(target)) return;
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
    // He may have moved since.
    if (!this.reaches(target) || !agent.ai.throwGrenade(agent, this.hand(), target)) return;
    this.held = false;
    agent.ctx.events.emit('ai:bark', {
      kind: 'grenade',
      position: agent.position,
      voice: agent.id,
    });
  }
}
