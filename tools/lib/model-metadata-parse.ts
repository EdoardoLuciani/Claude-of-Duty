import { readFileSync } from 'node:fs';

import type { BakedManifest } from '../worldgen/metadata.ts';

/** A map's level.json, in the shape tools/export-world.ts type-checks when it writes one. */
export function readWorldManifest(file: string | URL): BakedManifest {
  // oxlint-disable-next-line typescript/no-unsafe-return -- written by the exporter.
  return JSON.parse(readFileSync(file, 'utf8'));
}
