#!/usr/bin/env bun
/**
 * Deterministic native-WebGPU screenshot harness.
 * Usage: bun tools/capture.ts --shot=hero --out=/tmp/hero.png
 *        bun tools/capture.ts --map=training-grounds --shot=canopyNoon --out=/tmp/canopy.png
 *        bun tools/capture.ts --shot=roomDay --indirect=1000 --out=/tmp/incident.png # white in lux
 *        bun tools/capture.ts --reload --out=/tmp/reload
 *        bun tools/capture.ts --weapon=mcx --clip=reloadEmpty --at=2.5 --out=/tmp/mcx-charge.png
 *        bun tools/capture.ts --weapon=pistol --muzzle=suppressor --shot=ads --out=/tmp/p320.png
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import type { Engine } from '../src/core/engine.ts';
import {
  attachmentParam,
  describeAttachments,
  requestedAttachments,
} from '../src/dev/attachments.ts';
import {
  isAttachmentConfig,
  SLOTS,
  type AttachmentConfig,
} from '../src/weapons/attachment-rules.ts';
import { isWeaponId } from '../src/weapons/defs.ts';
import {
  ensureDevServer,
  launchChromium,
  parseArgs,
  stopDevServer,
} from './lib/browser-harness.ts';
import { advanceClipTo, captureNative } from './lib/native-render.ts';

const args = parseArgs();
const PORT = Number(args.port ?? 5173);
const W = Number(args.w ?? 1920);
const H = Number(args.h ?? 1080);
const RELOAD = !!args.reload;
const CLIP = typeof args.clip === 'string' ? args.clip : undefined;
const AT = Number(args.at);
if (args.clip !== undefined || args.at !== undefined) {
  if (!CLIP || typeof args.at !== 'string' || !args.at.trim() || !Number.isFinite(AT) || AT < 0)
    throw new Error('Use --clip=<gesture> with --at=<non-negative seconds>');
  if (RELOAD || args.list)
    throw new Error('--clip/--at cannot be combined with --reload or --list');
}
const SHOT = RELOAD ? 'weapon' : String(args.shot ?? (CLIP ? 'weapon' : 'default'));
const OUT = resolve(String(args.out ?? (RELOAD ? 'shots/reload' : `shots/${SHOT}.png`)));
const TIMEOUT = Number(args.timeout ?? 90000);
// Let temporal effects, streaming and LOD settle before capture.
const SETTLE = Number(args.settle ?? 90);
const WEAPON = String(args.weapon ?? 'rifle');
if (!isWeaponId(WEAPON)) throw new Error(`Unknown weapon: ${WEAPON}`);
const requested = requestedAttachments((slot): unknown => args[slot]);
// The game's own rule: unknown ids and unverified fits are rejected.
if (!isAttachmentConfig(requested, WEAPON))
  throw new Error(`${WEAPON} does not accept ${describeAttachments(requested)}.`);
const ATTACHMENTS: AttachmentConfig = requested;

// Self-contained functions serialized by Playwright into the browser.
function pump(frames: number): Promise<number> {
  if (!window.__PUMP__) throw new Error('capture pump unavailable');
  return window.__PUMP__(frames);
}
function present(frames: number): Promise<number> {
  if (!window.__PRESENT__) throw new Error('capture presentation unavailable');
  return window.__PRESENT__(frames);
}
type ReloadStart = { weapon: string; clip: string | null; duration: number; yaw: number };
type ReloadState = {
  clip: string | null;
  clipTime: number;
  mag: number;
  reloading: boolean;
  yaw: number;
};

const server = await ensureDevServer({ port: PORT });
let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
const logs: string[] = [];
let failed: Error | null = null;
try {
  browser = await launchChromium({
    headless: true,
    ...(args.executable ? { executablePath: String(args.executable) } : {}),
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
  page.on('pageerror', (e): void => {
    logs.push(`[pageerror] ${e.message}\n${e.stack ?? ''}`);
  });
  try {
    const mapQuery = args.map ? `&map=${encodeURIComponent(String(args.map))}` : '';
    let attachmentQuery = `&attachmentWeapon=${encodeURIComponent(WEAPON)}`;
    for (const slot of SLOTS) {
      const id = ATTACHMENTS[slot];
      if (id !== null) attachmentQuery += `&${attachmentParam(slot)}=${encodeURIComponent(id)}`;
    }
    await page.goto(
      `http://127.0.0.1:${PORT}/?capture=1&lockstep=1&shot=${encodeURIComponent(SHOT)}${mapQuery}${attachmentQuery}`,
      {
        waitUntil: 'domcontentloaded',
        timeout: TIMEOUT,
      }
    );
    await page.waitForFunction('window.__READY__ === true', null, { timeout: TIMEOUT });
    if (args.weapon || SLOTS.some((slot): boolean => ATTACHMENTS[slot] !== null))
      await page.evaluate(
        ({ id, config }): void => {
          const weapons = window.__ENGINE__?.ctx.get('weapons');
          if (!weapons) throw new Error('weapons not ready');
          // Acquires a non-starting weapon (URL config before warmup rejects unowned ones).
          if (!weapons.applyBuild(id, config)) throw new Error(`Cannot acquire/configure ${id}`);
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
            const engine = window.__ENGINE__;
            if (!engine) throw new Error('engine not ready');
            return { applied: s, pos: engine.camera.position.toArray(), fov: engine.camera.fov };
          }
          if (!window.__APPLY_SHOT__) throw new Error('capture shot API unavailable');
          const result = window.__APPLY_SHOT__(s, { grabFrame: settle });
          if ('error' in result) throw new Error(result.error);
          return result;
        },
        { s: SHOT, settle: SETTLE }
      );
      if (args.weapon)
        await page.evaluate(
          ({ id, shot }): void => {
            const e = window.__ENGINE__;
            if (!e) throw new Error('engine not ready');
            const weapons = e.ctx.get('weapons');
            // The named debug pose selects the reference rifle; switch afterwards
            // while retaining its settled hip/ADS state.
            if (!weapons.setWeaponImmediate(id)) throw new Error(`Cannot equip ${id}`);
            if (shot === 'ads') {
              e.camera.fov = e.config.fov * (weapons.current?.adsFovScale ?? e.config.adsFovScale);
              e.camera.updateProjectionMatrix();
            }
          },
          { id: WEAPON, shot: SHOT }
        );
      logs.push(`[shot] ${JSON.stringify(applied)}`);
      if (CLIP) {
        await page.evaluate(pump, SETTLE);
        const clip = await page.evaluate(advanceClipTo, { name: CLIP, at: AT });
        await page.evaluate(present, 2);
        mkdirSync(dirname(OUT), { recursive: true });
        await captureNative(page, OUT);
        console.log(JSON.stringify({ ok: true, out: OUT, shot: SHOT, clip, w: W, h: H }, null, 2));
      } else if (RELOAD) {
        await page.evaluate(pump, SETTLE);
        const started = await page.evaluate((): ReloadStart => {
          const e = window.__ENGINE__;
          if (!e) throw new Error('engine not ready');
          const w = e.ctx.get('weapons');
          if (!w.state) throw new Error('weapon state unavailable');
          w.state.mag = 5;
          if (!w.reload() || !w.viewmodel.clip)
            throw new Error('Cannot start scripted rifle reload');
          // Rotate before each step so the frozen player does not overwrite the camera.
          const step = e.step.bind(e);
          e.step = function (this: Engine, ...args: Parameters<Engine['step']>): void {
            this.camera.rotation.y += 0.002;
            step(...args);
          };
          return {
            weapon: w.activeId,
            clip: w.viewmodel.clipName,
            duration: w.viewmodel.clip.duration,
            yaw: e.camera.rotation.y,
          };
        });
        const captures: Array<ReloadState & { frame: number; path: string }> = [];
        let last = 0;
        for (const frame of [0, 20, 45, 70, 95, 120, 135]) {
          if (frame > last) await page.evaluate(pump, frame - last);
          await page.evaluate(present, 2);
          const state = await page.evaluate((): ReloadState => {
            const e = window.__ENGINE__;
            if (!e) throw new Error('engine not ready');
            const w = e.ctx.get('weapons');
            if (!w.state) throw new Error('weapon state unavailable');
            return {
              clip: w.viewmodel.clipName,
              clipTime: +w.viewmodel.clipT.toFixed(3),
              mag: w.state.mag,
              reloading: w.reloading,
              yaw: +e.camera.rotation.y.toFixed(4),
            };
          });
          const path = `${OUT}-${String(frame).padStart(3, '0')}.png`;
          mkdirSync(dirname(path), { recursive: true });
          await captureNative(page, path);
          captures.push({ frame, path, ...state });
          last = frame;
        }
        console.log(JSON.stringify({ ok: true, reload: started, captures, w: W, h: H }, null, 2));
      } else {
        await page.evaluate(pump, SETTLE);
        await page.evaluate(present, 2);
        mkdirSync(dirname(OUT), { recursive: true });
        if (args.indirect !== undefined) {
          const data = await page.evaluate(async (white): Promise<string> => {
            if (!window.__CAPTURE_INDIRECT__) throw Error('indirect capture unavailable');
            return window.__CAPTURE_INDIRECT__(white);
          }, Number(args.indirect));
          await Bun.write(OUT, Buffer.from(data, 'base64'));
        } else await captureNative(page, OUT);
        const info: unknown = await page.evaluate('window.__RENDER_INFO__ ?? null');
        console.log(JSON.stringify({ ok: true, out: OUT, shot: SHOT, w: W, h: H, info }, null, 2));
      }
    }
  } catch (error) {
    failed = error instanceof Error ? error : new Error(String(error));
  } finally {
    if (failed || args.verbose) {
      const gpu: unknown = await page
        .evaluate(
          (): string =>
            window.__ENGINE__?.ctx.peek('render')?.renderer.backend.constructor.name ?? 'n/a'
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
