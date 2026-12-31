import { parentPort, workerData } from 'node:worker_threads';

import { encodeProbe } from '../lib/transfer-format.ts';
import type { Crew, LatticeJob } from './transfer-jobs.ts';
import { type Gather, makeClassifier, makeViewer, ProbeGatherer } from './transfer-trace.ts';

const port = parentPort;
if (!port) throw new Error('transfer worker needs a parent');
// oxlint-disable-next-line typescript/no-unsafe-assignment -- only `TransferPool` starts this worker.
const { tid, threads, cursors, finished }: Crew = workerData;
let due = 0,
  passes = 0;

/** Wait until every worker has finished a pass, as the next one reads all of it. */
function finish(): void {
  due += threads;
  let done = Atomics.add(finished, 0, 1) + 1;
  if (done === due) Atomics.notify(finished, 0);
  for (; done < due; done = Atomics.load(finished, 0)) Atomics.wait(finished, 0, done);
}

/** Share the items of a pass out between the workers, and wait for all of them. */
function share(step: number, count: number, run: (item: number) => void): void {
  const cursor = passes++,
    take = (): number => Atomics.add(cursors, cursor, step);
  for (let i = take(); i < count; i = take())
    for (let k = i; k < Math.min(count, i + step); k++) run(k);
  finish();
}

port.once('message', ({ scene, lattice }: LatticeJob): void => {
  port.once('message', (gather: Gather): void => {
    const { sites, direct, bounced, result, access, lastOrder, faces } = gather,
      gatherer = new ProbeGatherer(scene, gather);
    share(16, sites.length, (probe): void => gatherer.measure(probe));
    if (tid === 0) gatherer.orderLast();
    gatherer.bounce(direct, result);
    finish();
    gatherer.bounce(result, bounced);
    finish();
    share(4, sites.length, (i): void => {
      gatherer.last(lastOrder[i], bounced, result);
      encodeProbe(result, access, faces, lastOrder[i]);
    });
    if (tid === 0) port.postMessage(null);
  });

  share(64, lattice.viewSites.length, makeViewer(scene, lattice));
  share(64, lattice.wanted.length, makeClassifier(scene, lattice));
  if (tid === 0) port.postMessage(null);
});
