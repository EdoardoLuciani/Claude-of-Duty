import type { Vector3Like as Vec3Like } from 'three';

import { TAU } from '../core/math.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { P } from './atlas.ts';
import type { FxSystem } from './index.ts';
import {
  ADDITIVE_LUMINANCE_UNIT,
  resetSpawn,
  setSpawnColorRamp,
  setSpawnPosition,
  setSpawnVelocity,
} from './particles.ts';
import { strikeDebris } from './strike.ts';
import { cone, discOn, V, V2 } from './util.ts';

type ExplosionOptions = {
  kind?: 'grenade' | 'bomb';
  radius?: number;
  up?: Vec3Like;
  position?: Vec3Like;
} & ({ x: number; y: number; z: number } | { position: Vec3Like });
type ExplosionFx = Pick<
  FxSystem,
  | 'rng'
  | 'pScale'
  | 'render'
  | 'emitAdd'
  | 'emitLit'
  | 'hazeRing'
  | 'addSmokeColumn'
  | 'lights'
  | 'scorch'
  | 'physics'
  | '_tmpA'
  | '_tmpB'
>;

/** Fireball, cd/m²: bright enough to read against sunlit walls. */
const FIREBALL_LUMINANCE = 60_000;
/** Authored peak of the fireball recipe, in particle intensity units. */
const FIREBALL_PEAK = 17;
/** Pre-exposed cap on that boost, so it fades out as the camera adapts to the dark. */
const FIREBALL_DISPLAY_LIMIT = 6;

/**
 * Explosions.
 *
 * Ordered the way a real detonation is ordered, because the order is the whole
 * effect:
 *   t=0      white-hot core, gone in 60 ms, plus a real light flash
 *   0-0.4 s  fireball expanding on a decelerating curve, rising on its own heat
 *   0-0.3 s  shockwave: a refraction ring that outruns the fireball
 *   0-0.6 s  debris cone and a ground dust ring thrown radially
 *   0.1-2 s  smoke column that keeps rising and dissipating long after the fire
 *            has gone out, which is what makes the aftermath read
 */

export function explode(fx: ExplosionFx, o: ExplosionOptions): boolean {
  const rng = fx.rng;
  const q = fx.pScale;
  const p = 'x' in o ? o : o.position;
  const R = Math.max(0.6, o.radius ?? 5);
  const up = o.up ?? { x: 0, y: 1, z: 0 };
  const px = p.x;
  const py = p.y;
  const pz = p.z;
  const heavy = o.kind === 'bomb';
  // The additive recipe is authored for the dark; daylight needs the fire's real luminance.
  const fire = Math.max(
    1,
    Math.min(
      FIREBALL_LUMINANCE,
      (FIREBALL_DISPLAY_LIMIT * SCENE_LUX) / (fx.render?.cameraGain ?? 1)
    ) /
      (FIREBALL_PEAK * ADDITIVE_LUMINANCE_UNIT)
  );

  // ---- core flash ---------------------------------------------------------
  let s = resetSpawn();
  setSpawnPosition(s, px, py, pz);
  s.tile = P.FLASH_CORE;
  s.size0 = R * 0.35;
  s.size1 = R * 1.5;
  s.sizeCurve = 0.3;
  s.life = 0.085;
  s.drag = 5;
  setSpawnColorRamp(s, 1, 0.95, 0.85, 1, 0.42, 0.1);
  s.i0 = 85 * fire;
  s.i1 = 0;
  s.alphaCurve = 0.5;
  s.soft = 0.5;
  s.seed = rng.float();
  fx.emitAdd(s);

  // ---- fireball -----------------------------------------------------------
  const nFire = Math.round(12 * q) + 5;
  for (let i = 0; i < nFire; i++) {
    cone(V, rng, up.x, up.y, up.z, 1.5, 0.6);
    const sp = rng.range(1.5, 5.5) * (R / 4);
    s = resetSpawn();
    discOn(V2, rng, up.x, up.y, up.z, R * 0.16);
    setSpawnPosition(s, px + V2.x, py + V2.y + R * 0.05, pz + V2.z);
    setSpawnVelocity(s, V.x * sp, V.y * sp + 1.4, V.z * sp);
    s.tile = P.FIRE;
    s.size0 = R * rng.range(0.18, 0.34);
    s.size1 = R * rng.range(0.7, 1.15);
    s.sizeCurve = 0.34; // most of the expansion happens immediately
    s.life = rng.range(0.3, 0.62);
    s.delay = rng.range(0, 0.06);
    s.drag = rng.range(2.6, 4.2);
    s.gravity = 2.2; // buoyant
    s.rot = rng.float() * TAU;
    s.spin = rng.signed() * 2.2;
    s.r0 = 1;
    s.g0 = rng.range(0.7, 0.92);
    s.b0 = rng.range(0.4, 0.62);
    s.i0 = rng.range(7, FIREBALL_PEAK) * fire;
    s.r1 = 1;
    s.g1 = 0.22;
    s.b1 = 0.04;
    s.i1 = 0.3;
    // Let the dark smoke take over before the cooling flame turns pink on a bright sky.
    s.alphaCurve = fire > 1 ? 1.6 : 0.55;
    s.soft = 0.6;
    s.turb = R * 0.05;
    s.turbFreq = 2.4;
    s.seed = rng.float();
    fx.emitAdd(s);
  }

  // dark hot smoke boiling off the fireball immediately
  const nBoil = Math.round((heavy ? 26 : 9) * q) + 4;
  for (let i = 0; i < nBoil; i++) {
    cone(V, rng, up.x, up.y, up.z, 1.4, 0.7);
    const sp = rng.range(1.2, 4) * (R / 4);
    s = resetSpawn();
    setSpawnPosition(s, px + V.x * R * 0.12, py + R * 0.08, pz + V.z * R * 0.12);
    setSpawnVelocity(s, V.x * sp, V.y * sp + 1.0, V.z * sp);
    s.tile = i % 2 ? P.SMOKE_A : P.SMOKE_B;
    s.size0 = R * rng.range(0.2, 0.34);
    s.size1 = R * rng.range(0.8, 1.35);
    s.sizeCurve = 0.5;
    s.life = rng.range(1.1, 2.2);
    s.delay = rng.range(0.03, 0.16);
    s.drag = 1.9;
    s.gravity = 0.9;
    s.rot = rng.float() * TAU;
    s.spin = rng.signed() * 0.9;
    setSpawnColorRamp(s, 0.1, 0.095, 0.09, 0.19, 0.185, 0.18);
    s.alpha = rng.range(0.55, 0.85);
    s.alphaCurve = 1.5;
    s.soft = 0.7;
    s.turb = R * 0.06;
    s.turbFreq = 1.1;
    s.seed = rng.float();
    fx.emitLit(s);
  }

  // ---- shockwave ----------------------------------------------------------
  fx.hazeRing(px, py, pz, R * 0.25, 9.0, 0.34, 2.2);
  s = resetSpawn();
  setSpawnPosition(s, px, py, pz);
  s.tile = P.RING;
  s.size0 = R * 0.35;
  s.size1 = R * 2.4;
  s.sizeCurve = 0.42;
  s.life = 0.2;
  s.drag = 6;
  setSpawnColorRamp(s, 1, 0.9, 0.78, 1, 0.6, 0.3);
  s.i0 = 3.2;
  s.i1 = 0;
  s.alphaCurve = 1.1;
  s.soft = 1.2;
  s.seed = rng.float();
  fx.emitAdd(s);

  // ---- ground dust ring ---------------------------------------------------
  const nRing = Math.round(11 * q) + 5;
  for (let i = 0; i < nRing; i++) {
    const a = (i / nRing) * TAU + rng.range(-0.2, 0.2);
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const sp = rng.range(4, 9) * (R / 4);
    s = resetSpawn();
    setSpawnPosition(s, px + dx * R * 0.2, py - R * 0.05, pz + dz * R * 0.2);
    setSpawnVelocity(s, dx * sp, rng.range(0.3, 1.4), dz * sp);
    s.tile = i % 3 === 0 ? P.SMOKE_B : P.DUST;
    s.size0 = R * rng.range(0.12, 0.22);
    s.size1 = R * rng.range(0.55, 0.95);
    s.sizeCurve = 0.45;
    s.life = rng.range(0.9, 1.8);
    s.drag = rng.range(2.4, 3.6);
    s.gravity = -0.5;
    s.rot = rng.float() * TAU;
    s.spin = rng.signed() * 1;
    setSpawnColorRamp(s, 0.42, 0.36, 0.29, 0.34, 0.3, 0.25);
    s.alpha = rng.range(0.4, 0.7);
    s.alphaCurve = 1.5;
    s.soft = 0.5;
    s.turb = 0.1;
    s.turbFreq = 1.4;
    s.seed = rng.float();
    fx.emitLit(s);
  }

  // ---- debris cone --------------------------------------------------------
  const nDeb = Math.round(26 * q) + 10;
  for (let i = 0; i < nDeb; i++) {
    cone(V, rng, up.x, up.y, up.z, 1.35, 0.8);
    const sp = rng.range(6, 20) * (0.6 + R / 8);
    s = resetSpawn();
    setSpawnPosition(s, px, py + 0.05, pz);
    setSpawnVelocity(s, V.x * sp, V.y * sp, V.z * sp);
    s.tile = rng.float() < 0.3 ? P.SPLINTER : P.CHIP;
    s.size0 = rng.range(0.01, 0.05);
    s.size1 = s.size0;
    s.life = rng.range(0.7, 1.8);
    s.drag = 0.4;
    s.gravity = -19;
    s.rot = rng.float() * TAU;
    s.spin = rng.signed() * 26;
    setSpawnColorRamp(s, 0.24, 0.21, 0.18, 0.2, 0.18, 0.16);
    s.alphaCurve = 0.3;
    s.soft = 0.06;
    s.seed = rng.float();
    fx.emitLit(s);
  }
  // embers riding the debris
  for (let i = 0; i < Math.round(14 * q) + 5; i++) {
    cone(V, rng, up.x, up.y, up.z, 1.4, 0.9);
    const sp = rng.range(4, 14);
    s = resetSpawn();
    setSpawnPosition(s, px, py + 0.05, pz);
    setSpawnVelocity(s, V.x * sp, V.y * sp, V.z * sp);
    s.tile = P.STREAK;
    s.size0 = rng.range(0.012, 0.03);
    s.size1 = s.size0 * 0.4;
    s.stretch = 1.1;
    s.life = rng.range(0.5, 1.4);
    s.drag = 1.1;
    s.gravity = -13;
    setSpawnColorRamp(s, 1, 0.6, 0.22, 1, 0.18, 0.03);
    s.i0 = rng.range(8, 20) * fire;
    s.i1 = 0.2;
    s.flags = 1;
    s.alphaCurve = 0.6;
    s.soft = 0.06;
    s.seed = rng.float();
    fx.emitAdd(s);
  }

  // ---- lingering smoke column --------------------------------------------
  fx.addSmokeColumn(px, py + R * 0.1, pz, {
    radius: R * 0.35,
    duration: 1.5,
    rate: 9,
    rise: 1.6,
    dark: 0.12,
    life: 3.4,
    growth: 3.2,
  });

  // ---- light + ground scorch ---------------------------------------------
  // A soot-veiled fireball: low end of a physical estimate, so night streets light without whiting out.
  const flashCd = (100_000 * R) / 4;
  fx.lights.flash(px, py + R * 0.15, pz, 1, 0.72, 0.4, flashCd / SCENE_LUX, 0.45, 8, R * 8, 4);
  fx.scorch(px, py, pz, R);
  if (heavy) strikeDebris(fx, p, R);
  return true;
}
