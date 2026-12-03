import type { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import {
  BackSide,
  DoubleSide,
  Frustum,
  FrontSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  MirroredRepeatWrapping,
  NearestFilter,
  NearestMipmapLinearFilter,
  NearestMipmapNearestFilter,
  RepeatWrapping,
  Sphere,
} from 'three/webgpu';
import type { InstancedMesh, Mesh, Object3D, Renderer, Texture } from 'three/webgpu';

import type { ShadowCutout } from '../materials/index.ts';

// The DOM lib types GPU devices and descriptors but omits the flag namespaces.
declare global {
  const GPUBufferUsage: Readonly<
    Record<
      | 'MAP_READ'
      | 'MAP_WRITE'
      | 'COPY_SRC'
      | 'COPY_DST'
      | 'INDEX'
      | 'VERTEX'
      | 'UNIFORM'
      | 'STORAGE'
      | 'INDIRECT'
      | 'QUERY_RESOLVE',
      number
    >
  >;
  const GPUShaderStage: Readonly<Record<'VERTEX' | 'FRAGMENT' | 'COMPUTE', number>>;
  const GPUMapMode: Readonly<Record<'READ' | 'WRITE', number>>;
}

/** A world mesh whose sun-shadow depth is drawn without Three. */
export interface StaticShadowCaster {
  mesh: Mesh;
  cutout: ShadowCutout | null;
}

type CascadeNode = CSMShadowNode['_shadowNodes'][number];
type ShadowFrame = Parameters<CascadeNode['renderShadow']>[0];

interface Draw {
  mesh: Mesh;
  ancestors: Object3D[];
  sphere: Sphere | null;
  cutout: ShadowCutout | null;
  frontFace: GPUFrontFace;
  cullMode: GPUCullMode;
  pipeline: GPURenderPipeline | null;
  vertex: GPUBuffer;
  index: GPUBuffer;
  format: GPUIndexFormat;
  start: number;
  count: number;
  base: number;
  instances: number;
}

interface Cascade {
  node: CascadeNode;
  original: CascadeNode['renderShadow'];
  camera: GPUBuffer;
  group: GPUBindGroup;
  depth: GPUTexture | null;
  pass: GPURenderPassDescriptor | null;
}

interface CutoutGroup {
  source: Texture;
  texture: GPUTexture | null;
  group: GPUBindGroup | null;
}

const SHADER = /* wgsl */ `
@group(0) @binding(0) var<uniform> viewProjection: mat4x4f;
@group(0) @binding(1) var<storage, read> models: array<mat4x4f>;
@group(1) @binding(0) var cutoutMap: texture_2d<f32>;
@group(1) @binding(1) var cutoutSampler: sampler;
override threshold: f32 = 0.0;
struct Varyings { @builtin(position) position: vec4f, @location(0) uv: vec2f }
@vertex fn solid(@location(0) position: vec3f, @builtin(instance_index) instance: u32) -> @builtin(position) vec4f {
  return viewProjection * (models[instance] * vec4f(position, 1.0));
}
@vertex fn cutoutVertex(@location(0) position: vec3f, @location(1) uv: vec2f, @builtin(instance_index) instance: u32) -> Varyings {
  return Varyings(viewProjection * (models[instance] * vec4f(position, 1.0)), uv);
}
@fragment fn cutoutFragment(in: Varyings) {
  if (textureSample(cutoutMap, cutoutSampler, in.uv).a <= threshold) { discard; }
}`;

function isInstanced(mesh: Mesh): mesh is InstancedMesh {
  return 'isInstancedMesh' in mesh && mesh.isInstancedMesh === true;
}

function address(wrap: number): GPUAddressMode {
  return wrap === RepeatWrapping
    ? 'repeat'
    : wrap === MirroredRepeatWrapping
      ? 'mirror-repeat'
      : 'clamp-to-edge';
}

/**
 * Draws static world casters into the sun cascades with raw WebGPU after
 * Three has cleared each cascade and drawn the dynamic casters. Hidden only for
 * Three's cascade draw, the meshes keep their prepass, lit and flashlight
 * passes. Casting, layers, visibility, culling and sides follow Three's pass.
 */
export class StaticShadowPass {
  readonly device: GPUDevice;
  readonly renderer: Renderer;
  readonly csm: CSMShadowNode;
  readonly draws: Draw[] = [];
  readonly cascades: Cascade[] = [];
  readonly cutouts = new Map<Texture, CutoutGroup>();
  readonly buffers: GPUBuffer[] = [];
  readonly visible: boolean[] = [];
  readonly matrix = new Matrix4();
  readonly frustum = new Frustum();
  readonly viewProjection = new Float32Array(16);
  readonly submit: GPUCommandBuffer[] = [];
  ready = false;
  compiling: Promise<void> | null = null;
  disposed = false;
  declare models: GPUBuffer;
  declare solidLayout: GPUPipelineLayout;
  declare cutoutLayout: GPUPipelineLayout;
  declare cutoutBindings: GPUBindGroupLayout;

  constructor(renderer: Renderer, csm: CSMShadowNode, casters: readonly StaticShadowCaster[]) {
    const backend = renderer.backend;
    if (!('device' in backend) || !(backend.device instanceof GPUDevice))
      throw new Error('[render] static shadows require the WebGPU device');
    this.device = backend.device;
    this.renderer = renderer;
    this.csm = csm;
    const device = this.device;
    const transforms: number[] = [];
    const local = new Matrix4(),
      world = new Matrix4();
    for (const { mesh, cutout } of casters) {
      const geometry = mesh.geometry;
      const indices = geometry.index?.array;
      const material = mesh.material;
      if (
        Array.isArray(material) ||
        material.transparent ||
        !(indices instanceof Uint16Array || indices instanceof Uint32Array)
      )
        continue;
      const start = geometry.drawRange.start;
      const count = Math.min(geometry.drawRange.count, indices.length - start);
      const instances = isInstanced(mesh) ? mesh.count : 1;
      const position = geometry.getAttribute('position');
      const uv = cutout ? geometry.getAttribute('uv') : undefined;
      if ((cutout && !uv) || count <= 0 || instances <= 0) continue;
      const stride = cutout ? 5 : 3;
      const vertices = new Float32Array(position.count * stride);
      for (let i = 0, j = 0; i < position.count; i++) {
        vertices[j++] = position.getX(i);
        vertices[j++] = position.getY(i);
        vertices[j++] = position.getZ(i);
        if (cutout && uv) {
          // Three's sampled V flips for render-target textures, after tiling.
          const v = uv.getY(i) * cutout.scale + cutout.offset[1];
          vertices[j++] = uv.getX(i) * cutout.scale + cutout.offset[0];
          vertices[j++] = cutout.texture.isRenderTargetTexture ? 1 - v : v;
        }
      }
      const base = transforms.length / 16;
      for (let i = 0; i < instances; i++) {
        if (isInstanced(mesh)) {
          mesh.getMatrixAt(i, local);
          world.multiplyMatrices(mesh.matrixWorld, local);
        } else world.copy(mesh.matrixWorld);
        for (const e of world.elements) transforms.push(e);
      }
      let sphere: Sphere | null = null;
      if (mesh.frustumCulled) {
        if (isInstanced(mesh)) {
          if (!mesh.boundingSphere) mesh.computeBoundingSphere();
          sphere = mesh.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld);
        } else {
          if (!geometry.boundingSphere) geometry.computeBoundingSphere();
          sphere = geometry.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld);
        }
      }
      // Three's shadow override uses shadowSide, else the opposite face.
      const side =
        material.shadowSide ??
        (material.side === FrontSide
          ? BackSide
          : material.side === BackSide
            ? FrontSide
            : DoubleSide);
      const flip = (side === BackSide) !== mesh.matrixWorld.determinant() < 0;
      const ancestors: Object3D[] = [];
      for (let o = mesh.parent; o; o = o.parent) ancestors.push(o);
      this.draws.push({
        mesh,
        ancestors,
        sphere,
        cutout,
        frontFace: flip ? 'cw' : 'ccw',
        cullMode: side === DoubleSide ? 'none' : 'back',
        pipeline: null,
        vertex: this._upload(vertices, GPUBufferUsage.VERTEX),
        index: this._upload(indices, GPUBufferUsage.INDEX),
        format: indices instanceof Uint16Array ? 'uint16' : 'uint32',
        start,
        count,
        base,
        instances,
      });
      this.visible.push(false);
      if (cutout && !this.cutouts.has(cutout.texture))
        this.cutouts.set(cutout.texture, {
          source: cutout.texture,
          texture: null,
          group: null,
        });
    }
    this.models = this._upload(new Float32Array(transforms), GPUBufferUsage.STORAGE);
    const cascadeBindings = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });
    this.cutoutBindings = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ],
    });
    this.solidLayout = device.createPipelineLayout({
      bindGroupLayouts: [cascadeBindings],
    });
    this.cutoutLayout = device.createPipelineLayout({
      bindGroupLayouts: [cascadeBindings, this.cutoutBindings],
    });
    for (const node of csm._shadowNodes) {
      const camera = device.createBuffer({
        size: 64,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.buffers.push(camera);
      const cascade: Cascade = {
        node,
        original: node.renderShadow.bind(node),
        camera,
        group: device.createBindGroup({
          layout: cascadeBindings,
          entries: [
            { binding: 0, resource: { buffer: camera } },
            { binding: 1, resource: { buffer: this.models } },
          ],
        }),
        depth: null,
        pass: null,
      };
      this.cascades.push(cascade);
      node.renderShadow = (frame: ShadowFrame): void => this._render(cascade, frame);
    }
  }

  _upload(array: Float32Array | Uint16Array | Uint32Array, usage: number): GPUBuffer {
    const buffer = this.device.createBuffer({
      size: Math.max(4, Math.ceil(array.byteLength / 4) * 4),
      usage,
      mappedAtCreation: true,
    });
    new Uint8Array(buffer.getMappedRange()).set(
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
    );
    buffer.unmap();
    this.buffers.push(buffer);
    return buffer;
  }

  _gpuTexture(texture: Texture): GPUTexture | null {
    const data = this.renderer.backend.get(texture);
    return data.texture instanceof GPUTexture ? data.texture : null;
  }

  /** Compile once the cascade targets exist; Three draws every caster until then. */
  prepare(): Promise<void> | null {
    if (this.compiling) return this.compiling;
    const depth = this.cascades[0]?.node.shadowMap.depthTexture;
    const texture = depth ? this._gpuTexture(depth) : null;
    if (!texture) return null;
    this.compiling = this._compile(texture.format);
    return this.compiling;
  }

  async _compile(format: GPUTextureFormat): Promise<void> {
    const device = this.device;
    const module = device.createShaderModule({ code: SHADER });
    const pipelines = new Map<string, Promise<GPURenderPipeline>>();
    for (const draw of this.draws) {
      const cutout = draw.cutout;
      const key = pipelineKey(draw);
      let pipeline = pipelines.get(key);
      if (!pipeline) {
        pipeline = device.createRenderPipelineAsync({
          layout: cutout ? this.cutoutLayout : this.solidLayout,
          vertex: {
            module,
            entryPoint: cutout ? 'cutoutVertex' : 'solid',
            buffers: [
              {
                arrayStride: cutout ? 20 : 12,
                attributes: cutout
                  ? [
                      { shaderLocation: 0, offset: 0, format: 'float32x3' },
                      { shaderLocation: 1, offset: 12, format: 'float32x2' },
                    ]
                  : [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
              },
            ],
          },
          // Solid casters write depth only; a cutout discards without targets.
          ...(cutout && {
            fragment: {
              module,
              entryPoint: 'cutoutFragment',
              targets: [],
              constants: { threshold: cutout.threshold },
            },
          }),
          primitive: {
            topology: 'triangle-list',
            frontFace: draw.frontFace,
            cullMode: draw.cullMode,
          },
          depthStencil: {
            format,
            depthWriteEnabled: true,
            depthCompare: 'less-equal',
          },
        });
        pipelines.set(key, pipeline);
      }
      draw.pipeline = await pipeline;
    }
    // Group state changes: pipeline first, then cutout texture.
    const textures = [...this.cutouts.keys()];
    const rank = (draw: Draw): string =>
      `${pipelineKey(draw)}/${draw.cutout ? textures.indexOf(draw.cutout.texture) : ''}`;
    this.draws.sort((a, b): number => rank(a).localeCompare(rank(b)));
    if (!this.disposed) this.ready = true;
  }

  _cutoutGroup(entry: CutoutGroup): GPUBindGroup | null {
    const texture = this._gpuTexture(entry.source);
    if (!texture) return null;
    if (texture === entry.texture && entry.group) return entry.group;
    const source = entry.source;
    const linear =
      source.magFilter === LinearFilter && source.minFilter === LinearMipmapLinearFilter;
    const sampler = this.device.createSampler({
      addressModeU: address(source.wrapS),
      addressModeV: address(source.wrapT),
      magFilter: source.magFilter === NearestFilter ? 'nearest' : 'linear',
      minFilter:
        source.minFilter === NearestFilter ||
        source.minFilter === NearestMipmapNearestFilter ||
        source.minFilter === NearestMipmapLinearFilter
          ? 'nearest'
          : 'linear',
      mipmapFilter:
        source.minFilter === NearestMipmapLinearFilter ||
        source.minFilter === LinearMipmapLinearFilter
          ? 'linear'
          : 'nearest',
      maxAnisotropy: linear ? Math.max(1, source.anisotropy) : 1,
    });
    entry.texture = texture;
    entry.group = this.device.createBindGroup({
      layout: this.cutoutBindings,
      entries: [
        { binding: 0, resource: texture.createView() },
        { binding: 1, resource: sampler },
      ],
    });
    return entry.group;
  }

  _render(cascade: Cascade, frame: ShadowFrame): void {
    const { node, original } = cascade;
    if (!this.ready) {
      original(frame);
      this.prepare()?.catch((error: unknown): void => {
        console.warn('[render] static shadow pipelines', error);
      });
      return;
    }
    const camera = node.shadow.camera;
    const { draws, visible } = this;
    for (let i = 0; i < draws.length; i++) {
      const { mesh, ancestors } = draws[i];
      let shown = mesh.visible && mesh.castShadow && mesh.layers.test(camera.layers);
      for (let a = 0; shown && a < ancestors.length; a++) shown = ancestors[a].visible;
      visible[i] = shown;
      if (shown) mesh.visible = false;
    }
    try {
      original(frame);
    } finally {
      for (let i = 0; i < draws.length; i++) if (visible[i]) draws[i].mesh.visible = true;
    }
    const depth = node.shadowMap.depthTexture;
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
    const vp = this.viewProjection;
    vp.set(this.matrix.elements);
    const device = this.device;
    device.queue.writeBuffer(cascade.camera, 0, vp);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass(cascade.pass);
    pass.setBindGroup(0, cascade.group);
    let pipeline: GPURenderPipeline | null = null;
    let cutout: Texture | null = null;
    for (let i = 0; i < draws.length; i++) {
      if (!visible[i]) continue;
      const draw = draws[i];
      if (draw.sphere && !this.frustum.intersectsSphere(draw.sphere)) continue;
      if (draw.cutout && draw.cutout.texture !== cutout) {
        const group = this._cutoutGroup(this.cutouts.get(draw.cutout.texture)!);
        if (!group) continue;
        pass.setBindGroup(1, group);
        cutout = draw.cutout.texture;
      }
      if (draw.pipeline !== pipeline) {
        pipeline = draw.pipeline!;
        pass.setPipeline(pipeline);
      }
      pass.setVertexBuffer(0, draw.vertex);
      pass.setIndexBuffer(draw.index, draw.format);
      pass.drawIndexed(draw.count, draw.instances, draw.start, 0, draw.base);
    }
    pass.end();
    this.submit[0] = encoder.finish();
    device.queue.submit(this.submit);
  }

  dispose(): void {
    this.disposed = true;
    this.ready = false;
    for (const { node, original } of this.cascades) node.renderShadow = original;
    for (const buffer of this.buffers) buffer.destroy();
  }
}

function pipelineKey(draw: Draw): string {
  const cutout = draw.cutout;
  return `${cutout ? cutout.threshold : 'solid'}/${draw.frontFace}/${draw.cullMode}`;
}
