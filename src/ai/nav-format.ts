// Decoder for the first-party Detour bake. Its producer and strict validator live in tools/.
import { INFANTRY } from './capabilities.ts';
import type { LadderDescriptor } from './ladder.ts';

export const NAV_LADDER_FLAG = 2;
export const NAV_PROFILE = Object.freeze({
  radius: INFANTRY.navRadius,
  height: INFANTRY.height * INFANTRY.maxScale,
  crouchHeight: INFANTRY.crouchHeight * INFANTRY.maxScale,
  step: INFANTRY.stepHeight,
  slope: INFANTRY.slopeDegrees,
  stance: 'standing',
});

export const NAV_HEADER_BYTES = 24,
  COMPONENT_BYTES = 8,
  NO_WALKING_COMPONENT = 0,
  COVER_BYTES = 32,
  COVER_FLAGS_OFFSET = 28;

export interface BakedCoverPoint {
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
  dist: number;
  surface: number;
  high: boolean;
  claimed: number;
}

interface RuntimeNavMetadata {
  bounds: { min: number[]; max: number[] };
  ladders: readonly LadderDescriptor[];
}

interface NavHeader {
  jsonSize: number;
  navSize: number;
  count: number;
  coverCount: number;
}
export interface DecodedNav<Meta = RuntimeNavMetadata> {
  meta: Meta;
  nav: Uint8Array;
  componentRecords: DataView;
  walkingComponents: Map<number, number>;
  points: BakedCoverPoint[];
}

export function readNavHeader(d: DataView): NavHeader {
  return {
    jsonSize: d.getUint32(8, true),
    navSize: d.getUint32(12, true),
    count: d.getUint32(16, true),
    coverCount: d.getUint32(20, true),
  };
}

export function unpackNav(buffer: ArrayBuffer | ArrayBufferView): DecodedNav {
  const bytes =
    buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer)
      : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { jsonSize, navSize, count, coverCount } = readNavHeader(d);
  const navStart = NAV_HEADER_BYTES + jsonSize,
    componentsStart = navStart + navSize,
    coverStart = componentsStart + count * COMPONENT_BYTES;
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- tools/validate-world-assets.ts validates the baked metadata.
  const meta: RuntimeNavMetadata = JSON.parse(
    new TextDecoder().decode(bytes.subarray(NAV_HEADER_BYTES, navStart))
  );
  const nav = bytes.subarray(navStart, componentsStart);
  const componentRecords = new DataView(
    bytes.buffer,
    bytes.byteOffset + componentsStart,
    count * COMPONENT_BYTES
  );
  const walkingComponents = new Map<number, number>();
  for (let offset = 0; offset < componentRecords.byteLength; offset += COMPONENT_BYTES) {
    const walking = componentRecords.getUint32(offset + 4, true);
    if (walking !== NO_WALKING_COMPONENT)
      walkingComponents.set(componentRecords.getUint32(offset, true), walking);
  }
  const points: BakedCoverPoint[] = [];
  for (let i = 0, offset = coverStart; i < coverCount; i++, offset += COVER_BYTES) {
    points.push({
      x: d.getFloat32(offset, true),
      y: d.getFloat32(offset + 4, true),
      z: d.getFloat32(offset + 8, true),
      dx: d.getFloat32(offset + 12, true),
      dz: d.getFloat32(offset + 16, true),
      dist: d.getFloat32(offset + 20, true),
      surface: d.getUint32(offset + 24, true),
      high: d.getUint32(offset + COVER_FLAGS_OFFSET, true) === 1,
      claimed: -1,
    });
  }
  return { meta, nav, componentRecords, walkingComponents, points };
}

/** Join only the walking groups touched by ladders, then number the merged groups in bake order. */
export function mergeLadderComponents(
  records: DataView,
  walkingComponents: ReadonlyMap<number, number>,
  links: ReadonlyMap<number, { lowerRef: number; upperRef: number }>
): Map<number, number> {
  const parent = new Map<number, number>(),
    ladderGroups = new Map<number, number>();
  const root = (id: number): number => {
    let next: number | undefined;
    while ((next = parent.get(id)) !== undefined) id = next;
    return id;
  };
  for (const [ref, { lowerRef, upperRef }] of links) {
    const lower = root(walkingComponents.get(lowerRef)!),
      upper = root(walkingComponents.get(upperRef)!);
    if (lower !== upper) parent.set(upper, lower);
    ladderGroups.set(ref, lower);
  }

  // The first polygon (including ladder polygons) determines the merged ID,
  // preserving the Detour polygon ordinal used by the full bake.
  const remap = new Uint32Array(records.byteLength / COMPONENT_BYTES + 1);
  const components = new Map<number, number>();
  for (
    let ordinal = 1, offset = 0;
    offset < records.byteLength;
    ordinal++, offset += COMPONENT_BYTES
  ) {
    const ref = records.getUint32(offset, true),
      walking = records.getUint32(offset + 4, true),
      group = walking === NO_WALKING_COMPONENT ? ladderGroups.get(ref)! : walking;
    let merged = remap[group];
    if (merged === 0) {
      const representative = root(group);
      merged = remap[representative] ||= ordinal;
      remap[group] = merged;
    }
    components.set(ref, merged);
  }
  return components;
}
