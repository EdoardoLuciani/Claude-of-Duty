import { gunzipSync } from 'node:zlib';

import type { Page } from 'playwright';
import type { ComputeNode } from 'three/webgpu';

import { readTransfer } from '../../src/core/sky-transfer-format.ts';

type Model = { codes: string; weights: number[]; hours: number[] };
type Timings = Record<string, number[] | string>;

// This function is serialized into the native browser. GPU timestamps exclude
// CPU submission, shader compilation, allocations, upload and readback latency.
async function measure(model: Model | null): Promise<Timings> {
  const ctx = window.__ENGINE__!.ctx,
    sky = ctx.get('sky'),
    render = ctx.get('render'),
    field = render.indirect.transfer!,
    renderer = render.renderer,
    backend = renderer.backend;
  if (
    !('device' in backend) ||
    !(backend.device instanceof GPUDevice) ||
    !backend.device.features.has('timestamp-query') ||
    !('trackTimestamp' in backend)
  )
    throw new Error('native timestamp queries unavailable');
  const stage =
    model &&
    field['bounce'].stage({
      codes: new Uint16Array(Uint8Array.fromBase64(model.codes).buffer),
      weights: new Float16Array(model.weights),
      hours: new Float32Array(model.hours),
    });
  const groups: [string, ComputeNode[]][] = [];
  if (stage) groups.push(['whole day (once per load)', [stage.kernel]]);
  else {
    // Replay an interval change at noon with sky and beam held fixed. Capture
    // the real dispatch list; don't time the view probe or fabricate an empty pass.
    const noon = sky.hour;
    sky.hour = noon + 1;
    field.update(renderer, sky);
    sky.hour = noon;
    field.update(renderer, sky);
    const queued = field['dispatch'],
      { copy, kernel } = field['volume'],
      at = queued.indexOf(copy);
    if (at < 0 || queued[at + 1] !== kernel) throw new Error('missing noon combine');
    groups.push(
      ['interval incl. surface + air', queued.slice(0, at + 2)],
      ['surface + air alone', [copy, kernel]],
      ['interval decode', queued.slice(0, at)]
    );
  }
  const prev = backend.trackTimestamp,
    result: Timings = {};
  try {
    await backend.device.queue.onSubmittedWorkDone();
    backend.trackTimestamp = true;
    for (const [name, nodes] of groups) {
      if (!nodes.length) {
        result[name] = 'no dispatch';
        continue;
      }
      const samples: number[] = [];
      for (let i = 0; i < 44; i++) {
        void renderer.compute(nodes.length === 1 ? nodes[0] : nodes);
        const ms = await renderer.resolveTimestampsAsync('compute');
        if (!(ms && ms > 0)) throw new Error('missing GPU timestamp: ' + name);
        if (i >= 12) samples.push(1000 * ms);
      }
      samples.sort((a, b): number => a - b);
      result[name] = [0.1, 0.5, 0.9].map((q): number => samples[Math.floor(samples.length * q)]);
    }
  } finally {
    backend.trackTimestamp = prev;
    stage?.dispose();
  }
  return result;
}

export async function timeDecode(page: Page, map: string): Promise<Timings> {
  const result = await page.evaluate(measure, null);
  // PORT may serve the original PR. Only re-stage a load benchmark if one
  // exists, using the actual live asset and without retaining scratch in-game.
  const asset = await page.evaluate(async (): Promise<string | null> => {
    const ctx = window.__ENGINE__!.ctx;
    return 'bounce' in ctx.get('render').indirect.transfer!
      ? (await ctx.get('models').worldPrefetch).meta.assets.sky
      : null;
  });
  if (!asset) return result;
  const response = await fetch(
    new URL('models/world/' + (map === 'courtyard' ? '' : 'training/') + asset, page.url())
  );
  if (!response.ok) throw new Error('cannot time sky asset: ' + asset);
  const bytes = await response.bytes();
  const f = readTransfer(bytes[0] === 0x1f ? gunzipSync(bytes) : bytes);
  return Object.assign(
    result,
    await page.evaluate(measure, {
      codes: new Uint8Array(f.codes.buffer).toBase64(),
      weights: Array.from(f.weights),
      hours: Array.from(f.hours),
    })
  );
}
