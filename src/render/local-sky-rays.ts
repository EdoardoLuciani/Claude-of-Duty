import type { QuerySnapshot } from '../physics/query-snapshot.ts';

export const RAYS = 384;
export const COARSE_RAYS = RAYS / 2;
export const ROW = 4 * (RAYS + 1);

export function directions(): Float32Array<ArrayBuffer> {
  const data = new Float32Array(ROW);
  for (let i = 0; i < RAYS; i++) {
    const j = 2 * (i % COARSE_RAYS) + Number(i >= COARSE_RAYS),
      y = ((j + 0.5) * 2) / RAYS - 1,
      a = j * 2.399963229728653,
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
  moved: boolean;
}
export interface TraceBatch {
  type: 'trace';
  version: number;
  sunRevision: number;
  sun: [number, number, number];
  beam: boolean;
  sites: TraceSite[];
}
export type TraceMessage = TraceBatch | { type: 'world'; snapshot: QuerySnapshot };
