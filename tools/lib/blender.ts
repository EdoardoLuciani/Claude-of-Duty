import { spawnSync } from 'node:child_process';

export const BLENDER_VERSION = '5.3.1';
export const BLENDER = process.env.BLENDER ?? 'blender';

let checked = false;
/** Caches key on the pinned version, so another Blender must not write products. */
export function checkBlender(): void {
  if (checked) return;
  const { error, stdout } = spawnSync(BLENDER, ['--version'], { encoding: 'utf8' });
  if (error)
    throw new Error(
      `Blender not found (${BLENDER}). Install Blender ${BLENDER_VERSION} or set BLENDER.`,
      { cause: error }
    );
  const version = stdout.split('\n')[0].trim();
  if (!version.startsWith(`Blender ${BLENDER_VERSION}`))
    throw new Error(`expected Blender ${BLENDER_VERSION}, found ${version}`);
  checked = true;
}
