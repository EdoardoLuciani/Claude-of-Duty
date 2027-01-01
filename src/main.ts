import { AiSystem } from './ai/index.ts';
import { prefetchSoldiers, SoldierSystem } from './ai/soldier.ts';
import { prefetchSquad } from './ai/squad-assets.ts';
import { AudioSystem } from './audio/index.ts';
import { recordGameEvent } from './core/analytics.ts';
import { createConfig, QUALITY_PRESETS } from './core/config.ts';
import { Engine } from './core/engine.ts';
import { disposeGLTFLoader } from './core/gltf-loader.ts';
import { hasOwn } from './core/guards.ts';
import { ModelSystem } from './core/models.ts';
import { DEFAULT_PLAYABLE_MAP, PLAYABLE_MAPS, SESSION_MODE_POLICY } from './core/playable-maps.ts';
import type { PlayableMap } from './core/playable-maps.ts';
import { loadPreferences, rememberSuggestedQuality } from './core/preferences.ts';
import type { Preferences } from './core/preferences.ts';
import { prewarm } from './core/prewarm.ts';
import { FxSystem } from './fx/index.ts';
import { GameSystem } from './game/index.ts';
import { IntelSystem } from './intel/index.ts';
import { prefetchIntelCase } from './intel/prop.ts';
import { MarketSystem } from './market/index.ts';
import { MaterialSystem } from './materials/index.ts';
import { PhysicsSystem } from './physics/index.ts';
import { PlayerSystem } from './player/index.ts';
import { RadioSystem } from './radio/index.ts';
import { RangeSystem } from './range/index.ts';
import { RenderSystem } from './render/index-webgpu.ts';
import { suggestQuality, webGpuUnsupported } from './render/webgpu-device.ts';
import { SkySystem } from './sky/index.ts';
import { UiSystem } from './ui/index.ts';
import { failureReport, StartMenu } from './ui/start.ts';
import { prefetchWeaponAssets, WeaponSystem } from './weapons/index.ts';
import { prefetchWorldTextures, WorldSystem } from './world/index.ts';

declare global {
  interface Window {
    __PREWARM__?: Awaited<ReturnType<typeof prewarm>>;
    __READY__?: boolean;
    __ENGINE__?: Engine;
  }
}

const params = new URLSearchParams(location.search);
// Captures run in lockstep: the driver advances frames through window.__PUMP__
// (see src/dev/shots.ts).
const capture = params.get('capture') === '1';

// Saved like a player's choice, so menus show it and later visits skip detection.
const suggestion = capture ? null : rememberSuggestedQuality(suggestQuality);
let currentEngine: Engine | null = null;
let transitioning = false;
let readyFrame = 0;
let failed = false;
const startMenu = capture ? null : new StartMenu(selectMap, webGpuUnsupported());

/** Captures ignore saved settings; tools pick their preset with `?q=`. The FPS counter reads the
 * wall clock, so it would make identical frames differ. */
function capturePreferences(): Partial<Preferences> {
  const quality = params.get('q');
  return {
    showFps: false,
    ...(quality !== null && hasOwn(QUALITY_PRESETS, quality) ? { quality } : {}),
  };
}

function showFailure(message: string): void {
  if (failed) return;
  failed = true;
  startMenu?.hide();
  cancelAnimationFrame(readyFrame);
  const panel = document.createElement('dialog');
  panel.id = 'engine-failure';
  panel.setAttribute('role', 'alertdialog');
  panel.setAttribute('aria-label', 'Gameplay stopped');
  panel.oncancel = (event): void => event.preventDefault();
  panel.onkeydown = (event): void => {
    if (event.code !== 'F8') event.stopPropagation(); // Block global menu hotkeys, retain telemetry export.
  };
  panel.style.cssText =
    'width:80vw;max-height:80vh;padding:2rem;color:#fff;background:#170d0df2;border:1px solid #a66;font:16px/1.5 monospace;white-space:pre-wrap';
  panel.textContent = `${message}\n\nGameplay stopped. Reload to restart safely.\n\n`;
  const reload = document.createElement('button');
  reload.textContent = 'Reload game';
  reload.onclick = (): void => location.reload();
  panel.appendChild(reload);
  document.body.appendChild(panel);
  panel.showModal(); // Make underlying shop/menu controls inert too.
  window.__STARTUP__.terminal(); // The existing top-layer dialog owns terminal errors.
  document.exitPointerLock();
  reload.focus();
}
function reportBootFailure(err: unknown): void {
  console.error('[boot] init failed', err);
  showFailure(`BOOT FAILURE\n${failureReport(err)}`);
}

/** Share of the loading bar that downloads fill; the stages after them step through the rest. */
const DOWNLOAD_SHARE = 0.9;

/** Fill the loading bar as files finish downloading, until the returned function is called. */
function trackDownloads({ downloadMB }: PlayableMap): () => void {
  let bytes = 0;
  const observer = new PerformanceObserver((list): void => {
    for (const entry of list.getEntries())
      if (entry instanceof PerformanceResourceTiming) bytes += entry.encodedBodySize;
    window.__STARTUP__.progress(DOWNLOAD_SHARE * Math.min(1, bytes / (downloadMB * 1e6)));
  });
  observer.observe({ type: 'resource' });
  return (): void => observer.disconnect();
}

async function bootSession(map: PlayableMap): Promise<void> {
  const { survivalSystems } = SESSION_MODE_POLICY[map.mode];
  // Model prefetch overlaps renderer/system initialization; later hooks await it.
  window.__STARTUP__.stage('Loading world…', 0);
  const stopTracking = trackDownloads(map);
  const canvas = document.getElementById('game');
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Missing game canvas');
  await suggestion;
  const config = createConfig({
    ...(capture ? capturePreferences() : loadPreferences()),
    mode: map.mode,
    deterministic: capture,
  });
  const engine = new Engine({ canvas, config });
  currentEngine = engine;
  window.__READY__ = false;
  delete window.__PREWARM__;
  // The HTML shell blocks DOM input during boot; gate native/gamepad consumers too.
  engine.input.enabled = false;
  engine.setGameplaySuspended(!capture);
  engine.onFirstRender = (): void => {
    engine.input.enabled = capture;
    window.__STARTUP__.complete();
    engine.ctx.get('ui').startGate?.ready();
  };
  engine.events.on('engine:error', ({ system, method, message }): void => {
    showFailure(`ENGINE FAILURE — ${system}.${method}\n${message}`);
  });

  // Registry topo-sorts on static deps, preserving insertion order where possible.
  engine
    .add(ModelSystem, map)
    .add(RenderSystem)
    .add(MaterialSystem)
    .add(SkySystem)
    .add(WorldSystem);
  if (survivalSystems) engine.add(SoldierSystem);
  engine
    .add(PhysicsSystem)
    .add(PlayerSystem)
    .add(WeaponSystem)
    .add(FxSystem)
    .add(MarketSystem)
    .add(RadioSystem);
  if (survivalSystems) engine.add(AiSystem).add(GameSystem);
  engine.add(UiSystem, capture ? undefined : returnToStartMenu);
  if (survivalSystems) engine.add(IntelSystem);
  engine.add(RangeSystem).add(AudioSystem);

  if (survivalSystems && params.get('telemetry') === '1') {
    const { TelemetrySystem } = await import('./dev/telemetry/index.ts');
    engine.add(TelemetrySystem);
  }
  engine.onSystemInit = (id): void => {
    if (id !== 'weapons') return;
    stopTracking();
    window.__STARTUP__.stage('Loading weapons and equipment…', DOWNLOAD_SHARE);
  };
  const init = engine.init();
  // These init after the world; download their assets meanwhile, behind the world files.
  prefetchWorldTextures();
  if (survivalSystems) prefetchSoldiers();
  prefetchWeaponAssets();
  if (survivalSystems) prefetchIntelCase();
  if (survivalSystems) prefetchSquad();
  await init;

  const pump = capture ? (await import('./dev/shots.ts')).installShotApi(engine) : null;

  // Warm native variants before starting gameplay; see src/core/prewarm.ts.
  window.__STARTUP__.stage('Preparing graphics…', 0.95);
  const warmup = await prewarm(engine);
  // Publish the same report on failure too; readiness remains strictly gated below.
  window.__PREWARM__ = warmup;
  if (!warmup.ok && !engine.error)
    engine.fail('boot', 'prewarm', new Error(`Graphics warmup failed: ${warmup.reason}`));
  if (engine.error) throw new Error(engine.error.message);
  // Every model has loaded by now, including the weapons' deferred ones.
  await disposeGLTFLoader(engine.ctx.get('render').renderer);
  console.info('[boot] prewarm', warmup);
  engine.ctx.peek('telemetry')?.start();

  if (!capture) engine.ctx.get('ui').installStartGate(map);
  engine.start();

  // The capture handshake is a frame COUNT: lockstep pumps exactly three
  // frames, independent of how long boot/warmup took in wall-clock time.
  const BOOT_FRAMES = 3;
  if (pump) {
    await pump(BOOT_FRAMES);
    window.__READY__ = true;
  } else {
    const readyProbe = (): void => {
      if (engine.error || !engine.running) return;
      if (engine.time.frame >= BOOT_FRAMES) window.__READY__ = true;
      else readyFrame = requestAnimationFrame(readyProbe);
    };
    readyFrame = requestAnimationFrame(readyProbe);
  }
  window.__ENGINE__ = engine;
}

async function disposeSession(engine: Engine): Promise<void> {
  currentEngine = null;
  delete window.__ENGINE__;
  delete window.__PREWARM__;
  window.__READY__ = false;
  cancelAnimationFrame(readyFrame);
  engine.input.enabled = false;
  if (document.pointerLockElement === engine.canvas) document.exitPointerLock();
  await engine.dispose();
  // A fresh renderer must not inherit the old canvas's configured GPU context.
  const canvas = document.createElement('canvas');
  canvas.id = engine.canvas.id;
  engine.canvas.replaceWith(canvas);
}

function selectMap(map: PlayableMap): void {
  if (failed || transitioning || currentEngine) return;
  startMenu?.hide();
  transitioning = true;
  void bootSession(map)
    .catch(reportBootFailure)
    .finally((): void => {
      transitioning = false;
    });
}

function returnToStartMenu(): void {
  if (failed || transitioning || !currentEngine) return;
  window.__STARTUP__.stage('Returning to Start Menu…');
  transitioning = true;
  void disposeSession(currentEngine)
    .then((): void => {
      if (failed) return;
      window.__STARTUP__.complete();
      startMenu?.show();
    })
    .catch((err: unknown): void => {
      console.error('[engine] session teardown failed', err);
      showFailure('ENGINE FAILURE — unable to leave the current session');
    })
    .finally((): void => {
      transitioning = false;
    });
}

if (capture) {
  try {
    const mapId = params.get('map') ?? DEFAULT_PLAYABLE_MAP.id;
    const map = PLAYABLE_MAPS.find((entry): boolean => entry.id === mapId);
    if (!map) throw new Error(`Unknown capture map: ${mapId}`);
    await bootSession(map);
  } catch (error) {
    reportBootFailure(error);
    throw error;
  }
} else {
  window.__STARTUP__.complete();
  startMenu?.show();
  recordGameEvent('landing_viewed');
}
