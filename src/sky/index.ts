import * as THREE from 'three';
import type UniformNode from 'three/src/nodes/core/UniformNode.js';
import { equirectDirection, uniform, uv } from 'three/tsl';
import { PMREMGenerator } from 'three/webgpu';
import type { Renderer } from 'three/webgpu';

import type { EngineContext, SystemId } from '../core/context.ts';
import { SESSION_MODE_POLICY } from '../core/playable-maps.ts';
import type { RenderSystem } from '../render/index-webgpu.ts';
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
import { createSkyDome, createSkySample } from './dome.ts';
import { SkyLuts } from './luts.ts';
import { createNightSkyNodes } from './stars.ts';
import { CLOCK, SKY_REBAKE_COS } from './tuning.ts';
import { createVolumetricNodes } from './volumetrics.ts';

interface SkyShared {
  uMieScale: UniformNode<'float', number>;
  uViewPos: UniformNode<'vec3', THREE.Vector3>;
  uSunDir: UniformNode<'vec3', THREE.Vector3>;
  uMoonDir: UniformNode<'vec3', THREE.Vector3>;
  uSunIrradiance: UniformNode<'vec3', THREE.Vector3>;
  uMoonIrradiance: UniformNode<'vec3', THREE.Vector3>;
  uSunDiscRadiance: UniformNode<'vec3', THREE.Vector3>;
  uMoonDiscRadiance: UniformNode<'vec3', THREE.Vector3>;
  uSunAltitude: UniformNode<'float', number>;
  uMoonAltitude: UniformNode<'float', number>;
  uMoonRelAz: UniformNode<'float', number>;
  uDisc: UniformNode<'vec4', THREE.Vector4>;
  uGroundAlbedo: UniformNode<'vec3', THREE.Vector3>;
  uStarParams: UniformNode<'vec4', THREE.Vector4>;
  uCelestial: UniformNode<'mat3', THREE.Matrix3>;
  uCloudParams: UniformNode<'vec4', THREE.Vector4>;
  uCloudParams2: UniformNode<'vec4', THREE.Vector4>;
  uFog: UniformNode<'vec4', THREE.Vector4>;
  uFogAsymmetry: UniformNode<'float', number>;
  uKeyDir: UniformNode<'vec3', THREE.Vector3>;
  uKeyIrr: UniformNode<'vec3', THREE.Vector3>;
}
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

/** Atmosphere/LUTs, astronomy, clouds, fog and PMREM ownership.
 * Public and render integration contracts: ARCHITECTURE.md.
 * Fog consumes positive linear view metres (zero background), not raw depth.
 * Its shafts and renderer cascades use the same placed sky.keyDirection.
 * Strict WebGPU only; environment textures remain owned by this subsystem.
 */
export class SkySystem {
  declare ctx: EngineContext;
  declare render: RenderSystem;
  declare renderer: Renderer;
  celestial: Celestial = new Celestial();
  hour: number = CLOCK.startHour;
  declare clockRunning: boolean;
  declare shared: SkyShared;
  declare luts: SkyLuts;
  declare dome: ReturnType<typeof createSkyDome>;
  declare envPass: BakePass;
  // ---- lights -----------------------------------------------------------
  // Celestial sources are data; render owns the actual directional light.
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
  // ---- IBL --------------------------------------------------------------
  // PMREM shares the atmosphere, not the visible dome's display treatment.
  envEquirect: ReturnType<typeof hdrTarget> = hdrTarget(512, 256, {
    name: 'sky-equirect',
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    wrapS: THREE.RepeatWrapping,
  });
  declare pmrem: PMREMGenerator;
  _pmremTarget: ReturnType<PMREMGenerator['fromEquirectangular']> | null = null;
  envMap: THREE.Texture | null = null;
  /** Graph-injected fog. The render owner calls it with the world colour and
   * depth, before the view pass is composed. */
  declare createFogNode: ReturnType<typeof createVolumetricNodes>;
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
  _envAge: number = 1e9;
  _skyDirty: boolean = true;
  _envDirty: boolean = true;
  declare _offRestart: () => void;

  static readonly id = 'sky';
  static readonly deps: SystemId[] = ['render', 'materials'];

  // Stable, read-only-to-consumers direction toward the active placed key.
  // Available before init so material/render uniforms can borrow its identity.
  keyDirection = new THREE.Vector3(0, 1, 0);

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    const r = ctx.get('render');
    this.render = r;
    this.renderer = r.renderer;
    const q = ctx.config.q;
    const { fixedClock } = SESSION_MODE_POLICY[ctx.config.mode];
    this.clockRunning = !ctx.config.deterministic && !fixedClock;

    // ---- shared uniform nodes --------------------------------------------
    // Every pass, the background and the environment material reference these
    // same TSL uniform nodes, so one write updates the entire subsystem.
    const viewR = ATMO.groundRadiusMM + ATMO.viewAltitudeMM;
    this.shared = {
      // Aerosol multiplier: 1 clear, 2-3 hazy, 5 dust storm.
      uMieScale: uniform(1.35),
      uViewPos: uniform(new THREE.Vector3(0, viewR, 0)),

      uSunDir: uniform(new THREE.Vector3(0, 1, 0)),
      uMoonDir: uniform(new THREE.Vector3(0, -1, 0)),
      uSunIrradiance: uniform(new THREE.Vector3()),
      uMoonIrradiance: uniform(new THREE.Vector3()),
      uSunDiscRadiance: uniform(new THREE.Vector3()),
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

      // Thin ground mist: visible absorption by water droplets is negligible.
      // Extinction (1/m) at the base, inverse scale height, base y, maximum distance.
      uFog: uniform(new THREE.Vector4(1.45e-3, 1 / 18, -2, 900)),
      uFogAsymmetry: uniform(0.85), // representative visible-light water-droplet phase moment
      uKeyDir: uniform(this.keyDirection),
      uKeyIrr: uniform(new THREE.Vector3()),
    };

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

    // The sky is a full-screen dome triangle in the world scene. It keeps its own ray
    // reconstruction, so no object transform rotates it and it jitters with the frame.
    ctx.scene.background = null;
    this.dome = createSkyDome(skyScreen);
    ctx.scene.add(this.dome);
    // QuadMesh writes native texture UVs; PMREM reads the same equirect convention.
    this.envPass = new BakePass('sky-env', skyEnv(equirectDirection(uv())));

    this.envEquirect.texture.mapping = THREE.EquirectangularReflectionMapping;
    this.pmrem = new PMREMGenerator(this.renderer);

    // ---- volumetrics ------------------------------------------------------
    const steps = ctx.config.quality === 'ultra' ? 48 : 20;
    this.createFogNode = createVolumetricNodes(lutShared, steps);

    this.setTimeOfDay(this.hour);
    this._offRestart = ctx.events.on('game:restart', (): void => {
      this.setTimeOfDay(fixedClock ? this.hour : CLOCK.startHour);
    });

    console.info(
      `[sky] TSL atmosphere ready · lat ${this.celestial.site.latitudeDeg} · ` +
        `vol ${q.effects ? steps + ' steps' : 'analytic'} · ` +
        `1 unit = ${SCENE_LUX} lx`
    );
  }

  get sunAltitude(): number {
    return this.celestial.sunAlt;
  }
  /** Hour of day, 0..24 local solar time. Rebakes the sky and the IBL. */
  setTimeOfDay(hours: number): this {
    this.hour = ((hours % 24) + 24) % 24;
    this._updateCelestial();
    this._bakeSky();
    this._bakeEnv();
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

    if (this._skyDirty) this._bakeSky();

    this._envAge += dt;
    // Cheap when nothing moves; the dirty flag is only set by a real sun move.
    if (this._envDirty && this._envAge > 0.25) this._bakeEnv();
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
    const tint = SUN_TINT;
    const T = this._sunT;
    const sr = T[0] * tint[0];
    const sg = T[1] * tint[1];
    const sb = T[2] * tint[2];
    const smax = Math.max(1e-6, sr, sg, sb);
    this.sunLight.color.setRGB(sr / smax, sg / smax, sb / smax);

    const altDeg = THREE.MathUtils.radToDeg(c.sunAlt);
    this._baseSunIntensity = SUN_ILLUMINANCE_TOP * smax * discS;

    s.uSunIrradiance.value.set(
      SUN_ILLUMINANCE_TOP * tint[0],
      SUN_ILLUMINANCE_TOP * tint[1],
      SUN_ILLUMINANCE_TOP * tint[2]
    );

    // Display-only solar disc surrogate: true E/solid angle exceeds the half target.
    const discRad = 1e8 / SCENE_LUX;
    s.uSunDiscRadiance.value.set(discRad * tint[0], discRad * tint[1], discRad * tint[2]);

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
    if (
      this._skySunDir.dot(c.sun) < SKY_REBAKE_COS ||
      this._skyMoonDir.dot(c.moon) < SKY_REBAKE_COS
    )
      this._skyDirty = true;
    if (
      this._envSunDir.dot(c.sun) < SKY_REBAKE_COS ||
      this._envMoonDir.dot(c.moon) < SKY_REBAKE_COS
    )
      this._envDirty = true;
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

    // The fog's key must be the light the renderer fitted its cascades to.
    const key = this.keyLight;
    this.keyDirection.copy(key.position).normalize();
    // Fog uses the same camera-smoothed key brightness as lit surfaces.
    const i = key.intensity;
    this.shared.uKeyIrr.value.set(key.color.r * i, key.color.g * i, key.color.b * i);
  }

  _bakeSky(): void {
    this.luts.bakeSkyView(this.renderer);
    this._skySunDir.copy(this.celestial.sun);
    this._skyMoonDir.copy(this.celestial.moon);
    this._skyDirty = false;
  }

  _bakeEnv(): void {
    // One equirect draw of the same sky shader, then PMREM. The first call
    // allocates; every later call reuses the target so nothing churns.
    this.envPass.render(this.renderer, this.envEquirect);
    this._pmremTarget = this.pmrem.fromEquirectangular(this.envEquirect.texture, this._pmremTarget);
    this._pmremTarget.texture.name = 'sky-env';
    this.envMap = this._pmremTarget.texture;
    this.render.setEnvMap(this.envMap);
    this.envRevision++;

    this._envSunDir.copy(this.celestial.sun);
    this._envMoonDir.copy(this.celestial.moon);
    this._envDirty = false;
    this._envAge = 0;
  }

  dispose(): void {
    this._offRestart();
    this.luts.dispose();
    this.ctx.scene.remove(this.dome);
    this.dome.material.dispose();
    this.envPass.dispose();
    this.envEquirect.dispose();
    // The sky owns this environment; leave another owner's replacement alone.
    for (const scene of [this.ctx.scene, this.ctx.viewScene]) {
      if (scene.environment === this.envMap) scene.environment = null;
    }
    this._pmremTarget?.dispose();
    this.pmrem.dispose();
  }
}
