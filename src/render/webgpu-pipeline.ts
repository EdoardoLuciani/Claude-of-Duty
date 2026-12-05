import type { Camera, Object3D, Scene } from 'three';
import { Layers } from 'three';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import type GTAONode from 'three/addons/tsl/display/GTAONode.js';
import { lut3D } from 'three/addons/tsl/display/Lut3DNode.js';
import type Lut3DNode from 'three/addons/tsl/display/Lut3DNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import type TRAANode from 'three/addons/tsl/display/TRAANode.js';
import { float } from 'three/tsl';
import {
  builtinAOContext,
  context,
  convertToTexture,
  luminance,
  mrt,
  normalView,
  pass,
  positionView,
  renderGroup,
  renderOutput,
  rtt,
  screenCoordinate,
  screenUV,
  smoothstep,
  sample,
  texture3D,
  textureSize,
  uint,
  vec2,
  vec3,
  Fn,
  texture,
  uniform,
  vec4,
  velocity,
} from 'three/tsl';
import type { NodeFrame } from 'three/webgpu';
import { Lighting, NodeMaterial, RenderPipeline, Vector2 } from 'three/webgpu';
import {
  AgXToneMapping,
  Color,
  LinearMipmapNearestFilter,
  RedFormat,
  RGBAFormat,
  RGFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three/webgpu';
import type { Renderer, Node } from 'three/webgpu';
import type { PassNode, RTTNode, TextureNode, UniformNode } from 'three/webgpu';

import type { VolumetricBuildOptions } from '../sky/volumetrics.ts';
import { createAoBilateralBlur } from './ao-blur-webgpu.ts';
import { createFogCompute } from './fog-compute-webgpu.ts';
import type { createGradeLut } from './lut.ts';

// Application art policy, not upstream defaults or a physical reflectance model.
const BLOOM_STRENGTH = 0.14,
  BLOOM_THRESHOLD = 1.6;
const BLOOM_INPUT_CEILING = 16;

function hasClusterSize(node: object): node is { setSize(width: number, height: number): void } {
  return 'setSize' in node && typeof node.setSize === 'function';
}

export interface PostPass {
  order?: number;
  asNode(color: Node, exposure: Node): Node<'vec4'>;
  asColorNode?(color: Node, exposure: Node): Node<'vec4'>;
  resize?(width: number, height: number): void;
}
export type FogInputs = VolumetricBuildOptions;
type FogBuilder = (inputs: FogInputs) => Node<'vec3'> | Node<'vec4'>;
export interface PipelineOptions {
  gtao?: boolean;
  taa?: boolean;
  bloomStrength?: number;
  bloomThreshold?: number;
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
  camera: Camera,
  viewScene: Scene,
  viewCamera: Camera,
  {
    gtao = true,
    taa = false,
    bloomStrength = BLOOM_STRENGTH,
    bloomThreshold = BLOOM_THRESHOLD,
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
  taaPass: TRAANode | null;
  exposure: UniformNode<'float', number>;
  linearDepth: TextureNode;
  detach: () => void;
  render(): void;
  dispose(): void;
} {
  let aoPass = null,
    aoBlur = null,
    taaPass = null;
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
  prePass.contextNode = worldPass.contextNode = context({ invariant: true });
  worldPass.lighting = new ClusteredLighting();
  const worldLights = worldPass.lighting.getNode(scene);
  if (!hasClusterSize(worldLights))
    throw new Error('[render] clustered lighting node lacks setSize');
  const clusterSize = new Vector2();
  const viewPass = pass(viewScene, viewCamera, { samples: 0 });
  // Environment hooks specialize by camera. Give the view pass an explicit
  // cache identity even when its light/environment topology equals the world.
  viewPass.contextNode = context({});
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
    channels.velocity = velocity;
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
    taaPass = traa(
      worldPass.getTextureNode(),
      prePass.getTextureNode('depth'),
      prePass.getTextureNode('velocity'),
      camera
    );
    // Borrow the published resolve texture instead of materializing an identity RTT.
    world = taaPass.getTextureNode();
  }
  // Apply aerial perspective to world pixels only; the viewmodel is held in
  // view space and must never inherit world fog or temporal reprojection.
  let fogPass = null;
  if (fog) {
    const inputs = { color: asTexture(world), depth: linearDepth };
    if (fogCompute) fogPass = createFogCompute(fog, inputs);
    world = fogPass ? fogPass.textureNode : fog(inputs);
  }
  // World-depth haze must not distort an occluding first-person weapon.
  if (warp) world = warp(asTexture(world));
  const view = viewPass.getTextureNode();
  // The view pass is premultiplied; retain its partially transparent optic glass.
  let composite = world.mul(view.a.clamp(0, 1).oneMinus()).add(view);
  const exposure = uniform(1);
  for (const post of postPasses) {
    // Pointwise effects consume this fragment's colour directly. Resampling
    // effects keep the texture input contract and its materialization boundary.
    composite = post.asColorNode
      ? post.asColorNode(composite, exposure)
      : post.asNode(asTexture(composite), exposure);
  }
  const exposed = composite.mul(exposure);
  let lit = exposed;
  if (bloomStrength > 0) {
    // Cap bloom's input, not the original HDR colour: viewmodel glints can
    // hit RGBA16F's ceiling and otherwise light up half the screen.
    const rgb = exposed.rgb.min(BLOOM_INPUT_CEILING);
    const mask = smoothstep(bloomThreshold, bloomThreshold + 0.01, luminance(rgb));
    // Threshold before filtering: subpixel lamps must contribute even if
    // their neighbours are dark. The cap lets this full-size target use UNORM.
    const highlights = rtt(vec4(rgb.mul(mask).div(BLOOM_INPUT_CEILING), 1), null, null, {
      type: UnsignedByteType,
      depthBuffer: false,
    });
    const prefilter = Fn((): Node<'vec4'> => {
      const texel = textureSize(highlights, uint(0)).toVec2().reciprocal();
      const sum = vec3(0).toVar(),
        weights = float(0).toVar();
      // At half resolution these four bilinear taps cover a 4x4 footprint.
      for (const x of [-1, 1])
        for (const y of [-1, 1]) {
          const tap = highlights
            .sample(screenUV.add(texel.mul(vec2(x, y))))
            .rgb.mul(BLOOM_INPUT_CEILING);
          const w = luminance(tap).add(1).reciprocal();
          sum.addAssign(tap.mul(w));
          weights.addAssign(w);
        }
      return vec4(sum.div(weights), 1);
    })();
    const bright = rtt(prefilter, null, null, {
      resolutionScale: 0.5,
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: LinearMipmapNearestFilter,
    });
    bright.name = 'bloomHighlights';
    // Tent-filter each mip in its own texels, including non-power-of-two sizes.
    const size = textureSize(bright, uint(0)).toVec2();
    const halo = (lod: number): Node<'vec4'> => {
      const step = vec2(0.5).div(
        size
          .mul(2 ** -lod)
          .floor()
          .max(1)
      );
      const tap = (x: number, y: number): Node<'vec4'> =>
        bright.sample(screenUV.add(step.mul(vec2(x, y)))).level(float(lod));
      return tap(-1, -1).add(tap(1, -1)).add(tap(-1, 1)).add(tap(1, 1)).mul(0.25);
    };
    const sum = halo(1)
      .add(halo(3).mul(0.8))
      .add(halo(4).mul(0.6))
      .add(halo(6).mul(0.4))
      .add(halo(7).mul(0.2));
    const glow = rtt(sum.mul(bloomStrength), null, null, {
      resolutionScale: 0.25,
      depthBuffer: false,
    });
    glow.name = 'bloomGlow';
    intermediates.push(highlights, bright, glow);
    lit = exposed.add(glow);
  }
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
    if (fogPass) for (const node of fogPass.computeNodes) node.toStack();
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
    taaPass,
    exposure,
    linearDepth,
    detach,
    render(): void {
      // Resize before any draw/binding lookup, not from the lights' late update.
      renderer.getDrawingBufferSize(clusterSize);
      worldLights.setSize(clusterSize.x, clusterSize.y);
      pipeline.render();
    },
    dispose(): void {
      // Three r187 keeps the last effect material on each module's fullscreen quad.
      // Material.dispose frees GPU state, not the node graph that captures our session.
      for (const effect of [taaPass, aoPass]) {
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
      aoPass?.dispose();
      taaPass?.dispose();
    },
  };
}
