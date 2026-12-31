import { parentPort } from 'node:worker_threads';

import { FACES } from '../../src/core/sky-transfer.ts';
import { encodeFacesRange } from '../lib/transfer-format.ts';
import type { WorkerRequest } from './transfer-jobs.ts';
import { makeClassifier, makeViewer, ProbeGatherer, type Scene } from './transfer-trace.ts';

if (!parentPort) throw new Error('transfer worker needs a parent');
const port = parentPort;

let state: {
  tid: number;
  threads: number;
  scene: Scene;
  cursors: Int32Array;
  finished: Int32Array;
} | null = null;
let due = 0;

/** Wait until every worker has finished a pass, as the next one reads all of it. */
function barrier(finished: Int32Array, threads: number): void {
  due += threads;
  let done = Atomics.add(finished, 0, 1) + 1;
  if (done === due) Atomics.notify(finished, 0);
  for (; done < due; done = Atomics.load(finished, 0)) Atomics.wait(finished, 0, done);
}

/** Share the items of a pass out between the workers, by one of the cursors. */
function share(
  cursors: Int32Array,
  slot: number,
  step: number,
  count: number,
  run: (start: number, end: number) => void
): void {
  for (let i = Atomics.add(cursors, slot, step); i < count; i = Atomics.add(cursors, slot, step)) {
    run(i, Math.min(count, i + step));
  }
}

port.on('message', (msg: WorkerRequest): void => {
  if (msg.kind === 'lattice') {
    const { tid, threads, scene, lattice, cursors, finished, counts } = msg;
    state = { tid, threads, scene, cursors, finished };

    share(cursors, 0, 64, counts[0], makeViewer(scene, lattice));
    barrier(finished, threads);

    if (tid === 0) {
      let c = 0;
      for (let s = 0; s < lattice.wanted.length; s++) {
        if (lattice.wanted[s] !== 0) lattice.classifySites[c++] = s;
      }
      counts[1] = c;
    }
    barrier(finished, threads);

    share(cursors, 1, 64, counts[1], makeClassifier(scene, lattice));
    barrier(finished, threads);

    if (tid === 0) port.postMessage(null);
    return;
  }

  if (!state) throw new Error('transfer worker received gather before lattice');
  const { tid, threads, scene, cursors, finished } = state;
  const { gather, count } = msg;
  const gatherer = new ProbeGatherer(scene, gather);

  share(cursors, 2, 16, count, (a, b): void => {
    for (let p = a; p < b; p++) gatherer.measure(p);
  });
  barrier(finished, threads);

  // Schedule dim (8192-ray) probes ahead of fine (1024-ray) probes to minimize tail latency.
  if (tid === 0) {
    let lo = 0,
      hi = count - 1;
    for (let p = 0; p < count; p++) {
      const o = p * FACES;
      let mx = gather.access[o];
      for (let f = 1; f < FACES; f++) if (gather.access[o + f] > mx) mx = gather.access[o + f];
      if (mx < 0.1) gather.lastOrder[lo++] = p;
      else gather.lastOrder[hi--] = p;
    }
  }

  gatherer.bounce(gather.direct, gather.result);
  barrier(finished, threads);
  gatherer.bounce(gather.result, gather.bounced);
  barrier(finished, threads);

  share(cursors, 3, 4, count, (a, b): void => {
    for (let k = a; k < b; k++) gatherer.last(gather.lastOrder[k], gather.bounced, gather.result);
  });
  barrier(finished, threads);

  share(cursors, 4, 256, count, (a, b): void =>
    encodeFacesRange(gather.result, gather.access, gather.faces, count, a, b)
  );
  barrier(finished, threads);

  if (tid === 0) port.postMessage(null);
  port.close();
});
