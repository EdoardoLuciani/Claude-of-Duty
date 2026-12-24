import * as THREE from 'three';

import { GRENADE_FUSE, GRENADE_RADIUS } from '../core/grenades.ts';
import { EVIDENCE } from './agent-state.ts';
import type { Agent } from './agent.ts';
import { GRENADE_CLOSE_SPEED } from './intent.ts';

const _v = new THREE.Vector3();
const _v3 = new THREE.Vector3();

/** A soldier's single grenade: when to throw it, and never onto its own squad. */
export class GrenadeThrow {
  cooldown: number;
  held: boolean = true;

  constructor(private readonly agent: Agent) {
    this.cooldown = agent.rng.range(9, 22);
  }

  tryThrow(target: THREE.Vector3, dist: number): void {
    const { agent } = this;
    if (agent.climb.live) return;
    const sq = agent.squad;
    const flush = !!(sq?.wantFlush && this.held);
    if (
      this.held &&
      agent.hasTarget &&
      agent.lastKnownKind === EVIDENCE.VISUAL &&
      this.cooldown <= 0 &&
      dist > (flush ? 6 : 8) &&
      dist < (flush ? 30 : 26) &&
      agent.lastKnownAge < 1.5
    ) {
      if (this.unsafe(target)) {
        agent.ai.stats.grenadeHolds++;
        this.cooldown = 0.45;
        if (flush) sq.flushFails++;
      } else if (!sq || sq.requestGrenade()) {
        this.launch(target);
      }
    }
  }

  unsafe(target: THREE.Vector3): boolean {
    const { agent } = this;
    const from = agent.animator.muzzleWorld;
    const land = _v3;
    if (agent.ai.predictGrenadeLand(from, target, land) < 0) return true;
    if (agent.position.distanceToSquared(land) < GRENADE_RADIUS * GRENADE_RADIUS) return true;
    const r2 = (GRENADE_RADIUS + GRENADE_FUSE * GRENADE_CLOSE_SPEED) ** 2;
    const agents = agent.ai.agents;
    for (let i = 0; i < agents.length; i++) {
      const o = agents[i];
      if (o === agent || !o.alive || o.team !== agent.team || o.silentDeath) continue;
      if (o.position.distanceToSquared(land) < r2) return true;
    }
    return false;
  }

  launch(target: THREE.Vector3): void {
    const { agent } = this;
    const from = _v.copy(agent.animator.muzzleWorld);
    if (!agent.ai.throwGrenade(agent, from, target)) return;
    this.cooldown = agent.rng.range(16, 34);
    this.held = false;
    agent.ctx.events.emit('ai:bark', {
      kind: 'grenade',
      position: agent.position,
      voice: agent.id,
    });
  }
}
