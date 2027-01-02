import * as THREE from 'three';

import type { Agent } from './agent.ts';
import { Trigger } from './trigger.ts';
import { applySpread, RIFLE } from './tuning.ts';

const _dir = new THREE.Vector3();

/** Aims and fires a soldier's rifle, never through a wall or a teammate. */
export class Rifle extends Trigger {
  friendlyBlock: boolean = false;
  muzzleBlocked: boolean = false;

  constructor(private readonly agent: Agent) {
    super();
  }

  /** The rifle is up and pointing at `target`. */
  muzzleAligned(target: THREE.Vector3): boolean {
    const { shouldered, muzzleWorld, muzzleDir } = this.agent.animator;
    return (
      shouldered && _dir.subVectors(target, muzzleWorld).normalize().dot(muzzleDir) >= RIFLE.aligned
    );
  }

  update(dt: number): void {
    const { agent } = this,
      { animator, aimTarget, phys } = agent;
    this.pass(dt, agent.speed);
    this.friendlyBlock = this.muzzleBlocked = false;
    if (agent.climb.live) {
      agent.wantFire = false;
      return;
    }
    if (agent.hasTarget) aimTarget.copy(agent.lastKnown);
    else {
      const { eye, yaw } = agent;
      aimTarget.set(eye.x + Math.sin(yaw) * 12, eye.y, eye.z + Math.cos(yaw) * 12);
    }
    if (!agent.wantFire || animator.reloading || animator.throwing || animator.vaulting) return;
    this.muzzleBlocked = !phys.lineOfSight(animator.muzzlePlanned, aimTarget, phys.MASK.SIGHT);
    if (this.muzzleBlocked || !this.muzzleAligned(aimTarget)) return;
    // A long frame may owe more than one round; the bound drops the rest.
    for (let n = 0; n < RIFLE.perFrame && this.cooldown <= 0 && this.fireRound(dt); n++);
  }

  /** Fire one round; false ends this frame's fire. */
  private fireRound(dt: number): boolean {
    const { agent } = this,
      { animator, aimTarget } = agent,
      seconds = this.reload();
    if (seconds) {
      animator.reload(seconds);
      agent.ai.emitReload(agent);
      return false;
    }
    const origin = animator.muzzleWorld,
      { spread, sway } = this;
    // Once it is up, the rifle fires where he aims: the spread covers the rest.
    const dir = _dir.subVectors(aimTarget, origin).normalize();
    applySpread(dir, agent.rng, spread);
    const shot = agent.ai.onAgentFire(agent, origin, dir);
    if (!shot) {
      this.friendlyBlock = true;
      return false;
    }
    this.fired(dt);
    animator.fire(1);
    if (agent.ctx.peek('telemetry'))
      agent.ctx.events.emit('shot:fired', {
        shot,
        shooter: agent,
        weapon: 'ai_rifle',
        from: origin,
        aim: new THREE.Vector3().subVectors(aimTarget, origin).normalize(),
        bore: animator.muzzleDir,
        targetAt: agent.ai.playerPosition(new THREE.Vector3()),
        targetVisible: agent.hasTarget,
        speed: agent.speed,
        stance: agent.crouch ? 'crouch' : 'stand',
        rounds: this.ammo,
        spread: { rested: RIFLE.spread, sway },
      });
    return true;
  }
}
