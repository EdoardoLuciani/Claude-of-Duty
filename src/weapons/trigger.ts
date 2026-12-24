import * as THREE from 'three';

import type { EngineSystems } from '../core/context.ts';
import { DEG } from '../core/math.ts';
import { resolveShotRecoil, type ShotRecoil } from './attachment-rules.ts';
import { RECOIL, shotInterval, STANCE_BRACE, WEAPON_DEFS } from './defs.ts';
import type { WeaponDef } from './defs.ts';
import type { WeaponSystem } from './index.ts';
import type { WeaponState } from './runtime-types.ts';
import type { ViewModel } from './viewmodel.ts';

/** Catch-up bound for held AUTO/BURST fire within one frame. The engine clamps
 *  dt to 0.1 s, which needs at most two 1100 rpm rounds; due rounds beyond the
 *  bound are dropped rather than banked into later frames. */
const MAX_SHOTS_PER_FRAME = 3;

/** Turns trigger pulls into rounds: fire modes, cadence, the shot itself and its recoil. */
export class Trigger {
  /** Seconds until the next round may leave. */
  cooldown: number = 0;
  burstLeft: number = 0;
  burstCooldown: number = 0;
  /** Mode-change latch: the new mode needs a fresh trigger press. */
  latched: boolean = false;
  /** Seconds since the last round. */
  sinceShot: number = 10;
  private muzzle: THREE.Vector3 = new THREE.Vector3();
  private dir: THREE.Vector3 = new THREE.Vector3();
  private right: THREE.Vector3 = new THREE.Vector3();
  private up: THREE.Vector3 = new THREE.Vector3();
  private baseDir: THREE.Vector3 = new THREE.Vector3();
  private disc: { x: number; y: number } = { x: 0, y: 0 };
  private shotRecoil: ShotRecoil = { push: 0, travel: 0, rise: 0 };
  private shotSpec: {
    origin: THREE.Vector3;
    dir: THREE.Vector3;
    speed: number;
    damage: number;
    penetration: number;
    dragK: number;
    maxRange: number;
    weapon: WeaponDef;
    tracer: boolean;
    pellet: number;
  } = {
    origin: new THREE.Vector3(),
    dir: new THREE.Vector3(),
    speed: 0,
    damage: 0,
    penetration: 0,
    dragK: 0,
    maxRange: 0,
    weapon: WEAPON_DEFS.rifle,
    tracer: false,
    pellet: 0,
  };
  private payload: {
    actor: EngineSystems['player'] | null;
    weapon: WeaponDef;
    origin: THREE.Vector3;
    dir: THREE.Vector3;
    seed: number;
  } = {
    actor: null,
    weapon: WEAPON_DEFS.rifle,
    origin: new THREE.Vector3(),
    dir: new THREE.Vector3(),
    seed: 0,
  };
  /** Rounds fired since the last lateUpdate; `shotSeeds[i]` is round i's seed.
   *  The seed slots are reused, so a firing frame allocates nothing. */
  pendingShots: number = 0;
  private shotSeeds: number[] = [];

  constructor(private readonly weapons: WeaponSystem) {}

  /** Forget everything in flight, for a new game. */
  reset(): void {
    this.cooldown = 0;
    this.burstLeft = 0;
    this.burstCooldown = 0;
    this.latched = false;
    this.sinceShot = 10;
    this.pendingShots = 0;
  }

  /** Advance the timers; call before any input this frame. */
  tick(dt: number): void {
    this.sinceShot += dt;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.burstCooldown > 0) this.burstCooldown -= dt;
  }

  /** A loaded tube can fire out of reload; dry clicks still need the same input gate. */
  private canPull(s: WeaponState): boolean {
    const { weapons } = this;
    return (
      !weapons.disabled &&
      !weapons.player.dead &&
      !weapons.switching &&
      !weapons.pumping &&
      this.cooldown <= 0 &&
      (!weapons.reloading || s.def.reloadStyle === 'tube')
    );
  }

  /** One round leaves the barrel. Returns false if the trigger clicked dry. */
  tryFire(): boolean {
    const { weapons } = this;
    const s = weapons.state;
    if (!s || !this.canPull(s)) return false;
    weapons._interruptHeal('fire');
    if (weapons._hands.state !== 'weapon') return false;
    if (!s.chambered) {
      // Physical empty-trigger feedback; do not emit a shot/muzzle flash or alert AI.
      weapons.audio.play('dryfire', null, { dryWeapon: s.def.id });
      this.cooldown = 0.25;
      return false;
    }
    if (weapons.inspecting || weapons.reloading) weapons.viewmodel.stopClip(true);
    weapons.reloader.tubeLoop = false;

    const def = s.def;
    // ---- feed the next round ----
    s.chambered = false;
    const boltAction = def.boltAction === true;
    if (!boltAction && s.mag > 0) {
      s.mag--;
      s.chambered = true;
    }

    // ---- aim: along the bore as held, plus a spread cone ----
    const cam = weapons.ctx.camera;
    weapons.viewmodel.syncToCamera(); // gameplay pose; overlay is applied after lateUpdate
    cam.updateMatrixWorld();
    this.right.set(1, 0, 0).applyQuaternion(cam.quaternion);
    this.up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    weapons.viewmodel.muzzleWorld(this.muzzle);
    // Hip and ADS alike: sway, bob, lag and the gun's own kick move the shot, and the
    // sights show it. The bore runs parallel to the sight line, unzeroed.
    weapons.viewmodel.aimDir(this.baseDir);
    const seed = weapons.rng.u32();
    const pellets = Math.max(1, def.pellets ?? 1);
    const spreadRad = def.spreadAds * DEG;
    // Reuse one bag per shot: `spawn` copies the fields out, and only the aim
    // direction and the pellet index change per pellet.
    const shot = this.shotSpec;
    shot.origin = this.muzzle;
    shot.dir = this.dir;
    shot.speed = def.muzzleVelocity;
    shot.damage = def.damage;
    shot.penetration = def.penetration;
    shot.dragK = def.dragK;
    shot.maxRange = def.maxRange;
    shot.weapon = def;
    shot.tracer = false;
    for (let i = 0; i < pellets; i++) {
      this.dir.copy(this.baseDir);
      if (spreadRad > 1e-5) {
        const d = weapons.rng.disc(this.disc);
        this.dir
          .addScaledVector(this.right, Math.tan(spreadRad) * d.x)
          .addScaledVector(this.up, Math.tan(spreadRad) * d.y)
          .normalize();
      }
      shot.pellet = i;
      weapons.sim.spawn(shot);
    }

    // ---- feedback ----
    // The shot's conserved momentum splits between rearward shove and pitch torque based
    // on the hold's control (shouldered vs hip, shaped by stance brace and airborne
    // looseness). All recoil stays on the weapon rig while the camera takes only the brief punch.
    const recoil = def.recoil;
    const p = weapons.player;
    let brace = STANCE_BRACE[p.stance];
    if (weapons._state.airborne) brace *= RECOIL.airborne;
    resolveShotRecoil(recoil, weapons.adsProgress, this.shotRecoil, brace);
    const rise = this.shotRecoil.rise * (1 + RECOIL.jitter * weapons.rng.signed());
    // Negative swing drifts right; the twist follows the swing, so a straight shot barely rolls.
    const swing = rise * (RECOIL.side * weapons.rng.signed() - RECOIL.bias);
    const yaw = swing * recoil.sideways;
    const roll = swing * recoil.roll * RECOIL.rollShare;
    weapons.viewmodel.addRecoil(rise, yaw, roll, this.shotRecoil.travel);
    p.addPunch(this.shotRecoil.push * RECOIL.punch);
    p.addFireVibe(def.fireVibeAmp);
    this.sinceShot = 0;
    weapons.stats.fired++;
    this.shotSeeds[this.pendingShots++] = seed;

    this.cooldown = shotInterval(def);
    if (boltAction) {
      if (s.mag > 0) weapons.viewmodel.play('cycle');
      else weapons.shells.eject(0.05);
    } else if (def.action === 'pump') {
      weapons.viewmodel.play('pump');
    } else {
      weapons.shells.eject(
        weapons.viewmodel.active?.animation.ejectDelay ?? Math.min(0.05, this.cooldown * 0.45)
      );
    }
    return true;
  }

  /**
   * Fire-mode state machine. Held AUTO and queued BURST rounds add their
   * interval to the timer instead of resetting it, so the remainder of a frame
   * counts toward the next round and cadence does not depend on frame rate.
   */
  run(held: boolean, pressed: boolean, def: WeaponState['def'], s: WeaponState): void {
    // A new mode needs a fresh press. Either release or press clears the latch,
    // so a release missed while paused/frozen cannot strand the next press,
    // even when another gate refuses that press's shot.
    if (!held || pressed) this.latched = false;
    if (this.latched) return;
    switch (s.mode) {
      case 'auto':
        for (let n = 0; held && n < MAX_SHOTS_PER_FRAME && this.cooldown <= 0; n++) {
          const carry = this.cooldown;
          if (!this.tryFire()) break;
          this.cooldown += carry;
        }
        break;
      case 'burst':
        if (pressed && this.burstLeft === 0 && this.burstCooldown <= 0) {
          this.burstLeft = requiredTuning(def.burstCount, 'burstCount');
        }
        for (let n = 0; this.burstLeft > 0 && n < MAX_SHOTS_PER_FRAME && this.cooldown <= 0; n++) {
          const carry = this.cooldown;
          if (this.tryFire()) {
            this.burstLeft--;
            this.cooldown = 60 / requiredTuning(def.burstRpm, 'burstRpm') + carry;
            if (this.burstLeft === 0)
              this.burstCooldown = requiredTuning(def.burstDelay, 'burstDelay');
          } else {
            this.burstLeft = 0;
          }
        }
        break;
      default: // semi
        if (pressed) this.tryFire();
        break;
    }
  }

  /** Announce the rounds fired since the last frame, from the final weapon pose. */
  emitPending(vm: ViewModel): void {
    const { weapons } = this;
    if (this.pendingShots === 0) return;
    const def = weapons.current;
    vm.muzzleWorld(this.payload.origin);
    vm.boreDir(this.payload.dir);
    if (def) this.payload.weapon = def;
    this.payload.actor = weapons.player;
    for (let i = 0; i < this.pendingShots; i++) {
      this.payload.seed = this.shotSeeds[i];
      weapons.ctx.events.emit('weapon:fire', this.payload);
    }
    this.pendingShots = 0;
  }
}

function requiredTuning(value: number | undefined, name: string): number {
  if (value === undefined) throw new Error(`[weapons] missing ${name} tuning`);
  return value;
}
