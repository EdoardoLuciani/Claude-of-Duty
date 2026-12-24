import * as THREE from 'three';

import { clamp01, smootherstep } from '../core/math.ts';
import { HAND_POSES } from './hand-poses.ts';
import { handBasis } from './hands.ts';
import { loadRadio } from './radio-mesh.ts';
import type { Viewmodel } from './viewmodel.ts';

/** Camera-space radio close-up, independent of the equipped weapon's hip
 *  transform: the LCD faces the eye just right of and below centre. The rig
 *  rises from `drop` over `raiseTime`. Left hand hangs out of frame. */
const RADIO_HOLD = {
  hand: [0.0529, -0.1814, -0.1825],
  finger: [0.1104, 0.8571, -0.5032],
  back: [0.2314, -0.5146, -0.8256],
  drop: 0.3,
  raiseTime: 0.24,
  /** Held low and right while its laser marks a target, clear of the view. */
  mark: [0.06, -0.05, -0.03],
  markTime: 0.18,
  sway: 0.007,
  tilt: 0.028,
  lhand: [-0.2, -0.36, -0.1],
  lfinger: [0.35, 0.55, -0.76],
  lback: [-0.4, 0.55, 0.73],
};

const _handR = new THREE.Vector3();
const _handQuatR = new THREE.Quaternion();
const _handL = new THREE.Vector3();
const _handQuatL = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'XYZ');

/** The radio in hand, its screen turned to the eye. */
export class HeldRadio {
  group: THREE.Group = new THREE.Group();
  asset: Awaited<ReturnType<typeof loadRadio>> | null = null;
  state: number = 0; // 0 = stowed, 1 = held
  private raise: number = 0;
  /** The radio's laser is out, and the eased move to that hold. */
  private marking = false;
  private mark = 0;
  /** Laser aperture at the foot of the antenna; turned to the view axis every frame. */
  readonly designator: THREE.Object3D = new THREE.Object3D();

  constructor(private readonly vm: Viewmodel) {
    this.group.name = 'ow-radio';
    this.group.position.set(0.0, -0.052, -0.05);
    this.group.rotation.set(-Math.PI / 2, Math.PI, 0);
    // Seat the back against the glove while keeping the top controls clear of the fingertips.
    this.group.translateZ(-0.025);
    this.group.rotateX(0.31);
    vm.armR.poses.radio = {
      ...HAND_POSES.radio,
      thumb: [0.16, 0.28],
      thumbBase: [0.24, 0.25, -0.38],
    };
    this.group.visible = false;
    this.designator.position.set(0.014, 0.108, -0.012);
    this.group.add(this.designator);
    vm.armR.hand.add(this.group);
  }

  hold(): void {
    const { vm } = this;
    if (this.state === 1) return;
    if (vm.heldGrenade.state === 1) vm.heldGrenade.end();
    if (vm.heldBandage.state === 1) vm.heldBandage.end();
    this.state = 1;
    this.raise = 0;
    this.marking = false;
    this.mark = 0;
    this.group.visible = true;
    const w = vm.active;
    if (w) w.group.visible = false;
  }

  end(): void {
    const { vm } = this;
    if (this.state === 0) return;
    this.state = 0;
    this.group.visible = false;
    const w = vm.active;
    if (w) w.group.visible = true;
  }

  setScreen(count: number, cursor: number, marking: boolean): void {
    this.marking = marking;
    this.asset?.setScreen(count, cursor, marking);
  }

  /** Static radio hold: right hand presents the LCD, left hangs. */
  solveHands(): void {
    const { vm } = this;
    _handR.set(RADIO_HOLD.hand[0], RADIO_HOLD.hand[1], RADIO_HOLD.hand[2]);
    handBasis(_handQuatR, RADIO_HOLD.finger, RADIO_HOLD.back);
    if (vm.armR.pose !== 'radio') vm.armR.setPose('radio');
    vm.armR.solve(_handR, _handQuatR);
    _handL.set(RADIO_HOLD.lhand[0], RADIO_HOLD.lhand[1], RADIO_HOLD.lhand[2]);
    handBasis(_handQuatL, RADIO_HOLD.lfinger, RADIO_HOLD.lback);
    if (vm.armL.pose !== 'relaxed') vm.armL.setPose('relaxed');
    vm.armL.solve(_handL, _handQuatL);
  }

  async load(renderer: Parameters<typeof loadRadio>[0]): Promise<void> {
    this.asset = await loadRadio(renderer);
    this.group.add(this.asset.scene);
  }

  /** Raise the radio, or ease it aside while marking; it only drifts with the hand. */
  placeRig(dt: number): void {
    const { vm } = this;
    const { sway } = vm;
    // A little drift and turn lag, independent of weapon recoil and bob.
    this.raise = clamp01(this.raise + dt / RADIO_HOLD.raiseTime);
    const drop = RADIO_HOLD.drop * (1 - smootherstep(0, 1, this.raise));
    this.mark = clamp01(this.mark + ((this.marking ? 1 : -1) * dt) / RADIO_HOLD.markTime);
    const mark = smootherstep(0, 1, this.mark);
    vm.rig.position.set(
      sway.x * RADIO_HOLD.sway + sway.lag.x * 0.22 + RADIO_HOLD.mark[0] * mark,
      (sway.y + sway.breath * 0.5) * RADIO_HOLD.sway +
        sway.lag.y * 0.16 -
        drop +
        RADIO_HOLD.mark[1] * mark,
      RADIO_HOLD.mark[2] * mark
    );
    _e.set(
      sway.y * RADIO_HOLD.tilt + sway.lagRot.x * 0.25,
      sway.x * RADIO_HOLD.tilt + sway.lagRot.y * 0.25,
      sway.z * RADIO_HOLD.tilt + sway.lagRot.z * 0.16,
      'XYZ'
    );
    vm.rig.quaternion.setFromEuler(_e);
  }
}
