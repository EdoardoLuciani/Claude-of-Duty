import { parentPort } from 'node:worker_threads';

import type { SharedJob } from './transfer-jobs.ts';
import { classifier, gatherer, viewer } from './transfer-trace.ts';

const STEP = 16;
if (!parentPort) throw new Error('transfer worker needs a parent');
parentPort.once('message', (job: SharedJob): void => {
  const { cursors, finished, count, scene, threads } = job;
  /** Share the items out between the workers, by one of the cursors. */
  const share = (cursor: 0 | 1, run: (item: number) => void): void => {
    const take = (): number => Atomics.add(cursors, cursor, STEP);
    for (let i = take(); i < count; i = take())
      for (let k = i; k < Math.min(count, i + STEP); k++) run(k);
  };
  if (job.kind !== 'gather') {
    share(0, (job.kind === 'view' ? viewer : classifier)(scene, job.work));
    return;
  }
  let due = 0;
  /** Wait until every worker has finished a pass, as the next one reads all of it. */
  const finish = (): void => {
    due += threads;
    let done = Atomics.add(finished, 0, 1) + 1;
    if (done === due) Atomics.notify(finished, 0);
    for (; done < due; done = Atomics.load(finished, 0)) Atomics.wait(finished, 0, done);
  };
  const { direct, bounced, result } = job.work,
    gather = gatherer(scene, job.work);
  share(0, gather.measure);
  finish();
  gather.bounce(direct, result);
  finish();
  gather.bounce(result, bounced);
  finish();
  share(1, (probe): void => gather.last(probe, bounced, result));
});
