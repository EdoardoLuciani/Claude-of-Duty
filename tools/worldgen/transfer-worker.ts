import { parentPort } from 'node:worker_threads';

import { restoreSnapshot } from '../../src/physics/query-snapshot.ts';
import { footprintPreparer } from './transfer-atlas.ts';
import type { Job } from './transfer-jobs.ts';
import { shadowRaster } from './transfer-shadow.ts';
import { receiverTracer } from './transfer-trace.ts';

if (!parentPort) throw new Error('transfer worker needs a parent');
parentPort.once('message', (job: Job & { counter: Int32Array }): void => {
  const { counter } = job;
  function claim(limit: number, step: number, fn: (i: number) => void): void {
    for (
      let start = Atomics.add(counter, 0, step);
      start < limit;
      start = Atomics.add(counter, 0, step)
    )
      for (let i = start; i < Math.min(limit, start + step); i++) fn(i);
  }
  if (job.kind === 'gather') {
    claim(
      job.receivers.frames.length / 6,
      1,
      receiverTracer(
        job.tree,
        job.atlas,
        job.palette,
        job.receivers,
        job.normals,
        job.reflectance,
        job.cache,
        job.final
      )
    );
    return;
  }
  const world = restoreSnapshot(job.geometry);
  if (job.kind === 'sun')
    claim(
      job.directions.length / 3,
      1,
      shadowRaster(world, job.atlas, job.samples, job.directions)
    );
  else claim(world.triCount, 8, footprintPreparer(world, job.atlas, job.samples));
});
