import { type BufferGeometry, MathUtils } from 'three';

/** Bytes per vertex besides its position: normal, uv, masks, joints, weights. */
const DETAIL = 24;

/** The one vertex format. Depth-only draws read just the first buffer. */
export const VERTEX_BUFFERS: GPUVertexBufferLayout[] = [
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

export interface Shape {
  base: number;
  first: number;
  count: number;
  version: number;
}

/** Copy an attribute into every vertex's slot, whatever layout and type it was loaded in. */
function copy(
  geometry: BufferGeometry,
  name: string,
  out: Float32Array | Int8Array | Uint8Array,
  stride: number,
  offset: number,
  scale = 1
): void {
  if (!geometry.hasAttribute(name)) return;
  const attribute = geometry.getAttribute(name);
  const { count, itemSize, normalized } = attribute;
  const [array, step, start] =
    'data' in attribute
      ? [attribute.data.array, attribute.data.stride, attribute.offset]
      : [attribute.array, itemSize, 0];
  const integer = normalized && !(array instanceof Float64Array);
  const unit = scale * (integer ? MathUtils.denormalize(1, array) : 1);
  for (let v = 0; v < count; v++)
    for (let c = 0; c < itemSize; c++) {
      const x = array[v * step + start + c] * unit;
      out[v * stride + offset + c] = scale === 1 ? x : Math.round(x);
    }
}

/** Every mesh of the game in one set of buffers, so drawing another needs no rebinding. */
export class GeometryStore {
  private readonly positions: GPUBuffer;
  private readonly details: GPUBuffer;
  private readonly indices: GPUBuffer;
  private vertexEnd = 0;
  private indexEnd = 0;
  private readonly shapes = new WeakMap<BufferGeometry, Shape>();

  constructor(
    private readonly device: GPUDevice,
    private readonly vertexLimit: number,
    private readonly indexLimit: number
  ) {
    const buffer = (size: number, usage: number): GPUBuffer =>
      device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
    this.positions = buffer(vertexLimit * 12, GPUBufferUsage.VERTEX);
    this.details = buffer(vertexLimit * DETAIL, GPUBufferUsage.VERTEX);
    this.indices = buffer(indexLimit * 4, GPUBufferUsage.INDEX);
  }

  bind(pass: GPURenderPassEncoder): void {
    pass.setVertexBuffer(0, this.positions);
    pass.setVertexBuffer(1, this.details);
    pass.setIndexBuffer(this.indices, 'uint32');
  }

  /** Where a geometry lives, uploading it when it is new or its positions changed.
   * `order` replaces its own triangle order. */
  shape(geometry: BufferGeometry, order?: Uint32Array<ArrayBuffer>): Shape {
    const position = geometry.getAttribute('position');
    const version = 'data' in position ? position.data.version : position.version;
    const known = this.shapes.get(geometry);
    if (known) {
      if (known.version !== version) this.write(geometry, known.base);
      known.version = version;
      return known;
    }
    const indices =
      order ??
      (geometry.index
        ? new Uint32Array(geometry.index.array)
        : Uint32Array.from({ length: position.count }, (_, i): number => i));
    if (
      this.vertexEnd + position.count > this.vertexLimit ||
      this.indexEnd + indices.length > this.indexLimit
    )
      throw new Error('[render] out of room for new geometry');
    const shape = { base: this.vertexEnd, first: this.indexEnd, count: indices.length, version };
    this.write(geometry, shape.base);
    this.device.queue.writeBuffer(this.indices, shape.first * 4, indices);
    this.vertexEnd += position.count;
    this.indexEnd += indices.length;
    this.shapes.set(geometry, shape);
    return shape;
  }

  private write(geometry: BufferGeometry, base: number): void {
    const { count } = geometry.getAttribute('position');
    const positions = new Float32Array(count * 3);
    const bytes = new ArrayBuffer(count * DETAIL);
    const signed = new Int8Array(bytes);
    const unsigned = new Uint8Array(bytes);
    const floats = new Float32Array(bytes);
    copy(geometry, 'position', positions, 3, 0);
    copy(geometry, 'normal', signed, DETAIL, 0, 127);
    copy(geometry, 'uv', floats, DETAIL / 4, 1);
    copy(geometry, 'color', unsigned, DETAIL, 12, 255);
    copy(geometry, 'skinIndex', unsigned, DETAIL, 16);
    copy(geometry, 'skinWeight', unsigned, DETAIL, 20, 255);
    const { queue } = this.device;
    queue.writeBuffer(this.positions, base * 12, positions);
    queue.writeBuffer(this.details, base * DETAIL, bytes);
  }
}

/** Vertices that game code keeps writing. */
export interface Streamed {
  readonly array: Float32Array<ArrayBuffer>;
  /** The floats written since the last upload; none while `to` is 0. */
  readonly dirty: { from: number; to: number };
}

/** The GPU's copy of a streamed array. */
export class Stream {
  readonly buffer: GPUBuffer;
  constructor(
    private readonly device: GPUDevice,
    private readonly source: Streamed
  ) {
    this.buffer = device.createBuffer({
      size: source.array.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
  }
  flush(): void {
    const { array, dirty } = this.source;
    if (!dirty.to) return;
    this.device.queue.writeBuffer(
      this.buffer,
      dirty.from * 4,
      array,
      dirty.from,
      dirty.to - dirty.from
    );
    dirty.from = Infinity;
    dirty.to = 0;
  }
}
