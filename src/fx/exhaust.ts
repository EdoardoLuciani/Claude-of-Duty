import type { Vector3Like as Vec3Like } from 'three';

import { TAU } from '../core/math.ts';
import { P } from './atlas.ts';
import type { FxSystem } from './index.ts';
import {
  additiveIntensity,
  PARTICLE_FLAG_BORN_VISIBLE,
  resetSpawn,
  setSpawnColorRamp,
  setSpawnPosition,
  setSpawnVelocity,
} from './particles.ts';

/** Flame core, cd/m²: burning propellant outshines a sunlit sky. */
const FLAME_LUMINANCE = 120_000;
/** Pre-exposed cap, so a dark-adapted camera does not turn the flame into a white-out. */
const FLAME_DISPLAY_LIMIT = 12;
/** Extra plume length, in plume widths. */
const PLUME_LENGTH = 5;
/** Metres of flight per smoke puff. */
const PUFF_SPACING = 2;

type ExhaustFx = Pick<FxSystem, 'rng' | 'emitAdd' | 'emitLit' | 'render'>;

/** One flame sprite `back` metres out of the nozzle, keeping pace with the missile for the frame
 * or two it lives. */
function flame(
  fx: ExhaustFx,
  nozzle: Vec3Like,
  aft: Vec3Like,
  speed: number,
  back: number,
  size: number,
  stretch: number,
  intensity: number
): void {
  const s = resetSpawn();
  setSpawnPosition(s, nozzle.x + aft.x * back, nozzle.y + aft.y * back, nozzle.z + aft.z * back);
  setSpawnVelocity(s, -aft.x * speed, -aft.y * speed, -aft.z * speed);
  s.tile = P.FLASH_CORE;
  s.size0 = s.size1 = size * fx.rng.range(0.85, 1.15);
  s.stretch = stretch;
  s.life = 0.035;
  s.drag = 0;
  setSpawnColorRamp(s, 1, 0.8, 0.5, 1, 0.55, 0.2);
  s.i0 = s.i1 = intensity;
  s.flags = PARTICLE_FLAG_BORN_VISIBLE;
  s.soft = 0.2;
  s.seed = fx.rng.float();
  fx.emitAdd(s);
}

/** One frame of rocket motor: a flame that rides the nozzle and the thin smoke it leaves behind.
 * `aft` is the unit vector out of the nozzle; `length` is the distance flown this frame. */
export function motorExhaust(
  fx: ExhaustFx,
  nozzle: Vec3Like,
  aft: Vec3Like,
  speed: number,
  length: number
): void {
  const rng = fx.rng;
  const intensity = additiveIntensity(FLAME_LUMINANCE, FLAME_DISPLAY_LIMIT, fx.render?.cameraGain);
  // The core sits in the nozzle; the cooler plume trails it, smeared along the flight path.
  flame(fx, nozzle, aft, speed, 0.15, 0.75, 0, intensity);
  flame(fx, nozzle, aft, speed, 1.1, 0.5, PLUME_LENGTH / speed, intensity / 2);
  for (let n = Math.floor(length / PUFF_SPACING + rng.float()); n > 0; n--) {
    const s = resetSpawn();
    const back = 1 + rng.float() * length;
    setSpawnPosition(s, nozzle.x + aft.x * back, nozzle.y + aft.y * back, nozzle.z + aft.z * back);
    setSpawnVelocity(
      s,
      aft.x * 6 + rng.signed(),
      aft.y * 6 + rng.signed(),
      aft.z * 6 + rng.signed()
    );
    s.tile = rng.float() < 0.5 ? P.SMOKE_A : P.SMOKE_B;
    s.size0 = rng.range(0.35, 0.55);
    s.size1 = rng.range(1.4, 2.2);
    s.sizeCurve = 0.5;
    s.life = rng.range(0.9, 1.6);
    s.drag = 1.5;
    s.rot = rng.float() * TAU;
    s.spin = rng.signed() * 0.6;
    setSpawnColorRamp(s, 0.5, 0.49, 0.47, 0.55, 0.54, 0.52);
    s.alpha = rng.range(0.45, 0.65);
    s.alphaCurve = 1.4;
    s.soft = 0.6;
    s.turb = 0.3;
    s.turbFreq = 0.8;
    s.seed = rng.float();
    fx.emitLit(s);
  }
}
