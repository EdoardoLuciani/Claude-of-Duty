import { parentPort } from 'node:worker_threads';

import { StaticWorld } from '../../src/physics/bvh.ts';
import { shadeTriangle, sunClock } from './transfer-atlas.ts';
import type { Job } from './transfer-jobs.ts';
import { receiverTracer } from './transfer-trace.ts';
if (!parentPort) throw new Error('transfer worker needs a parent');
parentPort.once(
  'message',
  ({ geometry, atlas, counter, receivers }: Job & { counter: Int32Array }): void => {
    const world = Object.assign(new StaticWorld(), geometry);
    if (receivers) {
      const trace = receiverTracer(world, atlas, receivers);
      for (
        let i = Atomics.add(counter, 0, 1);
        i < receivers.frames.length / 6;
        i = Atomics.add(counter, 0, 1)
      )
        trace(i);
    } else {
      const { directions } = sunClock();
      for (let t = Atomics.add(counter, 0, 8); t < world.triCount; t = Atomics.add(counter, 0, 8))
        for (let i = t; i < Math.min(t + 8, world.triCount); i++)
          shadeTriangle(world, atlas, i, directions);
    }
  }
);
