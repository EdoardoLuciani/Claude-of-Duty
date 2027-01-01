import * as THREE from 'three';

import { bindingLabel } from '../core/bindings.ts';
import type { EngineContext } from '../core/context.ts';
import {
  clearGrenades,
  GRENADE_BODY,
  GRENADE_DAMAGE,
  GRENADE_FUSE,
  GRENADE_RADIUS,
  type LiveGrenade,
  updateGrenades,
} from '../core/grenades.ts';
import type { WeaponSystem } from './index.ts';

export const GRENADES_PER_LIFE = 2;
export const GRENADES_MAX = 6; // bought at the market, +1 per pack
const GRENADE_SPEED = 15; // m/s — SHORT throw keeps roughly today's reach
const GRENADE_LONG_SPEED = 30; // m/s — LONG throw, over double the reach
const GRENADE_SHORT_UP = 1.2; // vertical bias (m/s) of the short toss
const GRENADE_LONG_UP = 2.6; // vertical bias (m/s) — a lofted arc, not a laser

/** The player's grenades: equip, cook, throw, and the ones already in the air. */
export class GrenadeHand {
  /** Thrown and not yet detonated. */
  live: LiveGrenade[] = [];
  /** Grenades left to throw. */
  count: number = GRENADES_PER_LIFE;
  private throwPos: THREE.Vector3 = new THREE.Vector3();

  constructor(private readonly weapons: WeaponSystem) {}

  /** Buy grenades at the market: +n up to the cap. */
  add(n: number): void {
    this.count = Math.min(GRENADES_MAX, this.count + n);
  }

  /**
   * Grenade flow: G equips the grenade (weapon stowed). While it is in hand,
   * LMB cooks and throws LONG, RMB cooks and throws SHORT. The fuse burns only
   * while a mouse button is held — releasing commits the throw with whatever
   * fuse is left. Overcooking detonates in your hand. Equipping is free:
   * selecting a weapon stows the grenade unspent. G only arms; it never
   * throws or stows.
   */
  update(dt: number, input: EngineContext['input'], live: boolean): void {
    const { weapons } = this;
    if (!live) return; // death drops the grenade via its own listener

    // G equips the grenade; weapon keys stow it.
    if (!weapons.grenadeEquipped && input.actionPressed('grenade')) {
      if (!weapons.canEquipAccessory()) return;
      weapons._interruptHeal('grenade');
      if (this.count > 0) {
        weapons.radio.stow();
        if (!weapons._hands.hold('grenade')) return;
        weapons._hideModuleEffects();
        // Arming interrupts a reload in progress, like a weapon switch does.
        if (weapons.reloading) weapons.viewmodel.stopClip();
        weapons.viewmodel.heldGrenade.hold();
        weapons.ui.setPrompt({
          key: bindingLabel('fire'),
          text: 'LONG THROW',
          sub: `${bindingLabel('ads')} SHORT THROW · ${bindingLabel('slot1')}/${bindingLabel('slot2')} STOWS`,
        });
      }
      return;
    }
    const cookAction = weapons._hands.cookAction;
    if (cookAction === null) {
      if (weapons._hands.state !== 'grenade' || this.count <= 0) return;
      const action = input.actionPressed('fire')
        ? 'fire'
        : input.actionPressed('ads')
          ? 'ads'
          : null;
      if (action && weapons._hands.startCook(action)) {
        this.count--;
        weapons.viewmodel.heldGrenade.cook(weapons._hands.throwType);
      }
      return;
    }

    const released = input.actionReleased(cookAction) || !input.action(cookAction);
    const result = weapons._hands.updateCook(dt, GRENADE_FUSE, released);
    if (result === 'committed') {
      // The arm throws; the grenade leaves at the release beat.
      weapons.viewmodel.heldGrenade.throw(weapons._hands.throwType);
    } else if (result === 'overcooked') {
      weapons.viewmodel.heldGrenade.end();
      weapons.ui.clearPrompt();
      weapons.ctx.events.emit('explosion', {
        kind: 'grenade',
        position: this.throwOrigin().clone(),
        radius: GRENADE_RADIUS,
        damage: GRENADE_DAMAGE,
        source: weapons.player,
        shot: weapons.physics.nextShotId(),
      });
    }
  }

  /** Free when equipped; a forced stow releases a committed throw before ending its clip. */
  stow(force = false): boolean {
    const { weapons } = this;
    if (force) this.release();
    let stowed = weapons._hands.stow('grenade');
    if (force && !stowed) stowed = weapons._hands.finishThrow();
    if (!stowed) return false;
    weapons.viewmodel.heldGrenade.end();
    weapons.ui.clearPrompt();
    return true;
  }

  release(): void {
    const { weapons } = this;
    const fuse = weapons._hands.releaseThrow();
    if (fuse !== null) this.throw(fuse, weapons._hands.throwType);
  }

  /** The grenade in hand, or the near side of a wall the hand reaches through. */
  private throwOrigin(): THREE.Vector3 {
    const { physics, player, viewmodel } = this.weapons;
    const eye = player.eyePosition;
    const at = viewmodel.heldGrenade.releasePoint(this.throwPos).sub(eye);
    const { fraction } = physics.sphereCast(
      eye,
      at,
      GRENADE_BODY.radius,
      at.length(),
      physics.MASK.DEBRIS
    );
    return at.multiplyScalar(fraction).add(eye);
  }

  /** Add a live grenade to the world with the shared rigid-body setup. */
  spawn(
    position: { x: number; y: number; z: number },
    velocity: { x: number; y: number; z: number },
    fuse: number
  ): void {
    const { weapons } = this;
    const source = weapons.player;
    const mesh = weapons.createGrenade();
    // Release can occur after this frame's physics-to-render sync.
    mesh.position.set(position.x, position.y, position.z);
    weapons.ctx.scene.add(mesh);
    const body = weapons.physics.addRigidBody({
      ...GRENADE_BODY,
      position,
      velocity,
      object3D: mesh,
    });
    const shot = weapons.physics.nextShotId();
    this.live.push({ body, mesh, fuse, source, shot });
    weapons.ctx.events.emit('grenade:throw', {
      source,
      shot,
      position: new THREE.Vector3().copy(position),
      velocity: new THREE.Vector3().copy(velocity),
    });
  }

  /** Launch a live grenade from the hand at the release beat. The long throw
   *  is a full-power heave (double today's reach), the short throw a compact
   *  toss that lands about where the old G-throw did. */
  private throw(fuse: number, type: 'short' | 'long'): void {
    const { weapons } = this;
    const player = weapons.player;
    const fwd = player.forward;
    const vel = player.velocity;
    const long = type === 'long';
    const speed = long ? GRENADE_LONG_SPEED : GRENADE_SPEED;
    const up = long ? GRENADE_LONG_UP : GRENADE_SHORT_UP;
    this.spawn(
      this.throwOrigin(),
      {
        x: fwd.x * speed + vel.x * 0.6,
        y: fwd.y * speed + up,
        z: fwd.z * speed + vel.z * 0.6,
      },
      fuse
    );
    player.addTrauma(long ? 0.11 : 0.05);
    weapons.audio.ui('grenade_throw', long ? 0.5 : 0.38);
  }

  /** Dying with a live grenade in hand drops it, still cooking, at your feet. */
  dropCooked(): void {
    const { weapons } = this;
    const fuse = weapons._hands.dropCooked(GRENADE_FUSE);
    if (fuse === null) return;
    const player = weapons.player;
    const { x, y, z } = player.feetPosition;
    this.spawn(
      { x, y: y + GRENADE_BODY.radius, z },
      {
        x: weapons.rng.signed() * 0.4,
        y: 1,
        z: weapons.rng.signed() * 0.4,
      },
      Math.max(0.05, fuse)
    );
  }

  /** Burn the fuses of the grenades in the world. */
  updateLive(dt: number): void {
    const { weapons } = this;
    updateGrenades(this.live, dt, weapons.ctx, weapons.physics);
  }

  clear(): void {
    const { weapons } = this;
    clearGrenades(this.live, weapons.physics);
  }
}
