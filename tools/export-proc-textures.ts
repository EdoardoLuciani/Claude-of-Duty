#!/usr/bin/env bun
/**
 * Bake the FX atlases to PNG so boot does not spend time on CPU noise. Runtime loads public/models/proc/; dev/build generate missing or
 * stale files before serving/building the game.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Rng } from '../src/core/rng.ts';
import { buildDecalAtlas, buildParticleAtlas } from './lib/fx-atlas.ts';
import { encodePng } from './lib/png.ts';
import { hashFiles, sourceClosure } from './lib/source-hash.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'models', 'proc');
const STAMP = join(ROOT, '.cache', 'assets', 'proc.hash');
const SEED = 0x5eed1234;
const force = process.argv.includes('--force');

function sourceHash(): string {
  return hashFiles(ROOT, sourceClosure(ROOT, ['tools/export-proc-textures.ts']));
}

function writePng(file: string, data: unknown, size: number): void {
  if (!(data instanceof Uint8Array) || data.length !== size * size * 4)
    throw new Error(`[proc] invalid RGBA bytes for ${file}`);
  writeFileSync(file, encodePng(data, size, size));
}

const SIZES = [512, 1024];
const outputs = SIZES.flatMap((size): string[] => [
  `fx-particles-${size}.png`,
  ...['albedo', 'normal', 'orm'].map((kind): string => `fx-decals-${size}-${kind}.png`),
]);

function cacheReady(hash: string): boolean {
  return (
    !force &&
    existsSync(STAMP) &&
    readFileSync(STAMP, 'utf8').trim() === hash &&
    outputs.every((file): boolean => existsSync(join(OUT, file)))
  );
}

const hash = sourceHash();
if (cacheReady(hash)) {
  console.log(`[proc] up to date (${hash})`);
  process.exit(0);
}

const t0 = performance.now();
rmSync(STAMP, { force: true });
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

for (const size of SIZES) {
  const fxRng = new Rng(SEED);
  const particles = buildParticleAtlas(fxRng.fork(), size);
  const decals = buildDecalAtlas(fxRng.fork(), size);
  writePng(join(OUT, `fx-particles-${size}.png`), particles.texture.image.data, size);
  writePng(join(OUT, `fx-decals-${size}-albedo.png`), decals.albedo.image.data, size);
  writePng(join(OUT, `fx-decals-${size}-normal.png`), decals.normal.image.data, size);
  writePng(join(OUT, `fx-decals-${size}-orm.png`), decals.orm.image.data, size);
}

mkdirSync(dirname(STAMP), { recursive: true });
writeFileSync(STAMP, hash + '\n');
console.log(`[proc] fx ${SIZES.join('/')} in ${(performance.now() - t0).toFixed(0)}ms (${hash})`);
