#!/usr/bin/env bun
/** Sustained living-combat baseline; fixture/measurement limits live below. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { attachmentParam } from '../src/dev/attachments.ts';
import { RAIL_IDS } from '../src/weapons/attachment-rules.ts';
import {
  REPO_ROOT,
  collectBrowserErrors,
  ensureDevServer,
  launchChromium,
  parseArgs,
  stopDevServer,
} from './lib/browser-harness.ts';
import { combatLane } from './lib/combat-fixture.ts';
import { waitForGame } from './lib/native-render.ts';
import {
  createCombatProfile,
  validateCombatProfile,
  type CombatReport,
} from './lib/profile-combat.ts';
import type { FrameSample, GpuSample, ProfileStage, Distribution } from './lib/profile-types.ts';

interface ProfileResult {
  samples: FrameSample[];
  combat: CombatReport | null;
  failure: string | null;
  gpuFailure: string | null;
  gpuSamples: GpuSample[] | null;
  worker: unknown;
  stages: Array<
    Omit<ProfileStage, 'ms' | 'calls'> & { ms: number[] | null; calls: number[] }
  > | null;
  timeOrigin: number;
  simulationSeconds: number | null;
  hardware: unknown;
  internal: unknown;
  prewarm: Window['__PREWARM__'];
}

const args = parseArgs();
const out = String(args.out ?? '/tmp/combat-profile.json');
// Invalidate an old result even if validation or boot never reaches the loop.
writeFileSync(out, JSON.stringify({ failure: 'profile incomplete', summary: null }));
const options = [
  'port',
  'w',
  'h',
  'dpr',
  'frames',
  'warmup',
  'quality',
  'out',
  'executable',
  'detail',
  'cpu-profile',
  'gpu',
  'realtime',
  'paced',
  'worker-profile',
  'query-trial',
  'agents',
  'production',
  'rail',
];
assert(
  Object.keys(args).every((key): boolean => options.includes(key)),
  `Supported options: ${options.join(', ')}`
);
const rail = args.rail ?? 'none';
assert(
  rail === 'none' || RAIL_IDS.some((id): boolean => id === rail),
  `rail must be one of: none, ${RAIL_IDS.join(', ')}`
);
const port = Number(args.port ?? 8080),
  width = Number(args.w ?? 1280),
  height = Number(args.h ?? 720);
const dpr = Number(args.dpr ?? 1),
  frames = Number(args.frames ?? 1800),
  warmup = Number(args.warmup ?? 120);
const quality = String(args.quality ?? 'high'),
  agents = Number(args.agents ?? 5);
assert([5, 12].includes(agents), 'agents must be 5 or 12');
assert(
  !args['query-trial'] || ['base', 'repeat'].includes(String(args['query-trial'])),
  'query-trial must be base or repeat'
);
assert(Number.isInteger(port) && port > 0 && port <= 65535, 'invalid port');
assert(
  Number.isInteger(frames) && frames >= 900 && frames <= 3600 && frames % 900 === 0,
  'frames must be 900, 1800, 2700 or 3600 (complete action cycles)'
);
assert(Number.isInteger(warmup) && warmup >= 0 && warmup <= 600, 'warmup must be 0..600 frames');
assert(
  [width, height].every((n): boolean => Number.isInteger(n) && n > 0) &&
    Number.isFinite(dpr) &&
    dpr > 0,
  'invalid resolution'
);
assert(['low', 'medium', 'high', 'ultra'].includes(quality), 'invalid quality');
const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
  encoding: 'utf8',
  cwd: REPO_ROOT,
}).trim();
const dirty = !!execFileSync('git', ['status', '--porcelain'], {
  encoding: 'utf8',
  cwd: REPO_ROOT,
}).trim();
// Use full Chromium rather than headless-shell, which can select SwiftShader.
const cache = join(process.env.HOME ?? '', '.cache/ms-playwright');
const full = existsSync(cache)
  ? readdirSync(cache)
      .filter((name): boolean => /^chromium-\d+$/.test(name))
      .sort((a, b): number => Number(b.slice(9)) - Number(a.slice(9)))
      .map((name): string => join(cache, name, 'chrome-linux64/chrome'))
      .find(existsSync)
  : null;
let server: Awaited<ReturnType<typeof ensureDevServer>> | undefined;
let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
let report:
  | { revision: string; dirty: boolean; summary: unknown; failure?: string | null }
  | undefined;
try {
  server = await ensureDevServer({ port, preview: !!args.production });
  assert(
    server,
    'profile requires its own server; choose an unused --port to bind results to this checkout'
  );
  browser = await launchChromium({
    headless: true,
    ...(args.executable || full ? { executablePath: String(args.executable ?? full) } : {}),
    args: [
      '--ignore-gpu-blocklist',
      '--mute-audio',
      ...(args.paced ? [] : ['--disable-frame-rate-limit', '--disable-gpu-vsync']),
    ],
  });
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: dpr });
  page.setDefaultTimeout(180000);
  const errors: string[] = [];
  collectBrowserErrors(page, errors);
  const start = performance.now();
  await page.goto(
    `http://127.0.0.1:${port}/?capture=1&lockstep=1&q=${quality}&${attachmentParam('rail')}=${rail}${args['worker-profile'] ? '&aiWorkerProfile=1' : ''}`,
    { waitUntil: 'domcontentloaded' }
  );
  await waitForGame(page);
  if (args['query-trial'])
    await page.evaluate(async (mode): Promise<void> => {
      const nav = window.__ENGINE__?.ctx.get('ai').grid;
      if (!nav?.worker) throw new Error('navigation worker unavailable');
      nav.repeatState = mode === 'repeat';
      await nav.worker.start(); // both conditions start a fresh worker/proof cache
    }, args['query-trial']);
  const bootMs = performance.now() - start;
  await page.addScriptTag({
    content: `window.__PROFILE__ = { combatLane: ${combatLane.toString()},
    create: ${createCombatProfile.toString()} };`,
  });
  const cdp = args['cpu-profile'] ? await page.context().newCDPSession(page) : null;
  let clock: Array<{ name: string; value: number }> | null = null;
  if (cdp) {
    await cdp.send('Performance.enable');
    clock = (await cdp.send('Performance.getMetrics')).metrics;
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    await cdp.send('Profiler.start');
  }
  const result = await page.evaluate(
    async ({ frames, warmup, detail, gpu, realtime, agents }): Promise<ProfileResult> => {
      const engine = window.__ENGINE__;
      if (!engine) throw new Error('engine not ready');
      const r = engine.ctx.get('render'),
        renderer = r.renderer,
        backend = renderer.backend;
      if (!('device' in backend) || !(backend.device instanceof GPUDevice))
        throw new Error('native GPU device unavailable');
      const device = backend.device;
      const ai = engine.ctx.get('ai');
      if (!ai.grid?.worker) throw new Error('navigation worker unavailable');
      ai.grid.worker.collectSamples = true;
      const api = window.__PROFILE__,
        captureStep = Object.getOwnPropertyDescriptor(engine, 'step');
      let fixture: ReturnType<typeof createCombatProfile> | null = null;
      let measuredElapsed: number | null = null;
      const samples: FrameSample[] = []; // waitForGame already installed __NATIVE_BUILD_OBSERVER__.
      const stages: ProfileStage[] = [];
      const restores: Array<() => void> = [];
      let sampleIndex = -1;
      const observe = <T extends object>(
        owner: T | null | undefined,
        id: string,
        phase: keyof T & string,
        countOnly = false
      ): void => {
        if (!owner) return;
        const original = owner[phase];
        if (typeof original !== 'function') return;
        const owned = Object.hasOwn(owner, phase);
        const ms = countOnly ? null : new Float64Array(frames),
          calls = new Uint16Array(frames);
        stages.push({ id, phase, countOnly, ms, calls });
        const observed = new Proxy(original, {
          apply(target, receiver, args): unknown {
            const start = countOnly ? 0 : performance.now();
            try {
              return Reflect.apply(target, receiver, args);
            } finally {
              if (sampleIndex >= 0) {
                if (ms) ms[sampleIndex] += performance.now() - start;
                calls[sampleIndex]++;
              }
            }
          },
        });
        owner[phase] = observed;
        restores.push((): void => {
          if (owner[phase] === observed) {
            if (owned) owner[phase] = original;
            else Reflect.deleteProperty(owner, phase);
          }
        });
      };
      const gpuSamples: GpuSample[] = [];
      const tracked = backend.trackTimestamp;
      let gpuPending: Promise<void> | null = null;
      let gpuFailure: string | null = null;
      let gpuClosed = false;
      const weapons = engine.ctx.get('weapons');
      const render = r.render.bind(r),
        originalRender = Object.getOwnPropertyDescriptor(r, 'render');
      let renderMs = 0;
      let last: FrameSample | null = null;
      let failure: string | null = null;
      const observedRender = (...args: Parameters<typeof render>): void => {
        const start = performance.now();
        try {
          return render(...args);
        } finally {
          renderMs = performance.now() - start;
        }
      };
      const deadline = performance.now() + 180000;
      const tick = (): Promise<{ now: number; callbackAt: number }> =>
        new Promise((resolve, reject): void => {
          const frame = requestAnimationFrame((now): void => {
            clearTimeout(timer);
            resolve({ now, callbackAt: performance.now() });
          });
          const timer = setTimeout(
            (): void => {
              cancelAnimationFrame(frame);
              reject(new Error('combat profile exceeded 180s deadline'));
            },
            Math.max(0, deadline - performance.now())
          );
        });
      try {
        fixture = api.create(engine, api.combatLane, { realtime, agents });
        if (gpu && !device.features.has('timestamp-query'))
          throw new Error('native GPU timestamp queries unavailable');
        if (realtime) {
          const prototype: unknown = Object.getPrototypeOf(engine);
          if (
            !prototype ||
            typeof prototype !== 'object' ||
            !('step' in prototype) ||
            typeof prototype.step !== 'function'
          )
            throw new Error('engine step unavailable');
          const step = prototype.step;
          engine.step = function (now?: number): void {
            Reflect.apply(step, this, [now]);
          };
          engine._last = performance.now();
        }
        if (detail) {
          for (const sys of engine.registry.ordered)
            for (const phase of ['fixedUpdate', 'update', 'lateUpdate'] as const) {
              if (!('id' in sys.constructor) || typeof sys.constructor.id !== 'string')
                throw new Error('subsystem id unavailable');
              observe(sys, sys.constructor.id, phase);
            }
          for (const phase of ['canAttach', 'project', 'lineOfWalk', 'findPath'] as const)
            observe(ai.grid, 'nav', phase);
          for (const phase of ['pick', 'peekOffset'] as const) observe(ai.cover, 'cover', phase);
          observe(ai.grid._probe, 'attachment-controller', 'move', true);
          for (const actor of ai.agents)
            observe(actor, `actor-${actor.id}`, '_pickObservationPoints');
        }
        if (gpu) renderer.backend.trackTimestamp = true;
        r.render = observedRender;
        // Bound both the active loop and a tab that stops delivering rAF entirely.
        for (let i = -warmup; i <= frames; i++) {
          const { now, callbackAt } = await tick();
          if (last) {
            last.dt = now - last.at;
            last.callbackIntervalMs = callbackAt - last.callbackAt;
          }
          sampleIndex = i;
          if (i === frames) {
            sampleIndex = -1;
            break;
          } // collect the last measured frame's full interval
          if (i === 0) measuredElapsed = engine.time.elapsed;
          if (i >= 0 && measuredElapsed === null) throw new Error('measurement clock unavailable');
          const actionFrame =
            i < 0 || measuredElapsed === null ? -1 : (engine.time.elapsed - measuredElapsed) * 60;
          fixture.before(i, realtime ? actionFrame : i);
          // Snapshot scalars: engine.step() mutates these counters through Three's
          // renderer. The deltas below are not same-value operands (DeepScan).
          const before = window.__NATIVE_BUILD_OBSERVER__.count ?? 0,
            calls = renderer.info.render.calls,
            draws = renderer.info.render.drawCalls;
          renderMs = 0;
          const activity = detail ? fixture.activity() : null;
          const start = performance.now();
          engine.step(now);
          const cpuMs = performance.now() - start;
          const stepActivity = detail ? fixture.activity() : null;
          // Separate diagnostic mode. Never await GPU readback inside the pacing loop.
          // Pinned Three returns pass-duration totals for the last queried native frame.
          if (gpu && !gpuPending) {
            const frame = renderer.info.frame,
              measured = i;
            gpuPending = Promise.all(
              (['render', 'compute'] as const).map((type): Promise<number | undefined> =>
                renderer.resolveTimestampsAsync(type)
              )
            )
              .then(([renderMs, computeMs]): void => {
                if (measured >= 0 && !gpuClosed)
                  gpuSamples.push({
                    i: measured,
                    frame,
                    renderFrame: renderer.backend.getTimestampFrames('render').at(-1) ?? null,
                    computeFrame: renderer.backend.getTimestampFrames('compute').at(-1) ?? null,
                    renderMs: renderMs ?? null,
                    computeMs: computeMs ?? null,
                  });
              })
              .catch((error: unknown): void => {
                if (!gpuClosed)
                  gpuFailure = String(
                    error && typeof error === 'object' && 'message' in error
                      ? (error.message ?? error)
                      : error
                  );
              })
              .finally((): void => {
                gpuPending = null;
              });
          }
          if (i >= 0) {
            last = {
              i,
              at: now,
              dt: null,
              callbackAt,
              callbackIntervalMs: null,
              startAt: start,
              callbackLagMs: callbackAt - now,
              cpuMs,
              renderMs,
              gameMs: cpuMs - renderMs,
              ...(activity && stepActivity
                ? {
                    playerShots: stepActivity.playerShots - activity.playerShots,
                    aiShots: stepActivity.aiShots - activity.aiShots,
                    impacts: stepActivity.impacts - activity.impacts,
                    weapon: weapons.activeId,
                    reloading: weapons.reloading,
                  }
                : {}),
              nodeBuilders: (window.__NATIVE_BUILD_OBSERVER__.count ?? 0) - before,
              calls: renderer.info.render.calls - calls,
              draws: renderer.info.render.drawCalls - draws,
              geometries: renderer.info.memory.geometries,
              textures: renderer.info.memory.textures,
            };
            samples.push(last);
          }
          fixture.after();
        }
      } catch (error) {
        failure = String(
          error && typeof error === 'object' && 'message' in error
            ? (error.message ?? error)
            : error
        );
      } finally {
        let drainTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          if (gpuPending)
            await Promise.race([
              gpuPending,
              new Promise<never>((_resolve, reject): void => {
                drainTimer = setTimeout(
                  (): void => reject(new Error('GPU timestamp drain exceeded deadline')),
                  Math.max(0, Math.min(5000, deadline - performance.now()))
                );
              }),
            ]);
        } catch (error) {
          gpuFailure ??= String(
            error && typeof error === 'object' && 'message' in error
              ? (error.message ?? error)
              : error
          );
        } finally {
          clearTimeout(drainTimer);
          gpuClosed = true;
          renderer.backend.trackTimestamp = tracked;
          sampleIndex = -1;
          if (r.render === observedRender) {
            if (originalRender) Object.defineProperty(r, 'render', originalRender);
            else Reflect.deleteProperty(r, 'render');
          }
          for (const restore of restores) restore();
          if (captureStep) Object.defineProperty(engine, 'step', captureStep);
          else Reflect.deleteProperty(engine, 'step');
          fixture?.dispose();
        }
      }
      const simulationSeconds =
        measuredElapsed === null ? null : engine.time.elapsed - measuredElapsed;
      if (realtime && fixture) fixture.report.simulationSeconds = simulationSeconds;
      const a = device.adapterInfo;
      return {
        samples,
        combat: fixture?.report ?? null,
        failure: failure ?? gpuFailure,
        gpuFailure,
        gpuSamples: gpu ? gpuSamples : null,
        worker: ((): unknown => {
          const ai = engine.ctx.get('ai'),
            w = ai.grid?.worker;
          return w
            ? {
                stats: { ...w.stats },
                samples: w.samples.slice(),
                costs: w.costs,
                profiling: w.profile,
                incomplete: w.jobs.size,
                pendingDecisions: Array.from(w.scopes.values())
                  .filter((s): boolean => s.waiting)
                  .map((s): unknown => {
                    const a = ai.agents.find((a): boolean => a.id === s.actor);
                    return {
                      actor: s.actor,
                      kind: s.kind,
                      ageMs: performance.now() - s.started,
                      frames: w.frame - s.frame,
                      lastAttemptFrame: s.lastFrame,
                      state: a?.state ?? null,
                      combatAction: a?.combatAction ?? null,
                      wantFire: a?.wantFire ?? null,
                      pathPending: a?.pathPending ?? null,
                      repositionPlanning: a ? !!a._positionPlan : null,
                      searchPending: a?._searchPending ?? null,
                    };
                  }),
                pendingJobs: Array.from(w.jobs.values(), (j): unknown => ({
                  actor: j.scope.actor,
                  ageMs: performance.now() - j.sent,
                })),
                timing:
                  'query round trips include dispatch, queueing and main-thread delivery; nested costs are inclusive',
              }
            : null;
        })(),
        stages: detail
          ? stages.map((s): NonNullable<ProfileResult['stages']>[number] => ({
              ...s,
              ms: s.ms ? Array.from(s.ms) : null,
              calls: Array.from(s.calls),
            }))
          : null,
        timeOrigin: performance.timeOrigin,
        simulationSeconds,
        hardware: {
          vendor: a.vendor,
          architecture: a.architecture,
          device: a.device,
          description: a.description,
          fallback: a.isFallbackAdapter,
          userAgent: navigator.userAgent,
        },
        internal: {
          drawingBuffer: [renderer.domElement.width, renderer.domElement.height],
          target: [r.screenSize.width, r.screenSize.height],
          pixelRatio: renderer.getPixelRatio(),
          quality: engine.config.quality,
          settings: engine.config.q,
        },
        prewarm: window.__PREWARM__,
      };
    },
    { frames, warmup, agents, detail: !!args.detail, gpu: !!args.gpu, realtime: !!args.realtime }
  );
  if (cdp) {
    const { profile } = await cdp.send('Profiler.stop');
    writeFileSync(
      String(args['cpu-profile']),
      JSON.stringify({ profile, clock, timeOrigin: result.timeOrigin })
    );
    await cdp.detach();
  }
  const distribution = (values: Array<number | null>): Distribution => {
    assert(values.length, 'missing timing samples');
    const sorted = values
      .map((value): number => {
        assert(typeof value === 'number' && Number.isFinite(value), 'missing timing samples');
        return value;
      })
      .sort((a, b): number => a - b);
    const at = (p: number): number =>
      +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))].toFixed(3);
    return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
  };
  let failure = result.failure,
    summary = null;
  if (failure === null) {
    try {
      assert.deepEqual(errors, []);
      validateCombatProfile(result.combat);
      const samples = result.samples.map(
        (s): FrameSample & { dt: number; callbackIntervalMs: number } => {
          assert(
            typeof s.dt === 'number' && typeof s.callbackIntervalMs === 'number',
            'missing frame intervals'
          );
          return { ...s, dt: s.dt, callbackIntervalMs: s.callbackIntervalMs };
        }
      );
      const frameTimeMs = distribution(samples.map((s): number => s.dt));
      const callbackIntervalMs = distribution(samples.map((s): number => s.callbackIntervalMs));
      const hitches = samples.filter(
        (s): boolean => s.dt > Math.max(2 * frameTimeMs.p50, frameTimeMs.p50 + 8)
      );
      const callbackHitches = samples.filter(
        (s): boolean =>
          s.callbackIntervalMs > Math.max(2 * callbackIntervalMs.p50, callbackIntervalMs.p50 + 8)
      );
      if (args.gpu) {
        assert(result.gpuSamples?.length, 'missing GPU timestamp samples');
        for (const s of result.gpuSamples) {
          assert(
            s.renderFrame === s.frame && Number.isFinite(s.renderMs),
            'GPU render timestamp frame mismatch'
          );
          if (s.computeMs !== null)
            assert(s.computeFrame === s.frame, 'GPU compute timestamp frame mismatch');
        }
      }
      const passSums = result.gpuSamples
        ?.filter((s): boolean => s.computeMs !== null && Number.isFinite(s.computeMs))
        .map((s): number => {
          assert(typeof s.renderMs === 'number' && typeof s.computeMs === 'number');
          return s.renderMs + s.computeMs;
        });
      summary = {
        frameTimeMs,
        callbackIntervalMs,
        cpuStepMs: distribution(samples.map((s): number => s.cpuMs)),
        cpuRenderSubmitMs: distribution(samples.map((s): number => s.renderMs)),
        cpuGameMs: distribution(samples.map((s): number => s.gameMs)),
        gpuTimeMs: null,
        gpuTimeSource: 'unavailable: complete GPU frame/presentation timing not measured',
        gpuSampleCount: result.gpuSamples?.length ?? null,
        gpuPassTimeMs: passSums?.length ? distribution(passSums) : null,
        gpuPassTimeSource: args.gpu
          ? 'native timestamp render + compute pass sums; excludes copies, queue wait and presentation'
          : null,
        cpuBudgetMs: 1000 / 60,
        cpuBudgetMissCount: samples.filter((s): boolean => s.cpuMs > 1000 / 60).length,
        nodeBuilders: samples.reduce((sum, s): number => sum + s.nodeBuilders, 0),
        hitchCount: hitches.length,
        worstHitches: hitches.sort((a, b): number => b.dt - a.dt).slice(0, 15),
        callbackHitchCount: callbackHitches.length,
        worstCallbackHitches: callbackHitches
          .sort((a, b): number => b.callbackIntervalMs - a.callbackIntervalMs)
          .slice(0, 15),
      };
    } catch (error) {
      failure = String(
        error && typeof error === 'object' && 'message' in error ? (error.message ?? error) : error
      );
    }
  }
  const receipt = {
    revision,
    dirty,
    browserExecutable: args.executable ?? full ?? 'Playwright default',
    queryTrial: args['query-trial'] ?? null,
    rail,
    frames,
    warmup,
    width,
    height,
    dpr,
    build: args.production ? 'production' : 'development',
    detail: !!args.detail,
    realtime: !!args.realtime,
    paced: !!args.paced,
    gpuDiagnostic: !!args.gpu,
    cpuSampled: !!args['cpu-profile'],
    bootMs,
    ...result,
    failure,
    summary,
    errors,
  };
  report = receipt;
  // Write failed/partial runs too; never leave a stale success or invent missing intervals.
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        revision,
        dirty,
        bootMs,
        hardware: result.hardware,
        combat: result.combat,
        failure,
        summary,
        errors,
      },
      null,
      2
    )
  );
  if (failure !== null) throw new Error(failure);
  await page.evaluate(async (): Promise<void> => {
    if (!window.__ENGINE__) throw new Error('engine not ready');
    await window.__ENGINE__.dispose();
  });
} catch (error) {
  report ??= { revision, dirty, summary: null };
  report.failure ??= String(
    error && typeof error === 'object' && 'stack' in error ? (error.stack ?? error) : error
  );
  writeFileSync(out, JSON.stringify(report, null, 2));
  throw error;
} finally {
  try {
    await browser?.close();
  } finally {
    stopDevServer(server);
  }
}
