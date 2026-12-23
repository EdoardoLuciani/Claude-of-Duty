import { HOURS } from '../../src/core/sky-transfer-grid.ts';
import { sharedFloat16, sharedInt32 } from './transfer-shared.ts';

export interface EmitterCurves {
  index: Int32Array;
  values: Float16Array;
}
/** In shadow, many footprints have no response at any hour. Unshadowed
 * coplanar footprints of one material also share a clock. Intern the exact
 * FP16 bit patterns: gather once per distinct curve, not once per texel. */
export function emitterCurves(radiance: Float16Array): EmitterCurves {
  const words = new Uint32Array(radiance.buffer, radiance.byteOffset, radiance.byteLength / 4),
    stride = HOURS / 2;
  const index = sharedInt32(radiance.length / HOURS).fill(-1);
  const originals: number[] = [],
    links: number[] = [],
    buckets = new Map<number, number>();
  for (let i = 0; i < index.length; i++) {
    const p = i * stride;
    let hash = 0,
      bits = 0;
    for (let j = 0; j < stride; j++) {
      const v = words[p + j];
      bits |= v;
      hash = Math.imul(hash ^ v, 16777619);
    }
    if (!bits) continue;
    const first = buckets.get(hash) ?? -1;
    let id = first;
    while (id >= 0) {
      const off = originals[id] * stride;
      let j = 0;
      while (j < stride && words[p + j] === words[off + j]) j++;
      if (j === stride) break;
      id = links[id];
    }
    if (id < 0) {
      id = originals.length;
      originals.push(i);
      links.push(first);
      buckets.set(hash, id);
    }
    index[i] = id;
  }
  const values = sharedFloat16(originals.length * HOURS);
  for (const [i, source] of originals.entries())
    values.set(radiance.subarray(source * HOURS, (source + 1) * HOURS), i * HOURS);
  return { index, values };
}
