import * as THREE from 'three';

import type { AiStats } from '../ai/index.ts';
import type { Engine } from '../core/engine.ts';
import { isWeaponId } from '../weapons/defs.ts';
import type { WeaponSystem } from '../weapons/index.ts';
import type { ViewModel } from '../weapons/viewmodel.ts';
import { stageAi } from './ai-stage.ts';
import { field } from './diagnostic-values.ts';
import { stageFxBurst } from './fx-stage.ts';
import { rendererCounters } from './render-info.ts';

type ShotOptions = NonNullable<Parameters<WeaponSystem['debugPose']>[1]>;
type ShotResult =
  | { error: string; available: string[] }
  | { applied: string; pos: number[]; fov: number };

// Browser automation supplies JSON, not a trusted WeaponSystem options object.
function readShotOptions(value: unknown): ShotOptions {
  const grabFrame = field(value, 'grabFrame');
  if (grabFrame === undefined) return {};
  if (typeof grabFrame !== 'number' || !Number.isFinite(grabFrame))
    throw new TypeError('[shots] grabFrame must be a finite number');
  return { grabFrame };
}

/**
 * Named camera setups the screenshot harness can request. Each shot freezes
 * input, poses the camera, and optionally forces gameplay state so critics
 * always review the same framing across iterations.
 *
 * A shot is `{ pos:[x,y,z], look:[x,y,z], fov?, time?, apply?(engine) }`.
 * `time` is hour-of-day 0..24 handed to the sky system.
 */
function grenadeShot(
  doc: string,
  pose: (viewmodel: ViewModel) => void
): {
  pos: number[];
  look: number[];
  fov: number;
  time: number;
  apply: (e: Engine) => void;
  doc: string;
} {
  return {
    pos: [6, 1.7, 10],
    look: [-2, 1.8, -2],
    fov: 80,
    time: 16.5,
    apply: (e: Engine): void => {
      const w = e.ctx.peek('weapons');
      w?.debugPose('idle');
      const vm = w?.viewmodel;
      if (vm) pose(vm);
    },
    doc,
  };
}

interface ShotDefinition {
  pos: number[];
  look: number[];
  fov?: number;
  time?: number;
  apply?: (engine: Engine, options?: ShotOptions) => void;
  doc: string;
}

export const SHOTS: Record<string, ShotDefinition> = {
  // ---- environment / lighting ----
  hero: {
    pos: [12, 1.75, 18],
    look: [-4, 2.2, -6],
    fov: 75,
    time: 16.5,
    doc: 'Wide establishing shot down the main street — reads overall art direction.',
  },
  interior: {
    pos: [-8.5, 1.7, 3.2],
    look: [2, 1.6, -2],
    fov: 70,
    time: 16.5,
    doc: 'Interior with light shafts through windows — bounce, AO, volumetrics.',
  },
  detail: {
    pos: [3.2, 1.35, 5.0],
    look: [1.4, 1.1, 2.2],
    fov: 45,
    time: 16.5,
    doc: 'Close-up on wall/prop materials — texel density, normal maps, grime.',
  },
  sunset: {
    pos: [16, 3.2, 22],
    look: [-10, 3.0, -14],
    fov: 65,
    time: 19.2,
    doc: 'Low sun — atmospheric scattering, long shadows, god rays, bloom.',
  },
  night: {
    pos: [12, 1.75, 18],
    look: [-4, 2.2, -6],
    fov: 75,
    time: 1.5,
    doc: 'Night — artificial lights, exposure adaptation, shadow quality in the dark.',
  },

  // ---- weapon / viewmodel ----
  weapon: {
    pos: [6, 1.7, 10],
    look: [-2, 1.8, -2],
    fov: 80,
    time: 16.5,
    apply: (e): string | undefined => e.ctx.peek('weapons')?.debugPose('idle'),
    doc: 'Hip-fire viewmodel — weapon silhouette, materials, hand rig.',
  },
  ads: {
    pos: [6, 1.7, 10],
    look: [-2, 1.8, -2],
    time: 16.5,
    apply: (e): string | undefined => {
      const weapons = e.ctx.peek('weapons');
      const pose = weapons?.debugPose('ads');
      // Capture freezes player FOV updates; frame the mounted optic's effective
      // ADS magnification.
      e.camera.fov = e.config.fov * (weapons?.current?.adsFovScale ?? e.config.adsFovScale);
      e.camera.updateProjectionMatrix();
      return pose;
    },
    doc: 'Aiming down sights — optic alignment, depth of field, reticle.',
  },
  muzzle: {
    pos: [6, 1.7, 10],
    look: [-2, 1.8, -2],
    fov: 80,
    time: 16.5,
    apply: (e, o): string | undefined => e.ctx.peek('weapons')?.debugPose('fire', o),
    doc: 'Mid-recoil with muzzle flash — flash shape, light spill, shell eject.',
  },
  grenade: grenadeShot('Grenade idle hold — frag seated in the right palm.', (vm): void => {
    vm.holdGrenade();
  }),
  grenadeCookLong: grenadeShot('Long-throw cook — right hand cocked by the ear.', (vm): void => {
    vm.holdGrenade();
    vm.cookGrenade('long');
    vm._cookBlend = 1;
  }),
  grenadeCookShort: grenadeShot('Short-throw cook — compact chest cock.', (vm): void => {
    vm.holdGrenade();
    vm.cookGrenade('short');
    vm._cookBlend = 1;
  }),
  grenadeThrowLong: grenadeShot('Long throw at the release beat — overhead heave.', (vm): void => {
    vm.holdGrenade();
    vm.cookGrenade('long');
    vm._cookBlend = 1;
    vm.throwGrenade('long');
    vm._throwT = vm._throwReleaseAt;
    vm.onClipEvent = null;
  }),
  grenadeThrowShort: grenadeShot(
    'Short throw at the release beat — compact snap toss.',
    (vm): void => {
      vm.holdGrenade();
      vm.cookGrenade('short');
      vm._cookBlend = 1;
      vm.throwGrenade('short');
      vm._throwT = vm._throwReleaseAt;
      vm.onClipEvent = null;
    }
  ),
  radio: {
    pos: [6, 1.7, 10],
    look: [-2, 1.8, -2],
    fov: 80,
    time: 16.5,
    apply: (e): void => {
      e.ctx.peek('weapons')?.debugPose('idle');
      const w = e.ctx.peek('weapons');
      if (w?._equipRadio()) w.viewmodel.setRadioScreen(1, 0);
    },
    doc: 'Field radio held — accessory screen, hand pose, charge readout.',
  },
  strike: {
    pos: [6, 1.7, 10],
    look: [-4, 2.2, -6],
    fov: 75,
    time: 16.5,
    apply: (e): void => {
      e.ctx.peek('weapons')?.debugPose('idle');
      e.ctx.peek('radio')?.callStrike();
    },
    doc: 'Mid carpet-bomb strike — bomber, bomb streams and blast chain.',
  },

  // ---- combat / fx ----
  combat: {
    pos: [4, 1.7, 12],
    look: [-6, 1.7, -4],
    fov: 80,
    time: 16.5,
    apply: (e): AiStats | undefined => {
      const ai = e.ctx.peek('ai');
      return ai ? stageAi(ai, 'firefight') : undefined;
    },
    doc: 'Enemies mid-firefight — character quality, animation, impact FX.',
  },
  impacts: {
    pos: [2.5, 1.6, 6],
    // Squared up on the plaster wall 5.25 m away. The old aim looked down the
    // open market, so the burst was staged 20+ m out among the stalls and the
    // decals were never legible — the whole point of this shot.
    look: [-1.8, 1.5, 9.0],
    fov: 60,
    time: 16.5,
    apply: (e): ReturnType<typeof stageFxBurst> | undefined => {
      const fx = e.ctx.peek('fx');
      return fx ? stageFxBurst(fx, 'wall') : undefined;
    },
    doc: 'Bullet impacts on a wall — decals, debris, dust puffs, sparks.',
  },
};

function shotRenderInfo(engine: Engine): {
  calls: number | null;
  tris: number | null;
  programs: number | null;
  textures: number | null;
  geometries: number | null;
  ms: number;
  rendererFrame: number | null;
  renderCallsTotal: number | null;
  renderCallsFrame: number | null;
  drawCallsFrame: number | null;
  computeCallsTotal: number | null;
  computeCallsFrame: number | null;
  shaderStagesLive: number | null;
  webglProgramsLive: number | null;
  frame: number;
} {
  const r = engine.ctx.peek('render');
  const counters = rendererCounters(r?.renderer);
  return {
    frame: engine.time.frame,
    ...counters,
    calls: r?.renderer.info.render.calls ?? null, // retained cumulative alias
    tris: r?.renderer.info.render.triangles ?? null,
    programs: counters.webglProgramsLive,
    textures: r?.renderer.info.memory.textures ?? null,
    geometries: r?.renderer.info.memory.geometries ?? null,
    ms: engine.time.dt * 1000,
  };
}

declare global {
  interface Window {
    __SHOTS__?: typeof SHOTS;
    __APPLY_SHOT__?: (name: string, options?: unknown) => ShotResult;
    __RENDER_INFO__?: ReturnType<typeof shotRenderInfo> | null;
    __PREVIEW_DD_VERTICAL__?: (id: unknown) => Promise<void>;
    __LOCKSTEP__?: boolean;
    __PUMP__?: (frames?: number) => Promise<number>;
    __PRESENT__?: (frames?: number) => Promise<number>;
  }
}

export function installShotApi(
  engine: Engine,
  { capture = false, lockstep = false }: { capture?: boolean; lockstep?: boolean } = {}
): {
  pump: (frames?: number) => Promise<number>;
  present: (frames?: number) => Promise<number>;
  lockstep: boolean;
} {
  window.__SHOTS__ = SHOTS;

  /**
   * `opts.grabFrame` is how many frames the harness will pump before it presses
   * the shutter. Transient shots like muzzle flash use it to land the event on
   * the captured frame instead of guessing.
   */
  window.__APPLY_SHOT__ = (
    name: string,
    options: unknown = {}
  ):
    | { error: string; available: string[]; applied?: undefined; pos?: undefined; fov?: undefined }
    | { applied: string; pos: number[]; fov: number; error?: undefined; available?: undefined } => {
    // Untyped harness callers may name any shot.
    const shot = SHOTS[name] as (typeof SHOTS)[string] | undefined;
    if (!shot) return { error: `unknown shot "${name}"`, available: Object.keys(SHOTS) };

    // Freeze live input and hand the camera to the shot.
    engine.input.frozen = true;
    engine.input.enabled = false;
    const player = engine.ctx.peek('player');
    player?.setControlEnabled(false);

    const cam = engine.camera;
    cam.position.fromArray(shot.pos);
    const target = new THREE.Vector3().fromArray(shot.look);
    cam.lookAt(target);
    if (shot.fov) {
      cam.fov = shot.fov;
      cam.updateProjectionMatrix();
    }
    // Keep the player capsule under the camera so gameplay systems stay coherent.
    player?.teleport(cam.position, cam.rotation);

    // Shots are applied back to back in one browser session, so clear the
    // previous shot's looping debug state before staging the next one.
    engine.ctx.peek('weapons')?.debugPose('idle');
    engine.ctx.peek('radio')?.clearStrike();
    const fx = engine.ctx.peek('fx');
    if (fx) stageFxBurst(fx, 'none');

    if (shot.time !== undefined) engine.ctx.peek('sky')?.setTimeOfDay(shot.time);
    shot.apply?.(engine, readShotOptions(options));

    return { applied: name, pos: shot.pos, fov: cam.fov };
  };

  if (capture) {
    const isCurrentSession = (): boolean => window.__ENGINE__ === engine && engine.running;
    window.__PREVIEW_DD_VERTICAL__ = async (id): Promise<void> => {
      if (!isWeaponId(id)) throw new Error('[capture] unknown foregrip preview weapon');
      const { mountForegripPreview } = await import('./foregrip-preview.ts');
      if (!isCurrentSession()) return;
      const vm = engine.ctx.get('weapons').viewmodel;
      const entry = vm.weapons.get(id);
      if (!entry) throw new Error(`[capture] ${id} has not loaded`);
      await mountForegripPreview(
        entry,
        vm.rig,
        engine.ctx.get('render').renderer,
        (): boolean => isCurrentSession() && vm.weapons.get(id) === entry
      );
    };
    engine.input.frozen = true;
    // Fixed timestep in capture mode so temporal effects converge identically.
    //
    // `this._last = fake` before each step forces rawDt to be EXACTLY 1000/60 on
    // every frame including the first, whatever else touched `_last` (Engine.start
    // and prewarm both assign performance.now() to it). Without that, frame 1's dt
    // was 0 whenever `_last` had been stamped with a real clock and 1/60 when it
    // had not — a boot-path-dependent one-frame difference in every accumulator.
    let fake = 0;
    engine.step = ((orig): ((this: Engine) => void) =>
      function (this: Engine): void {
        this._last = fake;
        fake += 1000 / 60;
        return orig.call(this, fake);
      })(engine.step.bind(engine));
  }

  window.__RENDER_INFO__ = null;
  engine.events.on('resize', (): void => {});
  const snapInfo = (): void => {
    window.__RENDER_INFO__ = shotRenderInfo(engine);
  };

  /**
   * LOCKSTEP CAPTURE (`?capture=1&lockstep=1`) — the determinism fix.
   *
   * The problem it solves: the engine's own rAF loop keeps stepping while the
   * driver is doing round trips (waitForFunction on __READY__, the evaluate that
   * applies the shot, the screenshot RPC itself). The number of frames that fit
   * inside those round trips is wall-clock dependent, so `engine.time.frame` at
   * the moment the shutter fires drifted 10-20 frames run to run. Everything
   * phase-locked to the absolute frame index — TAA jitter (render/index.ts:1067),
   * GTAO / contact-shadow noise rotation (`frame % 64`), exposure
   * adaptation, and the cadence of every scripted transient — therefore resolved
   * differently on every run. That, not any subsystem clock read, is what made
   * two identical runs differ and what made pre-warm (which burns ~1.4 s of wall
   * clock before the loop starts) look like a visual change.
   *
   * The fix: in lockstep mode the engine NEVER schedules its own frames. Frames
   * only happen inside __PUMP__(n), which advances exactly n of them. The frame
   * index at the shutter is then a constant, and nothing at all advances while
   * the screenshot is being taken.
   */
  if (lockstep) {
    engine.start = function (): void {
      this._running = true;
    };
    window.__LOCKSTEP__ = true;

    /** Advance exactly `n` engine frames, one per rAF so each is presented. */
    window.__PUMP__ = (n = 1): Promise<number> =>
      new Promise((resolve, reject): void => {
        let i = 0;
        const tick = (): void => {
          try {
            engine.step();
          } catch (err) {
            reject(err);
            return;
          }
          if (engine.error) {
            reject(new Error(`engine failure: ${JSON.stringify(engine.error)}`));
            return;
          }
          snapInfo();
          if (++i >= n) resolve(engine.time.frame);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

    /** Yield `n` rAFs WITHOUT stepping, so the compositor picks up the last
     *  rendered frame before the screenshot. Advances no simulation state. */
    window.__PRESENT__ = (n = 2): Promise<number> =>
      new Promise((resolve): void => {
        let i = 0;
        const tick = (): number | void =>
          ++i >= n ? resolve(engine.time.frame) : requestAnimationFrame(tick);
        requestAnimationFrame(tick);
      });
  } else {
    window.__LOCKSTEP__ = false;
    // Free-running: the engine drives itself, __PUMP__ just waits out n frames.
    window.__PUMP__ = (n = 1): Promise<number> =>
      new Promise((resolve, reject): void => {
        let i = 0;
        const tick = (): void => {
          if (engine.error) {
            reject(new Error(`engine failure: ${JSON.stringify(engine.error)}`));
            return;
          }
          if (++i >= n) resolve(engine.time.frame);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    window.__PRESENT__ = window.__PUMP__;
    const info = (): void => {
      snapInfo();
      requestAnimationFrame(info);
    };
    requestAnimationFrame(info);
  }

  return { pump: window.__PUMP__, present: window.__PRESENT__, lockstep };
}
