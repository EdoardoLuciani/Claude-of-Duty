#!/usr/bin/env bun
/**
 * Bake the FX atlases and the blood on the lens to PNG so boot does not spend time on CPU noise. Runtime loads
 * public/models/proc/; tools/build-assets.ts runs this when the files are missing or stale.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { Rng } from '../src/core/rng.ts';
import { buildDecalAtlas, buildParticleAtlas } from './lib/fx-atlas.ts';
import { buildLensBlood, LENS_BLOOD_HEIGHT, LENS_BLOOD_WIDTH } from './lib/lens-blood.ts';
import { encodePng } from './lib/png.ts';

const OUT = resolve(import.meta.dirname, '../public/models/proc');
const SEED = 0x5eed1234;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const size of [512, 1024]) {
  const fxRng = new Rng(SEED);
  const particles = buildParticleAtlas(fxRng.fork(), size);
  const decals = buildDecalAtlas(fxRng.fork(), size);
  for (const [name, data] of [
    [`fx-particles-${size}`, particles],
    [`fx-decals-${size}-albedo`, decals.albedo],
    [`fx-decals-${size}-normal`, decals.normal],
    [`fx-decals-${size}-orm`, decals.orm],
  ] as const)
    writeFileSync(join(OUT, `${name}.png`), encodePng(data, size, size));
}
writeFileSync(
  join(OUT, 'lens-blood.png'),
  encodePng(buildLensBlood(new Rng(SEED)), LENS_BLOOD_WIDTH, LENS_BLOOD_HEIGHT)
);
