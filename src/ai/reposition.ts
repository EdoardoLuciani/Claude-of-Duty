import * as THREE from 'three';

import { STATE } from './agent-state.ts';
import type { AiState } from './agent-state.ts';
import type { Agent } from './agent.ts';
import { NAV_CANCELLED, NAV_PENDING } from './attachment-queries.ts';
import { COVER_ARRIVE, TACTICS } from './tuning.ts';

/** A short step to a nearby point with a clear line of fire. */
export class Reposition {
  active: boolean = false;
  until: number = 0;
  retryAt: number = 0;
  admitted: boolean = false;
  /** A firing step being planned from `center`, the position it started at. */
  plan: {
    investigate: boolean;
    state: AiState;
    center: THREE.Vector3;
    retryAt?: number;
  } | null = null;

  constructor(private readonly agent: Agent) {}

  start(reason: string): void {
    const { agent } = this;
    if (
      this.plan ||
      this.active ||
      agent.squad?.brain?.engaged ||
      agent.combat.clock < this.retryAt ||
      !agent.hasTarget ||
      (agent.state !== STATE.COMBAT && agent.state !== STATE.SUPPRESSED) ||
      !agent.canFireAtLastKnown() ||
      agent.recovery.active ||
      agent.vault.active
    )
      return;
    const investigate =
      reason === 'blocked-firing-position' &&
      !agent.cover &&
      !agent.travel.hasMoveTarget &&
      !agent.travel.pathPending;
    this.retryAt = agent.combat.clock + TACTICS.positionRetry;
    agent.positions.rememberFailed(agent.position);
    agent.combat.rejectCover(reason);
    agent.combat.engaging = false;
    agent.rifle.laneBlockedTime = 0;
    this.plan = { investigate, state: agent.state, center: agent.position.clone() };
    this.finishPlan();
  }

  finishPlan(): void {
    const { agent } = this;
    if (!this.plan) return;
    const { investigate, state } = this.plan;
    if (
      !agent.hasTarget ||
      agent.state !== state ||
      agent.recovery.active ||
      agent.vault.active ||
      !agent.canFireAtLastKnown()
    ) {
      this.plan = null;
      return;
    }
    if (agent.combat.clock < (this.plan.retryAt ?? 0)) return;
    const result = agent.positions.pick(agent.lastKnown, this.plan.center);
    if (result === NAV_PENDING) return;
    if (result === NAV_CANCELLED) {
      this.plan.retryAt = agent.combat.clock + TACTICS.firingLaneSettle;
      return;
    }
    this.plan = null;
    if (
      agent.positions.count &&
      (agent.travel.goTo(agent.positions.candidates[0]) || agent.travel.pathPending)
    ) {
      this.active = true;
      this.admitted = false;
      this.until = Infinity;
      if (!agent.travel.pathPending) this.admit();
    } else if (investigate) {
      // No local firing step: let the normal navigator investigate the stored
      // contact. This works around any obstruction, not a particular terrain.
      agent.setState(STATE.ALERT);
      agent.search.firing = true;
    } else {
      agent.travel.repathTimer = agent.combat.coverHold = 0; // normal cover selection gets the next attempt
    }
  }

  /** The route is known: the step now has a limited time to finish. */
  admit(): void {
    this.admitted = true;
    this.until = this.agent.combat.clock + TACTICS.firingStepTime;
  }

  update(): boolean {
    const { agent } = this;
    if (!this.active) return false;
    const arrived =
      !agent.travel.pathPending &&
      this.admitted &&
      agent.position.distanceTo(agent.travel.moveTarget) < COVER_ARRIVE;
    const failed =
      !agent.travel.pathPending &&
      !arrived &&
      (!this.admitted || agent.combat.clock >= this.until || !agent.travel.hasMoveTarget);
    if (!agent.hasTarget || !agent.canFireAtLastKnown() || failed || arrived) {
      if (failed)
        agent.positions.rememberFailed(
          this.admitted ? agent.travel.moveTarget : agent.travel.pendingDest
        );
      this.active = false;
      agent.travel.stop();
      agent.travel.repathTimer = 0;
      if (
        failed &&
        agent.hasTarget &&
        agent.canFireAtLastKnown() &&
        agent.state === STATE.COMBAT &&
        !agent.cover
      ) {
        agent.setState(STATE.ALERT);
        agent.search.firing = true;
      }
      return false;
    }
    agent.combatAction = 'firing-reposition';
    agent.desiredSpeed = this.admitted ? TACTICS.firingStepSpeed : 0;
    agent.crouch = false;
    agent.aimWeight = 1;
    agent.wantFire = agent.position.distanceTo(agent.lastKnown) < agent.rifle.range;
    return true;
  }
}
