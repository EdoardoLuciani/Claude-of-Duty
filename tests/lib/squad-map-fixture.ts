import { SquadMap } from '../../src/ai/squad-map.ts';
import { CONTEXT, HIDDEN, OPTION, SQUAD_WEIGHTS } from '../../src/ai/squad-policy.ts';

/** Places along each side of the open field, and metres between them. */
const SIDE = 9;
const SPACING = 1.5;
/** Seconds between neighbours at a run. */
const STEP = 0.35;

/** Network weights that prefer options by these inputs, or are indifferent without any. */
function weights(prefer: Readonly<Record<number, number>>): Float32Array {
  const out = new Float32Array(SQUAD_WEIGHTS);
  const option = (CONTEXT + 1) * HIDDEN + (HIDDEN + 1) * HIDDEN;
  const mix = option + (OPTION + 1) * HIDDEN;
  // One hidden unit carries the sum from the option straight to the score.
  for (const [input, weight] of Object.entries(prefer))
    out[option + Number(input) * HIDDEN] = weight;
  out[option + OPTION * HIDDEN] = 1000; // positive, whatever is subtracted
  out[mix] = out[mix + (HIDDEN + 1) * HIDDEN] = 1;
  return out;
}

/** A flat open field centred on the origin, where everything is in view of everything. */
export function openField(prefer: Readonly<Record<number, number>> = {}): SquadMap {
  const n = SIDE * SIDE,
    at = (p: number): [number, number] => [p % SIDE, Math.floor(p / SIDE)];
  const edges: number[] = [],
    half = (SIDE - 1) / 2;
  const pos = Array.from({ length: n }, (_, p): number[] => {
    const [x, z] = at(p);
    if (x + 1 < SIDE) edges.push(p, p + 1);
    if (z + 1 < SIDE) edges.push(p, p + SIDE);
    return [(x - half) * SPACING, 0, (z - half) * SPACING];
  }).flat();
  const m = edges.length / 2,
    net = weights(prefer);
  const travel = Uint8Array.from({ length: n * n }, (_, i): number => {
    const [ax, az] = at(Math.floor(i / n)),
      [bx, bz] = at(i % n);
    return Math.round((Math.abs(ax - bx) + Math.abs(az - bz)) * STEP * 10);
  });
  const parts = [
    Uint32Array.of(n, m, net.length),
    Float32Array.from(pos),
    Uint32Array.from(edges),
    new Float32Array(m).fill(STEP),
    net,
    new Uint8Array(m), // no ladders
    new Uint8Array(n), // all outdoors
    new Uint8Array(n * n).fill(0b10_11_10_11), // whole bodies in view, standing or crouched
    travel,
  ];
  const bytes = new Uint8Array(parts.reduce((sum, { byteLength }): number => sum + byteLength, 0));
  let offset = 0;
  for (const { buffer, byteLength } of parts) {
    bytes.set(new Uint8Array(buffer, 0, byteLength), offset);
    offset += byteLength;
  }
  return new SquadMap(bytes.buffer);
}
