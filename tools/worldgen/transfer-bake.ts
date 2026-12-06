import type { StaticWorld } from '../../src/physics/bvh.ts';
import { type SkyConfig, type TransferInputs, writeTransfer } from '../lib/transfer-format.ts';
import { sunClock } from './transfer-atlas.ts';
import { tracedField } from './transfer-cache.ts';
import { fitTransfer } from './transfer-codec.ts';

export async function bakeTransfer(
  w: StaticWorld,
  config: SkyConfig,
  inputs: TransferInputs
): Promise<Buffer> {
  const { curves, ...chart } = await tracedField(w, config, inputs);
  const { hours } = sunClock(),
    start = performance.now();
  const { network, codes } = fitTransfer(curves, chart.sky, hours, config.rate);
  console.log(`[transfer] Hyper32 fit: ${((performance.now() - start) / 1000).toFixed(2)}s`);
  return writeTransfer({ inputs, hours, ...chart, ...network, ...codes });
}
