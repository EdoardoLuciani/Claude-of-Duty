import type { StaticWorld } from '../../src/physics/bvh.ts';
import { type SkyConfig, type TransferInputs, writeTransfer } from '../lib/transfer-format.ts';
import { tracedField } from './transfer-cache.ts';
import { sunClock } from './transfer-clock.ts';
import { fitTransfer } from './transfer-codec.ts';

export async function bakeTransfer(
  map: string,
  w: StaticWorld,
  config: SkyConfig,
  inputs: TransferInputs
): Promise<Buffer> {
  const { curves, hours, ...chart } = await tracedField(map, w, config, inputs, sunClock());
  const start = performance.now();
  const { network, codes } = fitTransfer(curves, chart.sky, hours, config.rate);
  console.log(`[transfer] Hyper32 fit: ${((performance.now() - start) / 1000).toFixed(2)}s`);
  return writeTransfer({ inputs, hours, ...chart, ...network, ...codes });
}
