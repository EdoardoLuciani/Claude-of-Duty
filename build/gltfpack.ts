import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const GLTFPACK_VERSION = 'gltfpack 1.3';

/** Cook a GLB with the pinned native encoder; `GLTFPACK` names another binary than the one on the
 * path. */
export function gltfpack(glb: Uint8Array, flags: readonly string[]): Buffer {
  const encoder = process.env.GLTFPACK ?? 'gltfpack';
  assert.equal(
    execFileSync(encoder, ['-v'], { encoding: 'utf8' }).trim(),
    GLTFPACK_VERSION,
    'use the pinned native gltfpack build with BasisU support'
  );
  const scratch = mkdtempSync(join(tmpdir(), 'gltfpack-'));
  try {
    const input = join(scratch, 'input.glb');
    const output = join(scratch, 'output.glb');
    writeFileSync(input, glb);
    execFileSync(encoder, ['-i', input, '-o', output, ...flags], { stdio: 'inherit' });
    return readFileSync(output);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
