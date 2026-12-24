import type { ReloadPhase } from '../core/events.ts';
import { WEAPON_DEFS } from './defs.ts';
import type { WeaponDef } from './defs.ts';
import type { WeaponSystem } from './index.ts';

const byFullest = (a: number, b: number): number => b - a;

/** Swaps magazines and feeds shells on the beats of the reload clips. */
export class Reloader {
  /** A tube reload carries on with another shell when the current one is in. */
  tubeLoop = false;
  /** Between the active reload clip's `magout` and `magin` beats. */
  magazineOut = false;
  private payload: { weapon: WeaponDef; phase: ReloadPhase } = {
    weapon: WEAPON_DEFS.rifle,
    phase: 'start',
  };

  constructor(private readonly weapons: WeaponSystem) {}

  start(): boolean {
    const { weapons } = this;
    weapons._interruptHeal('reload');
    const s = weapons.state;
    if (
      weapons.disabled ||
      !s ||
      weapons.reloading ||
      weapons.switching ||
      weapons.cycling ||
      weapons.pumping
    )
      return false;
    if (weapons._hands.state !== 'weapon') return false;
    if (s.spares.length === 0) return false;
    const tube = s.def.reloadStyle === 'tube';
    if (tube && s.chambered && s.mag >= s.def.magSize) return false;
    weapons.viewmodel.stopClip();
    const empty = !s.chambered && (s.mag === 0 || s.def.boltAction);
    weapons.viewmodel.play(empty ? 'reloadEmpty' : 'reloadTac');
    this.tubeLoop = tube;
    return true;
  }

  /** Act on a beat only the reload clips have; `empty` for the reload from a dry gun. */
  onBeat(name: string, empty: boolean): void {
    const { weapons } = this;
    switch (name) {
      case 'start':
        this.magazineOut = false;
        this.emit('start');
        break;
      case 'magout':
        this.magazineOut = true;
        this.emit('magout');
        break;
      case 'magdrop':
        if (weapons.state?.mag === 0) weapons.droppedMags.drop();
        break;
      case 'magin':
        this.magazineOut = false;
        this.emit('magin');
        this.complete(empty);
        break;
      case 'shellin':
        if (this.insertShell()) this.emit('shellin');
        break;
      case 'pump':
        this.emit('boltopen');
        break;
      case 'charge':
        this.emit('charge');
        break;
      case 'end':
        this.emit('end');
        if (this.tubeLoop) this.continueTube();
        break;
      default:
        break;
    }
  }

  /** Feed the next round into an empty chamber. */
  chamber(onlyWhileCycling = false): void {
    const { weapons } = this;
    const s = weapons.state;
    if (s && !s.chambered && s.mag > 0 && (!onlyWhileCycling || weapons.cycling)) {
      s.mag--;
      s.chambered = true;
    }
  }

  /** A tactical reload keeps the chambered round; an empty reload feeds one from the spare. */
  complete(empty: boolean): void {
    const { weapons } = this;
    const s = weapons.state;
    if (!s) return;
    const spares = s.spares;
    // Commit both sides of the swap at magin. Cancelling before it changes neither.
    const next = spares[0];
    if (!next) return;
    if (s.mag === 0) spares.shift();
    else {
      spares[0] = s.mag;
      spares.sort(byFullest);
    }
    s.mag = next;
    if (empty && !s.chambered && s.mag > 0) {
      s.mag--;
      s.chambered = true;
    }
    if (s.def.id === 'lmg') weapons._syncAmmoState(s);
  }

  private insertShell(): boolean {
    const { weapons } = this;
    const s = weapons.state;
    if (!s || (s.chambered && s.mag >= s.def.magSize)) return false;
    const spares = s.spares;
    const last = spares.length - 1;
    if (last < 0) return false;
    // Finish the open shell bundle before opening another one.
    if (spares[last] === 1) spares.pop();
    else spares[last]--;
    if (s.chambered) s.mag++;
    else s.chambered = true;
    return true;
  }

  private continueTube(): void {
    const { weapons } = this;
    const s = weapons.state;
    if (!this.tubeLoop || !s || s.spares.length === 0 || s.mag >= s.def.magSize) {
      this.tubeLoop = false;
      return;
    }
    weapons.viewmodel.play('reloadTac');
  }

  emit(phase: ReloadPhase): void {
    const { weapons } = this;
    const current = weapons.current;
    if (!current) return;
    this.payload.weapon = current;
    this.payload.phase = phase;
    weapons.ctx.events.emit('weapon:reload', this.payload);
  }
}
