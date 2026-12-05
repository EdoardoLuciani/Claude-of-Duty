import type { BufferGeometry } from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

/** Optional RGB multiplier in static world meshes, separate from COLOR_0 surface masks. */
export const WORLD_BATCH_TINT = '_batchtint';

// Parsed optional metadata may be present as undefined; it is not a state patch.
export type ModelVec3 = [number, number, number];
export interface SoldierWeapon {
  muzzle: ModelVec3;
  foregrip: ModelVec3;
  magBottom: ModelVec3;
  ejection: ModelVec3;
  stockTop: ModelVec3;
}
interface SoldierVariant {
  camo: string;
  clothTint: ModelVec3;
  gearTint: ModelVec3;
  plateTint: ModelVec3;
  skinTint: ModelVec3;
  helmet: boolean;
  helmetCover?: boolean | undefined;
  helmetTint?: ModelVec3 | undefined;
  headWrap?: boolean | undefined;
  goggles: boolean;
  gogglesDown?: boolean | undefined;
  shades?: boolean | undefined;
  faceWrap: boolean;
  maskHard?: boolean | undefined;
  beard: boolean;
  kneePads: boolean;
  fullCarrier: boolean;
  weapon: string;
  bulk: number;
  scale: number;
}
export interface SoldierMetadata {
  name: string;
  slots: string[];
  weapon: SoldierWeapon;
  stats: { vertices: number; triangles: number };
  variant: SoldierVariant;
}
export interface SoldierRecord extends SoldierMetadata {
  geometry: BufferGeometry;
}
export interface WorldBuilding {
  spec: {
    x: number;
    z: number;
    w: number;
    d: number;
    enterable?: boolean | undefined;
    collapse?: boolean | undefined;
    ruin?: boolean | undefined;
    setback?: { from?: number | undefined } | undefined;
  };
  floorY?: number[] | undefined;
  roofY?: number | undefined;
}
export interface WorldLadder {
  kind: 'ladder';
  x: number;
  z: number;
  y0: number;
  y1: number;
  radius: number;
  nx?: number | undefined;
  nz?: number | undefined;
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
export interface WorldMarkers {
  COURSE?: CourseGate[] | undefined;
  INTEL?: WorldIntelMarker[] | undefined;
  RANGE_STATION?: WorldRangeStation | undefined;
  RANGE_TARGETS?: readonly WorldRangeTarget[] | undefined;
}
export interface WorldMarkerData {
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
  alleys?: Array<{ rect: [number, number, number, number]; surface: string }> | undefined;
}
/** Labels for the baked minimap image, which covers the manifest's world bounds. */
export interface WorldMinimap {
  labels: { x: number; z: number; w: number; code: string; text: string | null }[];
}
export interface WorldManifest {
  version: 2;
  mapId: string;
  sourceHash: string;
  assets: { visual: string; collision: string; minimap: string; nav?: string | undefined };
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
  /** Shared diffuser: projected face area and authored visible fraction of nominal intensity. */
  streetLens: { areaM2: number; faceFraction: number };
  lights: Array<{
    kind: string;
    position: ModelVec3;
    color: ModelVec3;
    range: number;
    dayCd: number;
    nightCd: number;
  }>;
  WORLD?: WorldMarkerData | undefined;
  query?: WorldQueryData | undefined;
}
export interface WorldPrefetch {
  meta: WorldManifest;
  visual: GLTF;
  collision: GLTF;
  navBytes: ArrayBuffer | undefined;
  minimapPng: Promise<Blob>;
}
