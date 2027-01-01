import * as THREE from 'three';

import { STATE } from './agent-state.ts';
import type { Agent } from './agent.ts';
import { applySpread, COMBAT, type FireStyle } from './tuning.ts';

const FIRE_BLOCK = Object.freeze({
  ACQUIRING: 'acquiring',
  MUZZLE: 'muzzle',
  BURST: 'burst',
  RELOAD: 'reload',
  FRIENDLY: 'friendly',
});

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _muzzleDir = new THREE.Vector3();
const _part = new THREE.Vector3();

/** Aims and fires a soldier's rifle, holding fire for blocked muzzles and teammates. */
export class Rifle {
  readonly fireRate: number;
  burstLeft: number = 0;
  fireCooldown: number = 0;
  burstCooldown: number;
  magSize: number = COMBAT.magSize;
  ammo: number;
  spread: number = COMBAT.spread;
  damage: number = COMBAT.damage;
  friendlyBlock: boolean = false;
  muzzleBlocked: boolean = false;
  fireBlock: string | null = null;
  /** 1 at firing pace, less on first sight of the player, falling to 0 as the soldier settles. */
  unsteady: number = 0;
  /** Seconds since the player was last in view. */
  private unseen = Infinity;
  style: FireStyle = COMBAT;
  /** Recoil built up by recent rounds. */
  kick: number = 0;

  constructor(private readonly agent: Agent) {
    this.fireRate = agent.variantName === 'irregular' ? COMBAT.fireRateIrregular : COMBAT.fireRate;
    this.burstCooldown = agent.rng.range(COMBAT.firstBurstMin, COMBAT.firstBurstMax);
    this.ammo = this.magSize;
  }

  /** The rifle is up and pointing at `target`, give or take how his aim trails a moving one. */
  muzzleAligned(target: THREE.Vector3): boolean {
    const { agent } = this;
    if (!agent.animator.shouldered) return false;
    const from = agent.animator.muzzleWorld;
    const dir = agent.animator.muzzleDir;
    const dx = target.x - from.x,
      dy = target.y - from.y,
      dz = target.z - from.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    return (dir.x * dx + dir.y * dy + dir.z * dz) / len >= COMBAT.aimDot;
  }

  muzzleClear(target: THREE.Vector3): boolean {
    const { agent } = this;
    return agent.phys.lineOfSight(agent.animator.muzzlePlanned, target, agent.phys.MASK.SIGHT);
  }

  updateFireBlock(): void {
    const { agent } = this;
    if (agent.climb.live) {
      this.fireBlock = 'ladder';
      return;
    }
    let reason = null;
    if (agent.state === STATE.COMBAT) {
      if (agent.animator.reloading) reason = FIRE_BLOCK.RELOAD;
      else if (this.friendlyBlock) reason = FIRE_BLOCK.FRIENDLY;
      else if (this.muzzleBlocked) reason = FIRE_BLOCK.MUZZLE;
      else if (!agent.wantFire) reason = FIRE_BLOCK.ACQUIRING;
      else if (this.burstLeft <= 0 && this.burstCooldown > 0) reason = FIRE_BLOCK.BURST;
    }
    this.fireBlock = reason;
  }

  update(dt: number): void {
    const { agent } = this;
    this.fireCooldown -= dt;
    this.burstCooldown -= dt;
    this.kick *= Math.exp(-dt / COMBAT.kickTime);
    this.unsteady = Math.max(
      Math.min(1, agent.speed / COMBAT.firingSpeed),
      this.unsteady - dt / COMBAT.settleTime
    );
    this.unseen += dt;
    if (agent.targetVisible && agent.hasTarget) {
      if (this.unseen > COMBAT.resight) this.unsteady = Math.max(this.unsteady, COMBAT.firstSight);
      this.unseen = 0;
    }
    if (agent.climb.live) {
      agent.wantFire = false;
      this.fireBlock = 'ladder';
      return;
    }
    // where the gun is pointing: lead toward the target with human error
    let t = agent.hasTarget || agent.lastKnownAge < 3 ? agent.lastKnown : null;
    // The gun sits lower than the eyes: aim at a part of the player that it can reach.
    if (t && agent.targetVisible && agent.hasTarget && !this.muzzleClear(t))
      for (let part = 0; part < 3; part++)
        if (this.muzzleClear(agent.ai.playerPosition(_part, part))) {
          t = _part;
          break;
        }
    if (t) {
      // Track the exposed body sample (or the remembered cue).
      _v.set(t.x, t.y + COMBAT.aimChest, t.z);
      const dist = agent.position.distanceTo(_v);
      const wobbleT = agent.ctx.time.elapsed * 1.7 + agent.id;
      const wob = COMBAT.aimWobble + agent.suppression * COMBAT.aimWobbleSuppress;
      _v.x += Math.sin(wobbleT) * wob * dist * COMBAT.aimWobbleLat;
      _v.y += Math.sin(wobbleT * 1.7 + 1.1) * wob * dist * COMBAT.aimWobbleVert;
      _v.z += Math.cos(wobbleT * 0.8) * wob * dist * COMBAT.aimWobbleLat;
      // The gun never trails: only his reaction and turning take time.
      agent.aimTarget.copy(_v);
    } else {
      const fwd = _v.set(Math.sin(agent.yaw), 0, Math.cos(agent.yaw));
      _v2
        .copy(agent.position)
        .addScaledVector(fwd, 12)
        .setY(agent.position.y + agent.eyeHeight - 0.1);
      agent.aimTarget.lerp(_v2, Math.min(1, dt * COMBAT.aimIdleTrack));
    }

    this.friendlyBlock = this.muzzleBlocked = false;
    if (
      !agent.wantFire ||
      agent.animator.reloading ||
      agent.animator.throwing ||
      agent.animator.vaulting
    )
      return;
    if (t && !(this.muzzleClear(t) && this.muzzleAligned(t))) {
      this.muzzleBlocked = true;
      return;
    }
    // A long frame may owe more than one round; the bound drops the rest. Only
    // a round that is already due re-enters, so an emptied magazine still
    // reloads on a later frame rather than with its last shot.
    for (
      let n = 1;
      this.fireRound(dt) && n < COMBAT.maxShotsPerFrame && this.fireCooldown <= 0;
      n++
    );
  }

  /** Fire one round if every gate allows it; false ends this frame's fire. */
  private fireRound(dt: number): boolean {
    const { agent } = this;
    if (this.ammo <= 0) {
      agent.animator.reload(agent.variantName === 'irregular' ? 2.9 : 2.35);
      agent.ai.emitReload(agent);
      this.ammo = this.magSize;
      return false;
    }
    if (this.burstLeft <= 0) {
      if (this.burstCooldown > 0) return false;
      this.burstLeft = agent.rng.int(this.style.burstMin, this.style.burstMax);
      this.burstCooldown =
        agent.rng.range(this.style.burstGapMin, this.style.burstGapMax) +
        agent.suppression * COMBAT.burstGapSuppress;
    }
    if (this.fireCooldown > 0) return false;

    const an = agent.animator;
    const origin = an.muzzleWorld;
    // Once it is up, the rifle fires where he aims: the spread covers the rest.
    const dir = _muzzleDir.subVectors(agent.aimTarget, origin).normalize();
    const settled = this.spread * COMBAT.settledSpread,
      recoil = this.spread * this.kick ** 2 * COMBAT.kickSpread,
      suppression = this.spread * agent.suppression * COMBAT.suppressSpread,
      movement = this.spread * this.unsteady * COMBAT.moveSpread;
    applySpread(dir, agent.rng, settled + recoil + suppression + movement);
    const shot = this.blockedByFriend(origin, dir) ? 0 : agent.ai.onAgentFire(agent, origin, dir);
    if (!shot) {
      this.friendlyBlock = true;
      return false;
    }
    this.friendlyBlock = false;
    // Overshoot of a cooldown that ran out during this frame carries into the
    // next round, so cadence does not depend on frame rate. Older idle time
    // (a burst gap, a block, a reload) does not bank rounds.
    const carry = this.fireCooldown > -dt ? this.fireCooldown : 0;
    this.fireCooldown = 1 / this.fireRate + carry;
    this.kick++;
    this.burstLeft--;
    this.ammo--;
    an.fire(1);
    if (agent.ctx.peek('telemetry'))
      agent.ctx.events.emit('shot:fired', {
        shot,
        shooter: agent,
        weapon: 'ai_rifle',
        from: origin,
        aim: new THREE.Vector3().subVectors(agent.aimTarget, origin).normalize(),
        bore: an.muzzleDir,
        targetAt: agent.ai.playerPosition(new THREE.Vector3()),
        targetVisible: agent.targetVisible,
        speed: agent.speed,
        stance: agent.crouch ? 'crouch' : 'stand',
        rounds: this.ammo,
        spread: { settled, recoil, suppression, movement },
      });
    return true;
  }

  blockedByFriend(origin: THREE.Vector3, dir: THREE.Vector3): boolean {
    const { agent } = this;
    const agents = agent.ai.agents;
    // Keep a conservative near-teammate margin for planning. Actual hitbox
    // contacts (including penetration and deflection) are rejected by
    // onAgentFire's resolved-shot authorization, not a world-blind actor ray.
    const phys = agent.phys;
    let bestT = 80;
    if (agent.targetVisible && agent.hasTarget) {
      const p = agent.lastKnown;
      const px = p.x - origin.x,
        py = p.y - origin.y,
        pz = p.z - origin.z;
      const t = px * dir.x + py * dir.y + pz * dir.z;
      const miss = Math.hypot(px - dir.x * t, py - dir.y * t, pz - dir.z * t);
      if (t > 0.4 && miss < 0.42) bestT = t;
    }
    let blocked = false;
    for (let i = 0; i < agents.length; i++) {
      const o = agents[i];
      if (o === agent || !o.alive) continue;
      const px = o.position.x - origin.x;
      const py = o.position.y + 0.95 - origin.y;
      const pz = o.position.z - origin.z;
      const t = px * dir.x + py * dir.y + pz * dir.z;
      if (t < 0.4 || t > bestT) continue;
      const miss = Math.hypot(px - dir.x * t, py - dir.y * t, pz - dir.z * t);
      if (miss < 0.48) {
        bestT = t;
        blocked = true;
      }
    }
    if (!blocked) return false;
    const wall = phys.raycast(origin, dir, bestT - 0.08, phys.MASK.WORLD);
    return !wall.hit;
  }
}
