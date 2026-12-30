import { parentPort } from 'node:worker_threads';

import type { Job } from './transfer-jobs.ts';
import { classifier, gatherer, viewer } from './transfer-trace.ts';

const STEP = 16;
if (!parentPort) throw new Error('transfer worker needs a parent');
parentPort.once('message', (job: Job & { counter: Int32Array }): void => {
  const { counter, count, scene } = job,
    run =
      job.kind === 'gather'
        ? gatherer(scene, job.work)
        : (job.kind === 'view' ? viewer : classifier)(scene, job.work);
  for (let i = Atomics.add(counter, 0, STEP); i < count; i = Atomics.add(counter, 0, STEP))
    for (let k = i; k < Math.min(count, i + STEP); k++) run(k);
});
