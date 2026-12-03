import type { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { BackSide, DoubleSide, Frustum, FrontSide, Matrix4 } from 'three/webgpu';
import type { BufferGeometry, Material, Mesh, Object3D, Renderer, Sphere } from 'three/webgpu';

import { isInstancedMesh } from '../core/three-guards.ts';
import type { ShadowCutout } from '../materials/index.ts';

/** A world mesh whose sun-shadow depth is drawn without Three. */
export interface StaticShadowCaster {
  mesh: Mesh<BufferGeometry, Material>;
  cutout: ShadowCutout | null;
}

type CascadeNode = CSMShadowNode['_shadowNodes'][number];
type ShadowFrame = Parameters<CascadeNode['renderShadow']>[0];

interface Cutout {
  group: GPUBindGroup;
  threshold: number;
}

interface Draw {
  mesh: Mesh;
  ancestors: Object3D[];
  sphere: Sphere | null;
  cutout: Cutout | null;
  key: string;
  pipeline: GPURenderPipeline | null;
  position: GPUBuffer;
  uv: GPUBuffer | null;
  index: GPUBuffer;
  format: GPUIndexFormat;
  start: number;
  count: number;
  base: number;
  instances: number;
  frontFace: GPUFrontFace;
  cullMode: GPUCullMode;
  shown: boolean;
}

interface Cascade {
  node: CascadeNode;
  original: CascadeNode['renderShadow'];
  group: GPUBindGroup;
  camera: GPUBuffer;
  depth: GPUTexture | null;
  pass: GPURenderPassDescriptor | null;
  visible: Uint8Array;
  bundles: GPURenderBundle[];
}

const SHADER = /* wgsl */ `
@group(0) @binding(0) var<uniform> viewProjection: mat4x4f;
@group(0) @binding(1) var<storage, read> models: array<mat4x4f>;
@group(1) @binding(0) var cutoutMap: texture_2d<f32>;
@group(1) @binding(1) var cutoutSampler: sampler;
@group(1) @binding(2) var<uniform> cutoutUV: vec4f; // scale, offset, flip V
override threshold: f32 = 0.0;
struct Varyings { @builtin(position) position: vec4f, @location(0) uv: vec2f }
@vertex fn solid(@location(0) position: vec3f, @builtin(instance_index) instance: u32) -> @builtin(position) vec4f {
  return viewProjection * (models[instance] * vec4f(position, 1.0));
}
@vertex fn cutoutVertex(@location(0) position: vec3f, @location(1) uv: vec2f, @builtin(instance_index) instance: u32) -> Varyings {
  let tiled = uv * cutoutUV.x + cutoutUV.yz;
  let sampled = select(tiled, vec2f(tiled.x, 1.0 - tiled.y), cutoutUV.w > 0.5);
  return Varyings(viewProjection * (models[instance] * vec4f(position, 1.0)), sampled);
}
@fragment fn cutoutFragment(in: Varyings) {
  if (textureSample(cutoutMap, cutoutSampler, in.uv).a <= threshold) { discard; }
}`;

/** Three's GPU buffer for a tightly packed float attribute, or null. */
function packed(
  renderer: Renderer,
  attribute: BufferGeometry['attributes'][string] | undefined,
  size: number
): GPUBuffer | null {
  if (
    !attribute ||
    'isInterleavedBufferAttribute' in attribute ||
    !(attribute.array instanceof Float32Array) ||
    attribute.itemSize !== size ||
    attribute.normalized
  )
    return null;
  const buffer = renderer.backend.get(attribute).buffer;
  return buffer instanceof GPUBuffer ? buffer : null;
}

/**
 * Draws static world casters into the sun cascades with raw WebGPU after
 * Three has cleared each cascade and drawn the dynamic casters. Hidden only for
 * Three's cascade draw, the meshes keep their prepass, lit and flashlight
 * passes. Casting, layers, visibility, culling and sides follow Three's pass.
 * Binds Three's uploaded geometry, so build it after a frame has drawn them.
 */
export class StaticShadowPass {
  readonly device: GPUDevice;
  readonly renderer: Renderer;
  readonly draws: Draw[] = [];
  readonly cascades: Cascade[] = [];
  readonly buffers: GPUBuffer[] = [];
  readonly matrix = new Matrix4();
  readonly frustum = new Frustum();
  readonly viewProjection = new Float32Array(16);
  readonly submit: GPUCommandBuffer[] = [];
  readonly cascadeBindings: GPUBindGroupLayout;
  readonly cutoutBindings: GPUBindGroupLayout;

  constructor(renderer: Renderer, csm: CSMShadowNode, casters: readonly StaticShadowCaster[]) {
    const backend = renderer.backend;
    if (!('device' in backend) || !(backend.device instanceof GPUDevice))
      throw new Error('[render] static shadows require the WebGPU device');
    const device = (this.device = backend.device);
    this.renderer = renderer;
    this.cascadeBindings = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.cutoutBindings = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
      ],
    });
    const cutouts = new Map<string, Cutout>();
    let instanceCount = 0;
    for (const { mesh, cutout } of casters) {
      const { geometry, material } = mesh;
      const indices = geometry.index;
      const start = geometry.drawRange.start;
      const count = indices ? Math.min(geometry.drawRange.count, indices.count - start) : 0;
      const instances = isInstancedMesh(mesh) ? mesh.count : 1;
      const position = packed(renderer, geometry.getAttribute('position'), 3);
      const uv = cutout ? packed(renderer, geometry.getAttribute('uv'), 2) : null;
      const index = indices ? backend.get(indices).buffer : null;
      if (
        material.transparent ||
        !indices ||
        count <= 0 ||
        instances <= 0 ||
        !position ||
        !(index instanceof GPUBuffer) ||
        (cutout && !uv)
      )
        continue;
      let cutoutGroup: Cutout | null = null;
      if (cutout) {
        const key = `${cutout.texture.id}/${cutout.scale}/${cutout.offset.join()}/${cutout.threshold}`;
        cutoutGroup = cutouts.get(key) ?? this._cutout(cutout);
        if (!cutoutGroup) continue;
        cutouts.set(key, cutoutGroup);
      }
      const sphereOwner = isInstancedMesh(mesh) ? mesh : geometry;
      if (!sphereOwner.boundingSphere) sphereOwner.computeBoundingSphere();
      // Three's shadow override uses shadowSide, else the opposite face.
      const side =
        material.shadowSide ??
        (material.side === FrontSide
          ? BackSide
          : material.side === BackSide
            ? FrontSide
            : DoubleSide);
      const flip = (side === BackSide) !== mesh.matrixWorld.determinant() < 0;
      const frontFace = flip ? 'cw' : 'ccw';
      const cullMode = side === DoubleSide ? 'none' : 'back';
      const ancestors: Object3D[] = [];
      for (let o = mesh.parent; o; o = o.parent) ancestors.push(o);
      this.draws.push({
        mesh,
        ancestors,
        sphere: mesh.frustumCulled
          ? sphereOwner.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld)
          : null,
        cutout: cutoutGroup,
        key: `${cutoutGroup ? cutoutGroup.threshold : 'solid'}/${frontFace}/${cullMode}`,
        pipeline: null,
        position,
        uv,
        index,
        format: indices.array instanceof Uint32Array ? 'uint32' : 'uint16',
        start,
        count,
        base: instanceCount,
        instances,
        frontFace,
        cullMode,
        shown: false,
      });
      instanceCount += instances;
    }
    // Group state changes: pipeline, then cutout bindings, then geometry.
    const groups = [...cutouts.values()];
    const order = (draw: Draw): number => (draw.cutout ? groups.indexOf(draw.cutout) : -1);
    this.draws.sort(
      (a, b): number =>
        a.key.localeCompare(b.key) || order(a) - order(b) || a.mesh.geometry.id - b.mesh.geometry.id
    );
    const models = new Float32Array(instanceCount * 16);
    const local = new Matrix4(),
      world = new Matrix4();
    for (const { mesh, base, instances } of this.draws)
      for (let i = 0; i < instances; i++) {
        if (isInstancedMesh(mesh)) {
          mesh.getMatrixAt(i, local);
          world.multiplyMatrices(mesh.matrixWorld, local);
        } else world.copy(mesh.matrixWorld);
        world.toArray(models, (base + i) * 16);
      }
    const modelBuffer = this._upload(models, GPUBufferUsage.STORAGE);
    for (const node of csm._shadowNodes) {
      const camera = device.createBuffer({
        size: 64,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.buffers.push(camera);
      this.cascades.push({
        node,
        original: node.renderShadow.bind(node),
        camera,
        group: device.createBindGroup({
          layout: this.cascadeBindings,
          entries: [
            { binding: 0, resource: { buffer: camera } },
            { binding: 1, resource: { buffer: modelBuffer } },
          ],
        }),
        depth: null,
        pass: null,
        visible: new Uint8Array(this.draws.length),
        bundles: [],
      });
    }
  }

  _upload(array: Float32Array, usage: number): GPUBuffer {
    const buffer = this.device.createBuffer({
      size: Math.max(16, array.byteLength),
      usage,
      mappedAtCreation: true,
    });
    new Float32Array(buffer.getMappedRange()).set(array);
    buffer.unmap();
    this.buffers.push(buffer);
    return buffer;
  }

  _gpuTexture(texture: object): GPUTexture | null {
    const gpu = this.renderer.backend.get(texture).texture;
    return gpu instanceof GPUTexture ? gpu : null;
  }

  _cutout({ texture, scale, offset, threshold }: ShadowCutout): Cutout | null {
    const gpu = this._gpuTexture(texture);
    if (!gpu) return null;
    // Three flips sampled V on render-target textures, after tiling.
    const transform = this._upload(
      new Float32Array([scale, offset[0], offset[1], texture.isRenderTargetTexture ? 1 : 0]),
      GPUBufferUsage.UNIFORM
    );
    const sampler = this.device.createSampler({
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: Math.max(1, texture.anisotropy),
    });
    const group = this.device.createBindGroup({
      layout: this.cutoutBindings,
      entries: [
        { binding: 0, resource: gpu.createView() },
        { binding: 1, resource: sampler },
        { binding: 2, resource: { buffer: transform } },
      ],
    });
    return { group, threshold };
  }

  /** Compile in parallel, then take over the cascades' static casters. */
  async install(): Promise<void> {
    const depth = this.cascades[0]?.node.shadowMap.depthTexture;
    const format = depth ? this._gpuTexture(depth)?.format : undefined;
    if (!format) throw new Error('[render] sun cascades have no depth target yet');
    const device = this.device;
    const module = device.createShaderModule({ code: SHADER });
    const solidLayout = device.createPipelineLayout({ bindGroupLayouts: [this.cascadeBindings] });
    const cutoutLayout = device.createPipelineLayout({
      bindGroupLayouts: [this.cascadeBindings, this.cutoutBindings],
    });
    const position: GPUVertexBufferLayout = {
      arrayStride: 12,
      attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
    };
    const uv: GPUVertexBufferLayout = {
      arrayStride: 8,
      attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x2' }],
    };
    const pending = new Map<string, Promise<GPURenderPipeline>>();
    for (const { key, cutout, frontFace, cullMode } of this.draws) {
      if (pending.has(key)) continue;
      pending.set(
        key,
        device.createRenderPipelineAsync({
          layout: cutout ? cutoutLayout : solidLayout,
          vertex: cutout
            ? { module, entryPoint: 'cutoutVertex', buffers: [position, uv] }
            : { module, entryPoint: 'solid', buffers: [position] },
          // Solid casters write depth only; a cutout discards without targets.
          ...(cutout && {
            fragment: {
              module,
              entryPoint: 'cutoutFragment',
              targets: [],
              constants: { threshold: cutout.threshold },
            },
          }),
          primitive: { topology: 'triangle-list', frontFace, cullMode },
          depthStencil: { format, depthWriteEnabled: true, depthCompare: 'less-equal' },
        })
      );
    }
    const keys = [...pending.keys()];
    const compiled = await Promise.all(pending.values());
    for (const draw of this.draws) draw.pipeline = compiled[keys.indexOf(draw.key)];
    for (const cascade of this.cascades)
      cascade.node.renderShadow = (frame: ShadowFrame): void => this._render(cascade, frame);
  }

  _render(cascade: Cascade, frame: ShadowFrame): void {
    const camera = cascade.node.shadow.camera;
    const draws = this.draws;
    for (const draw of draws) {
      const { mesh, ancestors } = draw;
      let shown = mesh.visible && mesh.castShadow && mesh.layers.test(camera.layers);
      for (let a = 0; shown && a < ancestors.length; a++) shown = ancestors[a].visible;
      draw.shown = shown;
      if (shown) mesh.visible = false;
    }
    try {
      cascade.original(frame);
    } finally {
      for (const draw of draws) if (draw.shown) draw.mesh.visible = true;
    }
    const depth = cascade.node.shadowMap.depthTexture;
    const texture = depth ? this._gpuTexture(depth) : null;
    if (!texture) return;
    if (texture !== cascade.depth || !cascade.pass) {
      cascade.depth = texture;
      // Three cleared this cascade and drew the dynamic casters into it.
      cascade.pass = {
        colorAttachments: [],
        depthStencilAttachment: {
          view: texture.createView(),
          depthLoadOp: 'load',
          depthStoreOp: 'store',
        },
      };
    }
    // Three's shadow pass culls against the same camera after updateMatrices().
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(
      this.matrix,
      camera.coordinateSystem,
      camera.reversedDepth
    );
    this.viewProjection.set(this.matrix.elements);
    const device = this.device;
    device.queue.writeBuffer(cascade.camera, 0, this.viewProjection);
    // Only the camera uniform changes while the same casters remain in view.
    // Replay their commands, not the depth: dynamic casters still draw every frame.
    let changed = cascade.bundles.length === 0;
    for (let i = 0; i < draws.length; i++) {
      const draw = draws[i];
      const visible =
        draw.shown && (!draw.sphere || this.frustum.intersectsSphere(draw.sphere)) ? 1 : 0;
      if (visible !== cascade.visible[i]) {
        cascade.visible[i] = visible;
        changed = true;
      }
    }
    if (changed) cascade.bundles[0] = this._record(cascade, texture.format);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass(cascade.pass);
    pass.executeBundles(cascade.bundles);
    pass.end();
    this.submit[0] = encoder.finish();
    device.queue.submit(this.submit);
  }

  _record(cascade: Cascade, format: GPUTextureFormat): GPURenderBundle {
    const pass = this.device.createRenderBundleEncoder({
      colorFormats: [],
      depthStencilFormat: format,
    });
    pass.setBindGroup(0, cascade.group);
    let pipeline: GPURenderPipeline | null = null,
      cutout: Cutout | null = null,
      position: GPUBuffer | null = null,
      uv: GPUBuffer | null = null,
      index: GPUBuffer | null = null;
    for (let i = 0; i < this.draws.length; i++) {
      if (!cascade.visible[i]) continue;
      const draw = this.draws[i];
      if (draw.pipeline !== pipeline) pass.setPipeline((pipeline = draw.pipeline!));
      if (draw.cutout && draw.cutout !== cutout) pass.setBindGroup(1, (cutout = draw.cutout).group);
      if (draw.position !== position) pass.setVertexBuffer(0, (position = draw.position));
      if (draw.uv && draw.uv !== uv) pass.setVertexBuffer(1, (uv = draw.uv));
      if (draw.index !== index) pass.setIndexBuffer((index = draw.index), draw.format);
      pass.drawIndexed(draw.count, draw.instances, draw.start, 0, draw.base);
    }
    return pass.finish();
  }

  dispose(): void {
    for (const { node, original } of this.cascades) node.renderShadow = original;
    for (const buffer of this.buffers) buffer.destroy();
  }
}
