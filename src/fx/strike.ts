import type { Vector3Like } from 'three';

import { TAU } from '../core/math.ts';
import { P } from './atlas.ts';
import type { FxSystem } from './index.ts';
import {
  resetSpawn,
  setSpawnColorRamp,
  setSpawnPosition,
  setSpawnVelocity,
  SP,
} from './particles.ts';
import { cone, V } from './util.ts';

type StrikeFx = Pick<
  FxSystem,
  'rng' | 'pScale' | 'emitLit' | 'addSmokeColumn' | 'physics' | '_tmpA' | '_tmpB'
>;

/** Pulverised masonry and street dust, darker where it is thrown up as soil. */
function dustColor(shade: number): void {
  setSpawnColorRamp(SP, 0.8 * shade, 0.69 * shade, 0.55 * shade, 0.76, 0.67, 0.55);
  // Undo the shader's darkening of dense sprites: light scatters through dust, unlike soot.
  SP.i0 = SP.i1 = 1.8;
}

/**
 * What heavy ordnance throws out beyond the common explosion recipe: a dirt fountain, chunks,
 * a dust front that follows the street, dust that hangs and blocks sight (the AI's matching
 * cloud is `STRIKE_DUST`), and a tall smoke column over the crater.
 */
export function strikeDebris(fx: StrikeFx, p: Vector3Like, R: number): void {
  const { rng, physics, _tmpA: from, _tmpB: dir } = fx;
  const q = fx.pScale;

  // ---- dirt fountain ------------------------------------------------------
  const nDirt = Math.round(44 * q) + 10;
  for (let i = 0; i < nDirt; i++) {
    cone(V, rng, 0, 1, 0, 0.42, 0.7);
    const sp = R * rng.range(0.7, 2.6);
    const s = resetSpawn();
    setSpawnPosition(s, p.x + V.x * R * 0.1, p.y, p.z + V.z * R * 0.1);
    setSpawnVelocity(s, V.x * sp, V.y * sp, V.z * sp);
    s.tile = i % 3 ? P.DUST : P.SMOKE_B;
    s.size0 = R * rng.range(0.06, 0.12);
    s.size1 = R * rng.range(0.28, 0.52);
    s.sizeCurve = 0.6;
    s.life = rng.range(2.2, 4);
    s.drag = 1.7;
    s.gravity = -5;
    s.rot = rng.float() * TAU;
    s.spin = rng.signed() * 0.8;
    dustColor(rng.range(0.25, 0.5));
    s.alpha = rng.range(0.7, 0.95);
    s.alphaCurve = 1.1;
    s.soft = 0.6;
    s.seed = rng.float();
    fx.emitLit(s);
  }

  // ---- chunks -------------------------------------------------------------
  const nChunk = Math.round(60 * q) + 14;
  for (let i = 0; i < nChunk; i++) {
    cone(V, rng, 0, 1, 0, 1.05, 0.75);
    const sp = rng.range(10, 27);
    const s = resetSpawn();
    setSpawnPosition(s, p.x, p.y + 0.1, p.z);
    setSpawnVelocity(s, V.x * sp, V.y * sp, V.z * sp);
    s.tile = i % 4 ? P.CHIP : P.SPLINTER;
    s.size0 = s.size1 = rng.range(0.15, 0.6);
    s.life = rng.range(2.6, 4.6);
    s.drag = 0.12;
    s.gravity = -9.8;
    s.rot = rng.float() * TAU;
    s.spin = rng.signed() * 11;
    setSpawnColorRamp(s, 0.17, 0.15, 0.13, 0.17, 0.15, 0.13);
    s.alphaCurve = 0.15;
    s.soft = 0.1;
    s.seed = rng.float();
    fx.emitLit(s);
  }

  // ---- dust front ---------------------------------------------------------
  // Walls stop each puff, so the front piles up against them and runs down open streets. Probed
  // above the market stalls, which dust rolls over.
  const nFront = Math.round(90 * q) + 20;
  for (let i = 0; i < nFront; i++) {
    const a = ((i + rng.float()) / nFront) * TAU;
    const size = R * rng.range(0.34, 0.55);
    from.set(p.x, p.y + 4.5, p.z);
    dir.set(Math.cos(a), 0, Math.sin(a));
    const open = R * rng.range(0.6, 2);
    const hit = physics.raycast(from, dir, open + size / 2, physics.MASK.WORLD);
    const reach = Math.max(1, hit.hit ? Math.min(open, hit.distance - size * 0.3) : open);
    const s = resetSpawn();
    s.drag = rng.range(1, 1.5);
    setSpawnPosition(s, p.x, p.y + rng.range(0.4, 1.4), p.z);
    setSpawnVelocity(s, dir.x * reach * s.drag, rng.range(0.4, 1.3), dir.z * reach * s.drag);
    s.tile = i % 3 ? P.SMOKE_A : P.DUST;
    s.size0 = R * 0.14;
    s.size1 = size;
    s.sizeCurve = 0.4;
    s.life = rng.range(7, 13);
    s.gravity = 0.03;
    s.rot = rng.float() * TAU;
    s.spin = rng.signed() * 0.25;
    dustColor(rng.range(0.75, 1));
    s.alpha = rng.range(0.75, 0.95);
    s.alphaCurve = 1.2;
    s.soft = 1;
    s.turb = 0.35;
    s.turbFreq = 0.5;
    s.seed = rng.float();
    fx.emitLit(s);
  }

  // ---- hanging dust -------------------------------------------------------
  const nHang = Math.round(70 * q) + 16;
  for (let i = 0; i < nHang; i++) {
    const a = rng.float() * TAU;
    const r = R * 0.42 * Math.sqrt(rng.float());
    const s = resetSpawn();
    setSpawnPosition(
      s,
      p.x + Math.cos(a) * r,
      p.y + rng.range(0.5, R * 0.34),
      p.z + Math.sin(a) * r
    );
    setSpawnVelocity(s, rng.signed() * 0.5, rng.range(0.1, 0.5), rng.signed() * 0.5);
    s.tile = i % 2 ? P.SMOKE_A : P.SMOKE_B;
    s.size0 = R * 0.26;
    s.size1 = R * rng.range(0.45, 0.66);
    s.sizeCurve = 0.35;
    s.life = rng.range(10, 15);
    // Settles in behind the fireball instead of hiding it.
    s.delay = rng.range(0.2, 0.5);
    s.drag = 0.5;
    s.gravity = 0.02;
    s.rot = rng.float() * TAU;
    s.spin = rng.signed() * 0.15;
    dustColor(rng.range(0.6, 0.95));
    s.alpha = rng.range(0.8, 1);
    s.alphaCurve = 1.2;
    s.soft = 1.2;
    s.turb = 0.4;
    s.turbFreq = 0.35;
    s.seed = rng.float();
    fx.emitLit(s);
  }

  fx.addSmokeColumn(p.x, p.y + 0.5, p.z, {
    radius: R * 0.16,
    duration: 13,
    rate: 5,
    rise: 3.2,
    dark: 0.1,
    life: 7,
    growth: 3.4,
  });
}
