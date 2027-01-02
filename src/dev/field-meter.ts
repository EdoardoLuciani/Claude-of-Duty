import type { Engine } from '../core/engine.ts';
import { VOLUME_LIGHT } from '../render/sky-transfer.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';

/** A position and a unit normal. */
export interface FieldProbe {
  position: [number, number, number];
  normal: [number, number, number];
}

const METER = `${VOLUME_LIGHT}
struct Probe { at: vec3f, toward: vec3f }
@group(0) @binding(0) var<uniform> probe: Probe;
@group(0) @binding(1) var light: texture_3d<f32>;
@group(0) @binding(2) var linear: sampler;
@group(0) @binding(3) var reach: texture_3d<u32>;
@group(0) @binding(4) var<storage, read_write> out: vec4f;
@compute @workgroup_size(1) fn main() {
  out = volumeLight(light, linear, reach, probe.at, normalize(probe.toward), vec3f(-1));
}`;

/** Irradiance of the probe volume in lux, before materials, lamps and exposure. Negative outside
 * the volume, which tells it apart from a lit reading. */
export async function measureField(
  engine: Engine,
  { position, normal }: FieldProbe
): Promise<number[]> {
  const { renderer, transfer } = engine.ctx.get('render');
  if (!transfer) throw Error('world transfer unavailable');
  transfer.update(renderer, engine.ctx.get('sky'));
  const { backend } = renderer,
    { device } = backend;
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: METER }) },
  });
  const { COPY_DST, COPY_SRC, MAP_READ, STORAGE, UNIFORM } = GPUBufferUsage;
  const buffer = (size: number, usage: number): GPUBuffer => device.createBuffer({ size, usage });
  const probe = buffer(32, UNIFORM | COPY_DST),
    out = buffer(16, STORAGE | COPY_SRC),
    read = buffer(16, MAP_READ | COPY_DST);
  const e = transfer.inverse.elements,
    [x, y, z] = position,
    [nx, ny, nz] = normal;
  const row = (i: number): number => e[i] * x + e[i + 4] * y + e[i + 8] * z + e[i + 12];
  const turn = (i: number): number => e[i] * nx + e[i + 4] * ny + e[i + 8] * nz;
  device.queue.writeBuffer(
    probe,
    0,
    new Float32Array([row(0), row(1), row(2), 0, turn(0), turn(1), turn(2), 0])
  );
  const encoder = device.createCommandEncoder(),
    pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(
    0,
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: probe } },
        { binding: 1, resource: backend.get(transfer.light).texture!.createView() },
        {
          binding: 2,
          resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }),
        },
        { binding: 3, resource: backend.get(transfer.reach).texture!.createView() },
        { binding: 4, resource: { buffer: out } },
      ],
    })
  );
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(out, 0, read, 0, 16);
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const [r, g, b] = new Float32Array(read.getMappedRange());
  for (const used of [probe, out, read]) used.destroy();
  return [r * SCENE_LUX, g * SCENE_LUX, b * SCENE_LUX];
}
