import type { SquadAssets } from '../../src/ai/squad-assets.ts';
import { SquadMap } from '../../src/ai/squad-map.ts';
import { CONTEXT, HIDDEN, OPTION, SQUAD_WEIGHTS } from '../../src/ai/squad-policy.ts';
import { packSquadMap, type SquadMapParts } from '../../tools/lib/squad-map-format.ts';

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
function openMap(): SquadMap {
  const n = SIDE * SIDE,
    at = (p: number): [number, number] => [p % SIDE, Math.floor(p / SIDE)];
  const edges: SquadMapParts['edges'][number][] = [],
    half = (SIDE - 1) / 2;
  const join = (a: number, b: number): unknown => edges.push({ a, b, time: STEP, ladder: false });
  const pos = Array.from({ length: n }, (_, p): number[] => {
    const [x, z] = at(p);
    if (x + 1 < SIDE) join(p, p + 1);
    if (z + 1 < SIDE) join(p, p + SIDE);
    return [(x - half) * SPACING, 0, (z - half) * SPACING];
  }).flat();
  const travel = Uint8Array.from({ length: n * n }, (_, i): number => {
    const [ax, az] = at(Math.floor(i / n)),
      [bx, bz] = at(i % n);
    return Math.round((Math.abs(ax - bx) + Math.abs(az - bz)) * STEP * 10);
  });
  const file = packSquadMap({
    pos,
    edges,
    building: Array.from({ length: n }, (): number => 0), // all outdoors
    exposure: new Uint8Array(n * n).fill(0b10_11_10_11), // whole bodies in view, in any stance
    travel,
  });
  return new SquadMap(Uint8Array.from(file).buffer);
}

/** The open field, and a network that prefers options by these inputs. */
export const openField = (prefer: Readonly<Record<number, number>> = {}): SquadAssets => ({
  map: openMap(),
  weights: weights(prefer),
});
