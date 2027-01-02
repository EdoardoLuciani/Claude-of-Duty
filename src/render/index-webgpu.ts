import type {
  BufferGeometry,
  LightShadow,
  Material,
  Matrix4,
  Mesh,
  Object3D,
  Texture,
} from 'three';
import { positionWorld, uniform } from 'three/tsl';
import {
  DirectionalLight,
  PCFShadowMap,
  PointLight,
  RenderTarget,
  SpotLight,
  Vector2,
  Vector3,
} from 'three/webgpu';
import type { Renderer } from 'three/webgpu';

import type { EngineContext, SystemId } from '../core/context.ts';
import { clamp01 } from '../core/math.ts';
import { isMesh } from '../core/three-guards.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { createCascadeReceiver, StableCSMShadowNode } from './csm-webgpu.ts';
import { IndirectLighting } from './indirect-webgpu.ts';
import { LampShadows } from './lamp-shadows.ts';
import type { WallDistance } from './lamp-shadows.ts';
import { createGradeLut } from './lut.ts';
import { createHdrMeter } from './meter-webgpu.ts';
import { RawRenderer } from './raw-renderer.ts';
import { SkyTransfer } from './sky-transfer.ts';
import { StaticShadowPass } from './static-shadows-webgpu.ts';
import type { StaticShadowCaster } from './static-shadows-webgpu.ts';
import { updateViewLighting, VIEW_PRACTICALS } from './view-lighting.ts';
import { warmFrame } from './warm-frame.ts';
import { compilePipelinesAsync, createWebGpuRenderer } from './webgpu-device.ts';
import { createWorldViewPipeline } from './webgpu-pipeline.ts';
import type { PostPass } from './webgpu-pipeline.ts';
import { WorldDrawingPipeline } from './world-drawing-pipeline.ts';

// Sparse samples; the camera continues to adapt between them.
const METER_INTERVAL = 16 / 60;
const WARM_GRAPH_TIMEOUT_MS = 120000;
const EXPOSURE_KEY = 1.06;
// Work in stops: a distant bright doorway cannot cause a one-frame jump.
const DARK_ADAPT_EV_S = 2;
const LIGHT_ADAPT_EV_S = 4;

type RenderGraph = ReturnType<typeof createWorldViewPipeline>;

/** Layer 1 membership: the prepass and the sun's shadow casters. */
function writesOpaqueDepth(material: Material): boolean {
  return !material.transparent && material.depthWrite;
}

/** One strict WebGPU owner; no WebGL context, shader patching, or runtime toggle. */
export class RenderSystem {
  declare ctx: EngineContext;
  declare q: EngineContext['config']['q'];
  _warmAbort: AbortController = new AbortController();
  declare renderer: Renderer;
  /** Drawing buffer size. */
  screenSize: Vector2 = new Vector2(1, 1);
  _postPass: PostPass | null = null;
  /** Blurs the whole picture, 0..1. Written by `ui` every frame. */
  readonly blur = uniform(0);
  grade: ReturnType<typeof createGradeLut> = createGradeLut();
  _exposure: number = 1;
  _exposureTarget: number = 1;
  _meterReady: boolean = false;
  _meterElapsed: number = 0;
  _graph: RenderGraph | null = null;
  _meterPass: ReturnType<typeof createHdrMeter> | null = null;
  _staticCasters: readonly StaticShadowCaster[] = [];
  _staticShadows: StaticShadowPass | null = null;
  /** Experiment, `?raw=1`: draws the game without Three. */
  _raw: RawRenderer | null = null;
  // A single stable light carries the sky key across the sun/moon handoff.
  _key: DirectionalLight = new DirectionalLight(0xffffff, 0);
  declare _csm: StableCSMShadowNode;
  declare indirect: IndirectLighting;
  declare sunDir: Vector3;
  viewSun: DirectionalLight = new DirectionalLight(0xffffff, 0);
  _viewLightPosition: Vector3 = new Vector3();
  declare viewPracticals: Array<{ light: PointLight; score: number }>;
  declare lampShadows: LampShadows;
  declare _cascadeReceiver: ReturnType<typeof createCascadeReceiver>;
  declare depthTexture: Texture;
  declare hdrRt: RenderTarget;
  /** The readback in flight; the next one waits for it. */
  _meterTask: Promise<void> | null = null;

  static readonly id = 'render';
  static readonly deps: SystemId[] = [];

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.q = ctx.config.q;
    // Sky is registered before init; its stable direction exists before its GPU resources.
    this.sunDir = ctx.get('sky').keyDirection;
    this.renderer = await createWebGpuRenderer(ctx.canvas, (error): void => {
      this._warmAbort.abort(error);
      ctx.engine.fail('render', 'deviceLost', error);
      ctx.engine.stop();
    });
    // Establish the native clip space before the graph saves an unjittered
    // projection (including the first, empty prewarm frame).
    ctx.camera.coordinateSystem = this.renderer.coordinateSystem;
    ctx.camera.updateProjectionMatrix();
    // Transparent: an empty first-person pixel must leave the world visible.
    this.renderer.setClearColor(0, 0);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this._key.name = 'ow-world-key';
    ctx.scene.add(this._key, this._key.target);
    this._setupShadows();
    this.indirect = new IndirectLighting(ctx, this.renderer);
    this.viewSun.name = 'ow-view-world-key';
    this.viewSun.castShadow = true;
    this.viewSun.shadow.shadowNode = this._cascadeReceiver(positionWorld);
    this.viewPracticals = Array.from(
      { length: VIEW_PRACTICALS },
      (): { light: PointLight; score: number } => {
        const light = new PointLight(0xffffff, 0);
        light.name = 'ow-view-practical';
        ctx.viewScene.add(light);
        return { light, score: 0 };
      }
    );
    ctx.viewScene.add(this.viewSun, this.viewSun.target);
    this.resize(ctx.canvas.clientWidth || 1280, ctx.canvas.clientHeight || 720);
  }

  _setupShadows(): void {
    const light = this._key;
    light.castShadow = true;
    // CSM now updates in the lit world pass, not the unlit prepass. Preserve
    // its opaque layer-1 caster set instead of inheriting the world's layers.
    light.shadow.camera.layers.set(1);
    light.shadow.mapSize.set(this.q.shadowMapSize, this.q.shadowMapSize);
    light.shadow.bias = -0.00008;
    light.shadow.normalBias = 0.02;
    const csm = new StableCSMShadowNode(light, {
      cascades: this.q.cascades,
      maxFar: this.q.shadowDistance,
      lightMargin: 50,
    });
    this._csm = csm;
    light.shadow.shadowNode = csm;
    this._cascadeReceiver = createCascadeReceiver(csm, this.ctx.camera);
  }

  _getGraph(): RenderGraph {
    if (this._graph) return this._graph;
    const haze = this.ctx.get('fx').hazeSys;
    const sky = this.ctx.get('sky');
    this._graph = createWorldViewPipeline(
      this.renderer,
      this.ctx.scene,
      this.ctx.camera,
      this.ctx.viewScene,
      this.ctx.viewCamera,
      {
        effects: this.q.effects,
        grade: this.grade,
        blur: this.blur,
        // Postprocessing draws with an orthographic fullscreen camera. Its
        // built-in camera accessors are NOT the gameplay camera used by fog.
        fog: (inputs): ReturnType<typeof sky.createFogNode> =>
          sky.createFogNode({
            ...inputs,
            invProj: uniform(this.ctx.camera.projectionMatrixInverse),
            camWorld: uniform(this.ctx.camera.matrixWorld),
            camPos: uniform(this.ctx.camera.position),
            visibility: this.q.effects ? this._cascadeReceiver : undefined,
          }),
        warp: (node): ReturnType<typeof haze.warpNode> => haze.warpNode(node),
        afterDepth: (): void => {
          // Queue lighting behind depth, before the opaque pass consumes it.
          // Starting the GPU frame with a tiny probe pass starves the queue
          // while Three walks the scene and prepares the first depth draws.
          this.indirect.transfer?.update(this.renderer, sky);
          haze.render(this.renderer, this.ctx.camera);
        },
        postPass: this._postPass!,
      }
    );
    // Prewarm the requested lattice as well as using it on the first game frame.
    this._graph.setWorldScale(this.ctx.config.worldScale);
    this.depthTexture = this._graph.linearDepth.value;
    this.hdrRt = this._graph.worldPass.renderTarget;
    this._meterPass = createHdrMeter(this.renderer, this.hdrRt.texture, this.depthTexture);
    return this._graph;
  }

  _tagPrepassMesh = (object: Object3D): void => {
    if (!isMesh(object)) return;
    this._tagViewMesh(object);
    const { material, layers } = object;
    const prepass = Array.isArray(material)
      ? material.every(writesOpaqueDepth)
      : writesOpaqueDepth(material);
    if (prepass) layers.enable(1);
    else layers.disable(1);
  };

  _tagViewMesh = (object: Object3D): void => {
    if (!isMesh(object)) return;
    const { material } = object;
    if (Array.isArray(material)) {
      for (const entry of material) this.indirect.patch(entry);
    } else this.indirect.patch(material);
  };

  _syncSun(ctx: EngineContext): void {
    const key = ctx.get('sky').keyLight;
    this._key.intensity = key.intensity;
    this._key.color.copy(key.color);
    this._key.position.copy(key.position);
    this._key.updateMatrixWorld();
  }

  render(ctx: EngineContext): void {
    if (this._raw) {
      ctx.scene.updateMatrixWorld();
      ctx.viewScene.updateMatrixWorld();
      this.indirect.transfer?.update(this.renderer, ctx.get('sky'));
      this._raw.render();
      this._exposure = this._raw.exposure;
      return;
    }
    ctx.scene.traverseVisible(this._tagPrepassMesh);
    this._syncSun(ctx);
    this._csm.prepareCascades();
    updateViewLighting(this, ctx);
    ctx.viewScene.traverseVisible(this._tagViewMesh);
    const graph = this._getGraph();
    // Gain from the preceding frame's adaptation, fixed for all draws and its meter sample.
    graph.preGain.value = this._exposure;
    graph.setWorldScale(ctx.config.worldScale);
    this.renderer.setRenderTarget(null);
    // Transforms are final here; walk each scene once instead of once per pass.
    const { scene, viewScene } = ctx;
    scene.updateMatrixWorld();
    viewScene.updateMatrixWorld();
    scene.matrixWorldAutoUpdate = viewScene.matrixWorldAutoUpdate = false;
    graph.render();
    scene.matrixWorldAutoUpdate = viewScene.matrixWorldAutoUpdate = true;
    this._updateExposure(ctx.time.dt);
  }

  /** Metered display gain for CPU display-referred limits, such as the photosensitive flash cap. */
  get cameraGain(): number {
    return this._exposure;
  }

  _updateExposure(dt: number): void {
    if (!(dt > 0)) return;
    if (this._meterReady) {
      const delta = Math.log2(this._exposureTarget / this._exposure);
      const rate = delta > 0 ? DARK_ADAPT_EV_S : LIGHT_ADAPT_EV_S;
      const step = Math.min(Math.abs(delta) * -Math.expm1(-2 * dt), rate * dt, 0.25);
      this._exposure *= 2 ** (Math.sign(delta) * step);
    }
    // Sparse async measurements set a target; adaptation continues between
    // them. Time-based cadence bounds detection delay even at low frame rates.
    this._meterElapsed += dt;
    if (this._meterElapsed >= METER_INTERVAL && !this._meterTask) {
      this._meterElapsed %= METER_INTERVAL;
      this._meterTask = this._meter()
        .catch((e): void => console.warn('[render] exposure meter', e))
        .finally((): void => {
          this._meterTask = null;
        });
    }
  }

  async _meter(): Promise<void> {
    const meter = this._meterPass;
    if (!meter) return;
    const luminance = await meter.sample();
    if (luminance == null || !Number.isFinite(luminance) || luminance <= 0) return;
    // Mesopic camera: as scene luminance falls, let the adapted midtone
    // fall too. This retains the distinction between moonlight and lamplight.
    const lowLight = clamp01(-Math.log2((luminance * SCENE_LUX) / 250) / 12);
    const key = EXPOSURE_KEY * 2 ** (-3.5 * lowLight);
    // The meter measures scene luminance, including shelter. Keep the night
    // sensor limit and mesopic key, irrespective of the sun outside the room.
    const target = Math.max(0.003, Math.min(128000, key / (9.6 * luminance)));
    this._exposureTarget = target;
    if (!this._meterReady) this._exposure = target;
    this._meterReady = true;
  }

  resize(w: number, h: number): void {
    // Never render above CSS resolution; renderScale is the resolution lever.
    const pr = Math.min(globalThis.devicePixelRatio || 1, 1) * this.q.renderScale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.renderer.getDrawingBufferSize(this.screenSize);
  }

  /** World meshes drawn past Three; see StaticShadowPass and WorldDrawingPipeline. */
  setStaticShadowCasters(casters: readonly StaticShadowCaster[]): void {
    this._staticCasters = casters;
  }
  setSkyTransfer(bytes: ArrayBuffer, inverse: Matrix4): void {
    this.indirect.transfer = new SkyTransfer(bytes, inverse, this.ctx.get('sky'));
  }
  setLampShadows(lamps: readonly SpotLight[], wallDistance: WallDistance): void {
    this.lampShadows = new LampShadows(lamps, wallDistance);
  }
  setEnvMap(texture: Texture): void {
    this.ctx.scene.environment = texture;
    this.ctx.viewScene.environment = texture;
  }
  patchMaterials(root: Object3D): void {
    root.traverseVisible(root === this.ctx.viewScene ? this._tagViewMesh : this._tagPrepassMesh);
  }
  /** Must run before prewarm builds the graph. */
  registerPass(pass: PostPass): void {
    this._postPass = pass;
  }
  async warmGraph(): Promise<void> {
    const deadline = performance.now() + WARM_GRAPH_TIMEOUT_MS;
    const graph = this._graph;
    if (!graph) throw new Error('[render] graph must be created before warmup');
    const saved: Array<[Mesh, boolean, boolean, number]> = [];
    const lightShadows: Array<[LightShadow, boolean, boolean]> = [];
    const ranges = new Map<BufferGeometry, [number, number]>();
    // compileAsync() skips shadow maps. Exercise the native graph without any
    // world/view geometry, simulation or RNG.
    for (const scene of [this.ctx.scene, this.ctx.viewScene])
      scene.traverse((object): void => {
        // Redraw on-demand shadow maps too, so every staged caster gets its
        // variants in each light's shadow pass, e.g. the flashlight's.
        if (
          object.castShadow &&
          (object instanceof DirectionalLight ||
            object instanceof SpotLight ||
            object instanceof PointLight)
        ) {
          const shadow = object.shadow;
          lightShadows.push([shadow, shadow.autoUpdate, shadow.needsUpdate]);
          shadow.autoUpdate = shadow.needsUpdate = true;
          return;
        }
        if (!isMesh(object)) return;
        if (!Array.isArray(object.material) && !object.material.visible) return;
        saved.push([object, object.visible, object.frustumCulled, object.layers.mask]);
        object.visible = true;
        object.frustumCulled = false;
        if (!ranges.has(object.geometry)) {
          const { start, count } = object.geometry.drawRange;
          ranges.set(object.geometry, [start, count]);
          object.geometry.setDrawRange(0, 0);
        }
      });
    try {
      this.ctx.scene.traverseVisible(this._tagPrepassMesh);
      this.ctx.viewScene.traverseVisible(this._tagViewMesh);
      // Yield native history frames; synchronous draws can skip FRAME nodes.
      // Two frames cover both history ping-pong orders; reset() below restarts
      // the jitter sequence. Native pipelines compile in parallel meanwhile.
      await compilePipelinesAsync(this.renderer, async (): Promise<void> => {
        for (let i = 0; i < 2; i++) {
          await warmFrame((): void => graph.render(), this._warmAbort.signal, deadline);
        }
      });
    } catch (error) {
      this._warmAbort.abort(error);
      this.ctx.engine.fail('render', 'prewarm', error);
      throw error;
    } finally {
      for (const [object, visible, culled, mask] of saved) {
        object.visible = visible;
        object.frustumCulled = culled;
        object.layers.mask = mask;
      }
      for (const [geometry, [start, count]] of ranges) geometry.setDrawRange(start, count);
      for (const [shadow, autoUpdate, needsUpdate] of lightShadows) {
        shadow.autoUpdate = autoUpdate;
        shadow.needsUpdate = needsUpdate;
      }
      // Never let the empty warm draws contribute to gameplay history.
      graph.temporal?.reset();
    }
    // The warm drew every caster, so Three's geometry buffers and the cascade
    // targets exist; capture the casters with their draw ranges restored.
    if (!this._staticShadows && this._staticCasters.length) {
      const pass = new StaticShadowPass(this.renderer, this._csm, this._staticCasters);
      await pass.install();
      this._staticShadows = pass;
      this.renderer.drawingPipeline = new WorldDrawingPipeline(
        this.renderer,
        this.ctx.camera,
        [graph.prePass.renderTarget, graph.worldPass.renderTarget],
        this._staticCasters.map(({ mesh }): StaticShadowCaster['mesh'] => mesh)
      );
      if (new URLSearchParams(location.search).get('raw') === '1')
        this._raw = new RawRenderer(
          this.renderer,
          this.ctx,
          this._staticCasters,
          this.indirect.transfer!
        );
    }
  }

  prewarmMaterials(): void {
    // Warm the same stable sky proxy and CSM/light variants as gameplay.
    this._syncSun(this.ctx);
    // Hidden-variant hooks require this graph and its actual pass targets.
    this.ctx.scene.traverseVisible(this._tagPrepassMesh);
    this.ctx.viewScene.traverseVisible(this._tagViewMesh);
    this.indirect.transfer?.update(this.renderer, this.ctx.get('sky'));
    updateViewLighting(this, this.ctx);
    this._getGraph();
    this._meterPass!.warm();
    // Direct scene compiles use a different context from the production passes.
    // prewarm() then covers world/view, CSM, MRT and post with one graph warm.
  }
  /** Destroys the GPU device, and with it every GPU resource of the session. */
  async dispose(): Promise<void> {
    this.renderer.onDeviceLost = (): void => {};
    await this._meterTask;
    this._graph?.dispose();
    await this.renderer.dispose();
  }
}
