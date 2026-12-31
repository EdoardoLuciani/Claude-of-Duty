import type { Group } from 'three';

// Parsed optional metadata may be present as undefined; it is not a state patch.
export type ModelVec3 = [number, number, number];
interface WorldBuilding {
  /** Footprint in level space. */
  spec: { id: string; x: number; z: number; w: number; d: number };
}
export interface WorldLadder {
  kind: 'ladder';
  x: number;
  z: number;
  y0: number;
  y1: number;
  radius: number;
  nx: number;
  nz: number;
}
export interface WorldIntelMarker {
  id: string;
  tag?: string | undefined;
  position: ModelVec3;
}
export interface WorldRangeStation {
  x: number;
  z: number;
}
export interface CourseGate {
  action: string;
  position: ModelVec3;
  radius: number;
  hint: string;
}
export interface WorldRangeTarget {
  label?: string | undefined;
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
}
interface WorldMarkers {
  COURSE?: CourseGate[] | undefined;
  INTEL?: WorldIntelMarker[] | undefined;
  RANGE_STATION?: WorldRangeStation | undefined;
  RANGE_TARGETS?: readonly WorldRangeTarget[] | undefined;
}
interface WorldMarkerData {
  MARKERS?: WorldMarkers | undefined;
}
interface WorldStreet {
  halfWidth: number;
  kerb: number;
  walkH: number;
  zMin: number;
  zMax: number;
}
interface WorldQueryData {
  street?: WorldStreet | undefined;
}
/** Labels for the baked minimap image, which covers the manifest's world bounds. */
export interface WorldMinimap {
  labels: { x: number; z: number; w: number; code: string; text: string | null }[];
}
export interface WorldManifest {
  version: 2;
  mapId: string;
  sourceHash: string;
  assets: {
    visual: string;
    collision: string;
    minimap: string;
    sky: string;
    nav?: string | undefined;
  };
  minimap: WorldMinimap;
  navigation?:
    | {
        version: number;
        sha256: string;
        polygons?: number | undefined;
        components?: number | undefined;
        coverPoints?: number | undefined;
      }
    | undefined;
  transform: number[];
  bounds: { min: ModelVec3; max: ModelVec3 };
  spawns: Array<{ position: ModelVec3; forward?: ModelVec3 | undefined; yaw: number; tag: string }>;
  buildings?: WorldBuilding[] | undefined;
  volumes?: WorldLadder[] | undefined;
  stats: {
    staticTris: number;
    instTris: number;
    instances: number;
    drawCalls: number;
    collideTris: number;
  };
  lights: Array<{
    kind: string;
    position: ModelVec3;
    color: ModelVec3;
    range: number;
    dayCd: number;
    nightCd: number;
    /** World height the light stops at. */
    ceiling?: number;
  }>;
  WORLD?: WorldMarkerData | undefined;
  query?: WorldQueryData | undefined;
}
export interface WorldPrefetch {
  meta: WorldManifest;
  visual: Group;
  collision: Group | undefined;
  skyBytes: ArrayBuffer | undefined;
  navBytes: ArrayBuffer | undefined;
  minimapPng: Promise<Blob>;
}
