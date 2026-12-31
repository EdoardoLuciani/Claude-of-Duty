import { parentPort } from 'node:worker_threads';

import { FACES } from '../../src/core/sky-transfer.ts';
import type { WorkerRequest, WorkerResponse } from './transfer-jobs.ts';
import { buildSubtree } from './transfer-ray-tree.ts';
import {
  encodeFacesRange,
  type Gather,
  ProbeGatherer,
  runClassifier,
  runViewer,
  type Scene,
} from './transfer-trace.ts';

const STEP_VIEW = 64;
const STEP_CLASSIFY = 64;
const STEP_MEASURE = 16;
const STEP_LAST = 4;
const STEP_ENCODE = 256;

if (!parentPort) throw new Error('transfer worker needs a parent');
const port = parentPort;

interface WorkerState {
  tid: number;
  threads: number;
  scene: Scene;
  cursors: Int32Array;
  finished: Int32Array;
}

let state: WorkerState | null = null;
let due = 0;

function barrier(finished: Int32Array, threads: number): void {
  due += threads;
  let done = Atomics.add(finished, 0, 1) + 1;
  if (done === due) Atomics.notify(finished, 0);
  for (; done < due; done = Atomics.load(finished, 0)) Atomics.wait(finished, 0, done);
}

port.on('message', (msg: WorkerRequest): void => {
  if (msg.kind === 'subtree') {
    const axes = new Uint8Array(msg.axesBuf);
    const res = buildSubtree(msg.task, axes);
    const reply: WorkerResponse = {
      kind: 'subtree',
      slot: res.slot,
      nodesI32: res.nodesI32,
      refs: res.refs,
    };
    const nodesBuf = res.nodesI32.buffer;
    const refsBuf = res.refs.buffer;
    if (nodesBuf instanceof ArrayBuffer && refsBuf instanceof ArrayBuffer) {
      port.postMessage(reply, [nodesBuf, refsBuf]);
    } else {
      port.postMessage(reply);
    }
    return;
  }

  if (msg.kind === 'lattice') {
    const { tid, threads, scene, lattice, cursors, finished, counts } = msg;
    const st: WorkerState = { tid, threads, scene, cursors, finished };
    state = st;

    const viewCount = counts[0];
    for (
      let i = Atomics.add(cursors, 0, STEP_VIEW);
      i < viewCount;
      i = Atomics.add(cursors, 0, STEP_VIEW)
    ) {
      runViewer(scene, lattice, i, Math.min(viewCount, i + STEP_VIEW));
    }
    barrier(finished, threads);

    if (tid === 0) {
      const wanted = lattice.wanted;
      const classifySites = lattice.classifySites;
      let c = 0;
      for (let s = 0; s < wanted.length; s++) {
        if (wanted[s] !== 0) classifySites[c++] = s;
      }
      counts[1] = c;
    }
    barrier(finished, threads);

    const classifyCount = counts[1];
    for (
      let i = Atomics.add(cursors, 1, STEP_CLASSIFY);
      i < classifyCount;
      i = Atomics.add(cursors, 1, STEP_CLASSIFY)
    ) {
      runClassifier(scene, lattice, i, Math.min(classifyCount, i + STEP_CLASSIFY));
    }
    barrier(finished, threads);

    if (tid === 0) port.postMessage({ kind: 'lattice' } satisfies WorkerResponse);
    return;
  }

  if (!state) throw new Error('transfer worker received gather before lattice');
  const { tid, threads, scene, cursors, finished } = state;
  const gather: Gather = msg.gather;
  const count = msg.count;
  const gatherer = new ProbeGatherer(scene, gather);

  for (
    let i = Atomics.add(cursors, 2, STEP_MEASURE);
    i < count;
    i = Atomics.add(cursors, 2, STEP_MEASURE)
  ) {
    const end = Math.min(count, i + STEP_MEASURE);
    for (let p = i; p < end; p++) gatherer.measure(p);
  }
  barrier(finished, threads);

  // Schedule dim (8192-ray) probes ahead of fine (1024-ray) probes to minimize tail latency.
  if (tid === 0) {
    const access = gather.access;
    const order = gather.lastOrder;
    let lo = 0;
    let hi = count - 1;
    for (let p = 0; p < count; p++) {
      const o = p * FACES;
      let mx = access[o];
      for (let f = 1; f < FACES; f++) {
        const a = access[o + f];
        if (a > mx) mx = a;
      }
      if (mx < 0.1) order[lo++] = p;
      else order[hi--] = p;
    }
  }

  gatherer.bounce(gather.direct, gather.result);
  barrier(finished, threads);
  gatherer.bounce(gather.result, gather.bounced);
  barrier(finished, threads);

  const order = gather.lastOrder;
  const bounced = gather.bounced;
  const result = gather.result;
  for (
    let i = Atomics.add(cursors, 3, STEP_LAST);
    i < count;
    i = Atomics.add(cursors, 3, STEP_LAST)
  ) {
    const end = Math.min(count, i + STEP_LAST);
    for (let k = i; k < end; k++) gatherer.last(order[k], bounced, result);
  }
  barrier(finished, threads);

  const access = gather.access;
  const faces = gather.faces;
  for (
    let i = Atomics.add(cursors, 4, STEP_ENCODE);
    i < count;
    i = Atomics.add(cursors, 4, STEP_ENCODE)
  ) {
    encodeFacesRange(result, access, faces, count, i, Math.min(count, i + STEP_ENCODE));
  }
  barrier(finished, threads);

  if (tid === 0) port.postMessage({ kind: 'gather' } satisfies WorkerResponse);
  port.close();
});
