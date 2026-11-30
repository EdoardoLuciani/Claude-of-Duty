// A fixed-list PCF caster pass, not a general material/scene renderer. Three is used at
// setup to read world/instance transforms. Timed draws below use only the WebGPU API.
import { BackSide, DoubleSide, FrontSide, Matrix4 } from 'three';
import type { InstancedMesh, Mesh } from 'three';

// The DOM lib types GPU devices and descriptors but omits the browser's flag namespaces.
declare global {
  const GPUBufferUsage: Readonly<
    Record<
      | 'MAP_READ'
      | 'COPY_SRC'
      | 'COPY_DST'
      | 'INDEX'
      | 'VERTEX'
      | 'UNIFORM'
      | 'STORAGE'
      | 'QUERY_RESOLVE',
      GPUBufferUsageFlags
    >
  >;
  const GPUShaderStage: Readonly<Record<'VERTEX' | 'FRAGMENT', GPUShaderStageFlags>>;
  const GPUMapMode: { readonly READ: GPUMapModeFlags };
}

export interface CascadeTarget {
  color: GPUTexture;
  depth: GPUTexture;
}
interface RawDraw {
  pipeline: GPURenderPipeline;
  vertex: GPUBuffer;
  index: GPUBuffer;
  format: GPUIndexFormat;
  start: number;
  count: number;
  base: number;
  instances: number;
}
interface RawCascade {
  camera: GPUBuffer;
  encode(pass: GPURenderPassEncoder | GPURenderBundleEncoder): void;
  bundle: GPURenderBundle[];
  desc: GPURenderPassDescriptor;
  timed: GPURenderPassDescriptor;
}
function instanced(mesh: Mesh): mesh is InstancedMesh {
  // Mesh belongs to the game's module instance, not the separately bundled probe.
  return 'isInstancedMesh' in mesh && mesh.isInstancedMesh === true;
}
export function rawCascades(
  device: GPUDevice,
  targets: CascadeTarget[],
  lists: Mesh[][],
  foliage: GPUTexture,
  anisotropy: number
): {
  render(projections: Float32Array<ArrayBuffer>[], bundle: boolean, timestamps: boolean): void;
  gpuMs(): Promise<number>;
} {
  const upload = (
    array: Float32Array | Uint16Array | Uint32Array,
    usage: GPUBufferUsageFlags
  ): GPUBuffer => {
    const b = device.createBuffer({
      size: Math.ceil(array.byteLength / 4) * 4,
      usage,
      mappedAtCreation: true,
    });
    new Uint8Array(b.getMappedRange()).set(
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
    );
    b.unmap();
    return b;
  };
  const shader = device.createShaderModule({
    code: `
    @group(0) @binding(0) var<uniform> vp: mat4x4f;
    @group(0) @binding(1) var<storage,read> models: array<mat4x4f>;
    @group(0) @binding(2) var leaves: texture_2d<f32>;
    @group(0) @binding(3) var leafSampler: sampler;
    struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
    @vertex fn solid(@location(0) p: vec3f,@builtin(instance_index) i:u32)->@builtin(position) vec4f {
      return vp*(models[i]*vec4f(p,1));
    }
    @vertex fn leaf(@location(0) p: vec3f,@location(1) uv: vec2f,@builtin(instance_index) i:u32)->Out {
      return Out(vp*(models[i]*vec4f(p,1)), vec2f(uv.x,1.-uv.y));
    }
    @fragment fn black()->@location(0) vec4f {return vec4f(0,0,0,1);}
    @fragment fn cutout(in:Out)->@location(0) vec4f {
      if(textureSample(leaves,leafSampler,in.uv).a<=0.45){discard;}
      return vec4f(0,0,0,1);
    }`,
  });
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ],
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const pipelines = new Map<string, GPURenderPipeline>();
  const first = targets[0];
  const transforms: number[] = [];
  const local = new Matrix4(),
    world = new Matrix4();
  const makeDraw = (mesh: Mesh): RawDraw => {
    const material = mesh.material;
    if (Array.isArray(material) || material.transparent)
      throw new Error('expected one opaque caster material');
    const masked = material.alphaTest !== 0;
    if (masked && (material.alphaTest !== 0.45 || mesh.userData.palette !== 'foliage'))
      throw new Error('unknown caster mask');
    const side =
      material.shadowSide ??
      (material.side === FrontSide
        ? BackSide
        : material.side === BackSide
          ? FrontSide
          : DoubleSide);
    const frontFace = (side === BackSide) !== mesh.matrixWorld.determinant() < 0 ? 'cw' : 'ccw';
    const key = `${masked}/${side}/${frontFace}`;
    let pipeline = pipelines.get(key);
    if (!pipeline) {
      pipeline = device.createRenderPipeline({
        layout: pipelineLayout,
        vertex: {
          module: shader,
          entryPoint: masked ? 'leaf' : 'solid',
          buffers: [
            {
              arrayStride: masked ? 20 : 12,
              attributes: masked
                ? [
                    { shaderLocation: 0, offset: 0, format: 'float32x3' },
                    { shaderLocation: 1, offset: 12, format: 'float32x2' },
                  ]
                : [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
            },
          ],
        },
        fragment: {
          module: shader,
          entryPoint: masked ? 'cutout' : 'black',
          targets: [{ format: first.color.format }],
        },
        primitive: { frontFace, cullMode: side === DoubleSide ? 'none' : 'back' },
        depthStencil: {
          format: first.depth.format,
          depthWriteEnabled: true,
          depthCompare: 'less-equal',
        },
      });
      pipelines.set(key, pipeline);
    }
    const geometry = mesh.geometry,
      pos = geometry.getAttribute('position'),
      uv = geometry.getAttribute('uv');
    const vertices = new Float32Array(pos.count * (masked ? 5 : 3));
    for (let i = 0, j = 0; i < pos.count; i++) {
      vertices[j++] = pos.getX(i);
      vertices[j++] = pos.getY(i);
      vertices[j++] = pos.getZ(i);
      if (masked) {
        vertices[j++] = uv.getX(i);
        vertices[j++] = uv.getY(i);
      }
    }
    const indices = geometry.index?.array;
    if (!(indices instanceof Uint16Array || indices instanceof Uint32Array))
      throw new Error('expected indexed world geometry');
    const vertex = upload(vertices, GPUBufferUsage.VERTEX),
      index = upload(indices, GPUBufferUsage.INDEX);
    const start = geometry.drawRange.start,
      count = Math.min(geometry.drawRange.count, indices.length - start);
    const base = transforms.length / 16;
    const instances = instanced(mesh) ? mesh.count : 1;
    for (let i = 0; i < instances; i++) {
      if (instanced(mesh)) {
        mesh.getMatrixAt(i, local);
        world.multiplyMatrices(mesh.matrixWorld, local);
      } else world.copy(mesh.matrixWorld);
      transforms.push(...world.elements);
    }
    return {
      pipeline,
      vertex,
      index,
      format: indices instanceof Uint16Array ? ('uint16' as const) : ('uint32' as const),
      start,
      count,
      base,
      instances,
    };
  };
  const unique = new Map(
    Array.from(new Set(lists.flat()), (mesh): [Mesh, RawDraw] => [mesh, makeDraw(mesh)])
  );
  const models = upload(new Float32Array(transforms), GPUBufferUsage.STORAGE);
  const sampler = device.createSampler({
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    maxAnisotropy: anisotropy,
  });
  const queries = device.createQuerySet({ type: 'timestamp', count: 2 * targets.length });
  const byteLength = 16 * targets.length;
  const resolve = device.createBuffer({
    size: byteLength,
    usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
  });
  const read = device.createBuffer({
    size: byteLength,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const cascades = targets.map(({ color, depth }, i): RawCascade => {
    const camera = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const group = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: camera } },
        { binding: 1, resource: { buffer: models } },
        { binding: 2, resource: foliage.createView() },
        { binding: 3, resource: sampler },
      ],
    });
    const draws = lists[i].map((m): RawDraw => unique.get(m)!);
    const encode = (pass: GPURenderPassEncoder | GPURenderBundleEncoder): void => {
      pass.setBindGroup(0, group);
      let last: GPURenderPipeline | undefined;
      for (const draw of draws) {
        if (draw.pipeline !== last) {
          pass.setPipeline(draw.pipeline);
          last = draw.pipeline;
        }
        pass.setVertexBuffer(0, draw.vertex);
        pass.setIndexBuffer(draw.index, draw.format);
        pass.drawIndexed(draw.count, draw.instances, draw.start, 0, draw.base);
      }
    };
    const encoder = device.createRenderBundleEncoder({
      colorFormats: [color.format],
      depthStencilFormat: depth.format,
    });
    encode(encoder);
    const desc: GPURenderPassDescriptor = {
      colorAttachments: [
        { view: color.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
      ],
      depthStencilAttachment: {
        view: depth.createView(),
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 1,
      },
    };
    return {
      camera,
      encode,
      bundle: [encoder.finish()],
      desc,
      timed: {
        ...desc,
        timestampWrites: {
          querySet: queries,
          beginningOfPassWriteIndex: i * 2,
          endOfPassWriteIndex: i * 2 + 1,
        },
      },
    };
  });
  return {
    render(projections: Float32Array<ArrayBuffer>[], bundle: boolean, timestamps: boolean): void {
      const encoder = device.createCommandEncoder();
      for (const [i, c] of cascades.entries()) {
        device.queue.writeBuffer(c.camera, 0, projections[i]);
        const pass = encoder.beginRenderPass(timestamps ? c.timed : c.desc);
        if (bundle) pass.executeBundles(c.bundle);
        else c.encode(pass);
        pass.end();
      }
      if (timestamps) {
        encoder.resolveQuerySet(queries, 0, targets.length * 2, resolve, 0);
        encoder.copyBufferToBuffer(resolve, 0, read, 0, byteLength);
      }
      device.queue.submit([encoder.finish()]);
    },
    async gpuMs(): Promise<number> {
      await read.mapAsync(GPUMapMode.READ);
      const ns = new BigUint64Array(read.getMappedRange());
      let sum = 0;
      for (let i = 0; i < ns.length; i += 2) sum += Number(ns[i + 1] - ns[i]);
      read.unmap();
      return sum / 1e6;
    },
  };
}
