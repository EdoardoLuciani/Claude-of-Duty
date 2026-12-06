import type { QuerySnapshot } from '../physics/query-snapshot.ts';

export const RAYS = 192;
export const ROW = 4 * RAYS;

export function directions(): Float32Array<ArrayBuffer> {
  const data = new Float32Array(ROW);
  for (let i = 0; i < RAYS; i++) {
    const y = ((i + 0.5) * 2) / RAYS - 1,
      a = i * 2.399963229728653,
      r = Math.sqrt(1 - y * y);
    data.set([r * Math.cos(a), y, r * Math.sin(a), 0], i * 4);
  }
  return data;
}

export interface TraceSite {
  site: number;
  owner: number;
  x: number;
  y: number;
  z: number;
  primary: boolean;
}
export interface TraceBatch {
  sunRevision: number;
  sun: [number, number, number];
  count: number;
  sites: TraceSite[];
  rows: Float32Array<ArrayBuffer>;
}
export type TraceMessage = TraceBatch | QuerySnapshot;
