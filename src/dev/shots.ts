import * as THREE from 'three';

import type { Agent } from '../ai/agent.ts';
import type { Engine } from '../core/engine.ts';
import type { WeaponSystem } from '../weapons/index.ts';
import type { Viewmodel } from '../weapons/viewmodel.ts';
import { stageFirefight } from './ai-stage.ts';
import { stageFxBurst, stopFxBurst } from './fx-stage.ts';
import type { LuxSample } from './lux-meter.ts';

type ShotOptions = NonNullable<Parameters<WeaponSystem['debugPose']>[1]>;
type ShotResult =
  { error: string; available: string[] } | { applied: string; pos: number[]; fov: number };

const streetCamera = { pos: [12, 1.75, 18], look: [-4, 2.2, -6], fov: 75 };
const weaponCamera = { pos: [6, 1.7, 10], look: [-2, 1.8, -2], fov: 80 };
const bulbRoomCamera = { pos: [7.61, 1.65, 33.51], look: [10.61, 1.6, 31.51], fov: 80 };

/**
 * Named camera setups the screenshot harness can request. Each shot freezes
 * input, poses the camera, and optionally forces gameplay state so critics
 * always review the same framing across iterations.
 *
 * A shot is `{ pos:[x,y,z], look:[x,y,z], fov?, time?, apply?(engine) }`.
 * `time` is hour-of-day 0..24 handed to the sky system.
 */
function grenadeShot(pose: (viewmodel: Viewmodel) => void): ShotDefinition {
  return {
    ...weaponCamera,
    time: 16.5,
    apply: (e: Engine): void => {
      const w = e.ctx.get('weapons');
      w.debugPose('idle');
      pose(w.viewmodel);
    },
  };
}

interface ShotDefinition {
  pos: number[];
  look: number[];
  fov?: number;
  time?: number;
  apply?: (engine: Engine, options?: ShotOptions) => void;
}

function shotGround(e: Engine, x: number, y: number, z: number): THREE.Vector3 {
  const physics = e.ctx.get('physics');
  const hit = physics.raycastCoords(x, y, z, 0, -1, 0, 4, physics.MASK.WORLD);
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
  a.staged = { update: (actor, dt): void => actor.drive(dt) };
  skyActor = a;
}

const SHOTS: Record<string, ShotDefinition> = {
  // ---- environment / lighting ----
  rangeReveal: {
    pos: [-12.65, 7.8, -18],
    look: [-12.8, 7.9, -21.9],
    fov: 72,
    time: 16.5,
  },
  // Training pavilion: apron bounce on the underside.
  canopyNoon: {
    pos: [2.5, 1.65, 11.8],
    look: [0, 2.8, 6.5],
    fov: 77,
    time: 12,
  },
  // Open-sky moon key on the sleeve.
  moon: {
    pos: [55, 1.8, -50],
    look: [60, 1.7, -50],
    fov: 80,
    time: 1.5,
  },
  bulbRoom: { ...bulbRoomCamera, time: 1.5 },
  roomDay: { ...bulbRoomCamera, time: 16.5 },
  // Dynamic receivers in an enclosed room, on the street and across the W5 threshold.
  skylightRoom: {
    ...bulbRoomCamera,
    time: 16.5,
    apply: stageSkyActor,
  },
  skylightStreet: {
    pos: [12, 1.75, 18],
    look: [9.5, 1.37, 14.5],
    fov: 70,
    time: 16.5,
    apply: stageSkyActor,
  },
  skylightDoor: {
    pos: [11.64, 1.65, 28.33],
    look: [9.14, 1.41, 29.92],
    fov: 70,
    time: 16.5,
    apply: stageSkyActor,
  },
  hero: {
    ...streetCamera,
    time: 16.5,
  },
  interior: {
    pos: [-8.5, 1.7, 3.2],
    look: [2, 1.6, -2],
    fov: 70,
    time: 16.5,
  },
  detail: {
    pos: [3.2, 1.35, 5.0],
    look: [1.4, 1.1, 2.2],
    fov: 45,
    time: 16.5,
  },
  sunset: {
    pos: [16, 3.2, 22],
    look: [-10, 3.0, -14],
    fov: 65,
    time: 19.2,
  },
  night: {
    ...streetCamera,
    time: 1.5,
  },

  // ---- weapon / viewmodel ----
  weapon: {
    ...weaponCamera,
    time: 16.5,
    apply: (e): void => e.ctx.get('weapons').debugPose('idle'),
  },
  ads: {
    ...weaponCamera,
    time: 16.5,
    apply: (e): void => {
      const weapons = e.ctx.get('weapons');
      weapons.debugPose('ads');
      // Capture freezes player FOV updates; frame the mounted optic's effective
      // ADS magnification.
      e.camera.fov = e.config.fov * (weapons.current.adsFovScale ?? e.config.adsFovScale);
      e.camera.updateProjectionMatrix();
    },
  },
  muzzle: {
    ...weaponCamera,
    time: 16.5,
    apply: (e, o): void => e.ctx.get('weapons').debugPose('fire', o),
  },
  grenade: grenadeShot((vm): void => {
    vm.heldGrenade.hold();
  }),
  grenadeCookLong: grenadeShot((vm): void => {
    vm.heldGrenade.hold();
    vm.heldGrenade.cook('long');
    vm.heldGrenade.cookBlend = 1;
  }),
  grenadeCookShort: grenadeShot((vm): void => {
    vm.heldGrenade.hold();
    vm.heldGrenade.cook('short');
    vm.heldGrenade.cookBlend = 1;
  }),
  grenadeThrowLong: grenadeShot((vm): void => {
    vm.heldGrenade.hold();
    vm.heldGrenade.cook('long');
    vm.heldGrenade.cookBlend = 1;
    vm.heldGrenade.throw('long');
    vm.heldGrenade.throwT = vm.heldGrenade.timeline.releaseAt;
    vm.onClipEvent = null;
  }),
  grenadeThrowShort: grenadeShot((vm): void => {
    vm.heldGrenade.hold();
    vm.heldGrenade.cook('short');
    vm.heldGrenade.cookBlend = 1;
    vm.heldGrenade.throw('short');
    vm.heldGrenade.throwT = vm.heldGrenade.timeline.releaseAt;
    vm.onClipEvent = null;
  }),
  bandage: grenadeShot((vm): void => {
    vm.heldBandage.hold();
    vm.heldBandage.setProgress(0.71);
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
  },
  radio: {
    ...weaponCamera,
    time: 16.5,
    apply: (e): void => {
      const w = e.ctx.get('weapons');
      w.debugPose('idle');
      if (w.radio.equip()) w.viewmodel.heldRadio.setScreen(1, 0, false);
    },
  },
  radioLaser: {
    ...weaponCamera,
    time: 16.5,
    apply: (e): void => {
      const w = e.ctx.get('weapons');
      w.debugPose('idle');
      if (!w.radio.equip()) return;
      w.radio.setMarking(true);
      w.viewmodel.heldRadio.setScreen(1, 0, true);
    },
  },
  strike: {
    pos: [6, 1.7, 10],
    look: [-4, 2.2, -6],
    fov: 75,
    time: 16.5,
    apply: (e): void => {
      e.ctx.get('weapons').debugPose('idle');
      e.ctx.get('radio').callStrike(shotGround(e, -1, 2, 0).setY(0.1), e.camera.position);
    },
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
      stageFxBurst(e.ctx.get('fx'));
    },
  },
};

/** Three resets the per-frame counters before the next frame; read them after rendering.
 * Diagnostic snapshots only: never reset renderer.info to obtain convenient counts. */
function shotRenderInfo(engine: Engine): Record<string, number> {
  const { info } = engine.ctx.get('render').renderer;
  return {
    frame: engine.time.frame,
    rendererFrame: info.frame,
    renderCallsTotal: info.render.calls,
    renderCallsFrame: info.render.frameCalls,
    drawCallsFrame: info.render.drawCalls,
    triangles: info.render.triangles,
    computeCallsTotal: info.compute.calls,
    computeCallsFrame: info.compute.frameCalls,
    shaderStagesLive: info.memory.programs,
    textures: info.memory.textures,
    geometries: info.memory.geometries,
    ms: engine.time.dt * 1000,
  };
}

declare global {
  interface Window {
    __CAPTURE_INDIRECT__?: (whiteLux: number) => Promise<string>;
    __MEASURE_FIELD__?: (sample: LuxSample) => Promise<number[]>;
    __MEASURE_LUX__?: (sample: LuxSample) => Promise<number>;
    __SHOTS__?: typeof SHOTS;
    __APPLY_SHOT__?: (name: string, options?: ShotOptions) => ShotResult;
    __RENDER_INFO__?: Record<string, number> | null;
    __PUMP__?: (frames?: number) => Promise<number>;
    __PRESENT__?: (frames?: number) => Promise<number>;
  }
}

/** Installs the capture API and returns the boot pump. */
export function installShotApi(engine: Engine): (frames?: number) => Promise<number> {
  window.__SHOTS__ = SHOTS;

  /**
   * `options.grabFrame` is how many frames the harness will pump before it presses
   * the shutter. Transient shots like muzzle flash use it to land the event on
   * the captured frame instead of guessing.
   */
  window.__APPLY_SHOT__ = (name, options): ShotResult => {
    // Untyped harness callers may name any shot.
    const shot = SHOTS[name] as (typeof SHOTS)[string] | undefined;
    if (!shot) return { error: `unknown shot "${name}"`, available: Object.keys(SHOTS) };

    // Freeze live input and hand the camera to the shot.
    engine.input.frozen = true;
    engine.input.enabled = false;
    const player = engine.ctx.get('player');
    player.setControlEnabled(false);

    const cam = engine.camera;
    cam.position.fromArray(shot.pos);
    const target = new THREE.Vector3().fromArray(shot.look);
    cam.lookAt(target);
    if (shot.fov) {
      cam.fov = shot.fov;
      cam.updateProjectionMatrix();
    }
    // Keep the player capsule under the camera so gameplay systems stay coherent.
    player.teleport(cam.position, cam.rotation);

    // Shots are applied back to back in one browser session, so clear the
    // previous shot's looping debug state before staging the next one.
    engine.ctx.get('weapons').debugPose('idle');
    engine.ctx.get('radio').clearStrike();
    stopFxBurst(engine.ctx.get('fx'));
    if (skyActor) {
      const agents = engine.ctx.peek('ai')?.agents,
        i = agents?.indexOf(skyActor) ?? -1;
      if (agents && i >= 0) {
        skyActor.dispose();
        agents.splice(i, 1);
      }
      skyActor = null;
    }

    if (shot.time !== undefined) engine.ctx.get('sky').setTimeOfDay(shot.time);
    shot.apply?.(engine, options);

    return { applied: name, pos: shot.pos, fov: cam.fov };
  };

  engine.input.frozen = true;
  // Fixed timestep so temporal effects converge identically.
  //
  // `this._last = fake` before each step forces rawDt to be EXACTLY 1000/60 on
  // every frame including the first, whatever else touched `_last` (Engine.start
  // and prewarm both assign performance.now() to it). Without that, frame 1's dt
  // was 0 whenever `_last` had been stamped with a real clock and 1/60 when it
  // had not — a boot-path-dependent one-frame difference in every accumulator.
  const render = engine.ctx.get('render');
  const { renderer } = render;
  let fake = 0;
  engine.step = ((orig): ((this: Engine) => void) =>
    function (this: Engine): void {
      this._last = fake;
      fake += 1000 / 60;
      renderer.updateFrame(1 / 60);
      return orig.call(this, fake);
    })(engine.step.bind(engine));

  window.__RENDER_INFO__ = null;
  const snapInfo = (): void => {
    window.__RENDER_INFO__ = shotRenderInfo(engine);
  };

  /**
   * Lockstep capture: the engine never schedules its own frames, only __PUMP__(n) advances them.
   * Everything keyed to the frame index (TAA jitter, noise rotation, exposure, scripted effects)
   * is then the same on every run, and nothing moves while the screenshot is taken.
   */
  engine.start = function (): void {
    this._running = true;
    // Three counts display frames, including however many boot took, and GTAO picks its noise by
    // that count modulo 4 and 6. From here only step() advances it, starting at phase 0.
    renderer.frameAutoUpdate = false;
    while ((renderer.info.frame + 1) % 12) renderer.updateFrame();
  };

  /** Advance exactly `n` engine frames, one per rAF so each is presented. */
  const pump = async (n = 1): Promise<number> => {
    for (let i = 0; i < n; i++) {
      await new Promise(requestAnimationFrame);
      engine.step();
      if (engine.error) throw new Error(`engine failure: ${JSON.stringify(engine.error)}`);
      snapInfo();
      // A light reading must reach the same frame however long the GPU takes to return it.
      await render._meterTask;
    }
    return engine.time.frame;
  };
  window.__PUMP__ = pump;

  /** Yield `n` rAFs WITHOUT stepping, so the compositor picks up the last
   *  rendered frame before the screenshot. Advances no simulation state. */
  window.__PRESENT__ = (n = 2): Promise<number> =>
    new Promise((resolve): void => {
      let i = 0;
      const tick = (): number | void =>
        ++i >= n ? resolve(engine.time.frame) : requestAnimationFrame(tick);
      requestAnimationFrame(tick);
    });
  window.__CAPTURE_INDIRECT__ = async (whiteLux): Promise<string> =>
    (await import('./indirect-capture.ts')).captureIndirect(engine, whiteLux);
  window.__MEASURE_FIELD__ = async (sample): Promise<number[]> =>
    (await import('./lux-meter.ts')).measureField(engine, sample);
  window.__MEASURE_LUX__ = async (sample): Promise<number> =>
    (await import('./lux-meter.ts')).measureLux(engine, pump, sample);
  return pump;
}
