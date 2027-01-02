import * as THREE from 'three';
import { cos, equirectDirection, sin, uniform, uv, vec3 } from 'three/tsl';
import type { Renderer } from 'three/webgpu';

import type { EngineContext, SystemId } from '../core/context.ts';
import { SESSION_MODE_POLICY } from '../core/playable-maps.ts';
import { createAtmosphereNodes, createRaymarchSky, createSkyViewLookup } from './atmosphere-tsl.ts';
import {
  ATMO,
  MOON_ILLUMINANCE_NIGHT,
  type RGB,
  SCENE_LUX,
  SUN_ILLUMINANCE_TOP,
  transmittanceToSpace,
} from './atmosphere.ts';
import { BakePass, hdrTarget } from './bake.ts';
import { Celestial } from './celestial.ts';
import { createCloudNodes } from './clouds-tsl.ts';
import { cloudSunOcclusion } from './clouds.ts';
import { createSkySample } from './dome.ts';
import { SkyLuts } from './luts.ts';
import { createNightSkyNodes } from './stars.ts';
import { CLOCK, SKY_HORIZON, SKY_REBAKE_COS, SKY_STRIPS } from './tuning.ts';

interface SkyLight {
  position: THREE.Vector3;
  color: THREE.Color;
  intensity: number;
}
// True angular radii (rad) of the sun and moon discs.
const SUN_RADIUS = 0.004654;
const MOON_RADIUS = 0.004516;
/** Solar key tint, scaled by atmospheric transmittance. */
const SUN_TINT: Readonly<RGB> = [1.0, 0.975, 0.94];

/** Atmosphere, astronomy and clouds, baked into two maps: `heavens`, which the renderer shows, and
 * `envEquirect`, which lights surfaces. Public contracts: ARCHITECTURE.md. */
export class SkySystem {
  declare ctx: EngineContext;
  declare renderer: Renderer;
  celestial: Celestial = new Celestial();
  hour: number = CLOCK.startHour;
  declare clockRunning: boolean;
  // Stable, read-only-to-consumers direction toward the active placed key.
  // Available before init so material/render uniforms can borrow its identity.
  keyDirection = new THREE.Vector3(0, 1, 0);

  // ---- shared uniform nodes ---------------------------------------------
  // Every bake reads these same nodes, so one write updates the entire subsystem.
  shared = {
    // Aerosol multiplier: 1 clear, 2-3 hazy, 5 dust storm.
    uMieScale: uniform(1.35),
    uViewPos: uniform(new THREE.Vector3(0, ATMO.groundRadiusMM + ATMO.viewAltitudeMM, 0)),

    uSunDir: uniform(new THREE.Vector3(0, 1, 0)),
    uMoonDir: uniform(new THREE.Vector3(0, -1, 0)),
    uSunIrradiance: uniform(new THREE.Vector3(...SUN_TINT).multiplyScalar(SUN_ILLUMINANCE_TOP)),
    uMoonIrradiance: uniform(new THREE.Vector3()),
    // Display-only solar disc surrogate: true E/solid angle exceeds the half target.
    uSunDiscRadiance: uniform(new THREE.Vector3(...SUN_TINT).multiplyScalar(1e8 / SCENE_LUX)),
    uMoonDiscRadiance: uniform(new THREE.Vector3()),
    uSunAltitude: uniform(0),
    uMoonAltitude: uniform(0),
    uMoonRelAz: uniform(0),
    // x/y true angular radii of sun/moon; z/w draw scale. 3.0 puts the solar
    // disc at 1.6 degrees across. skSunDisc divides by z*z so enlarging adds
    // no energy.
    uDisc: uniform(new THREE.Vector4(SUN_RADIUS, MOON_RADIUS, 3.0, 1)),
    uGroundAlbedo: uniform(new THREE.Vector3(0.33, 0.29, 0.225)),

    uStarParams: uniform(new THREE.Vector4(0, 0.55, 0, 0)),
    uCelestial: uniform(new THREE.Matrix3()),

    // Cumulus coverage and density; w is the drift clock.
    uCloudParams: uniform(new THREE.Vector4(0.3, 1.9, 1, 0)),
    // Cirrus coverage and opacity, then wind in km/s at the cloud deck (~4 m/s).
    uCloudParams2: uniform(
      new THREE.Vector4(0.21, 0.3, Math.cos(0.7) * 0.0042, Math.sin(0.7) * 0.0042)
    ),
  };
  declare luts: SkyLuts;
  declare envPass: BakePass;
  declare heavensPass: BakePass;
  // ---- lights -----------------------------------------------------------
  // Celestial sources are data; the renderer draws whichever is `keyLight`.
  sunLight: SkyLight = {
    position: new THREE.Vector3(),
    color: new THREE.Color(0xffffff),
    intensity: 4,
  };
  moonLight: SkyLight = {
    position: new THREE.Vector3(),
    color: new THREE.Color(0x9fc0ff),
    intensity: 0,
  };
  keyLight: SkyLight = this.sunLight;
  // ---- maps -------------------------------------------------------------
  /** The visible sky: azimuth by elevation from `SKY_HORIZON` to the zenith. */
  heavens: ReturnType<typeof hdrTarget> = hdrTarget(4096, 1024, {
    name: 'sky-heavens',
    wrapS: THREE.RepeatWrapping,
  });
  /** The same atmosphere without sun, moon and point stars, as light and reflections. */
  envEquirect: ReturnType<typeof hdrTarget> = hdrTarget(512, 256, {
    name: 'sky-equirect',
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    wrapS: THREE.RepeatWrapping,
  });
  // ---- bookkeeping ------------------------------------------------------
  envRevision = 0;
  _sunT: [number, number, number] = [0, 0, 0];
  _moonT: [number, number, number] = [0, 0, 0];
  _envSunDir: THREE.Vector3 = new THREE.Vector3(0, -1, 0);
  _envMoonDir: THREE.Vector3 = new THREE.Vector3(0, -1, 0);
  _skySunDir: THREE.Vector3 = new THREE.Vector3(0, -1, 0);
  _skyMoonDir: THREE.Vector3 = new THREE.Vector3(0, -1, 0);
  _cloudOcclusion: number = 1;
  _baseSunIntensity: number = 0;
  _envAge: number = 0;
  private strip = 0;
  private stripAge = 0;

  static readonly id = 'sky';
  static readonly deps: SystemId[] = ['render', 'materials'];

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.renderer = ctx.get('render').renderer;
    const { fixedClock } = SESSION_MODE_POLICY[ctx.config.mode];
    this.clockRunning = !ctx.config.deterministic && !fixedClock;

    // ---- LUTs -------------------------------------------------------------
    this.luts = new SkyLuts(this.shared);
    const lutShared = Object.assign(this.shared, {
      transmittanceTex: this.luts.transmittanceRt.texture,
      multiScatterTex: this.luts.multiScatterRt.texture,
      skyViewTex: this.luts.skyViewRt.texture,
      ambientTex: this.luts.ambientRt.texture,
    });
    const atmo = createAtmosphereNodes(lutShared);
    const skyView = createSkyViewLookup(lutShared);
    this.luts.build({
      skTransmittance: atmo.skTransmittance,
      skRaymarchSky: createRaymarchSky({ ...atmo, uMieScale: this.shared.uMieScale }),
      skSkyView: skyView,
    });
    this.luts.bakeStatic(this.renderer);

    // ---- visible sky ------------------------------------------------------
    const cloudsScreen = createCloudNodes(this.shared, true);
    const cloudsEnv = createCloudNodes(this.shared, false);
    const nightScreen = createNightSkyNodes(this.shared, { points: true, mwOctaves: 5 });
    const nightEnv = createNightSkyNodes(this.shared, { points: false, mwOctaves: 3 });
    const common = { ...atmo, skSkyView: skyView };
    const skyScreen = createSkySample(
      lutShared,
      { ...common, skClouds: cloudsScreen, skNightSky: nightScreen },
      true
    );
    const skyEnv = createSkySample(
      lutShared,
      { ...common, skClouds: cloudsEnv, skNightSky: nightEnv },
      false
    );

    // QuadMesh writes native texture UVs.
    this.envPass = new BakePass('sky-env', skyEnv(equirectDirection(uv())));
    const azimuth = uv()
      .x.sub(0.5)
      .mul(2 * Math.PI);
    const elevation = uv()
      .y.mul(Math.PI / 2 - SKY_HORIZON)
      .add(SKY_HORIZON);
    const level = cos(elevation);
    this.heavensPass = new BakePass(
      'sky-heavens',
      skyScreen(vec3(cos(azimuth).mul(level), sin(elevation), sin(azimuth).mul(level)))
    );
    this.heavens.scissorTest = true;

    this.setTimeOfDay(this.hour);
    ctx.events.on('game:restart', (): void => {
      this.setTimeOfDay(fixedClock ? this.hour : CLOCK.startHour);
    });

    console.info(`[sky] atmosphere ready · 1 unit = ${SCENE_LUX} lx`);
  }

  get sunAltitude(): number {
    return this.celestial.sunAlt;
  }
  /** Whether the sun or moon has left the directions of the last bake. */
  _moved(sun: THREE.Vector3, moon: THREE.Vector3): boolean {
    const c = this.celestial;
    return sun.dot(c.sun) < SKY_REBAKE_COS || moon.dot(c.moon) < SKY_REBAKE_COS;
  }

  /** Hour of day, 0..24 local solar time. Rebakes every map. */
  setTimeOfDay(hours: number): this {
    this.hour = ((hours % 24) + 24) % 24;
    this._updateCelestial();
    this._bakeSky();
    this._bakeEnv();
    this.heavens.scissor.set(0, 0, this.heavens.width, this.heavens.height);
    this.heavensPass.render(this.renderer, this.heavens);
    if (this.ctx.config.deterministic) {
      const c = this.celestial;
      const sc = this.sunLight.color;
      console.info(
        `[sky] t=${this.hour.toFixed(2)} sunAlt=${((c.sunAlt * 180) / Math.PI).toFixed(1)} ` +
          `sunI=${this.sunLight.intensity.toFixed(3)} sunCol=${sc.r.toFixed(2)},${sc.g.toFixed(2)},${sc.b.toFixed(2)} ` +
          `moonI=${this.moonLight.intensity.toFixed(4)}`
      );
    }
    return this;
  }

  /** Fraction of direct sunlight reaching a ground point through the clouds. */
  cloudShadowAt(x: number, z: number): number {
    const { uCloudParams, uCloudParams2 } = this.shared;
    return cloudSunOcclusion(x, z, this.celestial.sun, uCloudParams.value, uCloudParams2.value);
  }

  update(dt: number, ctx: EngineContext): void {
    // Cloud drift is deterministic (driven by ctx.time.elapsed) so capture mode
    // reproduces the exact same sky every run.
    this.shared.uCloudParams.value.w = ctx.time.elapsed;
    this.shared.uStarParams.value.z = ctx.time.elapsed;

    if (this.clockRunning && dt > 0 && !ctx.get('player').dead) {
      const rate = this.sunAltitude > 0 ? CLOCK.dayHoursPerSecond : CLOCK.nightHoursPerSecond;
      this.hour = (this.hour + rate * dt) % 24;
      this._updateCelestial();
    }

    // A cloud crossing the sun is a real, large-scale lighting change. Sampled
    // on the CPU from the same macro field the shader draws, and eased hard.
    const cam = ctx.camera;
    const target = this.cloudShadowAt(cam.position.x, cam.position.z);
    const k = Math.min(1, dt * 0.9);
    this._cloudOcclusion += (target - this._cloudOcclusion) * k;
    this._applyLightIntensities();

    if (this._moved(this._skySunDir, this._skyMoonDir)) this._bakeSky();

    this._envAge += dt;
    if (this._envAge > 0.25 && this._moved(this._envSunDir, this._envMoonDir)) this._bakeEnv();
    this.refreshHeavens(dt);
  }

  /** Redraw the next strip of the visible sky. */
  private refreshHeavens(dt: number): void {
    this.stripAge += dt;
    if (this.stripAge < SKY_STRIPS.seconds) return;
    this.stripAge = 0;
    const width = this.heavens.width / SKY_STRIPS.count;
    this.heavens.scissor.set(this.strip * width, 0, width, this.heavens.height);
    this.heavensPass.render(this.renderer, this.heavens);
    this.strip = (this.strip + 1) % SKY_STRIPS.count;
  }

  /** Sun/moon geometry, colours and intensities for the current hour. */
  _updateCelestial(): void {
    const c = this.celestial.setHour(this.hour);
    const s = this.shared;

    s.uSunDir.value.copy(c.sun);
    s.uMoonDir.value.copy(c.moon);
    s.uSunAltitude.value = c.sunAlt;
    s.uMoonAltitude.value = c.moonAlt;
    // The sky-view LUT is baked with the sun at azimuth 0, so the moon only
    // needs its azimuth *relative* to the sun.
    let rel = c.moonAz - c.sunAz;
    while (rel > Math.PI) rel -= 2 * Math.PI;
    while (rel < -Math.PI) rel += 2 * Math.PI;
    s.uMoonRelAz.value = rel;
    c.celestialMatrix(s.uCelestial.value);

    const mie = s.uMieScale.value;

    // ---- sun ---------------------------------------------------------------
    const muS = Math.sin(c.sunAlt);
    // Fraction of the solar disc above the horizon: without this the key light
    // snaps off at sunset instead of dimming through the last half degree.
    const discS = THREE.MathUtils.clamp(0.5 + muS / (2 * SUN_RADIUS), 0, 1);
    transmittanceToSpace(Math.max(muS, 0.0008), mie, this._sunT);
    const T = this._sunT;
    const sr = T[0] * SUN_TINT[0];
    const sg = T[1] * SUN_TINT[1];
    const sb = T[2] * SUN_TINT[2];
    const smax = Math.max(1e-6, sr, sg, sb);
    this.sunLight.color.setRGB(sr / smax, sg / smax, sb / smax);

    const altDeg = THREE.MathUtils.radToDeg(c.sunAlt);
    this._baseSunIntensity = SUN_ILLUMINANCE_TOP * smax * discS;

    // ---- night ramps -------------------------------------------------------
    const keyRamp = THREE.MathUtils.smoothstep(-altDeg, -3, 5);
    const nightRamp = THREE.MathUtils.smoothstep(-altDeg, 0, 9);

    // ---- moon --------------------------------------------------------------
    const muM = Math.sin(c.moonAlt);
    const discM = THREE.MathUtils.clamp(0.5 + muM / (2 * MOON_RADIUS), 0, 1);
    transmittanceToSpace(Math.max(muM, 0.0008), mie, this._moonT);
    const [mr, mg, mb] = this._moonT;
    const mmax = Math.max(1e-6, mr, mg, mb);
    this.moonLight.color.setRGB(mr / mmax, mg / mmax, mb / mmax);
    const moonI = MOON_ILLUMINANCE_NIGHT * c.moonPhase * mmax * discM * keyRamp;
    this.moonLight.intensity = moonI;

    const moonIrr = MOON_ILLUMINANCE_NIGHT * c.moonPhase * keyRamp;
    s.uMoonIrradiance.value.setScalar(moonIrr);

    // Mean radiance of a full disc; the dome supplies the resolved phase mask.
    const moonDisc = MOON_ILLUMINANCE_NIGHT / (Math.PI * MOON_RADIUS ** 2);
    s.uMoonDiscRadiance.value.set(moonDisc * mr, moonDisc * mg, moonDisc * mb);

    // ---- stars -------------------------------------------------------------
    s.uStarParams.value.x = (0.5 / SCENE_LUX) * nightRamp;
    s.uStarParams.value.w = 0.16 * nightRamp;

    // ---- light transforms --------------------------------------------------
    this._placeLight(this.sunLight, c.sun, 0.006);
    this._placeLight(this.moonLight, c.moon, 0.026);

    this._applyLightIntensities();
  }

  _placeLight(light: SkyLight, dir: THREE.Vector3, minY: number): void {
    const position = light.position.copy(dir);
    if (position.y < minY) {
      position.y = minY;
      position.normalize();
    }
    position.multiplyScalar(600);
  }

  _applyLightIntensities(): void {
    // A cloud crossing the sun dims the whole street, so the range stays narrow:
    // 0.58..1.0 is about a stop of broken cover.
    const occ = 0.58 + 0.42 * this._cloudOcclusion;
    this.sunLight.intensity = this._baseSunIntensity * occ;

    const sunI = this.sunLight.intensity;
    const moonI = this.moonLight.intensity;
    const moonKey = moonI > sunI;
    this.keyLight = moonKey ? this.moonLight : this.sunLight;

    this.keyDirection.copy(this.keyLight.position).normalize();
  }

  _bakeSky(): void {
    this.luts.bakeSkyView(this.renderer);
    this._skySunDir.copy(this.celestial.sun);
    this._skyMoonDir.copy(this.celestial.moon);
  }

  _bakeEnv(): void {
    this.envPass.render(this.renderer, this.envEquirect);
    this.envRevision++;

    this._envSunDir.copy(this.celestial.sun);
    this._envMoonDir.copy(this.celestial.moon);
    this._envAge = 0;
  }
}
