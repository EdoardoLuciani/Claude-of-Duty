import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import type { StaticWorld } from '../../src/physics/bvh.ts';
import { type SkyConfig, type TransferInputs, writeTransfer } from '../lib/transfer-format.ts';
import { fitSolarField } from './solar-field-fit.ts';
import { FIELD_BAKE } from './source-hash.ts';
import { cachedProduct, tracedField } from './transfer-cache.ts';
import { chartOrigin } from './transfer-charts.ts';
import { sunClock } from './transfer-clock.ts';
import { fitTransfer } from './transfer-codec.ts';

/** The published sky product, reused while its bound inputs are unchanged. */
export async function bakeTransfer(
  map: string,
  w: StaticWorld,
  config: SkyConfig,
  inputs: TransferInputs,
  reuse: boolean
): Promise<Buffer> {
  const key = createHash('sha256').update(JSON.stringify(inputs)).digest();
  return cachedProduct(
    map + (FIELD_BAKE ? '.field.sky' : '.sky'),
    key,
    async (): Promise<Buffer> => {
      const clock = sunClock();
      const field = await tracedField(map, w, config, inputs, clock);
      // Release the incident cache and trace serialization buffers before fitting.
      Bun.gc(true);
      const start = performance.now();
      const codec = FIELD_BAKE
        ? fitSolarField(field, clock.hours)
        : fitTransfer(field.curves, clock.hours);
      console.log(`[transfer] codec fit: ${((performance.now() - start) / 1000).toFixed(2)}s`);
      const bytes = writeTransfer({
        inputs,
        origin: chartOrigin(config.bounds),
        hours: clock.hours,
        ...field,
        ...codec,
      });
      return gzipSync(bytes, { level: 9 });
    },
    reuse
  );
}
