import type { Camera, PerspectiveCamera, Scene } from 'three';
import { Layers } from 'three';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import type GTAONode from 'three/addons/tsl/display/GTAONode.js';
import { lut3D } from 'three/addons/tsl/display/Lut3DNode.js';
import type NodeBuilder from 'three/src/nodes/core/NodeBuilder.js';
import {
  builtinAOContext,
  cameraPosition,
  context,
  convertToTexture,
  dither,
  float,
  Fn,
  mrt,
  normalize,
  normalView,
  OnBeforeFrameUpdate,
  pass,
  positionView,
  positionWorld,
  renderGroup,
  renderOutput,
  sample,
  screenUV,
  select,
  texture,
  texture3D,
  uniform,
  vec2,
  vec4,
  velocity,
} from 'three/tsl';
import type {
  Data3DTexture,
  Node,
  PassNode,
  Renderer,
  RTTNode,
  TextureNode,
  UniformNode,
} from 'three/webgpu';
import {
  AgXToneMapping,
  Lighting,
  NodeMaterial,
  RedFormat,
  RenderPipeline,
  RGBAFormat,
  RGFormat,
  SRGBColorSpace,
  Vector2,
} from 'three/webgpu';

import { getParallaxRayOffset } from '../materials/shader-tsl.ts';
import type { FogBuilder } from '../sky/volumetrics.ts';
import { createAoBilateralBlur } from './ao-blur-webgpu.ts';
import { createFogCompute } from './fog-compute-webgpu.ts';
import { createGlare } from './glare-webgpu.ts';
import { HALF_FLOAT_MAX, packHdr, preGain } from './pre-gain.ts';
import { TemporalResolve } from './temporal-resolve.ts';

export interface PostPass {
  /** Must not sample neighbouring pixels: it reads this fragment's colour directly. */
  asColorNode(color: Node<'vec4'>): Node<'vec4'>;
  resize(width: number, height: number): void;
}
export interface PipelineOptions {
  /** TAA, GTAO and shadowed fog; off only on Low. */
  effects: boolean;
  grade: Data3DTexture;
  fog: FogBuilder;
  warp: (node: TextureNode) => Node<'vec4'>;
  postPass: PostPass;
  afterDepth: () => void;
}
interface Effects {
  aoPass: GTAONode;
  aoBlur: ReturnType<typeof createAoBilateralBlur>;
  temporal: TemporalResolve;
  fogPass: ReturnType<typeof createFogCompute>;
}

/** Previous-frame clip position of a world point, for POM velocity. */
const prevClip = (p: Node<'vec3'>): Node<'vec4'> =>
  velocity.previousProjectionMatrix.mul(velocity.previousCameraViewMatrix.mul(vec4(p, 1)));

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
  { effects, grade, fog, warp, postPass, afterDepth }: PipelineOptions
): {
  worldPass: PassNode;
  viewPass: PassNode;
  prePass: PassNode;
  aoBlur: { textureNode: RTTNode } | undefined;
  temporal: TemporalResolve | undefined;
  setWorldScale(scale: number): void;
  preGain: UniformNode<'float', number>;
  linearDepth: TextureNode;
  render(): void;
  dispose(): void;
} {
  let full: Effects | null = null;
  let requestedScale = 1,
    scale = 1,
    resolveFrame = -1;
  // Opaque geometry only: custom translucent particle fragment shaders cannot
  // produce MRT attachments. Layer 1 excludes the sky dome and soft FX.
  // Positive view metres stay in R for every depth consumer; AO's signed
  // view normal fits alongside in GBA, so only allocate R without AO.
  const prePass = pass(scene, camera, { samples: 0, format: effects ? RGBAFormat : RedFormat });
  const worldPass = pass(scene, camera, {
    samples: 0,
    depthTexture: prePass.renderTarget.depthTexture,
    autoClearDepth: false,
  });
  const worldFootprint = uniform(1)
    .setGroup(renderGroup)
    .onRenderUpdate(({ renderer: r }): number => {
      // A nested shadow render can inherit the parent's context, but its texel
      // footprint has nothing to do with the world's resolution scale.
      const target = r!.getRenderTarget();
      return target === worldPass.renderTarget || target === prePass.renderTarget ? scale : 1;
    });
  // Keep clip-space positions invariant across the unlit and lit GPU pipelines.
  const guides = effects ? { invariant: true, worldFootprint } : { invariant: true };
  prePass.contextNode = context(guides);
  worldPass.contextNode = context({ ...guides, getOutput: packHdr });
  const lighting = new ClusteredLighting();
  worldPass.lighting = lighting;
  const bufferSize = new Vector2();
  const viewPass = pass(viewScene, viewCamera, { samples: 0 });
  // Environment hooks specialize by camera. Give the view pass an explicit
  // cache identity even when its light/environment topology equals the world.
  viewPass.contextNode = context({ getOutput: packHdr });
  // Keep the original materials for mapped normals, alpha tests and vertex
  // deformation, but skip lighting/IBL and their bindings. A separate manager
  // isolates the prepass render-list/light cache from the lit world pass.
  prePass.lighting = new Lighting();
  prePass.lighting.enabled = false;
  const prepassLayers = new Layers();
  prepassLayers.set(1);
  prePass.setLayers(prepassLayers);
  prePass.transparent = false;
  const metres = positionView.z.negate();
  const linearDepth = prePass.getTextureNode();
  const channels: Record<string, Node> = { output: effects ? vec4(metres, normalView) : metres };
  if (effects) {
    prePass.getTexture('velocity').format = RGFormat;
    channels.velocity = Fn((builder: NodeBuilder): Node<'vec2'> => {
      const offset = builder.material && getParallaxRayOffset(builder.material);
      if (!offset) return velocity.toVec2();
      // Virtual relief point lies on the current view ray (unchanged current NDC),
      // so the parallax correction is the difference in previous-frame NDC.
      const rayDir = normalize(positionWorld.sub(cameraPosition));
      const prevGeom = prevClip(positionWorld);
      const prevPom = prevClip(positionWorld.add(rayDir.mul(offset)));
      const valid = prevGeom.w.greaterThan(0.0001).and(prevPom.w.greaterThan(0.0001));
      const delta = prevGeom.xy.div(prevGeom.w).sub(prevPom.xy.div(prevPom.w));
      return velocity.toVec2().add(select(valid, delta, vec2(0)));
    })();
  }
  // Sky has zero metres, normal and motion, independent of GTAO's white clear.
  const targets = mrt(channels);
  for (const name in channels) targets.setClearColor(name, 0, 0);
  prePass.setMRT(targets);
  const world = worldPass.getTextureNode();
  // Aerial perspective covers world pixels only; the viewmodel is held in
  // view space and must never inherit world fog or temporal reprojection.
  let fogged: TextureNode;
  if (effects) {
    const normals = sample((uv): Node<'vec3'> => linearDepth.sample(uv).gba);
    const aoPass = ao(prePass.getTextureNode('depth'), normals, camera);
    // Keep the existing half-resolution AO budget after the upstream sampling fix.
    aoPass.resolutionScale = 0.5;
    // Half the horizon steps; rotate the sampling phase per frame so the
    // temporal resolve averages the phases.
    aoPass.samples.value = 8;
    aoPass.useTemporalFiltering = true;
    const aoBlur = createAoBilateralBlur(
      aoPass.getTextureNode(),
      linearDepth,
      prePass.getTextureNode('depth'),
      camera
    );
    // World shaders only sample the published texture. Traversing the RTT/AO
    // graph in each new mesh builder resets its fullscreen materials' contexts.
    worldPass.contextNode = builtinAOContext(
      texture(aoBlur.textureNode.value).sample(screenUV).r,
      worldPass.contextNode
    );
    // Resolve only the world. The weapon's ADS motion has no valid world velocity.
    const motion = prePass.getTextureNode('velocity');
    const temporal = new TemporalResolve(camera, world, linearDepth, motion);
    const fogPass = createFogCompute(fog, linearDepth, temporal.output);
    full = { aoPass, aoBlur, temporal, fogPass };
    fogged = fogPass.textureNode;
  } else {
    fogged = convertToTexture(fog({ color: world, depth: linearDepth }));
  }
  // World-depth haze must not distort an occluding first-person weapon.
  const warped = warp(fogged);
  const view = viewPass.getTextureNode();
  // Additive blending into rgba16float can still overflow; keep finite before composite/glare.
  const worldRgb = warped.rgb.clamp(0, HALF_FLOAT_MAX);
  const viewRgb = view.rgb.clamp(0, HALF_FLOAT_MAX);
  // The view pass is premultiplied; retain its partially transparent optic glass.
  const composite = postPass.asColorNode(
    vec4(worldRgb.mul(view.a.clamp(0, 1).oneMinus()).add(viewRgb), 1)
  );
  // Storage is already pre-exposed (preGain is this frame's exposure).
  const exposed = vec4(composite.rgb.clamp(0, HALF_FLOAT_MAX), 1);
  const glare = createGlare(exposed);
  // The authored LUT is display-referred; grade AFTER AgX and sRGB encoding.
  // Dither the graded value last: the canvas keeps only 8 bits of a smooth night sky.
  const final = dither(
    lut3D(
      renderOutput(glare.node, AgXToneMapping, SRGBColorSpace),
      texture3D(grade),
      grade.image.width,
      float(1)
    ).toVec4()
  );
  // Publish current depth before any world soft particles or haze, even without
  // AO. PassNode deduplicates this dependency: exactly one prepass per frame.
  const output = Fn((): Node<'vec4'> => {
    linearDepth.sample(screenUV).toVar();
    // Updates run in statement order: keep this after the prepass and before the world pass.
    OnBeforeFrameUpdate(afterDepth);
    if (full) full.aoBlur.textureNode.sample(screenUV).toVar();
    // Both the foreground key and the optional fog march read world CSM depth.
    worldPass.getTextureNode().sample(screenUV).toVar();
    if (full) {
      for (const node of full.temporal.computeNodes) node.toStack();
      for (const node of full.fogPass.computeNodes) node.toStack();
    }
    return final;
  })();
  const pipeline = new RenderPipeline(renderer, output);
  pipeline.outputColorTransform = false;
  return {
    worldPass,
    viewPass,
    prePass,
    aoBlur: full?.aoBlur,
    temporal: full?.temporal,
    setWorldScale(value): void {
      if (effects) requestedScale = value;
    },
    preGain,
    linearDepth,
    render(): void {
      // The pass and compute nodes update once per native frame. A second
      // presentation/readback in that frame must publish the SAME history.
      if (full && resolveFrame === renderer.info.frame) {
        pipeline.render();
        return;
      }
      resolveFrame = renderer.info.frame;
      const { x: w, y: h } = renderer.getDrawingBufferSize(bufferSize);
      glare.setSize(w, h, camera.projectionMatrix.elements[5]);
      const nextScale = Math.max(requestedScale, 1 / Math.max(1, w), 1 / Math.max(1, h));
      if (nextScale !== scale) {
        scale = nextScale;
        prePass.setResolutionScale(scale);
        worldPass.setResolutionScale(scale);
        if (full) {
          full.aoPass.resolutionScale = 0.5 * scale;
          full.aoBlur.setScale(scale);
        }
      }
      // Size before jitter and the first fog dispatch; every setSize below is a
      // no-op when nothing changed.
      prePass.setSize(w, h);
      worldPass.setSize(w, h);
      const { width, height } = worldPass.renderTarget;
      if (!full) {
        pipeline.render();
        return;
      }
      const { fogPass, temporal } = full;
      fogPass.setSize(w, h, width, height);
      temporal.begin(w, h, width, height, preGain.value);
      try {
        pipeline.render();
      } finally {
        temporal.end();
      }
    },
    dispose(): void {
      pipeline.dispose();
      worldPass.dispose();
      lighting.dispose(); // PassNode does not dispose its lighting.
      viewPass.dispose();
      prePass.dispose();
      glare.dispose();
      if (!full) {
        fogged.dispose(); // The RTT that materializes Low's analytic fog.
        return;
      }
      // Three r188 keeps the last effect material on each module's fullscreen quad.
      // Material.dispose frees GPU state, not the node graph that captures our session.
      const inputs: unknown[] = Object.values(full.aoPass);
      for (const input of inputs) {
        if (input instanceof NodeMaterial) {
          input.contextNode = input.colorNode = input.fragmentNode = null;
        }
      }
      full.fogPass.dispose();
      full.aoBlur.dispose();
      full.aoPass.dispose();
      full.temporal.dispose();
    },
  };
}
