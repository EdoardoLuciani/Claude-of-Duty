import type { Vector3Like as Vec3Like } from 'three';

import { TAU } from '../core/math.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { P } from './atlas.ts';
import type { FxSystem } from './index.ts';
import {
  ADDITIVE_LUMINANCE_UNIT,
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
  const gain = fx.render?.cameraGain ?? 1;
  const luminance = Math.min(FLAME_LUMINANCE, (FLAME_DISPLAY_LIMIT * SCENE_LUX) / gain);
  for (let i = 0; i < 2; i++) {
    const s = resetSpawn();
    // The core sits in the nozzle; the cooler plume trails it, smeared along the flight path.
    const core = i === 0;
    const back = core ? 0.15 : 1.1;
    setSpawnPosition(s, nozzle.x + aft.x * back, nozzle.y + aft.y * back, nozzle.z + aft.z * back);
    // Keep pace with the missile for the frame or two the sprite lives.
    setSpawnVelocity(s, -aft.x * speed, -aft.y * speed, -aft.z * speed);
    s.tile = P.FLASH_CORE;
    s.size0 = (core ? 0.75 : 0.5) * rng.range(0.85, 1.15);
    s.size1 = s.size0;
    s.stretch = core ? 0 : PLUME_LENGTH / speed;
    s.life = 0.035;
    s.drag = 0;
    setSpawnColorRamp(s, 1, 0.8, 0.5, 1, 0.55, 0.2);
    s.i0 = ((core ? 1 : 0.5) * luminance) / ADDITIVE_LUMINANCE_UNIT;
    s.i1 = s.i0;
    s.flags = PARTICLE_FLAG_BORN_VISIBLE;
    s.soft = 0.2;
    s.seed = rng.float();
    fx.emitAdd(s);
  }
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
