import type { DirectionalLightShadow, Mesh, OrthographicCamera } from 'three';
import type { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { BundleGroup, Frustum, Group, Matrix4, Scene, WebGPUCoordinateSystem } from 'three/webgpu';
import type { ShadowNode } from 'three/webgpu';

import { rawCascades, type CascadeTarget } from './shadow-raw.ts';

// depth24plus is not portably copyable to a buffer. Sample every texel, not the
// color shadow attachment (black regardless of depth). Never time this readback.
async function depths(device: GPUDevice, texture: GPUTexture): Promise<Float32Array> {
  const size = texture.width * texture.height * 4;
  const storage = device.createBuffer({
    size,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const read = device.createBuffer({
    size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: {
      module: device.createShaderModule({
        code: `
    @group(0) @binding(0) var tex:texture_depth_2d;
    @group(0) @binding(1) var<storage,read_write> pixels:array<f32>;
    @compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){let sz=textureDimensions(tex);if(all(id.xy<sz)){pixels[id.y*sz.x+id.x]=textureLoad(tex,id.xy,0);}}`,
      }),
    },
  });
  const enc = device.createCommandEncoder(),
    pass = enc.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(
    0,
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: texture.createView() },
        { binding: 1, resource: { buffer: storage } },
      ],
    })
  );
  pass.dispatchWorkgroups(Math.ceil(texture.width / 8), Math.ceil(texture.height / 8));
  pass.end();
  enc.copyBufferToBuffer(storage, 0, read, 0, size);
  device.queue.submit([enc.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const result = new Float32Array(read.getMappedRange()).slice();
  read.destroy();
  storage.destroy();
  return result;
}
const modes = ['three', 'three-bundle', 'raw', 'raw-bundle'] as const;
type Mode = (typeof modes)[number];

interface Pose {
  world: Matrix4;
  proj: Matrix4;
  vp: Float32Array<ArrayBuffer>;
}
interface Result {
  sizes: number[];
  draws: number[];
  casters: number;
  checks: Array<{
    pose: number;
    mode: Mode;
    cascade: number;
    coverage: number;
    bad: number;
    pixels: number;
  }>;
  runs: Array<{ mode: Mode; round: number; cpu: number[]; gpu: number[] }>;
}
function hasResourceMap(value: object): value is { get(key: object): unknown } {
  return 'get' in value && typeof value.get === 'function';
}
function hasCascades(value: unknown): value is CSMShadowNode & { _shadowNodes: ShadowNode[] } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'lights' in value &&
    Array.isArray(value.lights) &&
    '_shadowNodes' in value &&
    Array.isArray(value._shadowNodes)
  );
}
export async function benchmark(): Promise<Result> {
  const engine = window.__ENGINE__;
  if (!engine || !window.__LOCKSTEP__ || !window.__PRESENT__ || !window.__PUMP__)
    throw new Error('lockstep capture required');
  await window.__PUMP__(4);
  const { ctx } = engine,
    render = ctx.get('render'),
    renderer = render.renderer,
    backend = renderer.backend;
  if (!('device' in backend) || !(backend.device instanceof GPUDevice))
    throw new Error('native WebGPU required');
  const device = backend.device;
  if (!device.features.has('timestamp-query')) throw new Error('timestamp queries required');
  backend.trackTimestamp = false; // only the separate GPU sampling loop enables timestamps
  device.pushErrorScope('validation');
  const csm = render.activeSun.shadow.shadowNode;
  if (!hasCascades(csm)) throw new Error('missing native shadow nodes');
  const shadows = csm.lights.map((l): DirectionalLightShadow => l.shadow!);
  if (shadows.length !== 3 || renderer.reversedDepthBuffer)
    throw new Error('expected three forward-depth cascades');
  const textureGPU = (texture: object): GPUTexture => {
    if (!hasResourceMap(backend)) throw new Error('missing backend resource map');
    const data: unknown = backend.get(texture);
    if (
      !data ||
      typeof data !== 'object' ||
      !('texture' in data) ||
      !(data.texture instanceof GPUTexture)
    )
      throw new Error('missing native texture');
    return data.texture;
  };
  const targets = shadows.map((s): CascadeTarget => ({
    color: textureGPU(s.map!.texture),
    depth: textureGPU(s.map!.depthTexture!),
  }));
  const camera = ctx.camera,
    start = camera.position.clone();
  const poses: Pose[][] = [];
  // Replay a lateral ±4 metre sweep of the real shadow cameras, including CSM
  // texel snapping. Computing the path and fitting the frusta is common setup.
  for (let i = 0; i < 32; i++) {
    camera.position.copy(start);
    camera.position.x += 4 * Math.sin((2 * Math.PI * i) / 32);
    camera.updateMatrixWorld();
    await window.__PRESENT__(1);
    render.render(ctx);
    poses.push(
      shadows.map(({ camera: c }): Pose => ({
        world: c.matrixWorld.clone(),
        proj: c.projectionMatrix.clone(),
        vp: new Float32Array(
          new Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse).elements
        ),
      }))
    );
  }
  camera.position.copy(start);
  const matrices = poses.map((p): Float32Array<ArrayBuffer>[] =>
    p.map((c): Float32Array<ArrayBuffer> => c.vp)
  );
  const world = ctx.get('world');
  const meshes = world.meshes!.filter(
    (m): boolean => m.visible && m.castShadow && m.layers.test(shadows[0].camera.layers)
  );
  // Use the same fixed union for all four paths. BundleGroup does not re-cull
  // recorded children. Don't give ordinary/raw draws less geometry to process.
  const lists = shadows.map((_, i): Mesh[] => {
    const frusta = poses.map((p): Frustum =>
      new Frustum().setFromProjectionMatrix(
        new Matrix4().fromArray(p[i].vp),
        WebGPUCoordinateSystem
      )
    );
    return meshes.filter((m): boolean => frusta.some((f): boolean => f.intersectsObject(m)));
  });
  const foliage = ctx.get('materials').getTextureSet('foliage').albedo;
  const raw = rawCascades(device, targets, lists, textureGPU(foliage), foliage.anisotropy);
  const cameras = shadows.map((s): OrthographicCamera => s.camera.clone());
  const scenes = (bundled: boolean): Scene[] =>
    lists.map((list, i): Scene => {
      const scene = new Scene(),
        group = bundled ? new BundleGroup() : new Group();
      scene.overrideMaterial = csm._shadowNodes[i].getShadowMaterial();
      scene.add(group);
      for (const m of list) {
        const copy: Mesh = m.clone(false);
        copy.matrix.copy(m.matrixWorld);
        copy.matrixAutoUpdate = false;
        copy.frustumCulled = false;
        group.add(copy);
      }
      scene.updateMatrixWorld(true);
      scene.matrixWorldAutoUpdate = false;
      return scene;
    });
  const ordinary = scenes(false),
    bundled = scenes(true);
  const draw = (mode: Mode, index: number, timed = false): void => {
    if (mode === 'raw' || mode === 'raw-bundle') {
      raw.render(matrices[index], mode === 'raw-bundle', timed);
      return;
    }
    for (const [i, c] of cameras.entries()) {
      const pose = poses[index][i];
      c.matrixAutoUpdate = false;
      c.matrix.copy(pose.world);
      c.matrixWorldNeedsUpdate = true;
      c.projectionMatrix.copy(pose.proj);
      c.projectionMatrixInverse.copy(pose.proj).invert();
      renderer.setRenderTarget(shadows[i].map!);
      renderer.render((mode === 'three' ? ordinary : bundled)[i], c);
    }
  };
  for (const mode of modes)
    for (let i = 0; i < 32; i++) {
      draw(mode, i);
      if (i % 8 === 7) await device.queue.onSubmittedWorkDone();
    }
  const checks = [];
  let first: Float32Array[] | undefined;
  for (const pose of [0, 8, 24]) {
    draw('three', pose);
    const reference = await Promise.all(
      targets.map((t): Promise<Float32Array> => depths(device, t.depth))
    );
    for (const [i, map] of reference.entries()) {
      if (!map.some((v): boolean => v < 1)) throw new Error(`empty reference cascade ${i}`);
      if (first && !map.some((v, j): boolean => Math.abs(v - first![i][j]) > 0.001))
        throw new Error(`stationary reference cascade ${i}`);
    }
    first ??= reference;
    for (const mode of modes.slice(1)) {
      draw(mode, pose);
      for (const [i, t] of targets.entries()) {
        const actual = await depths(device, t.depth),
          ref = reference[i];
        let coverage = 0,
          bad = 0;
        for (let j = 0; j < ref.length; j++) {
          if (ref[j] < 1 !== actual[j] < 1) coverage++;
          if (!(Math.abs(ref[j] - actual[j]) <= 0.00002)) bad++;
        }
        checks.push({ pose, mode, cascade: i, coverage, bad, pixels: ref.length });
        if (bad > ref.length * 0.0002 || coverage > ref.length * 0.0002)
          throw new Error(`depth parity failure: ${JSON.stringify(checks.at(-1))}`);
      }
    }
  }
  const runs = [];
  // Rotate first/last position. Batch CPU samples to beat the browser timer's
  // resolution; cap queue depth and never include queue waits in submit time.
  for (let round = 0; round < 4; round++)
    for (let k = 0; k < 4; k++) {
      const mode = modes[(round + k) % 4];
      const cpu = [];
      for (let batch = 0; batch < 32; batch++) {
        await device.queue.onSubmittedWorkDone();
        const t = performance.now();
        for (let j = 0; j < 8; j++) draw(mode, (batch * 8 + j) % 32);
        cpu.push((performance.now() - t) / 8);
      }
      const gpu = [];
      await device.queue.onSubmittedWorkDone();
      const isThree = mode === 'three' || mode === 'three-bundle';
      backend.trackTimestamp = isThree;
      for (let i = 0; i < 32; i++) {
        draw(mode, i, true);
        const ms = isThree ? await renderer.resolveTimestampsAsync('render') : await raw.gpuMs();
        if (!ms || ms <= 0) throw new Error(`missing ${mode} timestamps`);
        gpu.push(ms);
      }
      backend.trackTimestamp = false;
      runs.push({ mode, round, cpu, gpu });
    }
  const error = await device.popErrorScope();
  if (error) throw new Error(error.message);
  return {
    sizes: targets.map((t): number => t.depth.width),
    draws: lists.map((l): number => l.length),
    casters: meshes.length,
    checks,
    runs,
  };
}
