import {
  BackSide,
  Box3,
  DoubleSide,
  Frustum,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NormalBlending,
  PointLight,
  Sphere,
  SpotLight,
  Vector3,
  WebGPUCoordinateSystem,
} from 'three';
import type {
  BufferGeometry,
  Color,
  Material,
  Mesh,
  Object3D,
  PerspectiveCamera,
  Texture,
} from 'three';
import type { Renderer } from 'three/webgpu';

import type { EngineContext } from '../core/context.ts';
import { isInstancedMesh, isMesh, isSkinnedMesh } from '../core/three-guards.ts';
import { ATLAS_COLS } from '../fx/atlas.ts';
import type { ParticleLayer } from '../fx/particles.ts';
import { ADDITIVE_LUMINANCE_UNIT } from '../fx/particles.ts';
import { SurfaceMaterial } from '../materials/surface.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { SKY_HORIZON } from '../sky/tuning.ts';
import { FLASHLIGHT, FLASHLIGHT_BEAM } from '../weapons/flashlight.ts';
import { GeometryStore, type Shape, Stream, VERTEX_BUFFERS } from './geometry.ts';
import SHADER from './scene.wgsl';
import { type SkyTransfer, VOLUME_LIGHT } from './sky-transfer.ts';
import { stains } from './stains.ts';

const SAMPLES = 4;
const DEPTH: GPUTextureFormat = 'depth32float';
/** The static sun map covers the town once; the near one follows the camera for what moves. */
const SUN = { size: 4096, half: 90, depth: 250 };
const NEAR_SUN = { size: 1024, half: 24, depth: 60 };
const TORCH = { size: 1024, near: 0.05 };
/** Merged world meshes are cut along one grid of squares, so unseen ones can be skipped. */
const CELL = 16;
/** Squares per side; the scenery outside the town falls into the outermost ones. */
const GRID = 12;
/** Room for geometry that first appears during play. */
const SPARE_VERTICES = 400_000;
/** Frames between readings of the camera's gain, which the effects cap their flashes by. */
const GAIN_INTERVAL = 16;

const MAX = { lamps: 32, materials: 256, objects: 1024, bones: 4096 };
const LAMP_FLOATS = 16;
const MATERIAL_FLOATS = 24;
const OBJECT_FLOATS = 36;
/** Offsets into `Frame`, in floats. */
const AT = {
  views: 0,
  shadowViews: 32,
  unproject: 80,
  probes: 96,
  eye: 112,
  exposure: 115,
  sun: 116,
  sunColor: 120,
  size: 124,
  lens: 128,
  scope: 140,
  reticle: 144,
  injury: 148,
  hits: 152,
  lamps: 156,
};
/** Offsets into `Material`, in floats. */
const ROW = {
  tint: 0,
  scale: 3,
  emissive: 4,
  kind: 7,
  wear: 8,
  metalness: 11,
  dust: 12,
  roughness: 15,
  cutoff: 16,
  opacity: 17,
  masks: 18,
  normal: 19,
  specular: 20,
  transmit: 21,
  blood: 22,
};
const FRAME_FLOATS = AT.lamps + MAX.lamps * LAMP_FLOATS;

const align = (bytes: number): number => Math.ceil(bytes / 256) * 256;
const MATERIALS_AT = align(FRAME_FLOATS * 4);
const OBJECTS_AT = MATERIALS_AT + align(MAX.materials * MATERIAL_FLOATS * 4);
const FRAME_BYTES = OBJECTS_AT + align(MAX.objects * OBJECT_FLOATS * 4);

/** The maps and the extra effects a surface has. */
const KIND = {
  plain: 0,
  /** Normal, roughness, then occlusion or metalness. */
  world: 1,
  /** Occlusion, roughness, metalness. */
  atlas: 2,
  /** The same, with glTF normals. */
  model: 3,
  /** Glove and sleeve in two layers. */
  arms: 4,
  cotton: 5,
  wound: 6,
};
/** The weapon's depths are above this and the world's below, so neither cuts into the other. */
const FAR_DEPTH = 0.9;
const CONSTANTS = {
  SCENE_LUX,
  ATLAS_COLS,
  FAR_DEPTH,
  LAMPS: MAX.lamps,
  GLOW: ADDITIVE_LUMINANCE_UNIT / SCENE_LUX,
  ...KIND,
};

/** Shadow maps, in the order of `Frame.shadowViews`. */
const SHADOWS = {
  sun: { view: 0, format: 'depth16unorm' },
  nearSun: { view: 1, format: 'depth16unorm' },
  torch: { view: 2, format: DEPTH },
} as const;

interface Surface {
  index: number;
  material: Material;
  group: GPUBindGroup;
  pipeline: GPURenderPipeline;
  cutout: boolean;
  blended: boolean;
}
/** One mesh's triangles in one square. */
interface Chunk {
  cell: number;
  first: number;
  count: number;
}
interface StaticMesh {
  object: number;
  shape: Shape;
  surface: Surface;
  chunks: Chunk[];
  /** Index ranges in view of the camera and of the flashlight: start and length pairs. */
  seen: number[];
  torchlit: number[];
  casts: boolean;
}
interface Draw {
  shape: Shape;
  surface: Surface;
  object: number;
  instances: number;
  first: number;
  count: number;
  casts: boolean;
  view: boolean;
}

const over: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
};
const add: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one' },
  alpha: { srcFactor: 'zero', dstFactor: 'one' },
};
const multiply: GPUBlendState = {
  color: { srcFactor: 'zero', dstFactor: 'src' },
  alpha: { srcFactor: 'zero', dstFactor: 'one' },
};

const DECAL_BUFFERS: GPUVertexBufferLayout[] = [
  {
    arrayStride: 48,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'float32x2' },
      { shaderLocation: 3, offset: 32, format: 'float32x4' },
    ],
  },
];
const SPRITE_BUFFERS: GPUVertexBufferLayout[] = [
  {
    arrayStride: 128,
    stepMode: 'instance',
    attributes: Array.from({ length: 8 }, (_, i): GPUVertexAttribute => ({
      shaderLocation: i,
      offset: i * 16,
      format: 'float32x4',
    })),
  },
];

interface PipelineOptions {
  buffers?: GPUVertexBufferLayout[];
  /** What blends does not write depth. */
  blend?: GPUBlendState;
  strip?: boolean;
  cullMode?: GPUCullMode;
  constants?: Record<string, number>;
  /** Drawn over the finished picture. */
  overlay?: boolean;
}

const _a = new Matrix4();
const _b = new Matrix4();
const _v = new Vector3();
const _w = new Vector3();
const _eye = new Vector3();
const _sphere = new Sphere();
const ORIGIN = new Vector3();
const UP = new Vector3(0, 1, 0);

/**
 * Draws the game with plain WebGPU: one upload, one submit, and one pass for the whole picture.
 * All geometry shares one vertex format in one set of buffers, and every surface one shader.
 * Three owns the scene tree and the textures; this reads their final state each frame.
 */
export class SceneRenderer {
  /** The camera's gain as last read back from the meter, a few frames late. */
  gain = 1;
  /** The reading in flight. */
  reading: Promise<void> | null = null;
  readonly stats = { draws: 0, triangles: 0 };
  private readonly device: GPUDevice;
  private readonly module: GPUShaderModule;
  private readonly mapLayout: GPUBindGroupLayout;
  private readonly layout: GPUPipelineLayout;
  private readonly shadowLayout: GPUPipelineLayout;
  private readonly frameGroup: GPUBindGroup;
  private readonly shadowGroup: GPUBindGroup;
  private readonly white: GPUTextureView;
  private readonly flat: GPUTextureView;
  private readonly geometry: GeometryStore;

  private readonly data = new ArrayBuffer(FRAME_BYTES);
  private readonly frame = new Float32Array(this.data, 0, FRAME_FLOATS);
  private readonly table = new Float32Array(
    this.data,
    MATERIALS_AT,
    MAX.materials * MATERIAL_FLOATS
  );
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
  private torch: SpotLight | null = null;

  private readonly pipelines = new Map<string, GPURenderPipeline>();
  private readonly surfaces = new Map<Material, Surface>();
  private readonly statics: StaticMesh[] = [];
  private readonly staticMeshes = new Set<Object3D>();
  private readonly staticObjects: number;
  private readonly draws: Draw[] = [];
  private drawEnd = 0;
  private readonly frustum = new Frustum();
  private readonly cells = Array.from({ length: GRID * GRID }, (): Box3 => new Box3());
  private readonly cellSeen = new Uint8Array(GRID * GRID);

  private readonly skyPipeline: GPURenderPipeline;
  private readonly depthPipeline: GPURenderPipeline;
  private readonly scopePipeline: GPURenderPipeline;
  private readonly eyePipeline: GPURenderPipeline;
  private readonly eyeGroup: GPUBindGroup;
  private readonly shadows: Record<keyof typeof SHADOWS, GPUTextureView>;
  private readonly shadowPipelines: Record<keyof typeof SHADOWS | 'cutoutSun', GPURenderPipeline>;
  private readonly sunDrawn = new Vector3();

  private readonly meterPipeline: GPUComputePipeline;
  private readonly meterLayout: GPUBindGroupLayout;
  private readonly meter: GPUBuffer;
  private readonly meterRead: GPUBuffer;
  private meterGroup: GPUBindGroup | null = null;
  private frames = 0;

  private readonly decals: { stream: Stream; group: GPUBindGroup; pipeline: GPURenderPipeline };
  private readonly sprites: Array<{
    layer: ParticleLayer;
    stream: Stream;
    group: GPUBindGroup;
    pipeline: GPURenderPipeline;
    view: boolean;
  }>;
  private color: GPUTexture | null = null;
  private depth: GPUTexture | null = null;
  private colorView: GPUTextureView | null = null;
  private depthView: GPUTextureView | null = null;

  constructor(
    private readonly three: Renderer,
    private readonly canvas: GPUCanvasContext,
    private readonly format: GPUTextureFormat,
    private readonly ctx: EngineContext,
    world: ReadonlyArray<Mesh<BufferGeometry, Material>>,
    transfer: SkyTransfer
  ) {
    const device = (this.device = three.backend.device);
    const constants = Object.entries(CONSTANTS).map(
      ([name, value]): string => `const ${name.toUpperCase()} = ${value};\n`
    );
    this.module = device.createShaderModule({
      label: 'scene',
      code: constants.join('') + VOLUME_LIGHT + SHADER,
    });

    let vertices = SPARE_VERTICES;
    let indices = SPARE_VERTICES * 3;
    const counted = new Set<BufferGeometry>();
    for (const scene of [ctx.scene, ctx.viewScene])
      scene.traverse((object): void => {
        if (!isMesh(object) || counted.has(object.geometry)) return;
        const { geometry } = object;
        counted.add(geometry);
        const { count } = geometry.getAttribute('position');
        vertices += count;
        indices += geometry.index?.count ?? count;
      });
    this.geometry = new GeometryStore(device, vertices, indices);

    const buffer = (size: number, usage: number): GPUBuffer => device.createBuffer({ size, usage });
    const { COPY_DST, COPY_SRC, MAP_READ, STORAGE, UNIFORM } = GPUBufferUsage;
    this.uniforms = buffer(FRAME_BYTES, UNIFORM | STORAGE | COPY_DST);
    this.bones = buffer(this.boneData.byteLength, STORAGE | COPY_DST);
    this.meter = buffer(4, STORAGE | COPY_SRC);
    this.meterRead = buffer(4, MAP_READ | COPY_DST);

    const shadowMap = (map: keyof typeof SHADOWS, size: number): GPUTextureView =>
      device
        .createTexture({
          size: [size, size],
          format: SHADOWS[map].format,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        })
        .createView();
    this.shadows = {
      sun: shadowMap('sun', SUN.size),
      nearSun: shadowMap('nearSun', NEAR_SUN.size),
      torch: shadowMap('torch', TORCH.size),
    };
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

    const { VERTEX, FRAGMENT, COMPUTE } = GPUShaderStage;
    const visibility = VERTEX | FRAGMENT | COMPUTE;
    const layout = (
      ...entries: Array<Omit<GPUBindGroupLayoutEntry, 'binding' | 'visibility'>>
    ): GPUBindGroupLayoutEntry[] =>
      entries.map((entry, binding): GPUBindGroupLayoutEntry => ({ binding, visibility, ...entry }));
    const linear: GPUSamplerDescriptor = {
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    };
    const storage: Pick<GPUBindGroupLayoutEntry, 'buffer'> = {
      buffer: { type: 'read-only-storage' },
    };
    const depthMap: Pick<GPUBindGroupLayoutEntry, 'texture'> = { texture: { sampleType: 'depth' } };
    const scene = layout({ buffer: {} }, storage, storage, storage, { sampler: {} });
    const resources: GPUBindingResource[] = [
      { buffer: this.uniforms, size: FRAME_FLOATS * 4 },
      { buffer: this.uniforms, offset: MATERIALS_AT, size: OBJECTS_AT - MATERIALS_AT },
      { buffer: this.uniforms, offset: OBJECTS_AT },
      { buffer: this.bones },
      device.createSampler({
        ...linear,
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        maxAnisotropy: ctx.config.q.anisotropy,
      }),
      device.createSampler({ ...linear, addressModeU: 'repeat' }),
      device.createSampler({ ...linear, compare: 'less' }),
      this.shadows.sun,
      this.shadows.nearSun,
      this.view(ctx.get('sky').envEquirect.texture),
      this.view(transfer.light),
      this.view(transfer.reach),
      this.view(ctx.get('sky').heavens.texture),
      this.shadows.torch,
    ];
    const entries = resources.map((resource, binding): GPUBindGroupEntry => ({
      binding,
      resource,
    }));
    const frameLayout = device.createBindGroupLayout({
      entries: [
        ...scene,
        ...layout(
          { sampler: {} },
          { sampler: { type: 'comparison' } },
          depthMap,
          depthMap,
          { texture: {} },
          { texture: { viewDimension: '3d' } },
          { texture: { viewDimension: '3d', sampleType: 'uint' } },
          { texture: {} },
          depthMap
        ).map((entry): GPUBindGroupLayoutEntry => ({ ...entry, binding: entry.binding + 5 })),
      ],
    });
    // The shadow passes write the maps that the full group reads.
    const shadowFrameLayout = device.createBindGroupLayout({ entries: scene });
    this.mapLayout = device.createBindGroupLayout({
      entries: layout(
        ...Array.from({ length: 4 }, (): Pick<GPUBindGroupLayoutEntry, 'texture'> => ({
          texture: { viewDimension: '2d-array' },
        }))
      ),
    });
    this.frameGroup = device.createBindGroup({ layout: frameLayout, entries });
    this.shadowGroup = device.createBindGroup({
      layout: shadowFrameLayout,
      entries: entries.slice(0, scene.length),
    });
    const pipelineLayout = (...bindGroupLayouts: GPUBindGroupLayout[]): GPUPipelineLayout =>
      device.createPipelineLayout({ bindGroupLayouts });
    this.layout = pipelineLayout(frameLayout, this.mapLayout);
    this.shadowLayout = pipelineLayout(shadowFrameLayout, this.mapLayout);
    this.meterLayout = device.createBindGroupLayout({
      entries: [
        { binding: 4, visibility: COMPUTE, buffer: { type: 'storage' } },
        {
          binding: 5,
          visibility: COMPUTE,
          texture: { sampleType: 'depth', multisampled: true },
        },
      ],
    });
    this.meterPipeline = device.createComputePipeline({
      layout: pipelineLayout(frameLayout, this.meterLayout),
      compute: { module: this.module, entryPoint: 'measure' },
    });
    this.frame.set(transfer.inverse.elements, AT.probes);

    this.skyPipeline = this.pipeline('skyVertex', 'skyFragment');
    this.depthPipeline = this.pipeline('depthVertex', 'depthFragment', {
      buffers: VERTEX_BUFFERS.slice(0, 1),
    });
    this.scopePipeline = this.pipeline('screenVertex', 'scopeFragment', {
      blend: over,
      overlay: true,
    });
    this.eyePipeline = this.pipeline('screenVertex', 'eyeFragment', {
      blend: multiply,
      overlay: true,
    });
    this.eyeGroup = this.maps(ctx.get('player').injury.map);
    this.shadowPipelines = {
      sun: this.shadowPipeline('sun'),
      cutoutSun: this.shadowPipeline('sun', true),
      nearSun: this.shadowPipeline('nearSun'),
      torch: this.shadowPipeline('torch'),
    };

    for (const mesh of world) this.addStatic(mesh);
    this.staticObjects = this.objectEnd;
    // Upload whatever else is loaded now, hidden or not, rather than when play first shows it.
    for (const root of [ctx.scene, ctx.viewScene])
      root.traverse((object): void => {
        if (!isMesh(object) || this.staticMeshes.has(object)) return;
        this.geometry.shape(object.geometry);
        this.surface(single(object.material));
      });

    const fx = ctx.get('fx');
    this.decals = {
      stream: new Stream(device, fx.decals),
      group: this.maps(fx.decals.albedo),
      pipeline: this.pipeline('decalVertex', 'decalFragment', {
        buffers: DECAL_BUFFERS,
        blend: over,
      }),
    };
    const atlas = this.maps(fx.atlas);
    const sprite = (
      layer: ParticleLayer,
      glows: boolean,
      view: boolean
    ): SceneRenderer['sprites'][number] => ({
      layer,
      stream: new Stream(device, layer),
      group: atlas,
      pipeline: this.pipeline(
        view ? 'viewSpriteVertex' : 'spriteVertex',
        glows ? 'glow' : 'smoke',
        {
          buffers: SPRITE_BUFFERS,
          blend: glows ? add : over,
          strip: true,
          constants: { glows: Number(glows) },
        }
      ),
      view,
    });
    this.sprites = [
      sprite(fx.motes, true, false),
      sprite(fx.lit, false, false),
      sprite(fx.add, true, false),
      sprite(fx.viewLit, false, true),
      sprite(fx.viewAdd, true, true),
    ];
  }

  private view(texture: Texture, dimension?: '2d-array'): GPUTextureView {
    const { backend } = this.three;
    if (!backend.get(texture).texture) this.three.initTexture(texture);
    return backend.get(texture).texture!.createView({ ...(dimension && { dimension }) });
  }

  private maps(
    color?: Texture | null,
    normal?: Texture | null,
    surface?: Texture | null,
    extra?: Texture | null
  ): GPUBindGroup {
    const view = (
      texture: Texture | null | undefined,
      otherwise: GPUTextureView
    ): GPUTextureView => (texture ? this.view(texture, '2d-array') : otherwise);
    return this.device.createBindGroup({
      layout: this.mapLayout,
      entries: [
        { binding: 0, resource: view(color, this.white) },
        { binding: 1, resource: view(normal, this.flat) },
        { binding: 2, resource: view(surface, this.white) },
        { binding: 3, resource: view(extra, this.white) },
      ],
    });
  }

  private pipeline(
    vertex: string,
    fragment: string,
    { buffers = [], blend, strip, cullMode = 'none', constants = {}, overlay }: PipelineOptions = {}
  ): GPURenderPipeline {
    return this.device.createRenderPipeline({
      label: fragment,
      layout: this.layout,
      vertex: { module: this.module, entryPoint: vertex, buffers, constants },
      fragment: {
        module: this.module,
        entryPoint: fragment,
        constants,
        targets: [
          {
            format: this.format,
            ...(blend && { blend }),
            writeMask: fragment === 'depthFragment' ? 0 : GPUColorWrite.ALL,
          },
        ],
      },
      primitive: { topology: strip ? 'triangle-strip' : 'triangle-list', cullMode },
      // Reversed depth keeps precision far away.
      depthStencil: {
        format: DEPTH,
        depthWriteEnabled: !blend,
        depthCompare: overlay ? 'always' : 'greater-equal',
        // Lift what lies on a surface off it.
        ...(blend && buffers === VERTEX_BUFFERS && { depthBias: 16, depthBiasSlopeScale: 2 }),
      },
      multisample: { count: SAMPLES },
    });
  }

  private shadowPipeline(map: keyof typeof SHADOWS, cutout = false): GPURenderPipeline {
    const { view, format } = SHADOWS[map];
    return this.device.createRenderPipeline({
      label: map,
      layout: this.shadowLayout,
      vertex: {
        module: this.module,
        entryPoint: 'shadowVertex',
        buffers: VERTEX_BUFFERS,
        constants: { shadow: view },
      },
      ...(cutout && { fragment: { module: this.module, entryPoint: 'shadowCutout', targets: [] } }),
      depthStencil: {
        format,
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 2,
        depthBiasSlopeScale: 2,
      },
    });
  }

  /** Describe a material to the shader: its row in the table, its maps and its pipeline. */
  private surface(material: Material): Surface {
    const known = this.surfaces.get(material);
    if (known) return known;
    const index = this.surfaces.size;
    if (index >= MAX.materials) throw new Error('[render] too many materials');
    const row = this.table.subarray(index * MATERIAL_FLOATS, (index + 1) * MATERIAL_FLOATS);
    row.fill(1, ROW.tint, ROW.scale + 1);
    row[ROW.cutoff] = material.alphaTest;
    row[ROW.opacity] = material.opacity;
    row[ROW.normal] = row[ROW.specular] = 1;
    const blended = material.transparent;
    const cutout = !blended && material.alphaTest > 0;
    let group: GPUBindGroup;
    let fragment = 'surface';
    let blend = over;
    if (material instanceof MeshStandardMaterial) {
      material.color.toArray(row, ROW.tint);
      row[ROW.metalness] = material.metalness;
      row[ROW.roughness] = material.roughness;
      if (material instanceof SurfaceMaterial) {
        const { maps } = material;
        const layered = 'relief' in maps;
        row[ROW.scale] = material.planar ? -material.repeat : material.repeat;
        row[ROW.kind] = layered ? KIND.world : KIND.atlas;
        material.wear.toArray(row, ROW.wear);
        // Negative: a map holds the metalness, where occlusion would be.
        if (material.maskMetal) row[ROW.metalness] = -1;
        material.dust.toArray(row, ROW.dust);
        row[ROW.masks] = material.vertexMasks ? 1 : 0;
        row[ROW.normal] = material.normalStrength;
        row[ROW.transmit] = material.transmittance;
        group = layered
          ? this.maps(maps.albedo, maps.relief, maps.relief)
          : this.maps(maps.albedo, maps.normal, maps.orm);
      } else {
        const stain = stains.get(material);
        const mapped = material.map ?? material.roughnessMap;
        row[ROW.kind] = KIND[stain?.kind ?? (mapped ? 'model' : 'plain')];
        row[ROW.masks] = material.vertexColors ? 2 : 0;
        row[ROW.normal] = material.normalScale.x;
        if ('specularIntensity' in material) row[ROW.specular] = Number(material.specularIntensity);
        group = this.maps(
          material.map,
          material.normalMap,
          material.roughnessMap,
          stain?.map ?? material.emissiveMap
        );
      }
    } else if (material instanceof MeshBasicMaterial) {
      row[ROW.masks] = material.vertexColors ? 2 : 0;
      group = this.maps(material.map);
      fragment = 'markFragment';
      if (material.blending !== NormalBlending) {
        fragment = material.toneMapped ? 'glowMark' : 'redDot';
        blend = add;
      }
    } else throw new Error(`[render] cannot draw ${material.type} ${material.name}`);
    const cullMode =
      material.side === DoubleSide ? 'none' : material.side === BackSide ? 'front' : 'back';
    const pipeline = this.pipelines.getOrInsertComputed(
      `${fragment}/${cullMode}/${cutout}/${blended}`,
      (): GPURenderPipeline =>
        this.pipeline('surfaceVertex', fragment, {
          buffers: VERTEX_BUFFERS,
          cullMode,
          ...(cutout && { constants: { cutout: 1 } }),
          ...(blended && { blend }),
        })
    );
    const surface = { index, material, group, pipeline, cutout, blended };
    this.surfaces.set(material, surface);
    return surface;
  }

  /** Copy what gameplay may animate on a material. */
  private syncMaterials(): void {
    const { table } = this;
    for (const { index, material } of this.surfaces.values()) {
      const at = index * MATERIAL_FLOATS;
      if (material instanceof MeshStandardMaterial) {
        // The radio draws its screen again when the charges change.
        if (material.emissiveMap) this.three.initTexture(material.emissiveMap);
        scaled(material.emissive, material.emissiveIntensity, table, at + ROW.emissive);
        const stain = stains.get(material);
        if (stain) table[at + ROW.blood] = stain.amount;
      } else if (material instanceof MeshBasicMaterial) {
        material.color.toArray(table, at + ROW.tint);
        table[at + ROW.opacity] = material.opacity;
      }
    }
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
    const shape = this.geometry.shape(mesh.geometry, order);
    for (const chunk of chunks) chunk.first += shape.first;
    const surface = this.surface(mesh.material);
    this.statics.push({
      object: this.object(mesh.matrixWorld, surface, false),
      shape,
      surface,
      chunks,
      seen: [],
      torchlit: [],
      casts: mesh.castShadow && !surface.blended,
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
    const { geometry } = mesh;
    const material = single(mesh.material);
    if (!material.visible) return;
    const shape = this.geometry.shape(geometry);
    const { start } = geometry.drawRange;
    const count = Math.min(geometry.drawRange.count, shape.count - start);
    if (count <= 0) return;
    const surface = this.surface(material);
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
    } else if (this.objectEnd >= MAX.objects) return;
    else if (isSkinnedMesh(mesh)) {
      const { skeleton } = mesh;
      const { length } = skeleton.bones;
      if (this.boneEnd + length > MAX.bones) return;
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
      const matrices = skeleton.boneMatrices!;
      for (let i = 0, to = this.boneEnd * 16; i < length * 16; i++)
        this.boneData[to + i] = matrices[i];
      this.boneEnd += length;
    } else object = this.object(mesh.matrixWorld, surface, view);

    const casts = !view && mesh.castShadow && !surface.blended;
    const first = shape.first + start;
    const draw = (this.draws[this.drawEnd++] ??= {
      shape,
      surface,
      object,
      instances,
      first,
      count,
      casts,
      view,
    });
    draw.shape = shape;
    draw.surface = surface;
    draw.object = object;
    draw.instances = instances;
    draw.first = first;
    draw.count = count;
    draw.casts = casts;
    draw.view = view;
  }

  private gatherLamp(light: PointLight | SpotLight): void {
    if (light.intensity * this.gain < 0.002 || this.lamps >= MAX.lamps) return;
    const range = light.distance || 40;
    _sphere.set(_v.setFromMatrixPosition(light.matrixWorld), range);
    if (!this.frustum.intersectsSphere(_sphere)) return;
    const { frame } = this;
    const at = AT.lamps + this.lamps++ * LAMP_FLOATS;
    _v.toArray(frame, at);
    frame[at + 3] = range;
    scaled(light.color, light.intensity, frame, at + 4);
    // A point light is a cone wide enough for any direction.
    frame[at + 7] = -3;
    frame[at + 15] = -2;
    frame[at + 14] = 0;
    if (light instanceof SpotLight) {
      frame[at + 7] = Math.cos(light.angle);
      frame[at + 15] = Math.cos(light.angle * (1 - light.penumbra));
      _w.setFromMatrixPosition(light.target.matrixWorld)
        .sub(_v)
        .normalize()
        .toArray(frame, at + 8);
      if (light.castShadow) {
        this.torch = light;
        frame.set(FLASHLIGHT_BEAM, at + 12);
        frame[at + 14] = 1;
      }
    }
    const ceiling: unknown = light.userData.ceiling;
    frame[at + 11] = typeof ceiling === 'number' ? ceiling : 1e4;
  }

  /** A camera's world-to-clip matrix, also returned in `_a`. */
  private camera(camera: PerspectiveCamera, at: number): Matrix4 {
    const e = _a.copy(camera.projectionMatrix).elements;
    for (let i = 2; i < 16; i += 4) e[i] = e[i + 1] - e[i]; // reversed depth
    _a.multiply(camera.matrixWorldInverse).toArray(this.frame, at);
    return _a;
  }

  /** A sun map's world-to-clip matrix, moved in whole texels so its edges do not crawl. */
  private sunCamera(center: Vector3, map: typeof SUN, view: number): void {
    const sun = this.ctx.get('sky').keyDirection;
    _b.identity().lookAt(sun, ORIGIN, UP).transpose(); // world to light
    _v.copy(center).applyMatrix4(_b);
    const texel = (map.half * 2) / map.size;
    _a.makeScale(1 / map.half, 1 / map.half, -0.5 / map.depth);
    _a.setPosition(
      (-Math.round(_v.x / texel) * texel) / map.half,
      (-Math.round(_v.y / texel) * texel) / map.half,
      0.5 + (0.5 * _v.z) / map.depth
    );
    _a.multiply(_b).toArray(this.frame, AT.shadowViews + view * 16);
  }

  private torchCamera(light: SpotLight): void {
    _v.setFromMatrixPosition(light.matrixWorld);
    _w.setFromMatrixPosition(light.target.matrixWorld);
    _b.identity().lookAt(_v, _w, UP).setPosition(_v).invert();
    const edge = TORCH.near * Math.tan(FLASHLIGHT.angle);
    _a.makePerspective(
      -edge,
      edge,
      edge,
      -edge,
      TORCH.near,
      light.distance,
      WebGPUCoordinateSystem
    ).multiply(_b);
    _a.toArray(this.frame, AT.shadowViews + SHADOWS.torch.view * 16);
    this.cull(_a, 'torchlit');
  }

  /** Find the squares a camera sees, joining neighbours into one index range. */
  private cull(clip: Matrix4, into: 'seen' | 'torchlit'): void {
    this.frustum.setFromProjectionMatrix(clip, WebGPUCoordinateSystem);
    for (let i = 0; i < this.cells.length; i++) {
      const box = this.cells[i];
      this.cellSeen[i] = !box.isEmpty() && this.frustum.intersectsBox(box) ? 1 : 0;
    }
    for (const mesh of this.statics) {
      const ranges = mesh[into];
      ranges.length = 0;
      for (const { cell, first, count } of mesh.chunks) {
        if (!this.cellSeen[cell]) continue;
        const last = ranges.length - 2;
        if (last >= 0 && ranges[last] + ranges[last + 1] === first) ranges[last + 1] += count;
        else ranges.push(first, count);
      }
    }
  }

  private draw(
    pass: GPURenderPassEncoder,
    count: number,
    instances: number,
    first: number,
    base: number,
    object: number
  ): void {
    pass.drawIndexed(count, instances, first, base, object);
    this.stats.draws++;
    this.stats.triangles += (count / 3) * instances;
  }

  private drawStatic(
    pass: GPURenderPassEncoder,
    { shape, object }: StaticMesh,
    ranges: number[]
  ): void {
    for (let i = 0; i < ranges.length; i += 2)
      this.draw(pass, ranges[i + 1], 1, ranges[i], shape.base, object);
  }

  private drawSurface(pass: GPURenderPassEncoder, mesh: StaticMesh): void {
    pass.setPipeline(mesh.surface.pipeline);
    pass.setBindGroup(1, mesh.surface.group);
    this.drawStatic(pass, mesh, mesh.seen);
  }

  private drawMoving(pass: GPURenderPassEncoder, view: boolean, blended: boolean): void {
    for (let i = 0; i < this.drawEnd; i++) {
      const { shape, surface, object, instances, first, count, view: near } = this.draws[i];
      if (near !== view || surface.blended !== blended) continue;
      pass.setPipeline(surface.pipeline);
      pass.setBindGroup(1, surface.group);
      this.draw(pass, count, instances, first, shape.base, object);
    }
  }

  render(dim: number): void {
    const { ctx, frame, device } = this;
    const { camera, viewCamera, scene, viewScene } = ctx;
    const sky = ctx.get('sky');
    const sun = sky.keyDirection;
    this.stats.draws = this.stats.triangles = 0;

    this.objectEnd = this.staticObjects;
    this.boneEnd = this.drawEnd = this.lamps = 0;
    this.torch = null;
    scene.updateMatrixWorld();
    viewScene.updateMatrixWorld();
    camera.updateMatrixWorld();
    viewCamera.updateMatrixWorld();
    this.camera(viewCamera, AT.views + 16);
    this.cull(this.camera(camera, AT.views), 'seen');
    _a.invert().toArray(frame, AT.unproject);
    this.gather(scene, false);
    this.gather(viewScene, true);
    this.syncMaterials();

    _eye.setFromMatrixPosition(camera.matrixWorld).toArray(frame, AT.eye);
    this.sunCamera(_eye, NEAR_SUN, SHADOWS.nearSun.view);
    if (this.torch) this.torchCamera(this.torch);
    sun.toArray(frame, AT.sun);
    frame[AT.sun + 3] = this.lamps;
    scaled(sky.keyLight.color, sky.keyLight.intensity, frame, AT.sunColor);
    frame[AT.sunColor + 3] = ctx.time.elapsed;
    // The town does not move, so its shadows only follow the sun.
    const redrawSun = sun.dot(this.sunDrawn) < 0.9999985;
    if (redrawSun) {
      this.sunDrawn.copy(sun);
      this.sunCamera(ORIGIN, SUN, SHADOWS.sun.view);
    }
    const target = this.canvas.getCurrentTexture();
    this.resize(target.width, target.height);
    frame[AT.size] = target.width;
    frame[AT.size + 1] = target.height;
    frame[AT.size + 2] = ctx.time.dt;
    frame[AT.size + 3] = SKY_HORIZON;
    const scoped = this.sights();
    const hurt = this.injury(dim);

    const { queue } = device;
    queue.writeBuffer(
      this.uniforms,
      0,
      this.data,
      0,
      OBJECTS_AT + this.objectEnd * OBJECT_FLOATS * 4
    );
    if (this.boneEnd) queue.writeBuffer(this.bones, 0, this.boneData, 0, this.boneEnd * 16);
    for (const { stream } of this.sprites) stream.flush();
    this.decals.stream.flush();

    const encoder = device.createCommandEncoder({ label: 'frame' });
    encoder.copyBufferToBuffer(this.meter, 0, this.uniforms, AT.exposure * 4, 4);
    if (redrawSun) this.encodeSun(encoder);
    this.encodeMoving(encoder, 'nearSun');
    if (this.torch) this.encodeMoving(encoder, 'torch');
    this.encodePicture(encoder, target, scoped, hurt);
    const measure = encoder.beginComputePass({ label: 'meter' });
    measure.setPipeline(this.meterPipeline);
    measure.setBindGroup(0, this.frameGroup);
    measure.setBindGroup(1, this.meterGroup);
    measure.dispatchWorkgroups(1);
    measure.end();
    const read = this.frames++ % GAIN_INTERVAL === 0 && !this.reading;
    if (read) encoder.copyBufferToBuffer(this.meter, 0, this.meterRead, 0, 4);
    queue.submit([encoder.finish()]);
    if (read) this.readGain();
  }

  private readGain(): void {
    const { meterRead } = this;
    this.reading = meterRead
      .mapAsync(GPUMapMode.READ)
      .then((): void => {
        [this.gain] = new Float32Array(meterRead.getMappedRange());
        meterRead.unmap();
      })
      .catch((error: unknown): void => console.warn('[render] exposure reading', error))
      .finally((): void => {
        this.reading = null;
      });
  }

  /** The red dot's window and the scope; true while looking through the scope. */
  private sights(): boolean {
    const { frame } = this;
    const { window, scope } = this.ctx.get('weapons').viewmodel.sights;
    const { matrixWorld } = this.ctx.viewCamera;
    _v.copy(window.center).applyMatrix4(matrixWorld).toArray(frame, AT.lens);
    frame[AT.lens + 3] = window.corner;
    _v.copy(window.right)
      .transformDirection(matrixWorld)
      .toArray(frame, AT.lens + 4);
    frame[AT.lens + 7] = window.half.x;
    _v.copy(window.up)
      .transformDirection(matrixWorld)
      .toArray(frame, AT.lens + 8);
    frame[AT.lens + 11] = window.half.y;
    if (!scope.visible) return false;
    scope.offset.toArray(frame, AT.scope);
    frame[AT.scope + 2] = scope.alpha;
    frame[AT.scope + 3] = scope.reticle === 'p4fl' ? 1 : 0;
    frame[AT.reticle] = scope.reticleAlpha;
    frame[AT.reticle + 1] = scope.reticle === 'chevron' ? 1 : 0;
    frame[AT.reticle + 2] = scope.milScale;
    return true;
  }

  /** Blood, shock and menus darken the picture; true while there is anything to draw. */
  private injury(dim: number): boolean {
    const { state, hits, mirror, visible } = this.ctx.get('player').injury;
    this.frame[AT.reticle + 3] = dim;
    state.toArray(this.frame, AT.injury);
    this.frame[AT.injury + 3] = mirror;
    hits.toArray(this.frame, AT.hits);
    return visible || dim > 0;
  }

  private resize(width: number, height: number): void {
    if (this.color?.width === width && this.color.height === height) return;
    this.color?.destroy();
    this.depth?.destroy();
    const texture = (format: GPUTextureFormat, usage = 0): GPUTexture =>
      this.device.createTexture({
        size: [width, height],
        format,
        sampleCount: SAMPLES,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | usage,
      });
    this.color = texture(this.format);
    this.depth = texture(DEPTH, GPUTextureUsage.TEXTURE_BINDING);
    this.colorView = this.color.createView();
    this.depthView = this.depth.createView();
    this.meterGroup = this.device.createBindGroup({
      layout: this.meterLayout,
      entries: [
        { binding: 4, resource: { buffer: this.meter } },
        { binding: 5, resource: this.depthView },
      ],
    });
  }

  private shadowPass(encoder: GPUCommandEncoder, map: keyof typeof SHADOWS): GPURenderPassEncoder {
    const pass = encoder.beginRenderPass({
      label: map,
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.shadows[map],
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 1,
      },
    });
    this.geometry.bind(pass);
    pass.setBindGroup(0, this.shadowGroup);
    pass.setBindGroup(1, this.eyeGroup);
    return pass;
  }

  private encodeSun(encoder: GPUCommandEncoder): void {
    const pass = this.shadowPass(encoder, 'sun');
    for (const { surface, casts, shape, object } of this.statics) {
      if (!casts) continue;
      pass.setPipeline(this.shadowPipelines[surface.cutout ? 'cutoutSun' : 'sun']);
      pass.setBindGroup(1, surface.group);
      this.draw(pass, shape.count, 1, shape.first, shape.base, object);
    }
    pass.end();
  }

  /** Shadows of what moves; the flashlight also needs the walls round it. */
  private encodeMoving(encoder: GPUCommandEncoder, map: 'nearSun' | 'torch'): void {
    const pass = this.shadowPass(encoder, map);
    pass.setPipeline(this.shadowPipelines[map]);
    if (map === 'torch')
      for (const mesh of this.statics)
        if (mesh.casts && !mesh.surface.cutout) this.drawStatic(pass, mesh, mesh.torchlit);
    for (let i = 0; i < this.drawEnd; i++) {
      const { shape, object, instances, first, count, casts } = this.draws[i];
      if (casts) this.draw(pass, count, instances, first, shape.base, object);
    }
    pass.end();
  }

  private encodePicture(
    encoder: GPUCommandEncoder,
    target: GPUTexture,
    scoped: boolean,
    hurt: boolean
  ): void {
    const { width, height } = target;
    const pass = encoder.beginRenderPass({
      label: 'picture',
      colorAttachments: [
        {
          view: this.colorView!,
          resolveTarget: target.createView(),
          loadOp: 'clear',
          storeOp: 'discard',
        },
      ],
      depthStencilAttachment: {
        view: this.depthView!,
        depthLoadOp: 'clear',
        depthStoreOp: 'store', // for the meter
        depthClearValue: 0,
      },
    });
    this.geometry.bind(pass);
    pass.setBindGroup(0, this.frameGroup);
    pass.setBindGroup(1, this.eyeGroup);
    // The weapon owns the nearest slice of depth, so it can go first and hide what it covers.
    pass.setViewport(0, 0, width, height, FAR_DEPTH, 1);
    this.drawMoving(pass, true, false);
    pass.setViewport(0, 0, width, height, 0, FAR_DEPTH);
    // Lay down world depth first, so each pixel is shaded about once.
    pass.setPipeline(this.depthPipeline);
    for (const mesh of this.statics)
      if (!mesh.surface.blended && !mesh.surface.cutout) this.drawStatic(pass, mesh, mesh.seen);
    this.drawMoving(pass, false, false);
    for (const mesh of this.statics) if (!mesh.surface.blended) this.drawSurface(pass, mesh);
    pass.setPipeline(this.skyPipeline);
    pass.draw(3);
    this.encodeDecals(pass);
    this.geometry.bind(pass);
    for (const mesh of this.statics) if (mesh.surface.blended) this.drawSurface(pass, mesh);
    this.drawMoving(pass, false, true);
    this.encodeSprites(pass, false);
    pass.setViewport(0, 0, width, height, FAR_DEPTH, 1);
    this.geometry.bind(pass);
    this.drawMoving(pass, true, true);
    this.encodeSprites(pass, true);
    if (scoped) {
      pass.setPipeline(this.scopePipeline);
      pass.draw(3);
    }
    if (hurt) {
      pass.setPipeline(this.eyePipeline);
      pass.setBindGroup(1, this.eyeGroup);
      pass.draw(3);
    }
    pass.end();
  }

  private encodeDecals(pass: GPURenderPassEncoder): void {
    const { visible, count } = this.ctx.get('fx').decals;
    if (!visible || !count) return;
    pass.setPipeline(this.decals.pipeline);
    pass.setBindGroup(1, this.decals.group);
    pass.setVertexBuffer(0, this.decals.stream.buffer);
    pass.draw(count);
  }

  private encodeSprites(pass: GPURenderPassEncoder, first: boolean): void {
    for (const { layer, stream, group, pipeline, view } of this.sprites) {
      if (view !== first || !layer.visible || !layer.count) continue;
      pass.setPipeline(pipeline);
      pass.setBindGroup(1, group);
      pass.setVertexBuffer(0, stream.buffer);
      pass.draw(4, layer.count);
    }
  }
}

const single = (material: Material | Material[]): Material =>
  Array.isArray(material) ? material[0] : material;

function scaled({ r, g, b }: Color, by: number, out: Float32Array, at: number): void {
  out[at] = r * by;
  out[at + 1] = g * by;
  out[at + 2] = b * by;
}
