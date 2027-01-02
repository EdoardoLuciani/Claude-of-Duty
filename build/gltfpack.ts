import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

export const GLTFPACK_VERSION = 'gltfpack 1.3';

/** Run the pinned native encoder; `GLTFPACK` names another binary than the one on the path. */
export function gltfpack(input: string, output: string, flags: readonly string[]): void {
  const encoder = process.env.GLTFPACK ?? 'gltfpack';
  assert.equal(
    execFileSync(encoder, ['-v'], { encoding: 'utf8' }).trim(),
    GLTFPACK_VERSION,
    'use the pinned native gltfpack build with BasisU support'
  );
  execFileSync(encoder, ['-i', input, '-o', output, ...flags], { stdio: 'inherit' });
}
