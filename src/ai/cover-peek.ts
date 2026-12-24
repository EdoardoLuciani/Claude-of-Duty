import * as THREE from 'three';

import type { Agent } from './agent.ts';
import { NAV_CANCELLED, NAV_PENDING } from './attachment-queries.ts';
import { INFANTRY } from './capabilities.ts';
import type { Squad } from './squad.ts';
import { COVER_ARRIVE, TACTICS } from './tuning.ts';

const PEEK_WAIT_GIVE_UP = 4.5;

/** Steps out of cover to fire and back again, one squad peek token at a time. */
export class CoverPeek {
  active: boolean = false;
  timer: number;
  wait: number = 0;
  private travelTime: number = 0;
  private settleTime: number = 0;
  firePos: THREE.Vector3 = new THREE.Vector3();
  returning: boolean = false;
  fails: number = 0;

  constructor(private readonly agent: Agent) {
    this.timer = agent.rng.range(0.5, 2.5);
  }

  end(): void {
    const { agent } = this;
    agent.squad?.releasePeek(agent);
    this.active = false;
    this.returning = false;
    this.travelTime = 0;
    this.settleTime = 0;
    agent.wantFire = false;
    agent.rifle.muzzleBlocked = false;
  }

  update(sq: Squad | null, target: THREE.Vector3, dist: number, dt: number): void {
    const { agent } = this;
    const recent =
      agent.lastKnownAge < 2.8 ||
      (sq?.elevated === agent && sq.contactAge < TACTICS.elevatedContactAge);
    const atFire =
      Math.hypot(agent.position.x - this.firePos.x, agent.position.z - this.firePos.z) <
        INFANTRY.precisionRadius + 0.01 &&
      Math.abs(agent.position.y - this.firePos.y) <= INFANTRY.arrivalHeight;
    const atHide = agent.position.distanceTo(agent.coverPos) < COVER_ARRIVE;

    if (this.active) {
      if (!atFire) agent.travel.stepTo(this.firePos);
      else agent.travel.hasMoveTarget = false;
      agent.desiredSpeed = atFire ? 0 : 1.7;
      agent.crouch = false;
      agent.aimWeight = 1;
      // Exposure time starts at the firing position, not on the walk there.
      if (!atFire) {
        this.timer += dt;
        this.travelTime += dt;
        if (this.travelTime > TACTICS.peekReachTime) agent.combat.rejectCover('peek-execution');
        agent.wantFire = false;
        return;
      }
      this.travelTime = 0;
      // Light pressure shortens exposure; heavy pressure returns to shelter in
      // Agent.think. Travel still cannot consume the useful firing window.
      this.timer -= dt * agent.suppression * TACTICS.peekSuppressionScale;
      const expired = this.timer <= 0;
      if (expired || !agent.rifle.muzzleClear(target)) {
        if (!expired) {
          // The animated rifle needs time to rise after the exposure step.
          this.settleTime += dt;
          if (this.settleTime < TACTICS.peekSettleTime) {
            agent.wantFire = false;
            return;
          }
          agent.rifle.muzzleBlocked = true;
          this.fails++;
        }
        this.active = false;
        this.returning = true;
        agent.wantFire = false;
        this.timer = expired ? agent.rng.range(0.7, 1.8) : agent.rng.range(0.4, 0.9);
        agent.travel.stepTo(agent.coverPos);
        if (!expired && this.fails >= 2) agent.combat.rejectCover('peek-muzzle');
        return;
      }
      this.fails = 0;
      agent.rifle.muzzleBlocked = false;
      agent.wantFire = agent.hasTarget && dist < agent.rifle.range && agent.canFireAtLastKnown();
      return;
    }

    if (this.returning) {
      agent.travel.stepTo(agent.coverPos);
      agent.desiredSpeed = 1.7;
      agent.crouch = !!(agent.cover && !agent.cover.high);
      agent.aimWeight = 0.55;
      agent.wantFire = false;
      if (atHide) {
        this.returning = false;
        agent.rifle.muzzleBlocked = false;
        agent.desiredSpeed = 0;
        agent.travel.hasMoveTarget = false;
        agent.squad?.releasePeek(agent);
      }
      return;
    }

    agent.desiredSpeed = 0;
    agent.travel.hasMoveTarget = false;
    agent.crouch = !!(agent.cover && !agent.cover.high);
    agent.aimWeight = 0.55;
    agent.wantFire = false;

    if (!sq?.peekHolders.size) {
      this.wait += dt;
      if (this.wait >= PEEK_WAIT_GIVE_UP) {
        agent.combat.abandonMove(target, dist);
        return;
      }
    } else {
      this.wait = 0;
    }

    if (this.timer > 0 || !recent) return;
    if (agent.ai.cover) {
      if (!agent.cover) throw new Error('[ai] peek requires a claimed cover point');
      const peek = agent.ai.cover.peekOffset(
        agent.cover,
        target,
        agent.eyeHeight,
        this.firePos,
        agent.id
      );
      if (peek === NAV_PENDING || peek === NAV_CANCELLED) return;
      if (peek === null) {
        agent.combat.rejectCover('no-firing-peek');
        return;
      }
    } else this.firePos.copy(agent.coverPos);
    // Pending proof must not consume a token or start the squad's peek cooldown.
    const allowed = !sq || sq.requestPeek(agent);
    if (!allowed) {
      this.timer = agent.rng.range(0.25, 0.6);
      return;
    }
    this.wait = 0;
    this.active = true;
    agent.crouch = false;
    agent.aimWeight = 1;
    this.timer = TACTICS.peekFireTime;
    this.travelTime = 0;
    this.settleTime = 0;
    agent.travel.stepTo(this.firePos);
  }
}
