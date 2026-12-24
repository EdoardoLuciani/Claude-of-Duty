import * as THREE from 'three';

import type { Agent } from './agent.ts';
import { INFANTRY, vaultPoint } from './capabilities.ts';

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

/** Swings a soldier over a low obstacle on its route. */
export class Vault {
  worldVersion = 0;
  cooldown: number = 0;
  t: number = -1;
  private from: THREE.Vector3 = new THREE.Vector3();
  private to: THREE.Vector3 = new THREE.Vector3();
  outcome: string | null = null;

  constructor(private readonly agent: Agent) {}

  get active(): boolean {
    return this.t >= 0;
  }

  tryStart(): void {
    const { agent } = this;
    if (agent.climb.live) return;
    if (
      !agent.travel.hasMoveTarget ||
      agent.travel.pathPending ||
      !agent.ai.grid ||
      !agent.controller
    )
      return;
    this.cooldown = 2.5;
    this.outcome = 'rejected';
    const phys = agent.phys;
    const fwd = _v.set(Math.sin(agent.yaw), 0, Math.cos(agent.yaw));
    const low = phys.raycast(
      agent.position.x,
      agent.position.y + 0.35,
      agent.position.z,
      fwd.x,
      0,
      fwd.z,
      0.85,
      phys.MASK.WORLD
    );
    if (!low.hit) return;
    const high = phys.raycastAny(
      agent.position.x,
      agent.position.y + 1.25,
      agent.position.z,
      fwd.x,
      0,
      fwd.z,
      1.1,
      phys.MASK.WORLD
    );
    if (high) return; // a wall, not a ledge
    // landing spot on the other side
    const lx = agent.position.x + fwd.x * INFANTRY.vaultDistance;
    const lz = agent.position.z + fwd.z * INFANTRY.vaultDistance;
    const y = agent.ai.groundAt(lx, lz, agent.position.y + 2.2);
    if (!Number.isFinite(y) || Math.abs(y - agent.position.y) > 1.3) return;
    _v2.set(lx, y, lz);
    if (!agent.ai.grid.canVault(agent.position, _v2, agent.travel.path[agent.travel.pathIndex]))
      return;
    this.from.copy(agent.position);
    this.to.copy(_v2);
    this.worldVersion = phys.staticWorld.version;
    this.outcome = 'moving';
    this.t = 0;
    agent.crouch = false;
    agent.animator.vault(INFANTRY.vaultDuration);
  }

  update(dt: number): void {
    const { agent } = this;
    const c = agent.controller;
    if (!c) throw new Error('[ai] vault requires a live controller');
    let blocked =
      agent.phys.staticWorld.dirty || agent.phys.staticWorld.version !== this.worldVersion;
    // Match the feasibility probe; every live segment still uses collision.
    while (!blocked && dt > 1e-8 && this.t < 1) {
      const step = Math.min(dt, 1 / 60);
      this.t = Math.min(1, this.t + step / INFANTRY.vaultDuration);
      vaultPoint(this.from, this.to, this.t, _v);
      c.setHeight(agent.height);
      c.move(_v.x - c.position.x, _v.y - c.position.y, _v.z - c.position.z);
      agent.position.copy(c.position);
      agent.grounded = c.grounded;
      blocked = _v.distanceToSquared(agent.position) > 0.05 ** 2;
      dt -= step;
    }
    agent.velocity.y = 0;
    if (blocked || this.t >= 1 - 1e-8) {
      this.t = -1;
      agent.animator.vaultT = -1;
      this.outcome = blocked ? 'blocked' : 'arrived';
      const resume = agent.travel.hasMoveTarget;
      agent.travel.hasMoveTarget = false;
      if (resume) agent.travel.goTo(agent.travel.moveTarget);
    }
  }
}
