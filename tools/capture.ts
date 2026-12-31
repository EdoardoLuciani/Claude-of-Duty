#!/usr/bin/env bun
/**
 * Deterministic native-WebGPU screenshot harness. Starts this checkout's own dev server;
 * --port=<n> shares a running one. Fails on a black frame or any browser error.
 * Usage: bun tools/capture.ts --shot=hero --out=/tmp/hero.png
 *        bun tools/capture.ts --map=training-grounds --shot=canopyNoon --out=/tmp/canopy.png
 *        bun tools/capture.ts --shot=roomDay --indirect=1000 --out=/tmp/incident.png # white in lux
 *        bun tools/capture.ts --weapon=mcx --clip=reloadEmpty --at=2.5 --out=/tmp/mcx-charge.png
 *        bun tools/capture.ts --weapon=pistol --muzzle=suppressor --shot=ads --out=/tmp/p320.png
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
  type AttachmentConfig,
  isAttachmentConfig,
  perSlot,
  SLOTS,
} from '../src/weapons/attachment-rules.ts';
import { isWeaponId } from '../src/weapons/defs.ts';
import {
  collectBrowserErrors,
  ensureDevServer,
  freePort,
  launchChromium,
  stopDevServer,
} from './lib/browser-harness.ts';
import { advanceClipTo, captureFrame, waitForBoot } from './lib/native-render.ts';

const { values: args } = parseArgs({
  options: {
    port: { type: 'string' },
    w: { type: 'string', default: '1920' },
    h: { type: 'string', default: '1080' },
    map: { type: 'string' },
    shot: { type: 'string' },
    weapon: { type: 'string' },
    optic: { type: 'string' },
    muzzle: { type: 'string' },
    rail: { type: 'string' },
    foregrip: { type: 'string' },
    clip: { type: 'string' },
    at: { type: 'string' },
    indirect: { type: 'string' },
    settle: { type: 'string', default: '90' },
    timeout: { type: 'string', default: '90000' },
    out: { type: 'string' },
    executable: { type: 'string' },
    list: { type: 'boolean' },
    verbose: { type: 'boolean' },
  },
});
const PORT = Number(args.port ?? freePort());
const W = Number(args.w);
const H = Number(args.h);
const CLIP = args.clip;
const AT = Number(args.at);
if (CLIP !== undefined || args.at !== undefined) {
  if (!CLIP || !args.at?.trim() || !Number.isFinite(AT) || AT < 0)
    throw new Error('Use --clip=<gesture> with --at=<non-negative seconds>');
  if (args.list) throw new Error('--clip/--at cannot be combined with --list');
}
const SHOT = args.shot ?? (CLIP ? 'weapon' : 'default');
const OUT = resolve(args.out ?? `shots/${SHOT}.png`);
const TIMEOUT = Number(args.timeout);
// Let temporal effects, streaming and LOD settle before capture.
const SETTLE = Number(args.settle);
const WEAPON = args.weapon ?? 'rifle';
if (!isWeaponId(WEAPON)) throw new Error(`Unknown weapon: ${WEAPON}`);
// A missing slot or `none` keeps the base part.
const requested = perSlot((slot): string | null => {
  const id = args[slot];
  return id === undefined || id === 'none' ? null : id;
});
// The game's own rule: unknown ids and unverified fits are rejected.
if (!isAttachmentConfig(requested, WEAPON))
  throw new Error(`${WEAPON} does not accept ${JSON.stringify(requested)}.`);
const ATTACHMENTS: AttachmentConfig = requested;

const server = await ensureDevServer({ port: PORT });
let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
const logs: string[] = [];
const errors: string[] = [];
let failed: Error | null = null;
try {
  browser = await launchChromium({
    headless: true,
    ...(args.executable ? { executablePath: args.executable } : {}),
    args: [
      '--ignore-gpu-blocklist',
      '--enable-gpu-rasterization',
      '--enable-zero-copy',
      '--disable-frame-rate-limit',
      '--force-color-profile=srgb',
      '--force-device-scale-factor=1',
      '--hide-scrollbars',
      '--mute-audio',
    ],
  });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  page.on('console', (m): void => {
    logs.push(`[${m.type()}] ${m.text()}`);
  });
  collectBrowserErrors(page, errors);
  page.on('pageerror', (e): void => {
    logs.push(`[pageerror] ${e.message}\n${e.stack ?? ''}`);
  });
  try {
    const mapQuery = args.map ? `&map=${encodeURIComponent(args.map)}` : '';
    await page.goto(`http://127.0.0.1:${PORT}/?capture=1${mapQuery}`, {
      waitUntil: 'domcontentloaded',
      timeout: TIMEOUT,
    });
    await waitForBoot(page, TIMEOUT);
    if (args.weapon || SLOTS.some((slot): boolean => ATTACHMENTS[slot] !== null))
      await page.evaluate(
        ({ id, config }): void => {
          // Acquires a non-starting weapon.
          if (!window.__ENGINE__!.ctx.get('weapons').applyBuild(id, config))
            throw new Error(`Cannot acquire/configure ${id}`);
        },
        {
          id: WEAPON,
          config: ATTACHMENTS,
        }
      );
    if (args.list) {
      const shots: unknown = await page.evaluate('Object.keys(window.__SHOTS__ ?? {})');
      console.log(JSON.stringify(shots, null, 2));
    } else {
      const applied = await page.evaluate(
        ({ s, settle }): ReturnType<NonNullable<Window['__APPLY_SHOT__']>> => {
          if (s === 'default') {
            const { camera } = window.__ENGINE__!;
            return { applied: s, pos: camera.position.toArray(), fov: camera.fov };
          }
          const result = window.__APPLY_SHOT__!(s, { grabFrame: settle });
          if ('error' in result) throw new Error(result.error);
          return result;
        },
        { s: SHOT, settle: SETTLE }
      );
      if (args.weapon)
        await page.evaluate(
          ({ id, shot }): void => {
            const e = window.__ENGINE__!;
            const weapons = e.ctx.get('weapons');
            // The named debug pose selects the reference rifle; switch afterwards
            // while retaining its settled hip/ADS state.
            weapons.setWeaponImmediate(id);
            if (shot === 'ads') {
              e.camera.fov = e.config.fov * (weapons.current?.adsFovScale ?? e.config.adsFovScale);
              e.camera.updateProjectionMatrix();
            }
          },
          { id: WEAPON, shot: SHOT }
        );
      logs.push(`[shot] ${JSON.stringify(applied)}`);
      await page.evaluate((frames): Promise<number> => window.__PUMP__!(frames), SETTLE);
      const clip = CLIP && (await page.evaluate(advanceClipTo, { name: CLIP, at: AT }));
      await page.evaluate((): Promise<number> => window.__PRESENT__!(2));
      if (args.indirect !== undefined) {
        const data = await page.evaluate(
          (white): Promise<string> => window.__CAPTURE_INDIRECT__!(white),
          Number(args.indirect)
        );
        await Bun.write(OUT, Buffer.from(data, 'base64'));
      } else await Bun.write(OUT, await captureFrame(page));
      if (errors.length) throw new Error(`browser errors: ${errors.join('\n')}`);
      const info: unknown = await page.evaluate('window.__RENDER_INFO__ ?? null');
      console.log(
        JSON.stringify({ ok: true, out: OUT, shot: SHOT, clip, w: W, h: H, info }, null, 2)
      );
    }
  } catch (error) {
    failed = error instanceof Error ? error : new Error(String(error));
  } finally {
    if (failed || args.verbose) {
      const gpu: unknown = await page
        .evaluate(
          (): string =>
            window.__ENGINE__?.ctx.get('render').renderer.backend.constructor.name ?? 'n/a'
        )
        .catch((): string => 'n/a');
      console.error('GPU:', gpu);
      console.error(logs.slice(-60).join('\n'));
    }
  }
} finally {
  try {
    await browser?.close();
  } finally {
    stopDevServer(server);
  }
}
if (failed) {
  console.error(JSON.stringify({ ok: false, error: failed.message }));
  process.exit(1);
}
