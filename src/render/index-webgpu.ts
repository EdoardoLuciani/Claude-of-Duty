import { Mesh, InstancedMesh } from 'three';
import type { BufferGeometry, Camera, LightShadow, Material, Object3D, Texture } from 'three';
import type { MaterialEventMap, PerspectiveCamera, Scene } from 'three';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { lightPosition, lightTargetPosition, sharedUniformGroup, uniform } from 'three/tsl';
import {
  Color,
  DirectionalLight,
  PointLight,
  PCFShadowMap,
  RenderTarget,
  StorageInstancedBufferAttribute,
  Vector2,
  Vector3,
} from 'three/webgpu';
import { Light, SpotLight } from 'three/webgpu';
import { UniformNode } from 'three/webgpu';
import type { Renderer, Node } from 'three/webgpu';
import type { PassNode } from 'three/webgpu';

import type { SystemId, EngineContext } from '../core/context.ts';
import { isMesh } from '../core/three-guards.ts';
import { StableCSMShadowNode } from './csm-webgpu.ts';
import { IndirectFill } from './indirect-webgpu.ts';
import { createGradeLut } from './lut.ts';
import { createHdrMeter } from './meter-webgpu.ts';
import { StaticShadowPass } from './static-shadows-webgpu.ts';
import type { StaticShadowCaster } from './static-shadows-webgpu.ts';
import { VIEW_LIGHTING, updateViewLighting } from './view-lighting.ts';
import { createVolumetricShadow } from './volumetric-shadow.ts';
import { warmFrame } from './warm-frame.ts';
import { compilePipelinesAsync } from './webgpu-device.ts';
import { createWebGpuRenderer } from './webgpu-device.ts';
import { createWorldViewPipeline } from './webgpu-pipeline.ts';
import type { FogInputs, PipelineOptions, PostPass } from './webgpu-pipeline.ts';

// Preserve the old 60-FPS response (24% per 16 frames), now in seconds.
const METER_INTERVAL = 16 / 60;
const WARM_GRAPH_TIMEOUT_MS = 120000;
const EXPOSURE_RATE = -Math.log(1 - 0.24) / METER_INTERVAL;

interface RenderSettings {
  bloomStrength: number;
  bloomThreshold: number;
  exposureBias: number;
  exposureKey: number;
  autoExposure: boolean;
}
interface RegisteredLight {
  light: DirectionalLight | PointLight;
  range?: number;
  priority?: number;
}
type RenderGraph = ReturnType<typeof createWorldViewPipeline>;
type GroupedPositionNode = UniformNode<unknown, unknown>;

/** Layer 1 membership: the prepass and the sun's shadow casters. */
function writesOpaqueDepth(material: Material): boolean {
  return !material.transparent && material.depthWrite;
}

function copyDirectional(target: DirectionalLight, source: DirectionalLight): void {
  target.color.copy(source.color);
  target.intensity = source.intensity;
  target.position.copy(source.position);
  target.target.position.copy(source.target.position);
  target.updateMatrixWorld();
  target.target.updateMatrixWorld();
}

/** One strict WebGPU owner; no WebGL context, shader patching, or runtime toggle. */
export class RenderSystem {
  declare ctx: EngineContext;
  declare q: EngineContext['config']['q'];
  _warmAbort: AbortController = new AbortController();
  declare renderer: Renderer;
  screenSize: { width: number; height: number } = { width: 1, height: 1 };
  displaySize: { width: number; height: number } = { width: 1, height: 1 };
  passes: PostPass[] = [];
  lights: RegisteredLight[] = [];
  // Share the public world-space light/target uniforms. View positions are now
  // camera-dependent Fn nodes; leave their internal uniforms owned by Three.
  _lightPositionGroup: ReturnType<typeof sharedUniformGroup> = sharedUniformGroup(
    'owLightPositions',
    0,
    'render'
  );
  _lightUniformGroups: Map<GroupedPositionNode, import('three/webgpu').UniformGroupNode> =
    new Map();
  grade: ReturnType<typeof createGradeLut> = createGradeLut('default');
  settings: RenderSettings = {
    bloomStrength: 0.14,
    bloomThreshold: 1.6,
    exposureBias: 0,
    exposureKey: 1.06,
    autoExposure: true,
  };
  _exposure: number = 1;
  _exposureTarget: number = 1;
  _metering: boolean = false;
  _meterReady: boolean = false;
  _meterElapsed: number = 0;
  _graph: RenderGraph | null = null;
  _meterPass: ReturnType<typeof createHdrMeter> | null = null;
  _lightsReady: boolean = false;
  _staticCasters: readonly StaticShadowCaster[] = [];
  _staticShadows: StaticShadowPass | null = null;
  _size: Vector2 = new Vector2();
  // Sky lights remain authored data. Render through stable key/secondary IDs
  // so a sun/moon handoff changes values, not every lit shader's topology.
  _skyKey: DirectionalLight = new DirectionalLight(0xffffff, 0);
  _skySecondary: DirectionalLight = new DirectionalLight(0xffffff, 0);
  declare indirect: IndirectFill;
  declare activeSun: DirectionalLight;
  declare sunDir: Vector3;
  viewSun: DirectionalLight = new DirectionalLight(0xffffff, 0);
  viewFill: DirectionalLight = new DirectionalLight(0xffffff, 0);
  _viewFillDirection: Vector3 = new Vector3().fromArray(VIEW_LIGHTING.fillDirection).normalize();
  _viewLightPosition: Vector3 = new Vector3();
  _viewToLight: Vector3 = new Vector3();
  _viewVisibility: number = 1;
  _viewVisibilityFrame: number | null = null;
  _viewProbePosition: Vector3 = new Vector3(Infinity, Infinity, Infinity);
  _viewProbeWorld: unknown = null;
  _viewProbeVersion: number = -1;
  _viewSkyVisibility: number = 1;
  declare _viewSkyDirections: Vector3[];
  declare viewPracticals: Array<{
    light: PointLight;
    source: PointLight | null;
    score: number;
    irradiance: number;
  }>;
  declare viewLightLevel: number;
  _fogFrame: UniformNode<'float', number> = uniform(0);
  declare _volumeShadow: ReturnType<typeof createVolumetricShadow> | null;
  declare depthTexture: Texture | null;
  declare hdrRt: RenderTarget;
  declare viewRt: RenderTarget;
  declare _disposing: boolean;
  declare _warmTask: Promise<{ ms: number; geometries: number; frameUnchanged: boolean }> | null;
  declare _meterTask: Promise<void> | null;

  static readonly id = 'render';
  static readonly deps: SystemId[] = [];

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.q = ctx.config.q;
    // Sky is registered before init; its stable direction exists before its GPU resources.
    this.sunDir = ctx.get('sky').keyDirection;
    this.renderer = await createWebGpuRenderer(ctx.canvas, (error): void => {
      if (this._disposing) return;
      this._warmAbort.abort(error);
      ctx.engine.fail('render', 'deviceLost', error);
      ctx.engine.stop();
    });
    this.renderer.setClearColor(0, 0);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this._skyKey.name = 'ow-world-key';
    this._skySecondary.name = 'ow-world-secondary';
    ctx.scene.add(this._skyKey, this._skyKey.target, this._skySecondary, this._skySecondary.target);
    this.indirect = new IndirectFill(ctx);
    this.indirect.sunDir.value = this.sunDir;
    this.activeSun = this._skyKey;
    this.viewSun.name = 'ow-view-world-key';
    this.viewFill.name = 'ow-view-readability';
    this._viewSkyDirections = Array.from({ length: VIEW_LIGHTING.skySamples }, (_, i): Vector3 => {
      const y = (i + 0.5) / VIEW_LIGHTING.skySamples;
      const radius = Math.sqrt(1 - y * y),
        angle = i * Math.PI * (3 - Math.sqrt(5));
      return new Vector3(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
    });
    this.viewPracticals = Array.from(
      { length: VIEW_LIGHTING.practicalCount },
      (): { light: PointLight; source: null; score: number; irradiance: number } => {
        const light = new PointLight(0xffffff, 0);
        light.name = 'ow-view-practical';
        ctx.viewScene.add(light);
        return { light, source: null, score: 0, irradiance: 0 };
      }
    );
    ctx.viewScene.add(this.viewSun, this.viewSun.target, this.viewFill, this.viewFill.target);
    this.resize(ctx.canvas.clientWidth || 1280, ctx.canvas.clientHeight || 720);
  }

  _setupShadows(light: DirectionalLight): void {
    // A cached CSM belongs to this light, but render() disables the old key
    // when day turns to night. Re-enable it every time that key comes back.
    light.castShadow = true;
    // CSM now updates in the lit world pass, not the unlit prepass. Preserve
    // its opaque layer-1 caster set instead of inheriting the world's layers.
    light.shadow.camera.layers.set(1);
    if (light.shadow.shadowNode instanceof CSMShadowNode) return;
    light.shadow.mapSize.set(this.q.shadowMapSize, this.q.shadowMapSize);
    light.shadow.bias = -0.00008;
    light.shadow.normalBias = 0.02;
    light.shadow.shadowNode = new StableCSMShadowNode(light, {
      cascades: this.q.cascades,
      maxFar: this.q.shadowDistance,
      lightMargin: 50,
    });
  }

  _getGraph(): RenderGraph {
    if (this._graph) return this._graph;
    const haze = this.ctx.peek('fx')?.hazeSys;
    const sky = this.ctx.get('sky');
    if (this.q.volumetrics) this._volumeShadow ??= createVolumetricShadow(this);
    const options: PipelineOptions = {
      gtao: this.q.gtao,
      taa: this.q.taa,
      bloomStrength: this.settings.bloomStrength,
      bloomThreshold: this.settings.bloomThreshold,
      grade: this.grade,
      // Postprocessing draws with an orthographic fullscreen camera. Its
      // built-in camera accessors are NOT the gameplay camera used by fog.
      fog: (inputs: FogInputs): Node<'vec3'> =>
        sky.createFogNode({
          ...inputs,
          invProj: uniform(this.ctx.camera.projectionMatrixInverse),
          camWorld: uniform(this.ctx.camera.matrixWorld),
          camPos: uniform(this.ctx.camera.position),
          frame: this._fogFrame,
          visibility: this._volumeShadow?.visibility,
        }),
      fogCompute: this.q.volumetrics,
      warp: haze ? (node: Node<'vec4'>): Node<'vec4'> => haze.warpNode(node) : null,
      afterDepth: haze ? (): boolean => haze.render(this.renderer, this.ctx.camera) : null,
      postPasses: this.passes,
    };
    this._graph = createWorldViewPipeline(
      this.renderer,
      this.ctx.scene,
      this.ctx.camera,
      this.ctx.viewScene,
      this.ctx.viewCamera,
      options
    );
    this.depthTexture = this._graph.linearDepth.value;
    this.hdrRt = this._graph.worldPass.renderTarget;
    this.viewRt = this._graph.viewPass.renderTarget;
    this._meterPass = createHdrMeter(this.renderer, this.hdrRt.texture, this.depthTexture);
    return this._graph;
  }

  _shareLightPosition(node: Node): void {
    if (!(node instanceof UniformNode))
      throw new Error('[render] light position must be a uniform node');
    const grouped = node;
    if (this._lightUniformGroups.has(grouped)) return;
    this._lightUniformGroups.set(grouped, grouped.groupNode);
    grouped.setGroup(this._lightPositionGroup);
  }

  _tagLight(light: Light): void {
    if (light instanceof DirectionalLight || light instanceof SpotLight) {
      this._shareLightPosition(lightPosition(light));
      this._shareLightPosition(lightTargetPosition(light));
    }
  }

  _tagPrepassMesh = (object: Object3D): void => {
    if (object instanceof Light) {
      this._tagLight(object);
      object.layers.enable(1);
      return;
    }
    if (!isMesh(object)) return;
    const mesh = object;
    const instanced = object;
    if (
      instanced instanceof InstancedMesh &&
      mesh.userData.owStatic &&
      !(
        instanced.instanceMatrix as typeof instanced.instanceMatrix & {
          isStorageInstancedBufferAttribute?: boolean;
        }
      ).isStorageInstancedBufferAttribute
    ) {
      // Native instancing otherwise uploads small matrix arrays as per-object
      // uniforms in every pass. Storage keeps immutable world arrays resident
      // and still honours needsUpdate/version if an owner edits an instance.
      const source = instanced.instanceMatrix;
      const storage = new StorageInstancedBufferAttribute(source.array, source.itemSize);
      storage.setUsage(source.usage);
      storage.normalized = source.normalized;
      storage.meshPerAttribute = source.meshPerAttribute;
      instanced.instanceMatrix = storage;
    }
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) this.indirect.patch(entry);
    } else this.indirect.patch(material);
    const prepass = Array.isArray(material)
      ? material.every(writesOpaqueDepth)
      : writesOpaqueDepth(material);
    if (prepass) mesh.layers.enable(1);
    else mesh.layers.disable(1);
  };

  _tagViewMesh = (object: Object3D): void => {
    if (object instanceof Light) {
      this._tagLight(object);
      return;
    }
    if (!isMesh(object)) return;
    const mesh = object;
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) this.indirect.patch(entry);
    } else this.indirect.patch(material);
  };

  _syncSun(ctx: EngineContext): void {
    const sky = ctx.get('sky');
    const secondary = sky.keyLight === sky.sunLight ? sky.moonLight : sky.sunLight;
    copyDirectional(this._skyKey, sky.keyLight);
    copyDirectional(this._skySecondary, secondary);
    sky.sunLight.visible = sky.moonLight.visible = false;
    this.sunDir = sky.keyDirection;
    this.indirect.sunDir.value = this.sunDir;
    if (!this._lightsReady) {
      this._setupShadows(this.activeSun);
      this._lightsReady = true;
    }
  }

  render(ctx: EngineContext): void {
    ctx.scene.traverseVisible(this._tagPrepassMesh);
    this._syncSun(ctx);
    const shadowNode = this.activeSun.shadow.shadowNode;
    if (shadowNode instanceof StableCSMShadowNode) {
      shadowNode.refreshCameraFrustums();
      this._ensureStaticShadows();
    }
    this.indirect.update(this.activeSun, ctx.get('sky'));
    updateViewLighting(this, ctx);
    ctx.viewScene.traverseVisible(this._tagViewMesh);
    const graph = this._getGraph();
    // Idle native rAF/compile activity must not advance capture fog noise.
    this._fogFrame.value = ctx.time.frame;
    graph.exposure.value = this._exposure * 2 ** -this.settings.exposureBias;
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

  _updateExposure(dt: number): void {
    if (!this.settings.autoExposure || !(dt > 0)) return;
    if (this._meterReady)
      this._exposure += (this._exposureTarget - this._exposure) * -Math.expm1(-EXPOSURE_RATE * dt);
    // Sparse async measurements set a target; adaptation continues between
    // them. Time-based cadence bounds detection delay even at low frame rates.
    this._meterElapsed += dt;
    if (this._meterElapsed >= METER_INTERVAL && !this._metering) {
      this._meterElapsed %= METER_INTERVAL;
      this._meterTask = this._meter();
      this._meterTask.catch((e): void => console.warn('[render] exposure meter', e));
    }
  }

  async _meter(): Promise<void> {
    this._metering = true;
    try {
      const meter = this._meterPass;
      if (!meter) return;
      const luminance = await meter.sample();
      if (
        !this.settings.autoExposure ||
        luminance == null ||
        !Number.isFinite(luminance) ||
        luminance <= 0
      )
        return;
      // Preserve the existing EV100 conversion (1.2 * (100/12.5) = 9.6)
      // and approved target limits; only the adaptation timing changes.
      const target = Math.max(0.003, Math.min(5, this.settings.exposureKey / (9.6 * luminance)));
      this._exposureTarget = target;
      if (!this._meterReady) this._exposure = target;
      this._meterReady = true;
    } finally {
      this._metering = false;
    }
  }

  resize(w: number, h: number): void {
    // Never render above CSS resolution; renderScale is the resolution lever.
    const pr = Math.min(globalThis.devicePixelRatio || 1, 1) * this.q.renderScale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    const size = this.renderer.getDrawingBufferSize(this._size);
    this.screenSize.width = size.x;
    this.screenSize.height = size.y;
    this.displaySize.width = w;
    this.displaySize.height = h;
    for (const pass of this.passes) pass.resize?.(size.x, size.y);
  }

  addLight(
    light: DirectionalLight | PointLight,
    opts: { range?: number; priority?: number } = {}
  ): DirectionalLight | PointLight {
    if (!this.lights.some((l): boolean => l.light === light)) this.lights.push({ light, ...opts });
    return light;
  }
  removeLight(light: DirectionalLight | PointLight): void {
    this.lights = this.lights.filter((l): boolean => l.light !== light);
  }
  _ensureStaticShadows(): StaticShadowPass | null {
    if (this._staticShadows || !this._staticCasters.length) return this._staticShadows;
    // Cascade nodes exist after the first lit build.
    const shadowNode = this.activeSun.shadow.shadowNode;
    if (shadowNode instanceof StableCSMShadowNode && shadowNode._shadowNodes.length)
      this._staticShadows = new StaticShadowPass(this.renderer, shadowNode, this._staticCasters);
    return this._staticShadows;
  }
  /** World casters whose sun-shadow depth bypasses Three; see StaticShadowPass. */
  setStaticShadowCasters(casters: readonly StaticShadowCaster[]): void {
    this._staticShadows?.dispose();
    this._staticShadows = null;
    this._staticCasters = casters;
  }
  setEnvMap(texture: Texture): void {
    this.ctx.scene.environment = texture;
    this.ctx.viewScene.environment = texture;
  }
  patchMaterials(root: Object3D | null): void {
    root?.traverseVisible(root === this.ctx.viewScene ? this._tagViewMesh : this._tagPrepassMesh);
    const sky = this.ctx.get('sky');
    this.indirect.update(sky.keyLight, sky);
  }
  _releaseGraph(): void {
    const meter = this._meterPass,
      graph = this._graph;
    // Readback may retain targets, but must not retain scene callback ownership.
    graph?.detach();
    this._meterPass = null;
    this._graph = null;
    const dispose = (): void => {
      meter?.dispose();
      graph?.dispose();
    };
    // A readback can still reference the old target while a post pass changes.
    if (this._metering && this._meterTask) this._meterTask.then(dispose, dispose);
    else dispose();
  }
  registerPass(pass: PostPass): () => void {
    if (typeof pass.asNode !== 'function')
      throw new Error('[render] post pass must expose asNode() for the WebGPU graph');
    this.passes.push(pass);
    this.passes.sort((a, b): number => (a.order ?? 0) - (b.order ?? 0));
    pass.resize?.(this.screenSize.width, this.screenSize.height);
    this._releaseGraph();
    return (): void => {
      this.passes.splice(this.passes.indexOf(pass), 1);
      this._releaseGraph();
    };
  }
  warmGraph(): Promise<{ ms: number; geometries: number; frameUnchanged: boolean }> {
    this._warmTask = this._warmGraphFrames();
    return this._warmTask;
  }
  async _warmGraphFrames(): Promise<{ ms: number; geometries: number; frameUnchanged: boolean }> {
    const started = performance.now(),
      frame = this.ctx.time.frame;
    const graph = this._graph;
    if (!graph) throw new Error('[render] graph must be created before warmup');
    const saved: Array<[Mesh, boolean, boolean, number]> = [];
    const lightShadows: Array<[LightShadow, boolean, boolean]> = [];
    const ranges = new Map<BufferGeometry, [number, number]>();
    const target = this.renderer.getRenderTarget();
    const camera = this.ctx.camera;
    const view = camera.view && typeof camera.view === 'object' ? { ...camera.view } : null;
    const projection = camera.projectionMatrix.clone(),
      inverse = camera.projectionMatrixInverse.clone();
    const clear = this.renderer.getClearColor(new Color()),
      alpha = this.renderer.getClearAlpha();
    const rendererState = {
      toneMapping: this.renderer.toneMapping,
      outputColorSpace: this.renderer.outputColorSpace,
      autoClear: this.renderer.autoClear,
      autoClearColor: this.renderer.autoClearColor,
      autoClearDepth: this.renderer.autoClearDepth,
      autoClearStencil: this.renderer.autoClearStencil,
      opaque: this.renderer.opaque,
      transparent: this.renderer.transparent,
      lighting: this.renderer.lighting,
      contextNode: this.renderer.contextNode,
    };
    const mrt = this.renderer.getMRT(),
      renderObject = this.renderer.getRenderObjectFunction();
    const xr = this.renderer.xr.enabled,
      shadows = this.renderer.shadowMap.enabled;
    const cameraMasks: Array<[Camera, number]> = [camera, this.ctx.viewCamera].map(
      (c): [PerspectiveCamera, number] => [c, c.layers.mask]
    );
    const sceneStates = [this.ctx.scene, this.ctx.viewScene].map(
      (
        scene
      ): readonly [
        Scene,
        {
          readonly name: string;
          readonly overrideMaterial: Material<MaterialEventMap> | null;
          readonly background: Texture | Color | null;
          readonly backgroundNode: Node | null | undefined;
        },
      ] =>
        [
          scene,
          {
            name: scene.name,
            overrideMaterial: scene.overrideMaterial,
            background: scene.background,
            backgroundNode: scene.backgroundNode,
          },
        ] as const
    );
    const passFlags = [graph.prePass, graph.worldPass, graph.viewPass].map(
      (pass): readonly [PassNode, boolean, boolean] =>
        [pass, pass.opaque, pass.transparent] as const
    );
    // compileAsync() uses a different nested render-context key. Exercise the
    // native graph without any world/view geometry, simulation or RNG.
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
        const mesh = object;
        if (!Array.isArray(mesh.material) && !mesh.material.visible) return;
        saved.push([mesh, mesh.visible, mesh.frustumCulled, mesh.layers.mask]);
        mesh.visible = true;
        mesh.frustumCulled = false;
        if (!ranges.has(mesh.geometry)) {
          const { start, count } = mesh.geometry.drawRange;
          ranges.set(mesh.geometry, [start, count]);
          mesh.geometry.setDrawRange(0, 0);
        }
      });
    try {
      this.ctx.scene.traverseVisible(this._tagPrepassMesh);
      this.ctx.viewScene.traverseVisible(this._tagViewMesh);
      this.renderer.setRenderTarget(null);
      // Yield native history frames; synchronous draws can skip FRAME nodes.
      // TRAA uses 32 jitter phases. Complete the cycle so gameplay starts
      // at the same phase as a cold graph, without resetting private fields.
      const frames = graph.taaPass ? 32 : 2;
      // Native pipelines compile in parallel while the jitter cycle draws.
      await compilePipelinesAsync(this.renderer, async (): Promise<void> => {
        for (let i = 0; i < frames; i++) {
          // Prime pipeline/TAA callbacks before any scene shader is built. Its
          // velocity node must already reference the unjittered projection.
          if (i === 0) for (const [pass] of passFlags) pass.opaque = pass.transparent = false;
          else
            for (const [pass, opaque, transparent] of passFlags) {
              pass.opaque = opaque;
              pass.transparent = transparent;
            }
          await warmFrame(
            (): void => graph.render(),
            this._warmAbort.signal,
            started + WARM_GRAPH_TIMEOUT_MS
          );
        }
      });
    } catch (error) {
      this._warmAbort.abort(error);
      if (!this._disposing) this.ctx.engine.fail('render', 'prewarm', error);
      throw error;
    } finally {
      for (const [pass, opaque, transparent] of passFlags) {
        pass.opaque = opaque;
        pass.transparent = transparent;
      }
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
      // The pinned TRAA node attaches these runtime helpers, though its public
      // declaration omits them. Keep the rest of the graph type inferred.
      const taaPass = graph.taaPass;
      // Force native history initialization from the first real beauty frame.
      taaPass?.setSize(1, 1);
      // TRAA's after-pipeline callback is not run if rendering throws.
      if (camera.view && typeof camera.view === 'object' && camera.view.enabled)
        taaPass?.clearViewOffset();
      camera.view = view;
      camera.projectionMatrix.copy(projection);
      camera.projectionMatrixInverse.copy(inverse);
      this.renderer.setClearColor(clear, alpha);
      // Native PassNode/shadow draws also lack exception-safe restoration.
      for (const [scene, state] of sceneStates) Object.assign(scene, state);
      for (const [c, mask] of cameraMasks) c.layers.mask = mask;
      Object.assign(this.renderer, rendererState);
      this.renderer.setMRT(mrt);
      this.renderer.setRenderObjectFunction(renderObject);
      this.renderer.xr.enabled = xr;
      this.renderer.shadowMap.enabled = shadows;
      this.renderer.setRenderTarget(target);
    }
    // Capture the static casters with their draw ranges restored, before gameplay.
    await this._ensureStaticShadows()?.prepare();
    return {
      ms: Math.round(performance.now() - started),
      geometries: ranges.size,
      frameUnchanged: this.ctx.time.frame === frame,
    };
  }

  prewarmMaterials(): void {
    // Warm the same stable sky proxy and CSM/light variants as gameplay.
    this._syncSun(this.ctx);
    const key = this.activeSun;
    // Hidden-variant hooks require this graph and its actual pass targets.
    this.ctx.scene.traverseVisible(this._tagPrepassMesh);
    this.ctx.viewScene.traverseVisible(this._tagViewMesh);
    this.indirect.update(key, this.ctx.get('sky'));
    updateViewLighting(this, this.ctx);
    this._getGraph();
    const meter = this._meterPass;
    if (!meter) throw new Error('[render] HDR meter was not created');
    meter.warm();
    // Direct scene compiles use a different context from the production passes.
    // prewarm() then covers world/view, CSM, MRT and post with one graph warm.
  }
  async dispose(): Promise<void> {
    this._disposing = true;
    this.renderer.onDeviceLost = (): void => {};
    this._warmAbort.abort(new Error('Renderer disposed during warmup'));
    await this._warmTask?.catch((): void => {});
    await this._meterTask?.catch((): void => {});
    this.indirect.dispose();
    this._meterPass?.dispose();
    this._graph?.dispose();
    this._volumeShadow?.dispose();
    this.grade.texture.dispose();
    for (const light of [this.viewSun, this.viewFill]) {
      light.removeFromParent();
      light.target.removeFromParent();
      light.dispose();
    }
    for (const slot of this.viewPracticals) {
      slot.light.removeFromParent();
      slot.light.dispose();
    }
    this._staticShadows?.dispose();
    this._staticShadows = null;
    for (const light of [this._skyKey, this._skySecondary]) {
      light.shadow.shadowNode?.dispose();
      light.shadow.dispose();
      this.ctx.scene.remove(light, light.target);
    }
    try {
      await this.renderer.dispose();
    } finally {
      // Restore shared-node identity even when native teardown rejects.
      for (const [node, group] of this._lightUniformGroups) node.setGroup(group);
      this._lightUniformGroups.clear();
    }
  }
}
