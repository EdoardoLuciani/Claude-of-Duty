import { parentPort } from 'node:worker_threads';

import type { Job } from './transfer-jobs.ts';
import { classifier, gatherer, viewer } from './transfer-trace.ts';

const STEP = 16;
if (!parentPort) throw new Error('transfer worker needs a parent');
parentPort.once('message', (job: Job & { counters: Int32Array; workers: number }): void => {
  const { counters, count, scene, workers } = job;
  /** Share the items out between the workers, by one of the counters. */
  const share = (counter: 0 | 1, run: (item: number) => void): void => {
    const take = (): number => Atomics.add(counters, counter, STEP);
    for (let i = take(); i < count; i = take())
      for (let k = i; k < Math.min(count, i + STEP); k++) run(k);
  };
  if (job.kind !== 'gather') {
    share(0, (job.kind === 'view' ? viewer : classifier)(scene, job.work));
    return;
  }
  /** Wait until every worker has finished a pass, as the next one reads all of it. */
  const finish = (pass: number): void => {
    const all = pass * workers;
    let finished = Atomics.add(counters, 2, 1) + 1;
    if (finished === all) Atomics.notify(counters, 2);
    for (; finished < all; finished = Atomics.load(counters, 2))
      Atomics.wait(counters, 2, finished);
  };
  const { direct, passes } = job.work,
    [a, b] = passes,
    gather = gatherer(scene, job.work);
  share(0, gather.direct);
  finish(1);
  gather.bounce(direct, a);
  finish(2);
  gather.bounce(a, b);
  finish(3);
  share(1, (probe): void => gather.last(probe, b, a));
});
