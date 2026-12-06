import { createHash } from 'node:crypto';

import { hashFiles, sourceClosure } from '../lib/source-hash.ts';

// Both the world manifest and encoded-sky slot must change on a mode switch.
// The geometry/clock trace key intentionally excludes the encoder hash.
export const FIELD_BAKE = process.env.OW_SOLAR_FIELD === '1';
export function productSourceHash(root: string, entry: string): string {
  const hash = hashFiles(root, sourceClosure(root, [entry]));
  return FIELD_BAKE
    ? createHash('sha256')
        .update('solar-field:' + hash)
        .digest('hex')
        .slice(0, 16)
    : hash;
}

/** Every first-party module the world exporter executes, including workers. */
export function worldSourceHash(root: string): string {
  return productSourceHash(root, 'tools/export-world.ts');
}
