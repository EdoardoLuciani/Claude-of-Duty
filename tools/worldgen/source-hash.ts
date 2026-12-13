import { resolve } from 'node:path';

import { hashFiles, sourceClosure } from '../lib/source-hash.ts';

/** Every first-party module the world exporter executes, including workers. */
export function worldSourceHash(root: string): string {
  return hashFiles(root, sourceClosure(root, ['tools/export-world.ts']));
}

// CI keys the world cache on this: `bun tools/worldgen/source-hash.ts`.
if (import.meta.main) console.log(worldSourceHash(resolve(import.meta.dir, '../..')));
