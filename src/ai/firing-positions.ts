import * as THREE from 'three';

import type { Agent } from './agent.ts';
import { NAV_CANCELLED, NAV_PENDING } from './attachment-queries.ts';
import { TACTICS } from './tuning.ts';

export const SEARCH_CANDIDATES = 3;

interface FailedPosition {
  x: number;
  y: number;
  z: number;
  until: number;
  threat: THREE.Vector3;
}

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _dir = new THREE.Vector3();

/** Nearby standing points worth walking to, nearest first, and the ones that already failed. */
export class FiringPositions {
  readonly candidates: THREE.Vector3[] = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  count = 0;
  private readonly scores = new Float64Array(SEARCH_CANDIDATES);
  /** Recently useless positions, each only while the threat stays where it was. */
  readonly failed: FailedPosition[] = Array.from({ length: 6 }, (): FailedPosition => ({
    x: 0,
    y: 0,
    z: 0,
    until: 0,
    threat: new THREE.Vector3(),
  }));
  private failedIndex = 0;

  constructor(private readonly agent: Agent) {}

  rememberFailed(p: THREE.Vector3Like): void {
    const { agent } = this;
    const f = this.failed[this.failedIndex];
    this.failedIndex = (this.failedIndex + 1) % this.failed.length;
    f.x = p.x;
    f.y = p.y;
    f.z = p.z;
    f.threat.copy(agent.lastKnown);
    f.until = agent.combat.clock + TACTICS.failedCoverAge;
  }

  // One bounded scan, no path solves. Actual routes still pass through Travel.goTo
  // and the shared two-solves/frame scheduler. Never consult the live player.
  pick(target: THREE.Vector3, local: boolean): void | typeof NAV_PENDING | typeof NAV_CANCELLED {
    const { agent } = this;
    const grid = agent.ai.grid;
    const from = local ? (agent.reposition.plan?.center ?? agent.position) : agent.position;
    return grid?.worker
      ? grid.worker.run(agent.id, 'observation', (): void => this.scan(target, local, from), from)
      : this.scan(target, local, from);
  }

  scan(target: THREE.Vector3, local: boolean, from: THREE.Vector3): void {
    const { agent } = this;
    this.count = 0;
    this.scores.fill(Infinity);
    const grid = agent.ai.grid;
    if (!grid) return;
    const start = grid.project(from, _v2);
    if (!start) return;
    const component = grid.components.get(start);
    // Freeze candidate geometry for this intent, not live acceptance. Otherwise
    // settling/separation shifts all 24 probes before their proofs can return.
    const center = local ? from : target;
    for (let i = local ? 0 : -1; i < TACTICS.observationProbes; i++) {
      const ring = Math.floor(i / 8),
        angle = ((i % 8) * Math.PI) / 4 + ((agent.id % 8) * Math.PI) / 16;
      const radius = local ? TACTICS.firingStepRadii[ring] : TACTICS.observationRadii[ring];
      // A useful current position calls for looking, not an unnecessary detour.
      const x = i < 0 ? agent.position.x : center.x + Math.sin(angle) * radius;
      const z = i < 0 ? agent.position.z : center.z + Math.cos(angle) * radius;
      let ref = grid.sampleGround(x, z, local ? center.y : i < 0 ? agent.position.y : target.y, _v);
      if (!ref || grid.components.get(ref) !== component)
        ref = grid.sampleGround(x, z, local ? center.y : agent.position.y, _v);
      if (!ref || grid.components.get(ref) !== component) continue;
      const p = _v,
        travel = p.distanceTo(agent.position);
      if (
        (i >= 0 && travel < 0.5) ||
        travel > (local ? TACTICS.firingStepTravel : TACTICS.observationTravel)
      )
        continue;
      let failed = false;
      for (const f of this.failed) {
        if (
          f.until > agent.combat.clock &&
          f.threat.distanceToSquared(target) < TACTICS.failedThreatMove ** 2 &&
          Math.hypot(p.x - f.x, p.y - f.y, p.z - f.z) < TACTICS.firingPositionRadius
        ) {
          failed = true;
          break;
        }
      }
      if (failed) continue;
      _v2.copy(p);
      _v2.y += agent.eyeHeight;
      if (!agent.phys.lineOfSight(_v2, target, agent.phys.MASK.SIGHT)) continue;
      _dir.copy(target).sub(p).setY(0).normalize();
      _v3.copy(_v2).addScaledVector(_dir, TACTICS.muzzleForward);
      _v3.y -= TACTICS.muzzleDrop;
      if (!agent.phys.lineOfSight(_v3, target, agent.phys.MASK.SIGHT)) continue;
      _dir.copy(target).sub(_v3).normalize();
      if (agent.rifle.blockedByFriend(_v3, _dir)) continue;
      let slot = this.count < SEARCH_CANDIDATES ? this.count : 0;
      let crowded = false;
      for (let k = 0; k < this.count; k++) {
        if (this.candidates[k].distanceTo(p) < 1.6) {
          crowded = true;
          break;
        }
        if (this.count === SEARCH_CANDIDATES && this.scores[k] > this.scores[slot]) slot = k;
      }
      if (crowded || travel >= this.scores[slot]) continue;
      // This proves the request's original local step. Travel.goTo independently
      // proves a complete route from the live foot before movement may start.
      if (local && !grid.lineOfWalk(from, p)) continue;
      this.candidates[slot].copy(p);
      this.scores[slot] = travel;
      this.count = Math.min(SEARCH_CANDIDATES, this.count + 1);
    }
    for (let i = 0; i < this.count; i++) {
      for (let j = i + 1; j < this.count; j++) {
        if (this.scores[j] >= this.scores[i]) continue;
        const p = this.candidates[i];
        this.candidates[i] = this.candidates[j];
        this.candidates[j] = p;
        const score = this.scores[i];
        this.scores[i] = this.scores[j];
        this.scores[j] = score;
      }
    }
  }
}
