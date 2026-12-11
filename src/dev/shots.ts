import * as THREE from 'three';

import type { Agent } from '../ai/agent.ts';
import type { Engine } from '../core/engine.ts';
import type { WeaponSystem } from '../weapons/index.ts';
import type { ViewModel } from '../weapons/viewmodel.ts';
import { stageFirefight } from './ai-stage.ts';
import { field } from './diagnostic-values.ts';
import { stageFxBurst, stopFxBurst } from './fx-stage.ts';
import type { LuxSample } from './lux-meter.ts';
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

const pavilionCamera = { pos: [2.5, 1.65, 11.8], look: [0, 2.8, 6.5], fov: 77 };
const streetCamera = { pos: [12, 1.75, 18], look: [-4, 2.2, -6], fov: 75 };
const weaponCamera = { pos: [6, 1.7, 10], look: [-2, 1.8, -2], fov: 80 };
const openCamera = { pos: [55, 1.8, -50], look: [60, 1.7, -50], fov: 80 };
const bulbRoomCamera = { pos: [7.61, 1.65, 33.51], look: [10.61, 1.6, 31.51], fov: 80 };
const doorwayCamera = { pos: [3.14, 1.6, 24.54], look: [6.97, 1.84, 30.28], fov: 80 };

function poseFire(e: Engine, options?: ShotOptions): void {
  e.ctx.peek('weapons')?.debugPose('fire', options);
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
    ...weaponCamera,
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

function shotGround(e: Engine, x: number, y: number, z: number): THREE.Vector3 {
  const physics = e.ctx.get('physics');
  const hit = physics.raycast(x, y, z, 0, -1, 0, 4, physics.MASK.WORLD);
  if (!hit.hit) throw new Error('No floor for shot');
  return hit.point;
}

let skyActor: Agent | null = null;

function stageSkyActor(e: Engine): void {
  const ai = e.ctx.get('ai'),
    camera = e.camera;
  const p = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  p.y = 0;
  p.normalize().multiplyScalar(2.85).add(camera.position);
  const floor = shotGround(e, p.x, p.y, p.z);
  const a = ai.spawn(
    'vanguard',
    floor,
    Math.atan2(camera.position.x - p.x, camera.position.z - p.z)
  );
  a.staged = { noDamage: true, update: (actor, dt): void => actor._drive(dt) };
  skyActor = a;
}

function poseADS(e: Engine): void {
  const weapons = e.ctx.peek('weapons');
  weapons?.debugPose('ads');
  // Capture freezes player FOV updates.
  e.camera.fov = e.config.fov * (weapons?.current?.adsFovScale ?? e.config.adsFovScale);
  e.camera.updateProjectionMatrix();
}

const SHOTS: Record<string, ShotDefinition> = {
  // ---- environment / lighting ----
  stairLane: {
    pos: [-3.097, 1.7, 13.376],
    look: [-3.376, 2.3, 16.205],
    fov: 72,
    time: 16.5,
    doc: 'Exterior stair flight and landing.',
  },
  balconyLip: {
    pos: [-0.495, 1.45, 28.464],
    look: [1.307, 3.3, 29.907],
    fov: 72,
    time: 16.5,
    doc: 'Facing up at the balcony edge.',
  },
  rangeHurdle: {
    pos: [-11, 1.3, 1.4],
    look: [-13.5, 0.6, -1.6],
    fov: 72,
    time: 16.5,
    doc: 'Training concrete hurdle and apron.',
  },
  rangeTrestles: {
    pos: [-10, 1.7, -5],
    look: [-14, 1, -10],
    fov: 72,
    time: 16.5,
    doc: 'Training trestle sides, rails and narrow decks.',
  },
  rangeReveal: {
    pos: [-12.65, 7.8, -18],
    look: [-12.8, 7.9, -21.9],
    fov: 72,
    time: 16.5,
    doc: 'Shuttered practice facade and deep window reveal.',
  },
  rangeApron: {
    pos: [4, 1.35, 5.2],
    look: [1.2, 2.6, 10.5],
    fov: 72,
    time: 16.5,
    doc: 'Pavilion posts, counter and canopy edge from the apron.',
  },
  awningNoon: {
    pos: [-18.2, 1.58, -2.7],
    look: [-20.12, 2.25, -5.5],
    fov: 65,
    time: 12,
    doc: 'Training water stop: underside of the backlit canvas.',
  },
  canopyNoon: {
    ...pavilionCamera,
    time: 12,
    doc: 'Training pavilion: apron bounce on the underside.',
  },
  canopyLate: { ...pavilionCamera, time: 16.5, doc: 'Same Training canopy with a lower sun.' },
  sunEdge: {
    pos: [11, 1.686, 18.2],
    look: [6, 1.686, 18.2],
    fov: 80,
    time: 16.5,
    doc: 'Rifle straddles a static caster shadow near the street.',
  },
  wallAds: {
    pos: [16, 1.728, 16.2],
    look: [17, 1.728, 16.2],
    time: 16.5,
    apply: poseADS,
    doc: 'ADS at muzzle distance from a wall.',
  },
  moon: { ...openCamera, time: 1.5, doc: 'Open-sky moon key on the sleeve.' },
  bulbRoom: { ...bulbRoomCamera, time: 1.5, doc: 'Night interior directly below a bulb.' },
  roomFloorClose: {
    pos: [7.16, 1.5, 35.98],
    look: [5.88, 0.35, 36.95],
    fov: 70,
    time: 16.5,
    doc: 'Deep floor and wall junction, half-metre chart inspection.',
  },
  ceilingDay: {
    pos: [7.16, 1.5, 35.98],
    look: [6.6, 3.25, 35.15],
    fov: 80,
    time: 12,
    doc: 'Interior ceiling, facing away from the sky.',
  },
  windowPier: {
    pos: [11.32, 1.6, 32.85],
    look: [13.43, 1.85, 32.41],
    fov: 70,
    time: 16.5,
    doc: 'Close-up of interior wall beside the window.',
  },
  roomDay: { ...bulbRoomCamera, time: 16.5, doc: 'Same interior in daylight.' },
  skylightRoom: {
    ...bulbRoomCamera,
    time: 16.5,
    apply: stageSkyActor,
    doc: 'Dynamic receivers in an enclosed room.',
  },
  skylightStreet: {
    pos: [12, 1.75, 18],
    look: [9.5, 1.37, 14.5],
    fov: 70,
    time: 16.5,
    apply: stageSkyActor,
    doc: 'Dynamic receivers on the open street.',
  },
  skylightDoor: {
    pos: [11.64, 1.65, 28.33],
    look: [9.14, 1.41, 29.92],
    fov: 70,
    time: 16.5,
    apply: stageSkyActor,
    doc: 'A rifle across the W5 threshold.',
  },
  skylightEntry: {
    pos: [13.54, 1.65, 27.12],
    look: [9.14, 1.55, 29.92],
    fov: 65,
    time: 16.5,
    apply: stageSkyActor,
    doc: 'A soldier standing in the W5 doorway.',
  },
  streetFacade: {
    pos: [5.05, 1.72, 27.41],
    look: [3.78, 1.64, 25.5],
    fov: 80,
    time: 16.5,
    doc: 'Street-facing facade seen from the opposite doorway.',
  },
  backHip: { ...openCamera, time: 16.5, doc: 'Hip pose with afternoon sun behind the player.' },
  backAds: {
    ...openCamera,
    time: 16.5,
    apply: poseADS,
    doc: 'Same reverse key through the optic.',
  },
  doorDay: { ...doorwayCamera, time: 16.5, doc: 'Start of the street-to-interior walk.' },
  doorNight: { ...doorwayCamera, time: 1.5, doc: 'Same doorway approach at night.' },
  muzzleNoon: { ...openCamera, time: 12, apply: poseFire, doc: 'Open-sky muzzle flash at noon.' },
  muzzleNight: {
    ...openCamera,
    time: 1.5,
    apply: poseFire,
    doc: 'Open-sky muzzle flash at night.',
  },
  muzzleRoomDay: {
    ...bulbRoomCamera,
    time: 16.5,
    apply: poseFire,
    doc: 'Daytime interior muzzle flash.',
  },
  muzzleRoomNight: {
    ...bulbRoomCamera,
    time: 1.5,
    apply: poseFire,
    doc: 'Muzzle flash beneath a lit bulb.',
  },
  hero: {
    ...streetCamera,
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
    ...streetCamera,
    time: 1.5,
    doc: 'Night — artificial lights, exposure adaptation, shadow quality in the dark.',
  },

  // ---- weapon / viewmodel ----
  weapon: {
    ...weaponCamera,
    time: 16.5,
    apply: (e): void => e.ctx.peek('weapons')?.debugPose('idle'),
    doc: 'Hip-fire viewmodel — weapon silhouette, materials, hand rig.',
  },
  ads: {
    ...weaponCamera,
    time: 16.5,
    apply: poseADS,
    doc: 'Aiming down sights — optic alignment, depth of field, reticle.',
  },
  muzzle: {
    ...weaponCamera,
    time: 16.5,
    apply: poseFire,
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
  bandage: grenadeShot('Bandage mid-wrap — woven linen and roll end.', (vm): void => {
    vm.holdBandage();
    vm.setBandageProgress(0.64);
  }),
  pickups: {
    pos: [12, 1.35, 18],
    look: [11.2, 0.22, 16.85],
    fov: 58,
    time: 16.5,
    apply: (e): void => {
      const intel = shotGround(e, 10.95, 1.35, 17.05);
      e.ctx.get('intel')._spawn({ id: 'capture-pickups', x: intel.x, y: intel.y, z: intel.z });
      e.ctx.get('weapons').pickups.spawn(shotGround(e, 11.42, 1.35, 16.75));
    },
    doc: 'Intel case and ammo pickup on the street.',
  },
  pickupsNight: {
    pos: [12, 1.35, 18],
    look: [11.2, 0.22, 16.85],
    fov: 58,
    time: 1.5,
    apply: (e): void => {
      const intel = shotGround(e, 10.95, 1.35, 17.05);
      e.ctx.get('intel')._spawn({ id: 'capture-pickups', x: intel.x, y: intel.y, z: intel.z });
      e.ctx.get('weapons').pickups.spawn(shotGround(e, 11.42, 1.35, 16.75));
    },
    doc: 'Intel case and ammo pickup on the street at night.',
  },
  radio: {
    ...weaponCamera,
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
    apply: (e): void => {
      const ai = e.ctx.peek('ai');
      if (ai) stageFirefight(ai);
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
    apply: (e): void => {
      const fx = e.ctx.peek('fx');
      if (fx) stageFxBurst(fx);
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
    __CAPTURE_INDIRECT__?: (whiteLux: number) => Promise<string>;
    __MEASURE_FIELD__?: (sample: LuxSample) => Promise<number[]>;
    __MEASURE_LUX__?: (sample: LuxSample) => Promise<number>;
    __SHOTS__?: typeof SHOTS;
    __APPLY_SHOT__?: (name: string, options?: unknown) => ShotResult;
    __RENDER_INFO__?: ReturnType<typeof shotRenderInfo> | null;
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
    if (fx) stopFxBurst(fx);
    if (skyActor) {
      const agents = engine.ctx.peek('ai')?.agents,
        i = agents?.indexOf(skyActor) ?? -1;
      if (agents && i >= 0) {
        skyActor.dispose();
        agents.splice(i, 1);
      }
      skyActor = null;
    }

    if (shot.time !== undefined) engine.ctx.peek('sky')?.setTimeOfDay(shot.time);
    shot.apply?.(engine, readShotOptions(options));

    return { applied: name, pos: shot.pos, fov: cam.fov };
  };

  if (capture) {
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

  const pump = window.__PUMP__;
  if (capture && lockstep) {
    window.__CAPTURE_INDIRECT__ = async (whiteLux): Promise<string> =>
      (await import('./indirect-capture.ts')).captureIndirect(engine, whiteLux);
    window.__MEASURE_FIELD__ = async (sample): Promise<number[]> =>
      (await import('./lux-meter.ts')).measureField(engine, sample);
    window.__MEASURE_LUX__ = async (sample): Promise<number> =>
      (await import('./lux-meter.ts')).measureLux(engine, pump, sample);
  }
  return { pump, present: window.__PRESENT__, lockstep };
}
