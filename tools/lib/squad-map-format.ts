/** The file `SquadMap` (src/ai/squad-map.ts) reads. */
export interface SquadMapParts {
  /** x, y and z of every place. */
  pos: readonly number[];
  edges: readonly { a: number; b: number; time: number; ladder: boolean }[];
  /** Which building each place is in, counted from 1; 0 outdoors. */
  building: readonly number[];
  /** For every pair, two bits for each eye and body stance: visible samples of the body. */
  exposure: Uint8Array;
  /** For every pair, tenths of a second at a run, the same both ways. */
  travel: Uint8Array;
}

export function packSquadMap({
  pos,
  edges,
  building,
  exposure,
  travel,
}: SquadMapParts): Uint8Array {
  const n = building.length;
  // One half of the table says it all, and neighbouring rows are nearly equal.
  const half = new Uint8Array(n * n);
  for (let p = 1; p < n; p++)
    for (let q = 0; q < p; q++) half[p * n + q] = travel[p * n + q] - travel[(p - 1) * n + q];
  return Buffer.concat(
    [
      Uint32Array.of(n, edges.length),
      Float32Array.from(pos),
      Uint32Array.from(edges.flatMap(({ a, b }): number[] => [a, b])),
      Float32Array.from(edges, ({ time }): number => time),
      Uint8Array.from(edges, ({ ladder }): number => +ladder),
      Uint8Array.from(building),
      exposure,
      half,
    ].map((part): Uint8Array => new Uint8Array(part.buffer, part.byteOffset, part.byteLength))
  );
}
