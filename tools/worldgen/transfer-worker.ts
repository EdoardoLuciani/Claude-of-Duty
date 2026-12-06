import { parentPort } from 'node:worker_threads';

import { restoreSnapshot } from '../../src/physics/query-snapshot.ts';
import { prepareTriangle } from './transfer-atlas.ts';
import type { Job } from './transfer-jobs.ts';
import { shadowRaster } from './transfer-shadow.ts';
import { receiverTracer } from './transfer-trace.ts';

if (!parentPort) throw new Error('transfer worker needs a parent');
parentPort.once('message', (job: Job & { counter: Int32Array }): void => {
  const { counter } = job;
  if (job.kind === 'gather') {
    const trace = receiverTracer(job.tree, job.atlas, job.palette, job.receivers);
    for (
      let i = Atomics.add(counter, 0, 1);
      i < job.receivers.frames.length / 6;
      i = Atomics.add(counter, 0, 1)
    )
      trace(i);
    return;
  }
  const world = restoreSnapshot(job.geometry);
  if (job.kind === 'sun') {
    const shade = shadowRaster(world, job.atlas, job.samples, job.directions);
    for (
      let h = Atomics.add(counter, 0, 1);
      h < job.directions.length / 3;
      h = Atomics.add(counter, 0, 1)
    )
      shade(h);
  } else {
    for (let t = Atomics.add(counter, 0, 8); t < world.triCount; t = Atomics.add(counter, 0, 8))
      for (let i = t; i < Math.min(t + 8, world.triCount); i++)
        prepareTriangle(world, job.atlas, job.samples, i);
  }
});
