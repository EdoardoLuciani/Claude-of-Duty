import {
  max,
  mrt,
  positionGeometry,
  screenUV,
  uniform,
  uniformTexture,
  vec2,
  vec4,
  velocity,
  wgslFn,
} from 'three/tsl';
import {
  HalfFloatType,
  Matrix4,
  Mesh,
  NodeMaterial,
  PlaneGeometry,
  StorageTexture,
  Vector2,
  Vector4,
} from 'three/webgpu';
import type { Node, PerspectiveCamera, Renderer, TextureNode } from 'three/webgpu';

// Generated from github.com/EdoardoLuciani/jetsr. Change the upscaler there, never here.
import source from './jetsr.wgsl' with { type: 'text' };

// JetSR keeps reversed device depth (zero for sky) above the history's sample-count bits.
const unpackDepth = wgslFn(`fn unpackDepth(a: f32) -> f32 {
  let bits = pack2x16float(vec2f(a, 0.0)) & 65520u;
  return select(0.0, unpack2x16float(bits).x / 1024.0, bits > 0x0400u);
}`);

// A centred, digitally shifted 2-D Sobol net. Short prefixes cover quadrants;
// over the full cycle each axis visits every stratum once with zero mean.
const PHASES = 32;
const jitter = Array.from({ length: PHASES }, (_, i): Vector2 => {
  let x = 11,
    y = 19,
    dx = PHASES / 2,
    dy = dx;
  for (let bits = i ^ (i >> 1); bits; bits >>= 1) {
    if (bits & 1) {
      x ^= dx;
      y ^= dy;
    }
    dx >>= 1;
    dy ^= dy >> 1;
  }
  return new Vector2((x + 0.5) / PHASES - 0.5, (y + 0.5) / PHASES - 0.5);
});

const RESIDUAL_BINDINGS = [0, 1, 2, 3, 4, 5, 12];
const RESOLVE_BINDINGS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

interface Kernels {
  device: GPUDevice;
  residual: GPUComputePipeline;
  resolve: GPUComputePipeline;
  params: GPUBuffer;
  point: GPUSampler;
  linear: GPUSampler;
  /** JetSR also writes a plain colour copy. Nothing reads it here, and stores outside a
   * 1x1 texture are discarded. */
  unused: GPUTexture;
}

function createKernels(device: GPUDevice): Kernels {
  const module = device.createShaderModule({ label: 'JetSR', code: source });
  const float: GPUTextureBindingLayout = { sampleType: 'unfilterable-float' };
  const uint: GPUTextureBindingLayout = { sampleType: 'uint' };
  const half: GPUStorageTextureBindingLayout = { format: 'rgba16float' };
  const layouts: Omit<GPUBindGroupLayoutEntry, 'binding' | 'visibility'>[] = [
    { buffer: {} },
    { texture: {} },
    { texture: float },
    { texture: {} },
    { texture: uint },
    { sampler: { type: 'non-filtering' } },
    { texture: float },
    { texture: float },
    { sampler: {} },
    { storageTexture: half },
    { storageTexture: half },
    { storageTexture: { format: 'r32uint' } },
    { storageTexture: half },
  ];
  const pipeline = (entryPoint: string, bindings: readonly number[]): GPUComputePipeline =>
    device.createComputePipeline({
      label: `JetSR ${entryPoint}`,
      layout: device.createPipelineLayout({
        bindGroupLayouts: [
          device.createBindGroupLayout({
            entries: bindings.map((binding): GPUBindGroupLayoutEntry => ({
              binding,
              visibility: GPUShaderStage.COMPUTE,
              ...layouts[binding],
            })),
          }),
        ],
      }),
      compute: { module, entryPoint },
    });
  return {
    device,
    residual: pipeline('residual_main', RESIDUAL_BINDINGS),
    resolve: pipeline('resolve_main', RESOLVE_BINDINGS),
    params: device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    }),
    point: device.createSampler(),
    linear: device.createSampler({ minFilter: 'linear', magFilter: 'linear' }),
    unused: device.createTexture({
      size: [1, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING,
    }),
  };
}

/** Feeds JetSR this game's jittered colour, device depth and motion, and owns its history. */
export class TemporalResolve {
  /** Display-size colour, with JetSR's packed depth in alpha. */
  private readonly buffers = [new StorageTexture(), new StorageTexture()];
  readonly output = uniformTexture(this.buffers[0]);
  private gradients: GPUTexture[] = [];
  private residual: GPUTexture | null = null;
  private kernels: Kernels | null = null;
  /** JetSrParams: dims, phase (input jitter, gain ratio, history valid), motion scale, options. */
  readonly params = new Float32Array(16);
  private readonly inputSize = new Vector2();
  private readonly jitter = uniform(new Vector2());
  private readonly skyToPrev = uniform(new Matrix4());
  private readonly lens = uniform(new Vector4());
  private readonly projection = new Matrix4();
  private readonly inverse = new Matrix4();
  private readonly lastProjection = new Matrix4();
  private readonly lastView = new Matrix4();
  private readonly relative = new Matrix4();
  private index = 0;
  private sample = 0;
  private phaseBaseX = 0;
  private phaseBaseY = 0;
  private lastGain = 0;

  constructor(
    private readonly camera: PerspectiveCamera,
    private readonly beauty: TextureNode,
    private readonly depth: TextureNode,
    private readonly motion: TextureNode
  ) {
    for (const buffer of this.buffers) {
      buffer.name = 'World temporal history';
      buffer.type = HalfFloatType;
      buffer.generateMipmaps = false;
    }
  }

  /** View metres of a resolved texel; zero for sky. */
  metres(alpha: Node<'float'>): Node<'float'> {
    const depth = unpackDepth({ a: alpha }).toFloat().toVar();
    const { x: near, y: far } = this.lens;
    return depth.greaterThan(0).select(near.mul(far).div(depth.mul(far.sub(near)).add(near)), 0);
  }

  /** Motion behind all geometry: the sky only turns with the camera. */
  createSkyMotion(): Mesh {
    const ndc = screenUV.add(this.jitter).mul(vec2(2, -2)).add(vec2(-1, 1));
    const prev = this.skyToPrev.mul(vec4(ndc, 1, 1));
    const material = new NodeMaterial();
    material.name = 'Sky motion';
    // Writing the far plane's own clear depth changes nothing, but marks the mesh as opaque:
    // the renderer drops materials without depth writes from the prepass.
    material.vertexNode = vec4(positionGeometry.xy, 1, 1);
    material.fog = false;
    material.fragmentNode = mrt({
      output: vec4(0),
      velocity: vec4(ndc.sub(prev.xy.div(max(prev.w, 1e-4))), 0, 0),
    });
    const mesh = new Mesh(new PlaneGeometry(2, 2), material);
    mesh.name = 'Sky motion';
    mesh.frustumCulled = false;
    mesh.renderOrder = Infinity;
    mesh.layers.set(1);
    return mesh;
  }

  reset(): void {
    this.lastGain = 0;
    this.sample = 0;
  }

  begin(width: number, height: number, inputW: number, inputH: number, gain: number): void {
    const { camera, params, inputSize } = this;
    const resized = width !== this.buffers[0].width || height !== this.buffers[0].height;
    if (resized || inputW !== inputSize.x || inputH !== inputSize.y) {
      if (resized) {
        for (const buffer of this.buffers) buffer.setSize(width, height, 1);
        for (const texture of this.gradients) texture.destroy();
        this.gradients = [];
      }
      this.residual?.destroy();
      this.residual = null;
      inputSize.set(inputW, inputH);
      params.set([inputW, inputH, 1 / width, 1 / height]);
      // Motion is current minus previous NDC; depth is standard, and motion is input-size.
      params.set([-0.5, 0.5, 0, 0, 0, width, height, 0], 8);
      this.reset();
    }
    this.output.value = this.buffers[this.index];
    camera.updateWorldMatrix(true, false);
    this.projection.copy(camera.projectionMatrix);
    this.inverse.copy(camera.projectionMatrixInverse);
    this.relative.multiplyMatrices(this.lastView, camera.matrixWorld);
    const cut =
      Math.hypot(
        this.relative.elements[12],
        this.relative.elements[13],
        this.relative.elements[14]
      ) > 2 || this.relative.elements[10] < 0.85;
    this.relative.setPosition(0, 0, 0);
    this.skyToPrev.value
      .multiplyMatrices(this.lastProjection, this.relative)
      .multiply(this.inverse);
    const valid = this.lastGain !== 0 && !cut;
    let vdx = 0;
    let vdy = 0;
    if (valid) {
      // Screen-centre shift; w = relative.elements[10] >= 0.85 since there was no cut.
      const e = this.skyToPrev.value.elements;
      const rw = e[11] + e[15];
      vdx = -((e[8] + e[12]) / rw) * 0.5 * width;
      vdy = ((e[9] + e[13]) / rw) * 0.5 * height;
    }
    if (Math.hypot(vdx, vdy) < 0.25) {
      this.phaseBaseX = 0;
      this.phaseBaseY = 0;
    } else {
      this.phaseBaseX = (this.phaseBaseX + vdx * (inputW / width)) % 1;
      this.phaseBaseY = (this.phaseBaseY + vdy * (inputH / height)) % 1;
    }
    const j = jitter[this.sample];
    this.sample = (this.sample + 1) % PHASES;
    const sx = j.x + this.phaseBaseX;
    const sy = j.y + this.phaseBaseY;
    const jx = sx - Math.floor(sx + 0.5);
    const jy = sy - Math.floor(sy + 0.5);
    params.set([jx, jy, this.lastGain ? gain / this.lastGain : 1, valid ? 1 : 0], 4);
    this.jitter.value.set(jx / inputW, jy / inputH);
    this.lens.value.set(camera.near, camera.far, 0, 0);
    this.lastView.copy(camera.matrixWorldInverse);
    this.lastProjection.copy(this.projection);
    this.lastGain = gain;
    this.index = 1 - this.index;
    // Translate clip XY by jitter * clip W. Unlike setViewOffset this preserves
    // aspect, film shift and authored sub-frusta; velocity stays unjittered.
    velocity.setProjectionMatrix(this.projection);
    camera.projectionMatrix.elements[8] += (2 * jx) / inputW;
    camera.projectionMatrix.elements[9] -= (2 * jy) / inputH;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }

  end(): void {
    velocity.setProjectionMatrix(null);
    this.camera.projectionMatrix.copy(this.projection);
    this.camera.projectionMatrixInverse.copy(this.inverse);
  }

  /** Runs JetSR between the world pass and everything that reads `output`. */
  dispatch(renderer: Renderer): void {
    const { backend } = renderer;
    const { inputSize, buffers, index, params } = this;
    const { width, height } = buffers[0];
    const kernels = (this.kernels ??= createKernels(backend.device));
    const { device } = kernels;
    const storage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    this.residual ??= device.createTexture({
      label: 'JetSR residual',
      size: [inputSize.x, inputSize.y],
      format: 'rgba16float',
      usage: storage,
    });
    if (!this.gradients.length) {
      this.gradients = buffers.map((): GPUTexture =>
        device.createTexture({
          label: 'JetSR gradients',
          size: [width, height],
          format: 'r32uint',
          usage: storage,
        })
      );
    }
    const view = (texture: object): GPUTextureView => backend.get(texture).texture!.createView();
    for (const buffer of buffers) renderer.initTexture(buffer);
    device.queue.writeBuffer(kernels.params, 0, params);
    // `begin` has already advanced the index to next frame's target.
    const resources: GPUBindingResource[] = [
      { buffer: kernels.params },
      view(this.beauty.value),
      view(this.motion.value),
      view(buffers[index]),
      this.gradients[index].createView(),
      kernels.point,
      view(this.depth.value),
      this.residual.createView(),
      kernels.linear,
      kernels.unused.createView(),
      view(buffers[1 - index]),
      this.gradients[1 - index].createView(),
      this.residual.createView(),
    ];
    const encoder = device.createCommandEncoder({ label: 'JetSR' });
    const run = (
      pipeline: GPUComputePipeline,
      bindings: readonly number[],
      w: number,
      h: number
    ): void => {
      const pass = encoder.beginComputePass({ label: pipeline.label });
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: bindings.map((binding): GPUBindGroupEntry => ({
            binding,
            resource: resources[binding],
          })),
        })
      );
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
      pass.end();
    };
    run(kernels.residual, RESIDUAL_BINDINGS, inputSize.x, inputSize.y);
    run(kernels.resolve, RESOLVE_BINDINGS, width, height);
    device.queue.submit([encoder.finish()]);
  }

  dispose(): void {
    for (const texture of [...this.gradients, this.residual]) texture?.destroy();
    for (const buffer of this.buffers) buffer.dispose();
    this.kernels?.params.destroy();
    this.kernels?.unused.destroy();
  }
}
