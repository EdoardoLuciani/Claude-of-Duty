#!/usr/bin/env bun
/** `bun run test:e2e`: the browser checks that need a GPU, against one dev server of this
 * checkout. Screenshots land in shots/e2e/; `--update` accepts staged shots that changed. */
import { ensureDevServer, freePort, stopDevServer } from '../../tools/lib/browser-harness.ts';
import { checkReference } from './references.ts';

const update = process.argv.includes('--update');
const port = freePort();
const server = await ensureDevServer({ port });
const failed: string[] = [];

async function run(name: string, ...command: string[]): Promise<boolean> {
  const start = performance.now();
  const child = Bun.spawn([process.execPath, ...command], {
    env: { ...process.env, PORT: String(port) },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  console.log(`${code ? 'FAIL' : 'ok  '} ${name} (${seconds}s)`);
  if (!code) return true;
  failed.push(name);
  console.log(out + err);
  return false;
}

/** Staged shots; `tools/capture.ts` fails on a black frame or a browser error, and each
 * must match its reference image. */
async function captures(): Promise<void> {
  for (const [name, ...args] of [
    ['street', '--shot=hero'],
    // Eyes adapt to the dark slowly; a shorter wait makes the brightness depend on GPU speed.
    ['night', '--shot=night', '--settle=300'],
    ['interior', '--shot=interior'],
    ['ads', '--shot=ads'],
    ['combat', '--shot=combat'],
    ['training', '--map=training-grounds', '--shot=canopyNoon'],
  ]) {
    const captured = await run(
      `capture ${name}`,
      'tools/capture.ts',
      `--port=${port}`,
      `--out=shots/e2e/${name}.png`,
      ...args
    );
    const problem = captured && (await checkReference(name, update));
    if (!problem) continue;
    failed.push(`reference ${name}`);
    console.log(`FAIL reference ${name}: ${problem}`);
  }
}

try {
  // These step frames in lockstep, so sharing the GPU cannot change their results.
  await Promise.all([run('world smoke', 'tests/e2e/world-smoke.ts'), captures()]);
  // This one runs in real time.
  await run('playthrough', 'tests/e2e/playthrough.ts');
} finally {
  stopDevServer(server);
}
if (failed.length) {
  console.error(`e2e failed: ${failed.join(', ')}`);
  process.exitCode = 1;
}
