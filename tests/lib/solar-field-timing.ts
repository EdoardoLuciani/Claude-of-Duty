import type { ComputeNode } from 'three/webgpu';

/** Serialized into the native browser at noon. May target a separately served
 * baseline: take the update list and compressed asset from the LIVE renderer. */
export async function timeSolarField(folder: string): Promise<Record<string, number | string>> {
  const ctx = window.__ENGINE__!.ctx,
    render = ctx.get('render'),
    renderer = render.renderer,
    field = render.indirect.transfer!,
    sky = ctx.get('sky'),
    backend = renderer.backend;
  if (
    !('device' in backend) ||
    !(backend.device instanceof GPUDevice) ||
    !backend.device.features.has('timestamp-query') ||
    !('trackTimestamp' in backend)
  )
    throw new Error('native GPU timestamps required');
  const { meta } = await ctx.get('models').worldPrefetch,
    bytes = await ctx
      .get('models')
      ._loadWorldBytes(['models/world', folder, meta.assets.sky].filter(Boolean).join('/')),
    inverse = ctx.camera.matrixWorld.clone().fromArray(meta.transform).invert(),
    prev = backend.trackTimestamp,
    result: Record<string, number | string> = { asset: meta.assets.sky },
    noon = 12;
  sky.setTimeOfDay(noon);
  await window.__PUMP__!(1);
  const median = (v: number[]): number =>
    v.sort((a, b): number => a - b)[Math.floor(v.length / 2)]!;
  async function time(nodes: ComputeNode[]): Promise<number | string> {
    if (!nodes.length) return 'no dispatch';
    const samples: number[] = [];
    for (let i = 0; i < 44; i++) {
      void renderer.compute(nodes);
      const ms = await renderer.resolveTimestampsAsync('compute');
      if (!(ms && ms > 0)) throw new Error('missing compute timestamp');
      if (i >= 12) samples.push(ms * 1000);
    }
    return median(samples);
  }
  try {
    await backend.device.queue.onSubmittedWorkDone();
    backend.trackTimestamp = true;
    // Full stationary captured frame, not FPS. Count only this frame's query
    // pools: Three can return the previous duration for an empty pool.
    const frames: number[] = [];
    for (let i = 0; i < 44; i++) {
      const calls = renderer.info.compute.calls;
      await window.__PUMP__!(1);
      const [draw, compute] = await Promise.all([
        renderer.resolveTimestampsAsync('render'),
        renderer.info.compute.calls !== calls ? renderer.resolveTimestampsAsync('compute') : 0,
      ]);
      if (!(draw && draw > 0) || compute === undefined) throw new Error('missing frame timestamp');
      if (i >= 12) frames.push(1000 * (draw + compute));
    }
    result.frameUs = median(frames);
    field.update(renderer, sky);
    result.fixedFieldDispatches = field['dispatch'].filter(
      (node): boolean =>
        node === field['volume'].copy ||
        node === field['volume'].kernel ||
        node === field['bounceKernel']
    ).length;
    sky.hour = noon + 1;
    field.update(renderer, sky);
    sky.hour = noon;
    field.update(renderer, sky);
    const queued = field['dispatch'],
      { copy, kernel } = field['volume'],
      at = queued.indexOf(copy);
    if (at < 0 || queued[at + 1] !== kernel) throw new Error('missing noon lighting update');
    await renderer.resolveTimestampsAsync('compute');
    result.seekUs = await time(queued.slice(0, at + 2));
    result.dirtyUs = await time([copy, kernel]);
    result.decodeUs = await time(queued.slice(0, at));
    // Use the ordinary map-load path, not a synthetic matrix multiply. No
    // frame uses the temporary field. Exclude the fetch, upload and JS from GPU time.
    const load: number[] = [],
      submit: number[] = [];
    for (let i = 0; i < 4; i++) {
      const before = renderer.info.compute.calls,
        start = performance.now();
      render.setSkyTransfer(bytes, inverse);
      if (i) submit.push(performance.now() - start);
      const temporary = render.indirect.transfer!;
      render.indirect.transfer = field;
      try {
        if (renderer.info.compute.calls === before) continue;
        const ms = await renderer.resolveTimestampsAsync('compute');
        if (!(ms && ms > 0)) throw new Error('missing map-load timestamp');
        if (i) load.push(1000 * ms);
      } finally {
        temporary.dispose();
      }
    }
    result.loadSubmitMs = median(submit);
    result.loadUs = load.length ? median(load) : 'no dispatch';
    return result;
  } finally {
    backend.trackTimestamp = prev;
    sky.hour = noon;
  }
}

/** Optional readback of the actual final activations, including the f16 stores. */
export async function readSolarControls(): Promise<string | null> {
  const render = window.__ENGINE__!.ctx.get('render'),
    atlas = render.indirect.transfer!['field'];
  if (!atlas) return null;
  const backend = render.renderer.backend;
  if (!('device' in backend) || !(backend.device instanceof GPUDevice))
    throw new Error('missing GPU device');
  const device = backend.device,
    texture: unknown = backend.get(atlas.controls).texture;
  if (!(texture instanceof GPUTexture) || texture.format !== 'rgba16float')
    throw new Error('missing solar response');
  const bytesPerRow = texture.width * 8,
    buffer = device.createBuffer({
      size: bytesPerRow * texture.height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
  try {
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [
      texture.width,
      texture.height,
    ]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    return new Uint8Array(buffer.getMappedRange()).toBase64();
  } finally {
    buffer.destroy();
  }
}
