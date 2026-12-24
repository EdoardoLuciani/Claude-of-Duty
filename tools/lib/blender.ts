import { spawnSync } from 'node:child_process';

/** The version CI installs; asset caches key on it. */
export const BLENDER_VERSION = '5.3.1';
export const BLENDER = process.env.BLENDER ?? 'blender';

/** Run one recipe script to completion; a failure throws with Blender's output. */
export function runBlender(script: string, args: string[], blender = BLENDER): void {
  const { error, status, stdout, stderr } = spawnSync(
    blender,
    [
      ...['-b', '--factory-startup', '-t', '2', '--python-exit-code', '1'],
      ...['--python', script, '--', ...args],
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
  if (error || status !== 0)
    throw new Error(
      `Blender failed on ${script}: ${error?.message ?? `exit ${status}`}\n${stderr ?? ''}\n${stdout ?? ''}`
    );
}
