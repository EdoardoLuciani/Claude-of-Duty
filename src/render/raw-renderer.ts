import {
  BackSide,
  Box3,
  Color,
  CompressedArrayTexture,
  DoubleSide,
  Frustum,
  Matrix4,
  PointLight,
  SpotLight,
  Vector3,
  WebGPUCoordinateSystem,
} from 'three';
import type {
  BufferAttribute,
  BufferGeometry,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Material,
  Mesh,
  Object3D,
  PerspectiveCamera,
  Texture,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import type { Renderer } from 'three/webgpu';

import type { EngineContext } from '../core/context.ts';
import { isInstancedMesh, isMesh, isSkinnedMesh } from '../core/three-guards.ts';
import type { ParticleLayer } from '../fx/particles.ts';
import { ADDITIVE_LUMINANCE_UNIT } from '../fx/particles.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import SHADER from './raw.wgsl';
import { type SkyTransfer, VOLUME_LIGHT } from './sky-transfer.ts';

/**
 * Experiment (`?raw=1`): the game's picture from plain WebGPU. Three still loads the assets and
 * owns the scene tree; this reads its final transforms and draws everything in one submit.
 * All geometry shares one vertex format in one pair of buffers, and all surfaces one shader.
 */

const SAMPLES = 4;
const DEPTH: GPUTextureFormat = 'depth32float';
const SHADOW: GPUTextureFormat = 'depth16unorm';
/** The static sun map covers the playable town once; the near one follows the camera. */
const SUN = { size: 4096, half: 90, depth: 250 };
const NEAR_SUN = { size: 1024, half: 24, depth: 60 };
/** Merged world meshes are cut along one grid of squares, so unseen ones can be skipped. */
const CELL = 16;
/** Squares per side; the scenery outside the town falls into the outermost ones. */
const GRID = 12;

const MAX = { lamps: 24, materials: 256, objects: 1024, bones: 4096 };
const FRAME_FLOATS = 96 + 12 + MAX.lamps * 12;
const MATERIAL_FLOATS = 20;
const OBJECT_FLOATS = 36;
/** Bytes per vertex besides its position: normal, uv, masks, joints, weights. */
const DETAIL = 24;
/** Room for geometry that first appears during play. */
const SPARE_VERTICES = 400_000;

const align = (bytes: number): number => Math.ceil(bytes / 256) * 256;
const MATERIALS_AT = align(FRAME_FLOATS * 4);
const OBJECTS_AT = MATERIALS_AT + align(MAX.materials * MATERIAL_FLOATS * 4);
const FRAME_BYTES = OBJECTS_AT + align(MAX.objects * OBJECT_FLOATS * 4);

interface Shape {
  base: number;
  first: number;
  count: number;
}
interface Surface {
  index: number;
  material: Material;
  group: GPUBindGroup;
  pipeline: GPURenderPipeline;
  cutout: boolean;
  glass: boolean;
}
/** One mesh's triangles in one square. */
interface Chunk {
  cell: number;
  first: number;
  count: number;
}
interface StaticMesh {
  object: number;
  base: number;
  surface: Surface;
  chunks: Chunk[];
  /** This frame's visible index ranges: start and length pairs. */
  ranges: number[];
  casts: boolean;
}
interface Draw {
  shape: Shape;
  surface: Surface;
  object: number;
  instances: number;
  view: boolean;
}

type Attribute = BufferAttribute | InterleavedBufferAttribute;
const LIMITS = new Map<unknown, number>([
  [Int8Array, 127],
  [Uint8Array, 255],
  [Int16Array, 32767],
  [Uint16Array, 65535],
]);
/** Copy an attribute out of whatever layout it was loaded in. */
function unpack(
  attribute: Attribute | undefined,
  write: (vertex: number, component: number, value: number) => void
): void {
  if (!attribute) return;
  const interleaved = 'data' in attribute;
  const array = interleaved ? attribute.data.array : attribute.array;
  const stride = interleaved ? attribute.data.stride : attribute.itemSize;
  const offset = interleaved ? attribute.offset : 0;
  const scale = attribute.normalized ? 1 / (LIMITS.get(array.constructor) ?? 1) : 1;
  for (let v = 0; v < attribute.count; v++)
    for (let c = 0; c < attribute.itemSize; c++)
      write(v, c, array[v * stride + offset + c] * scale);
}

/** Uploads what changed in an array that game code keeps writing. */
class Stream {
  readonly buffer: GPUBuffer;
  private version = -1;
  constructor(
    private readonly device: GPUDevice,
    private readonly source: Pick<
      InterleavedBuffer,
      'array' | 'version' | 'updateRanges' | 'clearUpdateRanges'
    >
  ) {
    this.buffer = device.createBuffer({
      size: source.array.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
  }
  flush(): void {
    const { source } = this;
    if (this.version === source.version) return;
    const { array } = source;
    if (!(array instanceof Float32Array)) throw new Error('[raw] streams hold floats');
    if (this.version < 0 || !source.updateRanges.length)
      this.device.queue.writeBuffer(this.buffer, 0, array);
    else
      for (const { start, count } of source.updateRanges)
        this.device.queue.writeBuffer(this.buffer, start * 4, array, start, count);
    source.clearUpdateRanges();
    this.version = source.version;
  }
}

const VERTEX_BUFFERS: GPUVertexBufferLayout[] = [
  { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
  {
    arrayStride: DETAIL,
    attributes: [
      { shaderLocation: 1, offset: 0, format: 'snorm8x4' },
      { shaderLocation: 2, offset: 4, format: 'float32x2' },
      { shaderLocation: 3, offset: 12, format: 'unorm8x4' },
      { shaderLocation: 4, offset: 16, format: 'uint8x4' },
      { shaderLocation: 5, offset: 20, format: 'unorm8x4' },
    ],
  },
];
const DECAL_BUFFERS = (['float32x3', 'float32x3', 'float32x2', 'float32x4'] as const).map(
  (format, shaderLocation): GPUVertexBufferLayout => ({
    arrayStride: Number(format.at(-1)) * 4,
    attributes: [{ shaderLocation, offset: 0, format }],
  })
);
const SPRITE_BUFFERS: GPUVertexBufferLayout[] = [
  {
    arrayStride: 128,
    stepMode: 'instance',
    attributes: Array.from({ length: 8 }, (_, i) => ({
      shaderLocation: i,
      offset: i * 16,
      format: 'float32x4' as const,
    })),
  },
];
const over: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
};
const add: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one' },
  alpha: { srcFactor: 'zero', dstFactor: 'one' },
};

const _a = new Matrix4();
const _b = new Matrix4();
const _v = new Vector3();
const _w = new Vector3();
const _color = new Color();
const UP = new Vector3(0, 1, 0);

export class RawRenderer {
  exposure = 1;
  private readonly device: GPUDevice;
  private readonly canvas: GPUCanvasContext;
  private readonly format: GPUTextureFormat;
  private readonly module: GPUShaderModule;
  private readonly frameLayout: GPUBindGroupLayout;
  private readonly mapLayout: GPUBindGroupLayout;
  private readonly layout: GPUPipelineLayout;
  private readonly sunLayout: GPUPipelineLayout;
  private readonly frameGroup: GPUBindGroup;
  private readonly sunGroup: GPUBindGroup;
  private readonly white: GPUTextureView;
  private readonly flat: GPUTextureView;

  private readonly positions: GPUBuffer;
  private readonly details: GPUBuffer;
  private readonly indices: GPUBuffer;
  private vertexEnd = 0;
  private indexEnd = 0;
  private readonly shapes = new Map<BufferGeometry, Shape>();

  private readonly data = new ArrayBuffer(FRAME_BYTES);
  private readonly frame = new Float32Array(this.data, 0, FRAME_FLOATS);
  private readonly table = new Float32Array(this.data, MATERIALS_AT, MAX.materials * 20);
  private readonly objects = new Float32Array(this.data, OBJECTS_AT, MAX.objects * OBJECT_FLOATS);
  private readonly objectWords = new Uint32Array(
    this.data,
    OBJECTS_AT,
    MAX.objects * OBJECT_FLOATS
  );
  private readonly boneData = new Float32Array(MAX.bones * 16);
  private readonly uniforms: GPUBuffer;
  private readonly bones: GPUBuffer;
  private objectEnd = 0;
  private boneEnd = 0;
  private lamps = 0;

  private readonly pipelines = new Map<string, GPURenderPipeline>();
  private readonly surfaces = new Map<Material, Surface>();
  private readonly statics: StaticMesh[] = [];
  private readonly staticMeshes = new Set<Object3D>();
  private readonly staticObjects: number;
  private readonly draws: Draw[] = [];
  private drawEnd = 0;

  private readonly skyPipeline: GPURenderPipeline;
  private readonly depthPipeline: GPURenderPipeline;
  private readonly sunPipeline: GPURenderPipeline;
  private readonly cutoutSunPipeline: GPURenderPipeline;
  private readonly nearSunPipeline: GPURenderPipeline;
  private readonly sunMap: GPUTextureView;
  private readonly nearSunMap: GPUTextureView;
  private readonly sunDrawn = new Vector3();
  private readonly frustum = new Frustum();
  private readonly cells = Array.from({ length: GRID * GRID }, (): Box3 => new Box3());
  private readonly seen = new Uint8Array(GRID * GRID);

  private readonly decals: { streams: Stream[]; group: GPUBindGroup; pipeline: GPURenderPipeline };
  private readonly sprites: Array<{
    layer: ParticleLayer;
    stream: Stream;
    group: GPUBindGroup;
    pipeline: GPURenderPipeline;
    view: boolean;
  }>;
  private color: GPUTexture | null = null;
  private depth: GPUTexture | null = null;
  /** Lay down world depth first, so each pixel is shaded about once. */
  prepass = true;

  constructor(
    private readonly three: Renderer,
    private readonly ctx: EngineContext,
    world: ReadonlyArray<{ mesh: Mesh<BufferGeometry, Material> }>,
    transfer: SkyTransfer
  ) {
    const device = (this.device = three.backend.device);
    this.canvas = three.domElement.getContext('webgpu')!;
    this.format = this.canvas.getCurrentTexture().format;
    this.module = device.createShaderModule({ code: VOLUME_LIGHT + SHADER });

    const buffer = (size: number, usage: number): GPUBuffer =>
      device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
    let vertices = SPARE_VERTICES;
    let indices = SPARE_VERTICES * 3;
    const counted = new Set<BufferGeometry>();
    for (const scene of [ctx.scene, ctx.viewScene])
      scene.traverse((object): void => {
        if (!isMesh(object) || counted.has(object.geometry)) return;
        counted.add(object.geometry);
        vertices += object.geometry.getAttribute('position').count;
        indices += object.geometry.index?.count ?? 0;
      });
    this.positions = buffer(vertices * 12, GPUBufferUsage.VERTEX);
    this.details = buffer(vertices * DETAIL, GPUBufferUsage.VERTEX);
    this.indices = buffer(indices * 4, GPUBufferUsage.INDEX);
    this.uniforms = buffer(FRAME_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.STORAGE);
    this.bones = buffer(this.boneData.byteLength, GPUBufferUsage.STORAGE);

    const shadowMap = (size: number): GPUTextureView =>
      device
        .createTexture({
          size: [size, size],
          format: SHADOW,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        })
        .createView();
    this.sunMap = shadowMap(SUN.size);
    this.nearSunMap = shadowMap(NEAR_SUN.size);
    const pixel = (...rgba: number[]): GPUTextureView => {
      const texture = device.createTexture({
        size: [1, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture({ texture }, new Uint8Array(rgba), {}, [1, 1]);
      return texture.createView({ dimension: '2d-array' });
    };
    this.white = pixel(255, 255, 255, 255);
    this.flat = pixel(128, 128, 255, 255);

    const both = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const sceneEntries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: both, buffer: { type: 'uniform' } },
      { binding: 1, visibility: both, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: both, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: both, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: both, sampler: {} },
    ];
    this.frameLayout = device.createBindGroupLayout({
      entries: [
        ...sceneEntries,
        { binding: 5, visibility: both, sampler: {} },
        { binding: 6, visibility: both, sampler: { type: 'comparison' } },
        { binding: 7, visibility: both, texture: { sampleType: 'depth' } },
        { binding: 8, visibility: both, texture: { sampleType: 'depth' } },
        { binding: 9, visibility: both, texture: {} },
        { binding: 10, visibility: both, texture: { viewDimension: '3d' } },
        { binding: 11, visibility: both, texture: { viewDimension: '3d', sampleType: 'uint' } },
      ],
    });
    // The sun passes write the maps that the full group reads.
    const sunFrameLayout = device.createBindGroupLayout({ entries: sceneEntries });
    this.mapLayout = device.createBindGroupLayout({
      entries: [0, 1, 2].map((binding) => ({
        binding,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { viewDimension: '2d-array' as const },
      })),
    });
    this.layout = device.createPipelineLayout({
      bindGroupLayouts: [this.frameLayout, this.mapLayout],
    });
    this.sunLayout = device.createPipelineLayout({
      bindGroupLayouts: [sunFrameLayout, this.mapLayout],
    });
    const scene: GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: this.uniforms, size: FRAME_FLOATS * 4 } },
      {
        binding: 1,
        resource: { buffer: this.uniforms, offset: MATERIALS_AT, size: OBJECTS_AT - MATERIALS_AT },
      },
      { binding: 2, resource: { buffer: this.uniforms, offset: OBJECTS_AT } },
      { binding: 3, resource: { buffer: this.bones } },
      {
        binding: 4,
        resource: device.createSampler({
          addressModeU: 'repeat',
          addressModeV: 'repeat',
          magFilter: 'linear',
          minFilter: 'linear',
          mipmapFilter: 'linear',
          maxAnisotropy: ctx.config.q.anisotropy,
        }),
      },
    ];
    this.sunGroup = device.createBindGroup({ layout: sunFrameLayout, entries: scene });
    this.frameGroup = device.createBindGroup({
      layout: this.frameLayout,
      entries: [
        ...scene,
        {
          binding: 5,
          resource: device.createSampler({
            addressModeU: 'repeat',
            magFilter: 'linear',
            minFilter: 'linear',
            mipmapFilter: 'linear',
          }),
        },
        {
          binding: 6,
          resource: device.createSampler({
            compare: 'less',
            magFilter: 'linear',
            minFilter: 'linear',
          }),
        },
        { binding: 7, resource: this.sunMap },
        { binding: 8, resource: this.nearSunMap },
        { binding: 9, resource: this.view(ctx.get('sky').envEquirect.texture) },
        { binding: 10, resource: this.view(transfer.light) },
        { binding: 11, resource: this.view(transfer.reach) },
      ],
    });
    this.frame.set(transfer.inverse.value.elements, 80);

    this.skyPipeline = this.pipeline('skyVertex', 'skyFragment', { write: false });
    this.depthPipeline = this.pipeline('depthVertex', 'depthFragment', {
      buffers: VERTEX_BUFFERS.slice(0, 1),
    });
    this.sunPipeline = this.sunPass('sunVertex', false);
    this.cutoutSunPipeline = this.sunPass('sunVertex', true);
    this.nearSunPipeline = this.sunPass('nearSunVertex', false);

    for (const { mesh } of world) this.addStatic(mesh);
    this.staticObjects = this.objectEnd;

    const fx = ctx.get('fx');
    const { material } = fx.decals;
    this.decals = {
      streams: fx.decals._attributes.map((stream): Stream => new Stream(device, stream)),
      group: this.maps(material.map),
      pipeline: this.pipeline('decalVertex', 'decalFragment', {
        buffers: DECAL_BUFFERS,
        blend: over,
        write: false,
      }),
    };
    const sprite = (
      layer: ParticleLayer,
      glows: boolean,
      view: boolean
    ): RawRenderer['sprites'][number] => ({
      layer,
      stream: new Stream(device, layer.ibuf),
      group: this.maps(layer.uniforms.uSprite.value),
      pipeline: this.pipeline(
        view ? 'viewSpriteVertex' : 'spriteVertex',
        glows ? 'glow' : 'smoke',
        { buffers: SPRITE_BUFFERS, blend: glows ? add : over, write: false, strip: true }
      ),
      view,
    });
    this.sprites = [
      sprite(fx.motes, false, false),
      sprite(fx.lit, false, false),
      sprite(fx.add, true, false),
      sprite(fx.viewLit, false, true),
      sprite(fx.viewAdd, true, true),
    ];
  }

  private view(texture: Texture, dimension?: '2d-array'): GPUTextureView {
    if (!this.three.backend.get(texture).texture) this.three.initTexture(texture);
    return this.three.backend.get(texture).texture!.createView({ ...(dimension && { dimension }) });
  }

  private maps(
    color: Texture | null | undefined,
    normal?: Texture | null,
    surface?: Texture | null
  ): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.mapLayout,
      entries: [
        { binding: 0, resource: color ? this.view(color, '2d-array') : this.white },
        { binding: 1, resource: normal ? this.view(normal, '2d-array') : this.flat },
        { binding: 2, resource: surface ? this.view(surface, '2d-array') : this.white },
      ],
    });
  }

  private pipeline(
    vertex: string,
    fragment: string,
    options: {
      buffers?: GPUVertexBufferLayout[];
      blend?: GPUBlendState;
      write?: boolean;
      strip?: boolean;
      cullMode?: GPUCullMode;
      cutout?: boolean;
    }
  ): GPURenderPipeline {
    const { blend, strip, cullMode = 'none', cutout } = options;
    const constants: Record<string, number> =
      fragment === 'glow'
        ? { glowUnit: ADDITIVE_LUMINANCE_UNIT / SCENE_LUX }
        : cutout
          ? { cutout: 1 }
          : {};
    return this.device.createRenderPipeline({
      layout: this.layout,
      vertex: { module: this.module, entryPoint: vertex, buffers: options.buffers ?? [] },
      fragment: {
        module: this.module,
        entryPoint: fragment,
        constants,
        targets: [
          {
            format: this.format,
            ...(blend && { blend }),
            writeMask: fragment === 'depthFragment' ? 0 : 15,
          },
        ],
      },
      primitive: { topology: strip ? 'triangle-strip' : 'triangle-list', cullMode },
      // Reversed depth keeps precision far away.
      depthStencil: {
        format: DEPTH,
        depthWriteEnabled: options.write ?? true,
        depthCompare: 'greater-equal',
      },
      multisample: { count: SAMPLES },
    });
  }

  private sunPass(vertex: string, cutout: boolean): GPURenderPipeline {
    return this.device.createRenderPipeline({
      layout: this.sunLayout,
      vertex: { module: this.module, entryPoint: vertex, buffers: VERTEX_BUFFERS },
      ...(cutout && { fragment: { module: this.module, entryPoint: 'sunCutout', targets: [] } }),
      primitive: {},
      depthStencil: {
        format: SHADOW,
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 2,
        depthBiasSlopeScale: 2,
      },
    });
  }

  /** Append a geometry to the shared buffers; `indices` replaces its own triangle order. */
  private shape(geometry: BufferGeometry, indices?: Uint32Array<ArrayBuffer>): Shape {
    const known = this.shapes.get(geometry);
    if (known) return known;
    const count = geometry.getAttribute('position').count;
    const positions = new Float32Array(count * 3);
    const bytes = new ArrayBuffer(count * DETAIL);
    const signed = new Int8Array(bytes);
    const unsigned = new Uint8Array(bytes);
    const floats = new Float32Array(bytes);
    unpack(geometry.getAttribute('position'), (v, c, x): void => {
      positions[v * 3 + c] = x;
    });
    unpack(geometry.getAttribute('normal'), (v, c, x): void => {
      if (c < 3) signed[v * DETAIL + c] = Math.round(x * 127);
    });
    unpack(geometry.getAttribute('uv'), (v, c, x): void => {
      floats[(v * DETAIL) / 4 + 1 + c] = x;
    });
    unpack(geometry.getAttribute('color'), (v, c, x): void => {
      unsigned[v * DETAIL + 12 + c] = Math.round(x * 255);
    });
    unpack(geometry.getAttribute('skinIndex'), (v, c, x): void => {
      unsigned[v * DETAIL + 16 + c] = x;
    });
    unpack(geometry.getAttribute('skinWeight'), (v, c, x): void => {
      unsigned[v * DETAIL + 20 + c] = Math.round(x * 255);
    });
    const order =
      indices ??
      (geometry.index
        ? Uint32Array.from(geometry.index.array)
        : Uint32Array.from({ length: count }, (_, i) => i));
    const shape = { base: this.vertexEnd, first: this.indexEnd, count: order.length };
    const { queue } = this.device;
    queue.writeBuffer(this.positions, shape.base * 12, positions);
    queue.writeBuffer(this.details, shape.base * DETAIL, bytes);
    queue.writeBuffer(this.indices, shape.first * 4, order);
    this.vertexEnd += count;
    this.indexEnd += order.length;
    this.shapes.set(geometry, shape);
    return shape;
  }

  private surface(material: Material): Surface {
    const known = this.surfaces.get(material);
    if (known) return known;
    const index = this.surfaces.size;
    const row = this.table.subarray(index * MATERIAL_FLOATS, (index + 1) * MATERIAL_FLOATS);
    const color = (hex: number, at: number): void => {
      _color.set(hex).toArray(row, at);
    };
    row.set([1, 1, 1, 1], 0);
    row[11] = 0;
    row[15] = 1;
    row.set([material.alphaTest, material.opacity, 0, 1], 16);
    let group: GPUBindGroup;
    const world = this.ctx.get('materials').surfaces.get(material);
    if (world) {
      const { params, maps } = world;
      const layered = 'relief' in maps;
      color(params.tint, 0);
      const scale = 1 / (params.scale * maps.metres);
      row[3] = params.uvMode === 'planar' ? -scale : scale;
      row[7] = layered ? 1 : 2;
      color(params.wearColor, 8);
      row[11] = layered ? params.metalness : 1;
      color(params.dustColor, 12);
      row[18] = params.vertexMasks ? 1 : 0;
      row[19] = params.normalStrength;
      group = layered
        ? this.maps(maps.albedo, maps.relief, maps.relief)
        : this.maps(maps.albedo, maps.normal, maps.orm);
    } else if (material instanceof MeshStandardNodeMaterial) {
      material.color.toArray(row, 0);
      row[7] =
        material.map instanceof CompressedArrayTexture
          ? 4
          : material.map || material.roughnessMap
            ? 3
            : 0;
      row[11] = material.metalness;
      row[15] = material.roughness;
      group = this.maps(material.map, material.normalMap, material.roughnessMap);
    } else {
      group = this.maps(null);
    }
    const glass = material.transparent;
    const cutout = !glass && material.alphaTest > 0;
    const cullMode =
      material.side === DoubleSide ? 'none' : material.side === BackSide ? 'front' : 'back';
    if (glass) row[17] = Math.min(row[17], 0.35);
    const key = `${cullMode}/${cutout}/${glass}`;
    const pipeline = this.pipelines.getOrInsertComputed(key, () =>
      this.pipeline('surfaceVertex', 'surface', {
        buffers: VERTEX_BUFFERS,
        cullMode,
        cutout,
        ...(glass && { blend: over, write: false }),
      })
    );
    const surface = { index, material, group, pipeline, cutout, glass };
    this.surfaces.set(material, surface);
    return surface;
  }

  /** Reserve an object slot; instances take consecutive ones. */
  private object(model: Matrix4, surface: Surface, view: boolean): number {
    const index = this.objectEnd++;
    const at = index * OBJECT_FLOATS;
    model.toArray(this.objects, at);
    this.objectWords[at + 32] = surface.index;
    this.objectWords[at + 34] = 0;
    this.objectWords[at + 35] = view ? 1 : 0;
    return index;
  }

  /** Cut a merged world mesh into squares, keeping each square's triangles together. */
  private addStatic(mesh: Mesh<BufferGeometry, Material>): void {
    this.staticMeshes.add(mesh);
    const source = mesh.geometry.index!.array;
    const position = mesh.geometry.getAttribute('position');
    const square = (x: number): number =>
      Math.min(GRID - 1, Math.max(0, Math.floor(x / CELL) + GRID / 2));
    const cells = Array.from({ length: GRID * GRID }, (): number[] => []);
    for (let t = 0; t < source.length; t += 3) {
      _v.fromBufferAttribute(position, source[t]).applyMatrix4(mesh.matrixWorld);
      cells[square(_v.x) + square(_v.z) * GRID].push(t);
    }
    const order = new Uint32Array(source.length);
    const chunks: Chunk[] = [];
    let at = 0;
    for (const [cell, triangles] of cells.entries()) {
      if (!triangles.length) continue;
      chunks.push({ cell, first: at, count: triangles.length * 3 });
      for (const t of triangles)
        for (let k = 0; k < 3; k++) {
          const index = source[t + k];
          _v.fromBufferAttribute(position, index).applyMatrix4(mesh.matrixWorld);
          this.cells[cell].expandByPoint(_v);
          order[at++] = index;
        }
    }
    const shape = this.shape(mesh.geometry, order);
    for (const chunk of chunks) chunk.first += shape.first;
    const surface = this.surface(mesh.material);
    this.statics.push({
      object: this.object(mesh.matrixWorld, surface, false),
      base: shape.base,
      surface,
      chunks,
      ranges: [],
      casts: mesh.castShadow && !surface.glass,
    });
  }

  /** Everything that can move: soldiers, weapons, shells, lamps. */
  private gather(object: Object3D, view: boolean): void {
    if (!object.visible) return;
    if (isMesh(object)) {
      if (!this.staticMeshes.has(object)) this.gatherMesh(object, view);
    } else if (!view && (object instanceof PointLight || object instanceof SpotLight)) {
      this.gatherLamp(object);
    }
    for (const child of object.children) this.gather(child, view);
  }

  private gatherMesh(mesh: Mesh, view: boolean): void {
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    // Sprites, decals, sky and blob shadows have their own pass or none.
    if (!material.visible || !(material instanceof MeshStandardNodeMaterial)) return;
    if (mesh === this.ctx.get('fx').decals.mesh) return;
    const surface = this.surface(material);
    const shape = this.shape(mesh.geometry);
    let instances = 1;
    let object: number;
    if (isInstancedMesh(mesh)) {
      instances = Math.min(mesh.count, MAX.objects - this.objectEnd);
      if (instances <= 0) return;
      object = this.objectEnd;
      for (let i = 0; i < instances; i++) {
        mesh.getMatrixAt(i, _a);
        this.object(_a.premultiply(mesh.matrixWorld), surface, view);
      }
    } else if (isSkinnedMesh(mesh)) {
      const { skeleton } = mesh;
      skeleton.update();
      object = this.object(
        _a.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse),
        surface,
        view
      );
      const at = object * OBJECT_FLOATS;
      mesh.bindMatrix.toArray(this.objects, at + 16);
      this.objectWords[at + 33] = this.boneEnd;
      this.objectWords[at + 34] = 1;
      const count = skeleton.bones.length * 16;
      const matrices = skeleton.boneMatrices!;
      for (let i = 0, to = this.boneEnd * 16; i < count; i++) this.boneData[to + i] = matrices[i];
      this.boneEnd += skeleton.bones.length;
    } else object = this.object(mesh.matrixWorld, surface, view);

    const draw = (this.draws[this.drawEnd++] ??= { shape, surface, object, instances, view });
    draw.shape = shape;
    draw.surface = surface;
    draw.object = object;
    draw.instances = instances;
    draw.view = view;
  }

  private gatherLamp(light: PointLight | SpotLight): void {
    if (light.intensity * this.exposure < 0.005 || this.lamps >= MAX.lamps) return;
    const { frame } = this;
    const at = 108 + this.lamps++ * 12;
    _v.setFromMatrixPosition(light.matrixWorld).toArray(frame, at);
    frame[at + 3] = light.distance || 40;
    frame[at + 4] = light.color.r * light.intensity;
    frame[at + 5] = light.color.g * light.intensity;
    frame[at + 6] = light.color.b * light.intensity;
    frame[at + 7] = -3; // any direction
    if (light instanceof SpotLight) {
      frame[at + 7] = Math.cos(light.angle);
      _w.setFromMatrixPosition(light.target.matrixWorld)
        .sub(_v)
        .normalize()
        .toArray(frame, at + 8);
    }
    const ceiling: unknown = light.userData.ceiling;
    frame[at + 11] = typeof ceiling === 'number' ? ceiling : 1e4;
  }

  private camera(camera: PerspectiveCamera, at: number): void {
    const e = _a.copy(camera.projectionMatrix).elements;
    for (let i = 2; i < 16; i += 4) e[i] = e[i + 1] - e[i]; // reversed depth
    _a.multiply(camera.matrixWorldInverse).toArray(this.frame, at);
  }

  /** A sun map's world-to-clip matrix, moved in whole texels so its edges do not crawl. */
  private sunCamera(center: Vector3, map: typeof SUN, at: number): void {
    const sun = this.ctx.get('sky').keyDirection;
    _b.identity()
      .lookAt(sun, _w.set(0, 0, 0), UP)
      .transpose(); // world to light
    _v.copy(center).applyMatrix4(_b);
    const texel = (map.half * 2) / map.size;
    _a.makeScale(1 / map.half, 1 / map.half, -0.5 / map.depth);
    _a.setPosition(
      (-Math.round(_v.x / texel) * texel) / map.half,
      (-Math.round(_v.y / texel) * texel) / map.half,
      0.5 + (0.5 * _v.z) / map.depth
    );
    _a.multiply(_b).toArray(this.frame, at);
  }

  private geometry(pass: GPURenderPassEncoder): void {
    pass.setVertexBuffer(0, this.positions);
    pass.setVertexBuffer(1, this.details);
    pass.setIndexBuffer(this.indices, 'uint32');
  }

  /** Find the squares in view, joining neighbours into one range. */
  private cull(): void {
    for (const [i, box] of this.cells.entries())
      this.seen[i] = !box.isEmpty() && this.frustum.intersectsBox(box) ? 1 : 0;
    for (const { chunks, ranges } of this.statics) {
      ranges.length = 0;
      for (const { cell, first, count } of chunks) {
        if (!this.seen[cell]) continue;
        const last = ranges.length - 2;
        if (last >= 0 && ranges[last] + ranges[last + 1] === first) ranges[last + 1] += count;
        else ranges.push(first, count);
      }
    }
  }

  private drawStatic(pass: GPURenderPassEncoder, { ranges, base, object }: StaticMesh): void {
    for (let i = 0; i < ranges.length; i += 2)
      pass.drawIndexed(ranges[i + 1], 1, ranges[i], base, object);
  }

  private drawMoving(pass: GPURenderPassEncoder, view: boolean, glass: boolean): void {
    for (let i = 0; i < this.drawEnd; i++) {
      const { shape, surface, object, instances, view: first } = this.draws[i];
      if (first !== view || surface.glass !== glass) continue;
      pass.setPipeline(surface.pipeline);
      pass.setBindGroup(1, surface.group);
      pass.drawIndexed(shape.count, instances, shape.first, shape.base, object);
    }
  }

  render(): void {
    const { ctx, frame, device } = this;
    const { camera, viewCamera } = ctx;
    const sky = ctx.get('sky');
    const sun = sky.keyDirection;
    const light = sky.keyLight;
    // Rough daylight exposure; indoors does not adapt yet.
    this.exposure = Math.min(200, 0.95 / (0.22 * light.intensity + 0.002));

    this.objectEnd = this.staticObjects;
    this.boneEnd = this.drawEnd = this.lamps = 0;
    camera.updateMatrixWorld();
    viewCamera.updateMatrixWorld();
    this.gather(ctx.scene, false);
    this.gather(ctx.viewScene, true);

    this.camera(camera, 0);
    this.frustum.setFromProjectionMatrix(
      _b.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      WebGPUCoordinateSystem
    );
    this.cull();
    _a.fromArray(frame, 0).invert().toArray(frame, 64);
    this.camera(viewCamera, 16);
    const eye = _w.setFromMatrixPosition(camera.matrixWorld);
    eye.toArray(frame, 96);
    frame[99] = this.exposure;
    this.sunCamera(eye.clone(), NEAR_SUN, 48);
    sun.toArray(frame, 100);
    frame[103] = this.lamps;
    frame[104] = light.color.r * light.intensity;
    frame[105] = light.color.g * light.intensity;
    frame[106] = light.color.b * light.intensity;
    frame[107] = ctx.get('fx').lit.uniforms.uTime.value;
    // The town does not move, so its shadows only follow the sun.
    const redrawSun = sun.dot(this.sunDrawn) < 0.9999985;
    if (redrawSun) {
      this.sunDrawn.copy(sun);
      this.sunCamera(new Vector3(), SUN, 32);
    }
    for (const { index, material } of this.surfaces.values())
      if (material instanceof MeshStandardNodeMaterial) {
        const at = index * MATERIAL_FLOATS + 4;
        const { emissive, emissiveIntensity } = material;
        this.table[at] = emissive.r * emissiveIntensity;
        this.table[at + 1] = emissive.g * emissiveIntensity;
        this.table[at + 2] = emissive.b * emissiveIntensity;
      }

    device.queue.writeBuffer(
      this.uniforms,
      0,
      this.data,
      0,
      OBJECTS_AT + this.objectEnd * OBJECT_FLOATS * 4
    );
    if (this.boneEnd) device.queue.writeBuffer(this.bones, 0, this.boneData, 0, this.boneEnd * 16);
    for (const { stream } of this.sprites) stream.flush();
    for (const stream of this.decals.streams) stream.flush();

    const encoder = device.createCommandEncoder({ label: 'raw frame' });
    if (redrawSun) this.encodeSun(encoder);
    this.encodeNearSun(encoder);
    this.encodeWorld(encoder);
    device.queue.submit([encoder.finish()]);
  }

  private sunTarget(
    encoder: GPUCommandEncoder,
    label: string,
    view: GPUTextureView
  ): GPURenderPassEncoder {
    const pass = encoder.beginRenderPass({
      label,
      colorAttachments: [],
      depthStencilAttachment: {
        view,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 1,
      },
    });
    this.geometry(pass);
    pass.setBindGroup(0, this.sunGroup);
    return pass;
  }

  private encodeSun(encoder: GPUCommandEncoder): void {
    const pass = this.sunTarget(encoder, 'raw sun', this.sunMap);
    for (const { surface, casts, chunks, base, object } of this.statics) {
      if (!casts) continue;
      const [{ first }] = chunks;
      const count = chunks.reduce((sum, chunk) => sum + chunk.count, 0);
      pass.setPipeline(surface.cutout ? this.cutoutSunPipeline : this.sunPipeline);
      pass.setBindGroup(1, surface.group);
      pass.drawIndexed(count, 1, first, base, object);
    }
    pass.end();
  }

  private encodeNearSun(encoder: GPUCommandEncoder): void {
    const pass = this.sunTarget(encoder, 'raw near sun', this.nearSunMap);
    pass.setPipeline(this.nearSunPipeline);
    for (let i = 0; i < this.drawEnd; i++) {
      const { shape, object, instances, view, surface } = this.draws[i];
      if (view || surface.glass) continue;
      pass.setBindGroup(1, surface.group);
      pass.drawIndexed(shape.count, instances, shape.first, shape.base, object);
    }
    pass.end();
  }

  private encodeWorld(encoder: GPUCommandEncoder): void {
    const target = this.canvas.getCurrentTexture();
    const { width, height } = target;
    if (this.color?.width !== width || this.color.height !== height) {
      this.color?.destroy();
      this.depth?.destroy();
      const texture = (format: GPUTextureFormat): GPUTexture =>
        this.device.createTexture({
          size: [width, height],
          format,
          sampleCount: SAMPLES,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
      this.color = texture(this.format);
      this.depth = texture(DEPTH);
    }
    const pass = encoder.beginRenderPass({
      label: 'raw picture',
      colorAttachments: [
        {
          view: this.color.createView(),
          resolveTarget: target.createView(),
          loadOp: 'clear',
          storeOp: 'discard',
        },
      ],
      depthStencilAttachment: {
        view: this.depth!.createView(),
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
        depthClearValue: 0,
      },
    });
    this.geometry(pass);
    pass.setBindGroup(0, this.frameGroup);
    // The weapon owns the nearest slice of depth, so it can go first and hide what it covers.
    pass.setViewport(0, 0, width, height, 0.9, 1);
    this.drawMoving(pass, true, false);
    pass.setViewport(0, 0, width, height, 0, 0.9);
    if (this.prepass) {
      pass.setPipeline(this.depthPipeline);
      pass.setBindGroup(1, this.statics[0].surface.group);
      for (const mesh of this.statics)
        if (!mesh.surface.glass && !mesh.surface.cutout) this.drawStatic(pass, mesh);
    }
    this.drawMoving(pass, false, false);
    for (const mesh of this.statics) if (!mesh.surface.glass) this.drawSurface(pass, mesh);
    pass.setPipeline(this.skyPipeline);
    pass.setBindGroup(1, this.decals.group);
    pass.draw(3);
    this.encodeDecals(pass);
    this.geometry(pass);
    for (const mesh of this.statics) if (mesh.surface.glass) this.drawSurface(pass, mesh);
    this.drawMoving(pass, false, true);
    this.encodeSprites(pass, false);
    pass.setViewport(0, 0, width, height, 0.9, 1);
    this.geometry(pass);
    this.drawMoving(pass, true, true);
    this.encodeSprites(pass, true);
    pass.end();
  }

  private drawSurface(pass: GPURenderPassEncoder, mesh: StaticMesh): void {
    pass.setPipeline(mesh.surface.pipeline);
    pass.setBindGroup(1, mesh.surface.group);
    this.drawStatic(pass, mesh);
  }

  private encodeDecals(pass: GPURenderPassEncoder): void {
    const { mesh, geometry } = this.ctx.get('fx').decals;
    if (!mesh.visible || !geometry.drawRange.count) return;
    pass.setPipeline(this.decals.pipeline);
    this.decals.streams.forEach(({ buffer }, i): void => pass.setVertexBuffer(i, buffer));
    pass.draw(geometry.drawRange.count);
  }

  private encodeSprites(pass: GPURenderPassEncoder, first: boolean): void {
    for (const { layer, stream, group, pipeline, view } of this.sprites) {
      if (view !== first || !layer.mesh.visible || !layer.geometry.instanceCount) continue;
      pass.setPipeline(pipeline);
      pass.setBindGroup(1, group);
      pass.setVertexBuffer(0, stream.buffer);
      pass.draw(4, layer.geometry.instanceCount);
    }
  }
}
