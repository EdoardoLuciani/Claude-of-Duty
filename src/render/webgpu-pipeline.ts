import type { Camera, Object3D, PerspectiveCamera, Scene } from 'three';
import { Layers } from 'three';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import type GTAONode from 'three/addons/tsl/display/GTAONode.js';
import { lut3D } from 'three/addons/tsl/display/Lut3DNode.js';
import type Lut3DNode from 'three/addons/tsl/display/Lut3DNode.js';
import { taau } from 'three/addons/tsl/display/TAAUNode.js';
import type TAAUNode from 'three/addons/tsl/display/TAAUNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import type TRAANode from 'three/addons/tsl/display/TRAANode.js';
import type NodeBuilder from 'three/src/nodes/core/NodeBuilder.js';
import { float } from 'three/tsl';
import {
  builtinAOContext,
  cameraPosition,
  context,
  convertToTexture,
  mrt,
  normalView,
  normalize,
  pass,
  positionView,
  positionWorld,
  renderGroup,
  renderOutput,
  screenCoordinate,
  screenUV,
  sample,
  select,
  texture3D,
  Fn,
  texture,
  uniform,
  vec2,
  vec4,
  velocity,
} from 'three/tsl';
import type { NodeFrame } from 'three/webgpu';
import { Lighting, NodeMaterial, RenderPipeline, Vector2 } from 'three/webgpu';
import {
  AgXToneMapping,
  Color,
  RedFormat,
  RGBAFormat,
  RGFormat,
  SRGBColorSpace,
} from 'three/webgpu';
import type { Renderer, Node } from 'three/webgpu';
import type { PassNode, RTTNode, TextureNode, UniformNode } from 'three/webgpu';

import type { RuntimeConfig } from '../core/config.ts';
import { getParallaxRayOffset } from '../materials/shader-tsl.ts';
import type { VolumetricBuildOptions } from '../sky/volumetrics.ts';
import { createAoBilateralBlur } from './ao-blur-webgpu.ts';
import { createFogCompute } from './fog-compute-webgpu.ts';
import { createGlare } from './glare-webgpu.ts';
import type { createGradeLut } from './lut.ts';
import { HALF_FLOAT_MAX, packHdr, preGain } from './pre-gain.ts';
import { TemporalResolve } from './temporal-resolve.ts';

function hasClusterSize(node: object): node is { setSize(width: number, height: number): void } {
  return 'setSize' in node && typeof node.setSize === 'function';
}

export interface PostPass {
  order?: number;
  asNode(color: Node): Node<'vec4'>;
  asColorNode?(color: Node): Node<'vec4'>;
  resize?(width: number, height: number): void;
}
export type FogInputs = VolumetricBuildOptions;
type FogBuilder = (inputs: FogInputs) => Node<'vec3'> | Node<'vec4'>;
export interface PipelineOptions {
  gtao?: boolean;
  taa?: boolean;
  aaMode?: RuntimeConfig['aaMode'];
  glare?: boolean;
  grade?: ReturnType<typeof createGradeLut> | null;
  fog?: FogBuilder | null;
  fogCompute?: boolean;
  warp?: ((node: Node<'vec4'>) => Node<'vec4'>) | null;
  postPasses?: PostPass[];
  afterDepth?: (() => void) | null;
}

/**
 * WebGPU frame graph shared by production gameplay and isolated GPU probes.
 * World and first-person
 * depth never mix; the latter has no MSAA and bypasses world TAA/fog.
 */
export function createWorldViewPipeline(
  renderer: Renderer,
  scene: Scene,
  camera: PerspectiveCamera,
  viewScene: Scene,
  viewCamera: Camera,
  {
    gtao = true,
    taa = false,
    aaMode = 'tsr',
    glare: useGlare = true,
    grade = null,
    fog = null,
    fogCompute = false,
    warp = null,
    postPasses = [],
    afterDepth = null,
  }: PipelineOptions = {}
): {
  pipeline: RenderPipeline;
  worldPass: PassNode;
  viewPass: PassNode;
  prePass: PassNode;
  aoPass: GTAONode | null;
  aoBlur: { textureNode: RTTNode; dispose(): void } | null;
  taaPass: TRAANode | TAAUNode | TemporalResolve | null;
  setWorldScale(scale: number): void;
  preGain: UniformNode<'float', number>;
  linearDepth: TextureNode;
  detach: () => void;
  render(): void;
  dispose(): void;
} {
  let aoPass = null,
    aoBlur = null;
  let stock: TRAANode | TAAUNode | null = null;
  let temporal: TemporalResolve | null = null;
  let requestedScale = 1,
    scale = 1,
    resolveFrame = -1;
  let lastWidth = 0,
    lastHeight = 0;
  const intermediates: Array<{ dispose(): void }> = [];
  const asTexture = (node: Node<'vec3'> | Node<'vec4'>): Node<'vec4'> => {
    const result = convertToTexture(node);
    if (result !== node) intermediates.push(result);
    return result; // Existing texture/pass outputs remain borrowed.
  };
  // Opaque geometry only: custom translucent particle fragment shaders cannot
  // produce MRT attachments. Layer 1 excludes the sky dome and soft FX.
  // Positive view metres stay in R for every depth consumer; AO's signed
  // view normal fits alongside in GBA, so only allocate R without AO.
  const prePass = pass(scene, camera, { samples: 0, format: gtao ? RGBAFormat : RedFormat });
  const worldPass = pass(scene, camera, {
    samples: 0,
    depthTexture: prePass.renderTarget.depthTexture,
    autoClearDepth: false,
  });
  // Keep clip-space positions invariant across the unlit and lit GPU pipelines.
  let mipBias = 0;
  const worldMipBias = uniform(0)
    .setGroup(renderGroup)
    .onRenderUpdate(({ renderer: r }): number => {
      // A nested shadow render can inherit the parent's context, but its texel
      // footprint has nothing to do with the world's resolution scale.
      const target = r!.getRenderTarget();
      return target === worldPass.renderTarget || target === prePass.renderTarget ? mipBias : 0;
    });
  const guides = taa && aaMode === 'tsr' ? { invariant: true, worldMipBias } : { invariant: true };
  prePass.contextNode = context(guides);
  worldPass.contextNode = context({ ...guides, getOutput: packHdr });
  worldPass.lighting = new ClusteredLighting();
  const worldLights = worldPass.lighting.getNode(scene);
  if (!hasClusterSize(worldLights))
    throw new Error('[render] clustered lighting node lacks setSize');
  const clusterSize = new Vector2();
  const viewPass = pass(viewScene, viewCamera, { samples: 0 });
  // Environment hooks specialize by camera. Give the view pass an explicit
  // cache identity even when its light/environment topology equals the world.
  viewPass.contextNode = context({ getOutput: packHdr });
  // PassNode resets Three's clear alpha to one for each pass (including after
  // native CSM renders). Clear the view scene to transparent black, otherwise
  // an empty pixel covers the entire world during alpha composition.
  const oldBefore: unknown = Reflect.get(viewScene, 'onBeforeRender');
  const oldAfter: unknown = Reflect.get(viewScene, 'onAfterRender');
  const savedColor = new Color();
  let savedAlpha = 0;
  type ViewRenderHook = (renderer: Renderer, scene: Scene, camera: Camera, target: unknown) => void;
  const callViewHook = (hook: unknown, r: Renderer, s: Scene, c: Camera, target: unknown): void => {
    if (typeof hook === 'function') Reflect.apply(hook, viewScene, [r, s, c, target]);
  };
  const beforeRender: ViewRenderHook = (r, s, c, target): void => {
    if (oldBefore) callViewHook(oldBefore, r, s, c, target);
    if (target !== viewPass.renderTarget) return;
    r.getClearColor(savedColor);
    savedAlpha = r.getClearAlpha();
    r.setClearColor(0, 0);
  };
  const beforeView = beforeRender;
  const afterView: ViewRenderHook = (r, s, c, target): void => {
    if (target === viewPass.renderTarget) r.setClearColor(savedColor, savedAlpha);
    if (oldAfter) callViewHook(oldAfter, r, s, c, target);
  };
  // The pinned WebGPU Scene hooks differ from Object3D's WebGL signatures.
  Reflect.set(viewScene, 'onBeforeRender', beforeView);
  Reflect.set(viewScene, 'onAfterRender', afterView);
  const detach = (): void => {
    const before: unknown = Reflect.get(viewScene, 'onBeforeRender');
    const after: unknown = Reflect.get(viewScene, 'onAfterRender');
    if (before === beforeView) Reflect.set(viewScene, 'onBeforeRender', oldBefore);
    if (after === afterView) Reflect.set(viewScene, 'onAfterRender', oldAfter);
  };
  // Keep the original materials for mapped normals, alpha tests and vertex
  // deformation, but skip lighting/IBL and their bindings. A separate manager
  // isolates the prepass render-list/light cache from the lit world pass.
  prePass.lighting = new Lighting();
  prePass.lighting.enabled = false;
  scene.traverse((object: Object3D): void => {
    if ((object as Object3D & { isLight?: boolean }).isLight) object.layers.enable(1);
  });
  const prepassLayers = new Layers();
  prepassLayers.set(1);
  prePass.setLayers(prepassLayers);
  prePass.transparent = false;
  if (afterDepth) {
    const updatePrepass = prePass.updateBefore.bind(prePass);
    prePass.updateBefore = (frame: NodeFrame): undefined => {
      updatePrepass(frame);
      afterDepth(); // Consumers now see this frame's opaque depth.
    };
  }
  const metres = positionView.z.negate();
  const linearDepth = prePass.getTextureNode();
  const channels: Record<string, Node> = { output: gtao ? vec4(metres, normalView) : metres };
  if (taa) {
    prePass.getTexture('velocity').format = RGFormat;
    channels.velocity = Fn((builder: NodeBuilder): Node<'vec2'> => {
      const offset = getParallaxRayOffset(builder.material);
      if (!offset) return velocity.toVec2();
      // Virtual relief point lies on the current view ray (unchanged current NDC),
      // so the parallax correction is the difference in previous-frame NDC.
      const rayDir = normalize(positionWorld.sub(cameraPosition));
      const prevGeom = velocity.previousProjectionMatrix.mul(
        velocity.previousCameraViewMatrix.mul(vec4(positionWorld, 1))
      );
      const prevPom = velocity.previousProjectionMatrix.mul(
        velocity.previousCameraViewMatrix.mul(vec4(positionWorld.add(rayDir.mul(offset)), 1))
      );
      const valid = prevGeom.w.greaterThan(0.0001).and(prevPom.w.greaterThan(0.0001));
      const delta = prevGeom.xy.div(prevGeom.w).sub(prevPom.xy.div(prevPom.w));
      return velocity.toVec2().add(select(valid, delta, vec2(0)));
    })();
  }
  // Sky has zero metres, normal and motion, independent of GTAO's white clear.
  const targets = mrt(channels);
  for (const name in channels) targets.setClearColor(name, 0, 0);
  prePass.setMRT(targets);
  if (gtao) {
    const normals = sample((uv): Node<'vec3'> => linearDepth.sample(uv).gba);
    aoPass = ao(prePass.getTextureNode('depth'), normals, camera);
    // Keep the existing half-resolution AO budget after the upstream sampling fix.
    aoPass.resolutionScale = 0.5;
    // Half the horizon steps; with world TAA, rotate the sampling phase per
    // frame so the resolve averages the phases.
    aoPass.samples.value = 8;
    aoPass.useTemporalFiltering = taa;
    aoBlur = createAoBilateralBlur(
      aoPass.getTextureNode(),
      linearDepth,
      prePass.getTextureNode('depth'),
      camera
    );
    // World shaders only sample the published texture. Traversing the RTT/AO
    // graph in each new mesh builder resets its fullscreen materials' contexts.
    // ScreenNode creates a fresh size uniform in each builder. Its differing
    // ID fragments otherwise-identical shared camera groups, including CSM's
    // inherited AO context. One pass-aware uniform keeps the same native UVs.
    const aoSize = uniform(new Vector2())
      .setGroup(renderGroup)
      .onRenderUpdate(({ renderer }, self): undefined => {
        const target = renderer!.getRenderTarget();
        if (target) self.value.set(target.width, target.height);
        else renderer!.getDrawingBufferSize(self.value);
      });
    worldPass.contextNode = builtinAOContext(
      texture(aoBlur.textureNode.value).sample(screenCoordinate.div(aoSize)).r,
      worldPass.contextNode
    );
  }
  // TSL transitions among texture, variable, and vector nodes here; upstream
  // generic node types are not covariant across those equivalent color values.
  let world: Node<'vec3'> | Node<'vec4'> = worldPass.getTextureNode();
  // Resolve only the world. The weapon's ADS motion has no valid world velocity.
  if (taa) {
    const motion = prePass.getTextureNode('velocity');
    if (aaMode === 'tsr') {
      temporal = new TemporalResolve(camera, worldPass.getTextureNode(), linearDepth, motion);
      world = temporal.output;
    } else {
      stock = (aaMode === 'traa' ? traa : taau)(
        worldPass.getTextureNode(),
        prePass.getTextureNode('depth'),
        motion,
        camera
      );
      world = stock.getTextureNode();
    }
  }
  // Apply aerial perspective to world pixels only; the viewmodel is held in
  // view space and must never inherit world fog or temporal reprojection.
  let fogPass = null;
  if (fog) {
    const inputs = { color: asTexture(world), depth: linearDepth };
    if (fogCompute) fogPass = createFogCompute(fog, inputs, temporal?.output ?? null);
    world = fogPass ? fogPass.textureNode : fog(inputs);
  }
  // World-depth haze must not distort an occluding first-person weapon.
  if (warp) world = warp(asTexture(world));
  const view = viewPass.getTextureNode();
  // Additive blending into rgba16float can still overflow; keep finite before composite/glare.
  const worldRgb = world.rgb.clamp(0, HALF_FLOAT_MAX);
  const viewRgb = view.rgb.clamp(0, HALF_FLOAT_MAX);
  // The view pass is premultiplied; retain its partially transparent optic glass.
  let composite: Node<'vec4'> = vec4(worldRgb.mul(view.a.clamp(0, 1).oneMinus()).add(viewRgb), 1);
  for (const post of postPasses) {
    // Pointwise effects consume this fragment's colour directly. Resampling
    // effects keep the texture input contract and its materialization boundary.
    composite = post.asColorNode ? post.asColorNode(composite) : post.asNode(asTexture(composite));
  }
  // Storage is already pre-exposed (preGain is this frame's exposure).
  const exposed = vec4(composite.rgb.clamp(0, HALF_FLOAT_MAX), 1);
  const glare = useGlare ? createGlare(exposed) : null;
  const lit = glare?.node ?? exposed;
  // The authored LUT is display-referred; grade AFTER AgX and sRGB encoding.
  const final = grade
    ? lut3D(
        renderOutput(lit, AgXToneMapping, SRGBColorSpace),
        texture3D(grade.texture),
        grade.size,
        float(1)
      )
    : lit;
  // Publish current depth before any world soft particles or haze, even without
  // AO. PassNode deduplicates this dependency: exactly one prepass per frame.
  const output = Fn((): Node<'vec4'> | Lut3DNode => {
    linearDepth.sample(screenUV).toVar();
    if (aoBlur) aoBlur.textureNode.sample(screenUV).toVar();
    // Both the foreground key and the optional fog march read world CSM depth.
    worldPass.getTextureNode().sample(screenUV).toVar();
    temporal?.kernel.toStack();
    if (fogPass) {
      for (const node of fogPass.computeNodes) node.toStack();
    }
    return final;
  })();
  const pipeline = new RenderPipeline(renderer, output);
  if (grade) pipeline.outputColorTransform = false;
  return {
    pipeline,
    worldPass,
    viewPass,
    prePass,
    aoPass,
    aoBlur,
    taaPass: temporal ?? stock,
    setWorldScale(value): void {
      if (taa && aaMode !== 'traa') requestedScale = value;
    },
    preGain,
    linearDepth,
    detach,
    render(): void {
      // The pass and compute nodes update once per native frame. A second
      // presentation/readback in that frame must publish the SAME history.
      if (temporal && resolveFrame === renderer.info.frame) {
        pipeline.render();
        return;
      }
      if (temporal) resolveFrame = renderer.info.frame;
      renderer.getDrawingBufferSize(clusterSize);
      glare?.setSize(clusterSize.x, clusterSize.y, camera.projectionMatrix.elements[5]);
      const w = clusterSize.x,
        h = clusterSize.y;
      const nextScale = Math.max(requestedScale, 1 / Math.max(1, w), 1 / Math.max(1, h));
      if (nextScale !== scale || w !== lastWidth || h !== lastHeight) {
        if (nextScale !== scale) {
          scale = nextScale;
          mipBias = Math.log2(scale);
          prePass.setResolutionScale(scale);
          worldPass.setResolutionScale(scale);
          if (aoPass) aoPass.resolutionScale = Math.min(scale, 0.5);
          aoBlur?.setScale(scale);
          stock?.setSize(1, 1); // TAAU only auto-invalidates on output resize.
        }
        // Size before jitter, cluster binding lookup and the first fog dispatch.
        prePass.setSize(w, h);
        worldPass.setSize(w, h);
        const { width, height } = worldPass.renderTarget;
        worldLights.setSize(width, height);
        fogPass?.setSize(w, h, width, height);
        lastWidth = w;
        lastHeight = h;
      }
      const { width, height } = worldPass.renderTarget;
      if (!temporal) {
        pipeline.render();
        return;
      }
      temporal.begin(w, h, width, height, preGain.value);
      try {
        pipeline.render();
      } finally {
        temporal.end();
      }
    },
    dispose(): void {
      // Three r187 keeps the last effect material on each module's fullscreen quad.
      // Material.dispose frees GPU state, not the node graph that captures our session.
      for (const effect of [stock, aoPass]) {
        if (!effect) continue;
        const inputs: unknown[] = Object.values(effect);
        for (const input of inputs) {
          if (input instanceof NodeMaterial) {
            input.contextNode = input.colorNode = input.fragmentNode = null;
          }
        }
      }
      detach();
      pipeline.dispose();
      for (const node of intermediates) node.dispose();
      worldPass.dispose();
      worldLights.dispose(); // PassNode does not dispose its lighting node.
      viewPass.dispose();
      prePass.dispose();
      fogPass?.dispose();
      aoBlur?.dispose();
      glare?.dispose();
      aoPass?.dispose();
      stock?.dispose();
      temporal?.dispose();
    },
  };
}
