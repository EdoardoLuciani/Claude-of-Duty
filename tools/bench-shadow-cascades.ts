#!/usr/bin/env bun
/** Isolated Survival static-caster comparison; never changes the gameplay renderer. */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  ensureDevServer,
  launchChromium,
  parseArgs,
  stopDevServer,
  collectBrowserErrors,
  REPO_ROOT,
} from './lib/browser-harness.ts';
import { waitForGame } from './lib/native-render.ts';
import type { benchmark } from './lib/shadow-benchmark.ts';
const args = parseArgs(),
  port = Number(args.port ?? 8095);
const server = await ensureDevServer({ port });
if (!server)
  throw new Error('Use a free port so the game and benchmark are from the same checkout.');
try {
  const browser = await launchChromium({
    headless: true,
    ...(args.executable ? { executablePath: String(args.executable) } : { channel: 'chromium' }),
    args: [
      '--ignore-gpu-blocklist',
      '--mute-audio',
      '--disable-frame-rate-limit',
      '--disable-gpu-vsync',
    ],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } }),
      errors: string[] = [];
    collectBrowserErrors(page, errors, { validationMessages: true, echo: true });
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, 'lib/shadow-benchmark.ts')],
      target: 'browser',
    });
    if (!build.success) throw new Error(build.logs.map((m): string => m.message).join('\n'));
    const body = await build.outputs[0].text();
    await page.route('**/__shadow-benchmark.js', (route): Promise<void> =>
      route.fulfill({ contentType: 'application/javascript', body })
    );
    await page.goto(`http://127.0.0.1:${port}/?capture=1&lockstep=1&q=high&shot=hero`);
    const adapter = await waitForGame(page);
    const result: Awaited<ReturnType<typeof benchmark>> = await page.evaluate(
      `import('/__shadow-benchmark.js').then(m=>m.benchmark())`
    );
    if (errors.length) throw new Error(errors.join('\n'));
    const mean = (xs: number[]): number => xs.reduce((a, b): number => a + b, 0) / xs.length;
    const summary: Record<string, { cpuMs: number[]; gpuMs: number[] }> = {};
    for (const { mode, cpu, gpu } of result.runs) {
      const row = (summary[mode] ??= { cpuMs: [], gpuMs: [] });
      row.cpuMs.push(mean(cpu));
      row.gpuMs.push(mean(gpu));
    }
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
    writeFileSync(
      String(args.out ?? '/tmp/shadow-cascades.json'),
      JSON.stringify({ revision, browser: browser.version(), adapter, ...result, summary }, null, 2)
    );
    console.log(JSON.stringify({ draws: result.draws, sizes: result.sizes, summary }, null, 2));
  } finally {
    await browser.close();
  }
} finally {
  stopDevServer(server);
}
