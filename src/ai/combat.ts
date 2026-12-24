import * as THREE from 'three';

import { EVIDENCE, STATE } from './agent-state.ts';
import type { Agent } from './agent.ts';
import { NAV_CANCELLED, NAV_PENDING } from './attachment-queries.ts';
import { INFANTRY } from './capabilities.ts';
import { FRIENDLY_HOLD, isBannedCover, LONG_RANGE } from './intent.ts';
import type { BakedCoverPoint } from './nav-format.ts';
import type { Squad } from './squad.ts';
import { COVER_ARRIVE, TACTICS } from './tuning.ts';

export const RELOCATE_GIVE_UP = 1;

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

/** Decides how a soldier fights: from cover, in the open, up close, from above or around the side. */
export class Combat {
  wrapWait: number = 0;
  wrapDone: boolean = false;
  relocateWait: number = 0;
  coverHold: number = 0;
  private coverCheck: number = 0;
  engaging: boolean = false;
  private engageHold: number = 0;
  engageCooldown: number = 0;
  coverFailure: string | null = null;
  clock: number = 0;
  private elevatedRouteChecked: boolean = false;

  constructor(private readonly agent: Agent) {}

  // Pause the existing route/state rather than inventing a second movement
  // executor. Hysteresis keeps a nearby visible opponent from toggling run/aim.
  engageClose(dt: number): boolean {
    const { agent } = this;
    if (agent.climb.live) return false;
    this.engageCooldown = Math.max(0, this.engageCooldown - dt);
    this.engageHold = Math.max(0, this.engageHold - dt);
    const eligible =
      (agent.state === STATE.COMBAT ||
        agent.state === STATE.FLANK ||
        agent.state === STATE.RETREAT) &&
      agent.hasTarget &&
      agent.suppression < TACTICS.strongSuppression &&
      !agent.animator.reloading &&
      !agent.animator.vaulting &&
      !agent.vault.active &&
      !agent.recovery.active;
    const distance = agent.position.distanceTo(agent.lastKnown);
    const holding = agent.squad?.holder === agent && agent.state === STATE.COMBAT;
    const visible =
      eligible &&
      agent.targetVisible &&
      distance <
        (holding ? LONG_RANGE : this.engaging ? TACTICS.closeRelease : TACTICS.closeEngage) &&
      agent.rifle.laneClear(agent.lastKnown);
    if (visible && (this.engaging || this.engageCooldown <= 0)) {
      if (!this.engaging) {
        agent.peek.end();
        agent.releaseCover();
        // Flank/retreat routes resume when the interruption ends. Cover travel
        // is reconsidered from the new engagement position instead.
        if (agent.state === STATE.COMBAT) {
          agent.travel.stop();
        }
        this.engageHold = TACTICS.engageHold;
      }
      this.engaging = true;
    } else if (!(
      this.engaging &&
      eligible &&
      this.engageHold > 0 &&
      agent.visualAge < TACTICS.engageLostGrace
    )) {
      if (this.engaging) this.engageCooldown = TACTICS.engageCooldown;
      this.engaging = false;
      return false;
    }
    agent.desiredSpeed = 0;
    agent.crouch = false;
    agent.aimWeight = 1;
    agent.wantFire = visible;
    agent.combatAction =
      holding && distance >= TACTICS.closeEngage ? 'hold-pressure' : 'close-engage';
    if (agent.state === STATE.COMBAT) agent.grenade.tryThrow(agent.lastKnown, distance);
    return true;
  }

  tryElevation(dt: number): boolean {
    const { agent } = this;
    const sq = agent.squad;
    if (sq?.elevated !== agent || !agent.cover || agent.state === STATE.SUPPRESSED) return false;
    const target =
      agent.hasTarget && agent.lastKnownKind === EVIDENCE.VISUAL ? agent.lastKnown : sq.contact;
    if (agent.suppression >= TACTICS.strongSuppression) {
      agent.setState(STATE.SUPPRESSED);
      return false;
    }
    if (!this.elevatedRouteChecked && agent.travel.hasMoveTarget && !agent.travel.pathPending) {
      let length = agent.position.distanceTo(agent.travel.path[agent.travel.pathIndex]);
      for (let i = agent.travel.pathIndex + 1; i < agent.travel.pathLen; i++)
        length += agent.travel.path[i - 1].distanceTo(agent.travel.path[i]);
      this.elevatedRouteChecked = true;
      if (length > TACTICS.elevatedPathMax) {
        this.rejectCover('elevated-route-cost');
        return false;
      }
    }
    const atHide = agent.position.distanceTo(agent.coverPos) < COVER_ARRIVE;
    if (!atHide && !agent.peek.active && !agent.peek.returning) {
      if (!agent.travel.hasMoveTarget && !agent.travel.pathPending) {
        this.rejectCover('elevated-route-failed');
        return false;
      }
      agent.desiredSpeed = 3.5;
      agent.crouch = false;
      agent.aimWeight = 0.35;
      agent.combatAction = 'elevated-travel';
      return true;
    }
    this.coverCheck -= dt;
    if (this.coverCheck <= 0) {
      this.coverCheck = 0.35;
      if (
        !agent.coverMap.protects(
          agent.coverPos,
          target,
          agent.cover.high ? agent.height : INFANTRY.crouchHeight * agent.scale
        )
      ) {
        this.rejectCover('elevated-exposed');
        return false;
      }
    }
    agent.combatAction = 'elevated-peek';
    agent.peek.update(sq, target, agent.position.distanceTo(target), dt);
    return true;
  }

  private giveUpIfStuck(dt: number, target: THREE.Vector3, dist: number): boolean {
    const { agent } = this;
    if (!(agent.travel.pathPending && !agent.travel.hasMoveTarget)) {
      this.relocateWait = 0;
      return false;
    }
    this.relocateWait += dt;
    if (this.relocateWait < RELOCATE_GIVE_UP) return false;
    this.abandonMove(target, dist);
    return true;
  }

  abandonMove(target: THREE.Vector3, dist: number): void {
    const { agent } = this;
    const expose =
      agent.hasTarget &&
      dist < agent.rifle.range &&
      agent.canFireAtLastKnown() &&
      !agent.animator.reloading &&
      !agent.animator.vaulting &&
      agent.rifle.muzzleClear(target);
    this.rejectCover('relocate-timeout');
    this.coverHold = agent.rng.range(1.4, 2.4);
    this.relocateWait = 0;
    agent.peek.wait = 0;
    if (expose) {
      agent.desiredSpeed = 0;
      agent.crouch = false;
      agent.aimWeight = 1;
      agent.wantFire = true;
    }
  }

  enter(): void {
    const { agent } = this;
    agent.setState(STATE.COMBAT);
    agent.cover = null;
    agent.travel.repathTimer = 0;
  }

  update(dt: number): void {
    const { agent } = this;
    if (agent.climb.live) return;
    const target =
      agent.hasTarget || (agent.lastKnownAge < 5 && agent.lastKnownKind === EVIDENCE.VISUAL)
        ? agent.lastKnown
        : null;
    if (!target) {
      agent.setState(STATE.ALERT);
      return;
    }
    const sq = agent.squad;
    const dist = agent.position.distanceTo(target);
    if (agent.reposition.plan) {
      agent.desiredSpeed = 0;
      agent.combatAction = 'planning-position';
      agent.wantFire = agent.canFireAtLastKnown();
      return;
    }

    const pressured = agent.suppression >= TACTICS.strongSuppression;
    if (!pressured && this.tryWrap(dt, sq, target)) return;

    this.coverCheck = Math.max(0, this.coverCheck - dt);
    const height = agent.cover?.high ? agent.height : INFANTRY.crouchHeight * agent.scale;
    const exposed =
      agent.cover &&
      this.coverCheck <= 0 &&
      (!agent.coverMap.protects(agent.coverPos, target, height) ||
        (!agent.peek.active &&
          !agent.peek.returning &&
          agent.position.distanceTo(agent.coverPos) < COVER_ARRIVE &&
          !agent.coverMap.protects(agent.position, target, height)));
    if (this.coverCheck <= 0) this.coverCheck = 0.35;
    // A claim/normal does not establish protection from the current 3D threat.
    if (exposed || (sq && isBannedCover(agent.cover, sq.banned))) this.rejectCover('exposed');

    // wounded and outgunned: fall back
    if (!pressured && agent.health < 34 && agent.stateTime > 1.5 && agent.rng.float() < dt * 0.5) {
      const away = _v
        .copy(agent.position)
        .sub(target)
        .setY(0)
        .normalize()
        .multiplyScalar(9)
        .add(agent.position);
      if (agent.ai.grid?.sampleGround(away.x, away.z, away.y, away) && agent.travel.goTo(away)) {
        agent.setState(STATE.RETREAT);
        return;
      }
    }

    // no cover yet, or the current one no longer protects: find one
    if (this.coverHold > 0) this.coverHold -= dt;
    if (
      this.coverHold <= 0 &&
      agent.travel.repathTimer <= 0 &&
      !agent.peek.active &&
      !agent.peek.returning
    ) {
      const maxTravel = agent.cover ? TACTICS.coverReplaceTravel : TACTICS.coverTravel;
      const pick = agent.ai.cover?.pick(agent.position, target, {
        id: agent.id,
        squad: sq?.members ?? [],
        minRange: 7,
        maxRange: 30,
        maxTravel,
        avoid: sq?.banned ?? null,
        eyeHeight: agent.eyeHeight,
        failed: agent.positions.failed,
        now: this.clock,
      });
      if (pick !== NAV_PENDING) agent.travel.repathTimer = agent.rng.range(2.2, 4.5);
      if (pick !== NAV_PENDING && pick !== NAV_CANCELLED && pick && pick !== agent.cover) {
        agent.peek.end();
        agent.cover = pick;
        agent.peek.fails = 0;
        this.coverFailure = null;
        agent.coverPos.set(pick.x, pick.y, pick.z);
        agent.peek.firePos.copy(agent.coverPos);
        // Check the actual solved route, including deferred requests. A nearby
        // point on another roof is not a cheap combat reposition.
        agent.travel.coverPathMax = Math.min(
          maxTravel,
          agent.position.distanceTo(agent.coverPos) * TACTICS.coverDetourRatio +
            TACTICS.coverDetourSlack
        );
        agent.travel.goTo(agent.coverPos);
      } else if (pick === null && !agent.cover && dist > LONG_RANGE) {
        agent.desiredSpeed = 4.3;
        agent.wantFire = false;
        this.goOffAxis(target);
        this.giveUpIfStuck(dt, target, dist);
        return;
      }
    }

    // Failed or exhausted routes must not leave the actor holding fire short
    // of cover. A budget-deferred request is still pending, not a failure.
    if (
      agent.cover &&
      !agent.travel.hasMoveTarget &&
      !agent.travel.pathPending && // still queued behind the frame's A* budget
      !agent.peek.active &&
      !agent.peek.returning &&
      agent.position.distanceTo(agent.coverPos) > COVER_ARRIVE
    ) {
      this.rejectCover('route-failed');
    }

    const atHide = agent.cover && agent.position.distanceTo(agent.coverPos) < COVER_ARRIVE;
    const inPeek = agent.peek.active || agent.peek.returning;

    if (agent.cover && !atHide && !inPeek) {
      // moving into position: close self-defense is handled before this branch
      agent.combatAction = 'cover-travel';
      agent.desiredSpeed = 4.3;
      agent.crouch = false;
      agent.wantFire = false;
      agent.aimWeight = 0.35;
      this.giveUpIfStuck(dt, target, dist);
    } else if (agent.cover) {
      agent.combatAction = 'cover-peek';
      agent.peek.update(sq, target, dist, dt);
    } else {
      if (!agent.canFireAtLastKnown()) {
        if (agent.travel.hasMoveTarget || agent.travel.pathPending) {
          // A retained approach must actually run, not bypass investigation
          // while open engagement keeps its requested speed at zero.
          agent.combatAction = 'contact-travel';
          agent.desiredSpeed = 4.3;
          agent.crouch = false;
          agent.aimWeight = 0.35;
        } else {
          agent.setState(STATE.ALERT);
          agent.search.update(dt);
        }
        return;
      }
      agent.combatAction = 'open-engage';
      agent.desiredSpeed = 0;
      agent.crouch = false;
      agent.aimWeight = agent.targetVisible ? 1 : 0.55;
      agent.wantFire = agent.hasTarget && dist < agent.rifle.range && agent.canFireAtLastKnown();
    }

    // Opportunistic lateral relocate — skipped while the squad is wrapping so
    // the designated man owns the only flank slot.
    if (
      !pressured &&
      sq &&
      agent.role === 'pin' &&
      agent.stateTime > 4 &&
      sq.canFlank(agent) &&
      agent.rng.float() < dt * 0.25
    ) {
      const side = agent.rng.float() < 0.5 ? 1 : -1;
      const perp = _v.copy(target).sub(agent.position).setY(0).normalize();
      const flank = _v2
        .set(-perp.z * side, 0, perp.x * side)
        .multiplyScalar(agent.rng.range(8, 15))
        .add(agent.position)
        .addScaledVector(perp, 4);
      if (agent.travel.goTo(flank)) {
        agent.releaseCover();
        agent.setState(STATE.FLANK);
        sq.claimFlank(agent);
        return;
      }
    }

    agent.grenade.tryThrow(target, dist);
  }

  private goOffAxis(threat: THREE.Vector3): boolean {
    const { agent } = this;
    const sq = agent.squad;
    if (sq) {
      if (!sq.hasWrapDest) sq.pickWrapDest(agent.position, threat);
      if (sq.hasWrapDest) return agent.travel.goTo(sq.wrapDest);
    }
    const lx = threat.x - agent.position.x;
    const lz = threat.z - agent.position.z;
    const len = Math.hypot(lx, lz) || 1;
    const side = sq?.wrapSide || (agent.id % 2 ? 1 : -1);
    _v2.set(
      agent.position.x + (-lz / len) * side * 14 + (lx / len) * 6,
      agent.position.y,
      agent.position.z + (lx / len) * side * 14 + (lz / len) * 6
    );
    return agent.travel.goTo(_v2);
  }

  private tryWrap(dt: number, sq: Squad | null, target: THREE.Vector3): boolean {
    const { agent } = this;
    if (!sq || agent.role !== 'wrap' || this.wrapDone) return false;
    if (
      sq.alive > 1 &&
      sq.contactAge < TACTICS.elevatedContactAge &&
      sq.why !== 'unseen-deaths' &&
      !sq.canFlank(agent)
    )
      return false;
    if (this.wrapWait > 0) {
      this.wrapWait -= dt;
      return false;
    }
    if (!sq.hasWrapDest) sq.pickWrapDest(agent.position, target);
    if (sq.hasWrapDest && agent.position.distanceTo(sq.wrapDest) < 1.4) {
      this.wrapDone = true;
      agent.role = 'hold';
      return false;
    }
    if (agent.travel.pathPending) {
      agent.wantFire = false;
      const gaveUp = this.giveUpIfStuck(dt, target, agent.position.distanceTo(target));
      if (gaveUp) {
        this.wrapDone = true;
        agent.role = 'hold';
      }
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- giveUpIfStuck() may clear the path
      return agent.travel.pathPending || agent.wantFire;
    }
    // A route already installed by the shared budget is success. Do not solve again.
    let matching = false;
    if (sq.hasWrapDest && agent.travel.hasMoveTarget) {
      const dx = agent.travel.moveTarget.x - sq.wrapDest.x;
      const dz = agent.travel.moveTarget.z - sq.wrapDest.z;
      matching = dx * dx + dz * dz < 2;
    }
    if (matching || this.goOffAxis(target)) {
      agent.releaseCover();
      agent.setState(STATE.FLANK);
      sq.claimFlank(agent);
      agent.wantFire = false;
      return true;
    }
    // Created this tick, so the give-up above cannot have elapsed yet.
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- goOffAxis() may queue a path
    if (agent.travel.pathPending) {
      agent.wantFire = false;
      return true;
    }
    return false;
  }

  /** Leave for the overwatch point the squad picked. */
  takeElevation(point: BakedCoverPoint): void {
    const { agent } = this;
    agent.peek.end();
    agent.setState(STATE.COMBAT);
    agent.cover = point;
    agent.coverPos.set(point.x, point.y, point.z);
    agent.peek.firePos.copy(agent.coverPos);
    this.elevatedRouteChecked = false;
    agent.peek.fails = 0;
    agent.travel.goTo(agent.coverPos);
  }

  rejectCover(reason: string): void {
    const { agent } = this;
    if (agent.cover) agent.positions.rememberFailed(agent.cover);
    this.coverFailure = reason;
    agent.travel.coverPathMax = Infinity;
    agent.peek.end();
    agent.releaseCover();
    agent.travel.stop();
    agent.travel.repathTimer = 0.6;
  }

  breakFriendlyPeek(): void {
    const { agent } = this;
    this.engaging = false;
    this.engageCooldown = FRIENDLY_HOLD;
    agent.rifle.friendlyBlock = 0;
    // A blocked defensive shot must not discard an active flank/retreat route.
    if (agent.state === STATE.COMBAT || agent.state === STATE.SUPPRESSED) {
      agent.reposition.start('friendly-lane');
      if (!agent.reposition.active) this.rejectCover('friendly-lane');
    }
    agent.peek.timer = agent.rng.range(0.5, 1.1);
  }
}
