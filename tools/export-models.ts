#!/usr/bin/env bun
/**
 * Stage Blender-authored soldiers. This script never runs Blender:
 * tools/build-assets.ts regenerates .cache/blender/soldiers/ first.
 *
 * Content hashing covers shared inputs and canonical products. Missing outputs
 * force a full restage; --force bypasses the cache.
 * Runtime retains canonical RIG joints, FLOAT attributes and nine surface groups.
 */

import { readFileSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { VARIANTS } from '../src/ai/soldier.ts';
import {
  loadCommittedSoldiers,
  soldierInputPaths,
  soldierProductPaths,
} from './blender/soldiers/export.ts';
import { hashFiles, sourceClosure } from './lib/source-hash.ts';
import { writeAtomic } from './lib/write-atomic.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'models');
const HASH_STAMP = join(ROOT, 'node_modules', '.cache', 'claude-of-duty-models.hash');

/* ====================================================================== */
/*  soldiers                                                              */
/* ====================================================================== */

function stageSoldier({
  name,
  glb,
  json,
  meta,
}: ReturnType<typeof loadCommittedSoldiers>[number]): void {
  writeAtomic(join(OUT, 'soldiers', `${name}.glb`), glb);
  writeAtomic(join(OUT, 'soldiers', `${name}.json`), json);
  console.log(
    `[models] staged ${name}: ${(meta.stats.triangles / 1000).toFixed(1)}k tris, ` +
      `${(glb.length / 1024).toFixed(0)} KB glb`
  );
}

function modelSourceHash(): string {
  const files = new Set([
    ...sourceClosure(ROOT, ['tools/export-models.ts']),
    ...[...soldierInputPaths(), ...soldierProductPaths()].map((file): string =>
      relative(ROOT, file)
    ),
  ]);
  return hashFiles(ROOT, [...files]);
}

function outputsPresent(): boolean {
  const stems = Object.keys(VARIANTS).map((name): string => `soldiers/${name}`);
  return stems.every(
    (p): boolean => existsSync(join(OUT, `${p}.glb`)) && existsSync(join(OUT, `${p}.json`))
  );
}

/* ====================================================================== */
/*  main                                                                  */
/* ====================================================================== */

const FORCE = process.argv.includes('--force');
const tStart = performance.now();
console.log('[models] exporting to', OUT);

const hash = modelSourceHash();
const soldiers = loadCommittedSoldiers();
if (
  !FORCE &&
  outputsPresent() &&
  existsSync(HASH_STAMP) &&
  readFileSync(HASH_STAMP, 'utf8').trim() === hash
) {
  console.log(`[models] up to date (${hash})`);
} else {
  rmSync(HASH_STAMP, { force: true });
  for (const product of soldiers) stageSoldier(product);
  writeAtomic(HASH_STAMP, hash + '\n');
}

console.log(`[models] done in ${(performance.now() - tStart).toFixed(0)}ms`);
