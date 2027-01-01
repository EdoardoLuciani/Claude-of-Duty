import * as THREE from 'three';

import { clamp, clamp01, damp, lerp, Spring, TAU, wrapAngle } from '../core/math.ts';
import type { Rng } from '../core/rng.ts';
import type { BuiltWeaponDef } from './attachment-rules.ts';
import { HIP_SWAY } from './defs.ts';
import { Noise1, Spring3 } from './mathx.ts';
import type { ViewState } from './runtime-types.ts';

/** Turn-lag spring rates (Hz) for the bare gun; heavier builds scale them down. */
const LAG_FREQ = 5.1;
const LAG_ROT_FREQ = 5.85;

const _e = new THREE.Euler(0, 0, 0, 'XYZ');

/** Movement (m) and rotation (radians) of the gun on top of its rest pose. */
export interface ViewOffset {
  px: number;
  py: number;
  pz: number;
  rx: number;
  ry: number;
  rz: number;
}

/** How the held gun drifts, bobs with the stride and lags behind turns. */
export class Sway {
  private turnRate: { yaw: number; pitch: number } = { yaw: 0, pitch: 0 };
  private hasPrev: boolean = false;
  private prevPitch: number = 0;
  private prevYaw: number = 0;
  private bobPhase: number = 0;
  // Frequencies/damping are fitted to the previous one-step-per-frame response at 60 Hz.
  private jumpSpring: Spring = new Spring(4.9, 0.75);
  private landSpring: Spring = new Spring(6.35, 0.87);
  lag: Spring3 = new Spring3(LAG_FREQ, 0.62);
  lagRot: Spring3 = new Spring3(LAG_ROT_FREQ, 0.61);
  private noise: Noise1[];
  private noiseRates: number[] = [0.13, 0.19, 0.271, 0.083, 0.117, 0.163];
  private noiseT: number = 0;
  /** Smoothed `ViewState.steadiness`: stance/movement steps would otherwise snap the sway. */
  private steadiness: number = 1;
  /** This frame's idle drift, about -1..1 per axis, and the breathing under it. */
  x = 0;
  y = 0;
  z = 0;
  breath = 0;

  constructor(rng: Rng) {
    this.noise = Array.from({ length: 6 }, (): Noise1 => new Noise1(rng, 512));
  }

  jump(): void {
    this.jumpSpring.impulse(-1.2);
  }

  land(speed: number): void {
    this.landSpring.impulse(clamp(speed * 0.45, 0.4, 3.4));
  }

  /** Measure how fast the view turns. */
  trackTurn(camera: THREE.Quaternion, dt: number): void {
    _e.setFromQuaternion(camera, 'YXZ');
    const yaw = _e.y;
    const pitch = _e.x;
    if (this.hasPrev && dt > 1e-5) {
      const dy = wrapAngle(yaw - this.prevYaw) / dt;
      const dp = wrapAngle(pitch - this.prevPitch) / dt;
      // Low-pass, then clamp: a teleport must not throw the gun off screen.
      this.turnRate.yaw = damp(this.turnRate.yaw, clamp(dy, -9, 9), 18, dt);
      this.turnRate.pitch = damp(this.turnRate.pitch, clamp(dp, -9, 9), 18, dt);
    } else {
      this.turnRate.yaw = 0;
      this.turnRate.pitch = 0;
    }
    this.prevYaw = yaw;
    this.prevPitch = pitch;
    this.hasPrev = true;
  }

  /** Set `offset` to idle sway, stride bob and turn lag. */
  write(
    offset: ViewOffset,
    def: BuiltWeaponDef,
    s: ViewState,
    ads: number,
    sprintT: number,
    dt: number
  ): void {
    this.steadiness = damp(this.steadiness, s.steadiness, 6, dt);
    // Stance and movement steady the hold at hip and ADS alike; sprint keeps its own sway.
    const hold = lerp(HIP_SWAY, 0.22, ads) * this.steadiness;
    const swayScale = def.swayScale * lerp(hold, 1, sprintT) * lerp(1, 1.5, sprintT);
    // More inertia steadies the gun: it wanders slower over the same reach.
    const swingRate = def.swingRate;
    this.noiseT += dt * swingRate;
    const n = this.noise;
    const nr = this.noiseRates;
    const t = this.noiseT;
    // Layered, incommensurate rates: the pattern does not repeat in a session.
    const x = (this.x = n[0].fbm(t * nr[0], 3) * 0.55 + n[3].fbm(t * nr[3] * 2.3, 2) * 0.45);
    const y = (this.y = n[1].fbm(t * nr[1], 3) * 0.55 + n[4].fbm(t * nr[4] * 2.1, 2) * 0.45);
    const z = (this.z = n[2].fbm(t * nr[2], 2) * 0.6 + n[5].fbm(t * nr[5] * 1.7, 2) * 0.4);
    // Breathing: a slow 0.22 Hz cycle under the noise.
    const breath = (this.breath = Math.sin(t * 1.38) * 0.5 + Math.sin(t * 0.61 + 1.1) * 0.25);

    offset.px = x * 0.0075 * swayScale;
    offset.py = (y * 0.006 + breath * 0.0022) * swayScale;
    offset.pz = z * 0.004 * swayScale;
    offset.rx = (y * 0.021 + breath * 0.006) * swayScale;
    offset.ry = x * 0.028 * swayScale;
    offset.rz = z * 0.017 * swayScale;

    const speed = s.speed;
    const bobAmt =
      def.bobScale * clamp01(speed / 4.2) * lerp(1, 0.28, ads) * (s.airborne ? 0.25 : 1);
    if (speed > 0.05) {
      // Stride frequency scales with speed; sprint takes longer strides.
      this.bobPhase += dt * (3.1 + speed * 0.72) * (s.sprint ? 1.05 : 1);
      if (this.bobPhase > TAU * 64) this.bobPhase -= TAU * 64;
    }
    const bp = this.bobPhase;
    offset.px += Math.sin(bp) * 0.0165 * bobAmt;
    offset.py += (Math.abs(Math.cos(bp)) - 0.6) * 0.0125 * bobAmt;
    offset.pz += Math.sin(bp * 2) * 0.0055 * bobAmt;
    offset.rz += Math.sin(bp) * 0.031 * bobAmt;
    offset.rx += Math.cos(bp * 2) * 0.014 * bobAmt;
    offset.ry += Math.sin(bp + 0.6) * 0.019 * bobAmt;

    // A heavier swing lags further behind a turn and settles slower: lag grows and the spring's
    // rate falls with the square root of inertia against the M4.
    const lagScale = lerp(1, 0.42, ads) * Math.sqrt(def.swingInertia);
    this.lag.freq = LAG_FREQ * swingRate;
    this.lagRot.freq = LAG_ROT_FREQ * swingRate;
    const av = this.turnRate;
    this.lag.step(
      dt,
      clamp(-av.yaw * 0.019, -0.05, 0.05) * lagScale,
      clamp(av.pitch * 0.014, -0.04, 0.04) * lagScale,
      clamp(-Math.abs(av.yaw) * 0.006, -0.03, 0.03) * lagScale
    );
    // Pitch/yaw lag is hip aim error; roll spins about the bore and keeps the turn's feel.
    this.lagRot.step(
      dt,
      clamp(-av.pitch * 0.022, -0.07, 0.07) * lagScale,
      clamp(av.yaw * 0.025, -0.09, 0.09) * lagScale,
      clamp(-av.yaw * 0.055, -0.2, 0.2) * lagScale
    );
    offset.px += this.lag.x;
    offset.py += this.lag.y;
    offset.pz += this.lag.z;
    offset.rx += this.lagRot.x;
    offset.ry += this.lagRot.y;
    offset.rz += this.lagRot.z;
  }

  /** Add the dips of jumping and landing. */
  addFootfalls(offset: ViewOffset, dt: number): void {
    this.jumpSpring.step(dt, 0);
    this.landSpring.step(dt, 0);
    offset.py -= this.landSpring.value * 0.014 + this.jumpSpring.value * 0.006;
    offset.rx -= this.landSpring.value * 0.05;
  }

  /** Stand still and level at `phase` of the idle drift. */
  freeze(phase: number, steadiness: number): void {
    this.lag.reset();
    this.lagRot.reset();
    this.bobPhase = 0;
    this.turnRate.yaw = 0;
    this.turnRate.pitch = 0;
    this.hasPrev = false;
    this.noiseT = phase;
    this.steadiness = steadiness;
  }
}
