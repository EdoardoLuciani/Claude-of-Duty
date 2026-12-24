import * as THREE from 'three';

import { STATE } from './agent-state.ts';
import type { Agent } from './agent.ts';
import { NAV_CANCELLED, NAV_PENDING } from './attachment-queries.ts';
import { INFANTRY } from './capabilities.ts';
import { SEARCH_CANDIDATES } from './firing-positions.ts';
import { LONG_RANGE } from './intent.ts';

export const EVIDENCE_TTL = 10;
export const SEARCH_RADIUS = 7;
export const SEARCH_DURATION = 8;
const SEARCH_TRAVEL_MAX = 90;
const SEARCH_DWELL = 1.1;
const SEARCH_ARRIVE = 0.5;
const SEARCH_OUTCOME = Object.freeze({
  ACTIVE: 'active',
  COMPLETE: 'complete',
  FAILED: 'failed',
});

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

/** Walks to where the enemy was last known to be and looks around, for a limited time. */
export class Search {
  until = 0;
  firing = false;
  observing = false;
  laneTime = 0;
  index = 0;
  dwell = 0;
  travelUntil = 0;
  point: THREE.Vector3 = new THREE.Vector3();
  origin: THREE.Vector3 = new THREE.Vector3();
  reached: boolean = false;
  outcome: string | null = null;
  pending = false;
  geometry: Float64Array = new Float64Array(24);
  private geometryCount = 0;

  constructor(private readonly agent: Agent) {}

  clear(): void {
    const { agent } = this;
    if (agent.climb.live) return;
    if (this.pending) agent.ai.grid?.worker?.cancel(`${agent.id}:observation`);
    this.pending = false;
    this.geometryCount = 0;
    this.observing = false;
    this.firing = false;
    this.laneTime = 0;
    agent.positions.count = 0;
    this.index = 0;
    this.dwell = 0;
    this.until = 0;
    this.travelUntil = 0;
    agent.travel.pathPending = false;
    agent.travel.hasMoveTarget = false;
  }

  finish(outcome: string = SEARCH_OUTCOME.COMPLETE): void {
    if (this.outcome === SEARCH_OUTCOME.ACTIVE) this.outcome = outcome;
    this.clear();
  }

  begin(): void {
    const { agent } = this;
    this.clear();
    if (agent.lastKnownAge >= EVIDENCE_TTL) return;
    this.outcome = SEARCH_OUTCOME.ACTIVE;
    this.until = agent.stateTime + SEARCH_DURATION;
    this.rebuild();
  }

  /** Allow time to walk the first route of a search. */
  noteRoute(): void {
    const { agent } = this;
    if (agent.state !== STATE.ALERT || this.reached || this.travelUntil > 0) return;
    this.travelUntil = Math.max(
      this.until,
      agent.stateTime + Math.min(SEARCH_TRAVEL_MAX, (agent.travel.routeLength() / 1.5) * 1.4 + 2)
    );
  }

  rebuild(): void {
    const { agent } = this;
    if (agent.climb.live) return;
    agent.ai.grid?.worker?.cancel(`${agent.id}:observation`);
    this.travelUntil = 0;
    this.reached = false;
    this.origin.copy(agent.lastKnown);
    this.geometryCount = 0;
    const result = this.buildCandidates();
    this.pending = result === NAV_PENDING || result === NAV_CANCELLED;
    this.index = 0;
    this.dwell = 0;
    if (!this.pending) this.goCandidate();
  }

  buildCandidates(): typeof NAV_PENDING | typeof NAV_CANCELLED | undefined {
    const { agent } = this;
    const worker = agent.ai.grid?.worker;
    return worker
      ? worker.run(
          agent.id,
          'observation',
          (): typeof NAV_PENDING | typeof NAV_CANCELLED | undefined => this.scan(),
          agent.position
        )
      : this.scan();
  }

  private scan(): typeof NAV_PENDING | typeof NAV_CANCELLED | undefined {
    const { agent } = this;
    agent.positions.count = 0;
    const origin = this.origin;
    const grid = agent.ai.grid;
    const start = grid?.project(agent.position, _v2);
    const direct = grid?.sampleGround(origin.x, origin.z, origin.y, _v);
    if (grid?.worker?.pending) return;
    this.observing = !!(
      grid &&
      start &&
      (!direct || grid.components.get(direct) !== grid.components.get(start))
    );
    if (this.observing) {
      // Candidate construction already owns the observation scope.
      const result = grid?.worker?.active
        ? agent.positions.scan(origin, false, agent.position)
        : agent.positions.pick(origin, false);
      if (result === NAV_PENDING || result === NAV_CANCELLED) return result;
      if (grid?.worker?.pending) return;
      // No useful route: at least turn and inspect the cue for one bounded
      // dwell, rather than instantly going idle with our back to the gunfire.
      if (!agent.positions.count) {
        agent.positions.candidates[0].copy(agent.position);
        agent.positions.count = 1;
      }
      return;
    }
    const push = (x: number, y: number, z: number): void => {
      if (agent.positions.count >= SEARCH_CANDIDATES) return;
      if (grid) {
        const goal = grid.sampleGround(x, z, y, _v);
        if (!goal || (start && grid.components.get(goal) !== grid.components.get(start))) return;
        x = _v.x;
        y = _v.y;
        z = _v.z;
      }
      for (let k = 0; k < agent.positions.count; k++) {
        if (
          Math.hypot(agent.positions.candidates[k].x - x, agent.positions.candidates[k].z - z) < 1.6
        )
          return;
      }
      agent.positions.candidates[agent.positions.count].set(x, y, z);
      agent.positions.count++;
    };
    push(origin.x, origin.y, origin.z);
    for (let i = 0; agent.positions.count < SEARCH_CANDIDATES && i < 12; i++) {
      if (grid?.worker?.pending) return;
      // Draw lazily, in the original order; a retry reuses this intent's draws
      // instead of rerolling its geometry or consuming extra seeded RNG.
      if (i === this.geometryCount) {
        this.geometry[i * 2] = agent.rng.float() * Math.PI * 2;
        this.geometry[i * 2 + 1] = SEARCH_RADIUS * (0.45 + 0.55 * agent.rng.float());
        this.geometryCount++;
      }
      const ang = this.geometry[i * 2],
        d = this.geometry[i * 2 + 1];
      push(origin.x + Math.cos(ang) * d, origin.y, origin.z + Math.sin(ang) * d);
    }
    return undefined;
  }

  private goCandidate(): void {
    const { agent } = this;
    while (this.index < agent.positions.count) {
      const p = agent.positions.candidates[this.index];
      this.point.copy(p);
      const ok = agent.travel.goTo(p);
      if (agent.travel.pathPending) return;
      if (ok) {
        this.dwell = 0;
        return;
      }
      this.index++;
    }
    if (this.outcome === SEARCH_OUTCOME.ACTIVE && !this.reached) {
      this.outcome = SEARCH_OUTCOME.FAILED;
    }
  }

  update(dt: number): void {
    const { agent } = this;
    const deadline = !this.reached && this.travelUntil > 0 ? this.travelUntil : this.until;
    if (agent.stateTime >= deadline) {
      this.finish(this.reached ? SEARCH_OUTCOME.COMPLETE : SEARCH_OUTCOME.FAILED);
      return;
    }
    if (this.pending) {
      const result = this.buildCandidates();
      this.pending = result === NAV_PENDING || result === NAV_CANCELLED;
      if (this.pending) {
        agent.desiredSpeed = 0;
        return;
      }
      this.goCandidate();
    }
    if (this.index >= agent.positions.count) {
      this.finish(this.reached ? SEARCH_OUTCOME.COMPLETE : SEARCH_OUTCOME.FAILED);
      return;
    }
    const dest = this.point;
    const dist = agent.position.distanceTo(dest);
    agent.desiredSpeed = dist > LONG_RANGE ? 4.3 : 1.5;

    if (this.dwell > 0) {
      agent.desiredSpeed = 0;
      agent.travel.hasMoveTarget = false;
      this.dwell -= dt;
      agent.targetYaw = Math.atan2(
        agent.lastKnown.x - agent.position.x,
        agent.lastKnown.z - agent.position.z
      );
      if (this.dwell <= 0) {
        if (this.observing) agent.positions.rememberFailed(agent.position);
        this.index++;
        this.goCandidate();
      }
      return;
    }

    if (agent.travel.pathPending) return;

    if (dist < SEARCH_ARRIVE && Math.abs(dest.y - agent.position.y) <= INFANTRY.arrivalHeight) {
      // Investigation time starts at physical arrival, not at the path solve.
      if (!this.reached) this.until = agent.stateTime + SEARCH_DURATION;
      this.reached = true;
      this.dwell = SEARCH_DWELL;
      agent.desiredSpeed = 0;
      agent.travel.hasMoveTarget = false;
      agent.targetYaw = Math.atan2(
        agent.lastKnown.x - agent.position.x,
        agent.lastKnown.z - agent.position.z
      );
      return;
    }

    if (!agent.travel.hasMoveTarget) {
      // A pending retry that came back empty is a failed candidate.
      this.index++;
      this.goCandidate();
    }
  }
}
