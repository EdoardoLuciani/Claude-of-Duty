import * as THREE from 'three';

import { WEAPON_DEFS } from './defs.ts';
import type { WeaponDef, WeaponId } from './defs.ts';
import type { WeaponSystem } from './index.ts';
import type { Viewmodel } from './viewmodel.ts';

/** Throws spent cases from the held weapon's port. */
export class ShellEjector {
  // `weapon:shell` carries the canonical { position, velocity } plus the real
  // case dimensions and a spin, so fx can size and tumble the brass instead of
  // guessing: a 9x19 case is less than half the length of a 5.56x45 one.
  private payload: {
    position: THREE.Vector3;
    velocity: THREE.Vector3;
    weapon: WeaponDef;
    caseLen: number;
    caseRadius: number;
    spin: number;
  } = {
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    weapon: WEAPON_DEFS.rifle,
    caseLen: 0,
    caseRadius: 0,
    spin: 0,
  };
  // A case leaves the port a few ms after its shot.
  queue: Array<{ t: number; weapon: WeaponId | null }> = Array.from(
    { length: 8 },
    (): { t: number; weapon: WeaponId | null } => ({ t: -1, weapon: null })
  );

  constructor(private readonly weapons: WeaponSystem) {}

  eject(delay: number): void {
    const { weapons } = this;
    for (const q of this.queue) {
      if (q.t < 0) {
        q.t = delay;
        q.weapon = weapons.activeId;
        return;
      }
    }
  }

  /** Emit each case whose delay has run out. */
  update(dt: number, vm: Viewmodel): void {
    const { weapons } = this;
    for (const q of this.queue) {
      if (q.t < 0) continue;
      q.t -= dt;
      if (q.t > 0) continue;
      q.t = -1;
      const { active } = vm;
      if (!active || q.weapon !== weapons.activeId || weapons.disabled) continue;
      const { position, velocity } = this.payload;
      vm.ejectCase(position, velocity);
      velocity.multiplyScalar(2.3 + weapons.rng.float() * 1.2);
      velocity.add(weapons.player.velocity);
      this.payload.weapon = weapons.current;
      const { shell } = active.model;
      this.payload.caseLen = shell.caseLen;
      this.payload.caseRadius = shell.rimR;
      this.payload.spin = 28 + weapons.rng.float() * 34;
      weapons.ctx.events.emit('weapon:shell', this.payload);
    }
  }
}
