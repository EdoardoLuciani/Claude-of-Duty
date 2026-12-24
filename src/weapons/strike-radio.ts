import * as THREE from 'three';

import { bindingLabel } from '../core/bindings.ts';
import type { EngineContext } from '../core/context.ts';
import { isRecord } from '../core/guards.ts';
import { clamp } from '../core/math.ts';
import type { WeaponSystem } from './index.ts';
import { DESIGNATOR, type WeaponLaser } from './laser.ts';
import { RADIO_REQUESTS } from './radio-mesh.ts';

/** Missile strikes: bought at the market, up to 3 charges. */
export const STRIKES_PER_LIFE = 0;
const STRIKES_MAX = 3;
/** Reach of the radio's marking laser: past the far corner of the map. */
const DESIGNATOR_RANGE = 300;
/** Lift off the marked surface, so that surface doesn't shield the blast. */
const MARK_CLEARANCE = 0.1;

/** The handheld radio: its request screen, marking laser and missile strikes. */
export class StrikeRadio {
  /** Highlighted LCD request row; 0 is the missile strike. */
  cursor: number = 0;
  strikes: number = STRIKES_PER_LIFE;
  /** Point just clear of the surface under the radio's laser spot, while it has one. */
  readonly mark: THREE.Vector3 = new THREE.Vector3();
  marked = false;
  private marking = false;

  constructor(private readonly weapons: WeaponSystem) {}

  /** Buy missile strikes at the market: +n up to the cap. */
  addStrikes(n: number): void {
    this.strikes = Math.min(STRIKES_MAX, this.strikes + n);
  }

  /** X equips the radio; weapon keys stow it. Arrows move the LCD cursor and Enter sends.
   * The strike request turns the laser on: fire launches at its spot, aim cancels. */
  update(input: EngineContext['input'], live: boolean): void {
    const { weapons } = this;
    if (!live) return;
    if (!weapons.radioEquipped) {
      if (!input.actionPressed('radio') || weapons.grenadeEquipped || !weapons.canEquipAccessory())
        return;
      weapons._interruptHeal('radio');
      if (!this.equip()) return;
      weapons.audio.playUi('radio_open', 0.9);
    } else if (this.markingTarget) {
      if (input.actionPressed('ads')) this.setMarking(false);
      else if (input.actionPressed('fire') || input.actionPressed('radioSend')) this.launch();
    } else {
      const step =
        Number(input.actionPressed('radioDown')) - Number(input.actionPressed('radioUp'));
      this.cursor = clamp(this.cursor + step, 0, RADIO_REQUESTS - 1);
      if (input.actionPressed('radioSend')) this.send();
    }
    // The LCD redraws only when what it shows actually changes.
    weapons._viewmodel?.heldRadio.setScreen(this.strikes, this.cursor, this.markingTarget);
  }

  /** The radio is out with its laser on. */
  get markingTarget(): boolean {
    const { weapons } = this;
    return weapons.radioEquipped && this.marking;
  }

  equip(): boolean {
    const { weapons } = this;
    if (!weapons._hands.hold('radio')) return false;
    weapons._hideModuleEffects();
    this.cursor = 0;
    this.marking = false;
    if (weapons.reloading) weapons._viewmodel?.stopClip();
    weapons._viewmodel?.heldRadio.hold();
    return true;
  }

  setMarking(on: boolean): void {
    const { weapons } = this;
    this.marking = on;
    this.marked = false;
    if (on)
      weapons.ui.setPrompt({
        key: bindingLabel('fire'),
        text: 'LAUNCH AT LASER',
        sub: `${bindingLabel('ads')} CANCEL`,
      });
    else weapons.ui.clearPrompt();
  }

  send(): void {
    const strike = this.cursor === 0;
    if (!strike) this.deny('radioSend', 'TOP-SECRET', 'REQUEST LOCKED BY HIGHER AUTHORITY');
    else if (this.strikes <= 0)
      this.deny('radioSend', 'NO CHARGES', 'BUY MISSILE STRIKES AT THE MARKET');
    else this.setMarking(true);
  }

  /** Spend a charge on the marked spot; a refused launch keeps it and the laser. */
  launch(): void {
    const { weapons } = this;
    if (weapons.radioSys.airborne) {
      this.deny('fire', 'STAND BY', 'A MISSILE IS ALREADY INBOUND');
      return;
    }
    if (!this.marked || !weapons.radioSys.callStrike(this.mark, weapons.ctx.camera.position)) {
      this.deny('fire', 'NO CLEAR SHOT', 'MARK A SPOT OPEN TO THE SKY');
      return;
    }
    this.strikes--;
    // The launching press must not also fire the weapon it brings back.
    weapons.trigger.latched = true;
    // Back to the weapon; the accepted radio:strike event owns the UI/audio acknowledgment once.
    this.stow();
    weapons._viewmodel?.play('draw');
  }

  private deny(key: 'radioSend' | 'fire', text: string, sub: string): void {
    const { weapons } = this;
    weapons.audio.playUi('radio_denied', 0.9);
    weapons.ui.setPrompt({ key: bindingLabel(key), text, sub });
  }

  /** Point the radio's laser down the view axis and remember where it lands. */
  updateDesignator(laser: WeaponLaser, ctx: EngineContext): void {
    const { weapons } = this;
    const { designator, group } = weapons.viewmodel.heldRadio;
    // Steady in the hand: the aperture follows the view, not the radio's sway.
    group.getWorldQuaternion(designator.quaternion).invert();
    designator.quaternion.multiply(ctx.viewCamera.quaternion);
    const hit = laser.update(
      ctx.camera,
      ctx.viewCamera,
      designator,
      weapons.physics,
      weapons.player,
      ctx.get('render').screenSize.height,
      DESIGNATOR_RANGE,
      DESIGNATOR
    );
    this.marked = hit !== null;
    if (!hit) return;
    const { actor } = hit;
    if (isRecord(actor) && actor.position instanceof THREE.Vector3) {
      // A soldier moves on before impact, so strike the ground they stand on. Drop from their
      // feet, not the hit: an arm on a balcony can reach out over the street.
      const { x, y, z } = actor.position;
      this.mark.set(x, weapons.physics.groundHeight(x, z, y + 1) + MARK_CLEARANCE, z);
    } else this.mark.copy(hit.point).addScaledVector(hit.normal, MARK_CLEARANCE);
  }

  stow(): boolean {
    const { weapons } = this;
    if (!weapons._hands.stow('radio')) return false;
    weapons._viewmodel?.heldRadio.end();
    weapons.ui.clearPrompt();
    return true;
  }
}
