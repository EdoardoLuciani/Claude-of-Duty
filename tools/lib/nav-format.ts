import { createHash } from 'node:crypto';

import { Detour, importNavMesh, type NavMesh, NavMeshQuery, Raw } from '@recast-navigation/core';

import { LADDER, LADDER_MOTOR_VERSION, type LadderDescriptor } from '../../src/ai/ladder.ts';
import {
  type BakedCoverPoint,
  COMPONENT_BYTES,
  COVER_BYTES,
  COVER_FLAGS_OFFSET,
  type DecodedNav,
  mergeLadderComponents,
  NAV_HEADER_BYTES,
  NAV_LADDER_FLAG,
  NAV_PROFILE,
  NO_WALKING_COMPONENT,
  readNavHeader,
  unpackNav,
} from '../../src/ai/nav-format.ts';
import { isRecord } from '../../src/core/guards.ts';
import type { WorldLadder } from '../../src/core/model-metadata.ts';

export const NAV_VERSION = 5;
export const NAV_LINK_RADIUS = 0.7;
const NAV_ENGINE = 'recast-navigation@0.44.0';
export const NAV_CONFIG = Object.freeze({
  cs: 0.045,
  ch: 0.05,
  tileSize: 256,
  walkableSlopeAngle: NAV_PROFILE.slope,
  walkableHeight: Math.ceil(NAV_PROFILE.height / 0.05),
  walkableClimb: Math.floor(NAV_PROFILE.step / 0.05),
  walkableRadius: Math.ceil(NAV_PROFILE.radius / 0.045),
  minRegionArea: 0,
  mergeRegionArea: 0,
  maxSimplificationError: 1,
  detailSampleDist: 1,
  detailSampleMaxError: 1,
});
const MAGIC = `OWSURF${String(NAV_VERSION).padStart(2, '0')}`,
  MAX_BYTES = 64 * 1024 * 1024;
interface PackMetadata {
  config: typeof NAV_CONFIG;
  bounds: { min: number[]; max: number[] };
  sourceHash?: string | undefined;
  collisionAsset?: string | undefined;
  ladders: readonly LadderDescriptor[];
}
interface NavMetadata extends PackMetadata {
  version: typeof NAV_VERSION;
  engine: typeof NAV_ENGINE;
  profile: typeof NAV_PROFILE;
  ladderMotorVersion: typeof LADDER_MOTOR_VERSION;
}
export interface ExpectedNav {
  sha256?: string;
  sourceHash?: string;
  collisionAsset?: string;
  ladders?: readonly LadderDescriptor[];
}

/** IDs bind to the exact ordered authored volume list, never proximity. */
export function checkedLadderDescriptors(
  volumes: readonly WorldLadder[]
): readonly LadderDescriptor[] {
  if (volumes.length > 1024) throw new Error('Too many ladders');
  return Object.freeze(
    volumes.map(({ x, z, y0, y1, radius, nx, nz }, volumeIndex): LadderDescriptor => {
      if (
        ![x, z, y0, y1, radius, nx, nz].every(Number.isFinite) ||
        nx === undefined ||
        nz === undefined ||
        Math.abs(Math.hypot(nx, nz) - 1) > 1e-6 ||
        y1 <= y0 ||
        y1 - y0 > 12 ||
        radius <= 0 ||
        radius > 2
      )
        throw new Error('Invalid ladder volume');
      const p = (offset: number, y: number): LadderDescriptor['points'][number] =>
        Object.freeze({ x: x + nx * offset, y: y + LADDER.footClearance, z: z + nz * offset });
      return Object.freeze({
        id: volumeIndex + 1,
        volumeIndex,
        normal: Object.freeze({ x: nx, y: 0, z: nz }),
        radius,
        points: Object.freeze([
          p(LADDER.lowerOffset, y0),
          p(0, y0),
          p(0, y1),
          p(LADDER.upperOffset, y1),
        ] as const),
      });
    })
  );
}

const check: (ok: unknown, why: string) => asserts ok = (ok, why): asserts ok => {
  if (!ok) throw new Error(`[nav] ${why}`);
};
function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(Number.isFinite);
}
export function navigationComponents(
  mesh: NavMesh
): Pick<DecodedNav, 'componentRecords' | 'walkingComponents'> {
  const surfaces: number[] = [],
    refs: number[] = [],
    index = new Map<number, number>();
  for (let i = 0; i < mesh.getMaxTiles(); i++) {
    const tile = mesh.getTile(i),
      header = tile.header();
    if (!header) continue;
    const base = mesh.getPolyRefBase(tile);
    for (let j = 0; j < header.polyCount(); j++) {
      const ref = base + j;
      surfaces.push(ref);
      if (tile.polys(j).getType() !== 0) continue;
      index.set(ref, refs.length);
      refs.push(ref);
    }
  }
  const parent = Int32Array.from({ length: refs.length }, (_, i): number => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (let i = 0; i < refs.length; i++) {
    const { tile, poly } = mesh.getTileAndPolyByRef(refs[i]);
    for (let k = poly.firstLink(); k !== Detour.DT_NULL_LINK; k = tile.links(k).next()) {
      const ref = tile.links(k).ref(),
        j = index.get(ref);
      if (j === undefined) continue;
      const a = root(i),
        b = root(j);
      if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
    }
  }
  const walkingComponents = new Map(refs.map((ref, i): [number, number] => [ref, root(i) + 1]));
  const componentRecords = new DataView(new ArrayBuffer(surfaces.length * COMPONENT_BYTES));
  for (let i = 0, offset = 0; i < surfaces.length; i++, offset += COMPONENT_BYTES) {
    const ref = surfaces[i];
    componentRecords.setUint32(offset, ref, true);
    componentRecords.setUint32(
      offset + 4,
      walkingComponents.get(ref) ?? NO_WALKING_COMPONENT,
      true
    );
  }
  return { componentRecords, walkingComponents };
}

export function packNav(
  metadata: PackMetadata,
  nav: Uint8Array,
  componentRecords: DataView,
  points: readonly BakedCoverPoint[]
): Uint8Array {
  const json = new TextEncoder().encode(
    JSON.stringify({
      ...metadata,
      version: NAV_VERSION,
      engine: NAV_ENGINE,
      profile: NAV_PROFILE,
      ladderMotorVersion: LADDER_MOTOR_VERSION,
    })
  );
  const jsonSize = (json.length + 3) & ~3;
  const compSize = componentRecords.byteLength,
    coverSize = points.length * COVER_BYTES;
  const out = new Uint8Array(NAV_HEADER_BYTES + jsonSize + nav.length + compSize + coverSize);
  const d = new DataView(out.buffer);
  out.set(new TextEncoder().encode(MAGIC));
  d.setUint32(8, jsonSize, true);
  d.setUint32(12, nav.length, true);
  d.setUint32(16, compSize / COMPONENT_BYTES, true);
  d.setUint32(20, points.length, true);
  out.fill(32, NAV_HEADER_BYTES, NAV_HEADER_BYTES + jsonSize);
  out.set(json, NAV_HEADER_BYTES);
  out.set(nav, NAV_HEADER_BYTES + jsonSize);
  let offset = NAV_HEADER_BYTES + jsonSize + nav.length;
  out.set(new Uint8Array(componentRecords.buffer, componentRecords.byteOffset, compSize), offset);
  offset += compSize;
  for (const p of points) {
    for (const [k, value] of [p.x, p.y, p.z, p.dx, p.dz, p.dist].entries())
      d.setFloat32(offset + k * 4, value, true);
    d.setUint32(offset + 24, p.surface, true);
    d.setUint32(offset + COVER_FLAGS_OFFSET, p.high ? 1 : 0, true);
    offset += COVER_BYTES;
  }
  return out;
}

function validateMetadata(
  value: unknown,
  expected: ExpectedNav,
  ladders: readonly LadderDescriptor[]
): asserts value is NavMetadata {
  if (
    !isRecord(value) ||
    !isRecord(value.bounds) ||
    !isNumberArray(value.bounds.min) ||
    !isNumberArray(value.bounds.max)
  ) {
    throw new Error('[nav] missing bounds');
  }
  if (value.version !== NAV_VERSION || value.engine !== NAV_ENGINE)
    throw new Error('[nav] unsupported bake version/engine');
  if (JSON.stringify(value.profile) !== JSON.stringify(NAV_PROFILE))
    throw new Error('[nav] incompatible infantry profile');
  if (JSON.stringify(value.config) !== JSON.stringify(NAV_CONFIG))
    throw new Error('[nav] incompatible bake configuration');

  const { min, max } = value.bounds;
  check(min.length === 3 && max.length === 3, 'missing bounds');
  for (let k = 0; k < 3; k++) check(min[k] <= max[k], 'invalid bounds');
  for (const key of ['sourceHash', 'collisionAsset'] as const)
    if (expected[key] !== undefined) check(value[key] === expected[key], `${key} mismatch`);
  check(value.ladderMotorVersion === LADDER_MOTOR_VERSION, 'incompatible ladder motor');
  check(
    JSON.stringify(value.ladders) === JSON.stringify(ladders),
    'authored ladder binding mismatch'
  );
}

/** Detour reconnects tiles on import. Check the actual directed links as well as the bytes. */
export function validateNativeNav(
  mesh: NavMesh,
  walkingComponents: ReadonlyMap<number, number>,
  ladders: readonly LadderDescriptor[]
): Map<number, { lowerRef: number; upperRef: number }> {
  const links = new Map<number, { lowerRef: number; upperRef: number }>();
  const query = new NavMeshQuery(mesh);
  query.defaultFilter.excludeFlags = NAV_LADDER_FLAG;
  try {
    for (let i = 0; i < mesh.getMaxTiles(); i++) {
      const tile = mesh.getTile(i),
        h = tile.header();
      if (!h) continue;
      for (let k = 0; k < h.offMeshConCount(); k++) {
        const connection = tile.offMeshCons(k),
          descriptor = ladders[connection.userId() - 1] as LadderDescriptor | undefined,
          ref = mesh.getPolyRefBase(tile) + connection.poly();
        if (!descriptor || links.has(ref)) throw new Error('[nav] unbound ladder');
        const poly = tile.polys(connection.poly());
        const ends = [0, 0];
        for (
          let link = poly.firstLink();
          link !== Detour.DT_NULL_LINK;
          link = tile.links(link).next()
        ) {
          const l = tile.links(link);
          if (l.edge() > 1 || !walkingComponents.has(l.ref()) || ends[l.edge()])
            throw new Error('[nav] invalid ladder ground link');
          ends[l.edge()] = l.ref();
        }
        for (let end = 0; end < 2; end++) {
          const p = descriptor.points[end ? 3 : 0],
            ground = ends[end];
          const nearest = query.findNearestPoly(p, {
            halfExtents: { x: NAV_LINK_RADIUS, y: NAV_PROFILE.step, z: NAV_LINK_RADIUS },
          });
          const actual = ground && mesh.getOffMeshConnectionPolyEndPoints(ends[0], ref);
          const foot = actual && actual.success ? (end ? actual.end : actual.start) : null;
          if (
            !foot ||
            !nearest.success ||
            !nearest.nearestRef ||
            walkingComponents.get(ground) !== walkingComponents.get(nearest.nearestRef) ||
            Math.abs(foot.y - p.y) > NAV_PROFILE.step ||
            Math.hypot(foot.x - p.x, foot.z - p.z) > NAV_LINK_RADIUS ||
            mesh.getTileAndPolyByRef(ground).poly.getType() !== 0
          )
            throw new Error('[nav] unattached/wrong-floor ladder');
          const reverse = mesh.getTileAndPolyByRef(ground);
          let incoming = false;
          for (
            let l = reverse.poly.firstLink();
            l !== Detour.DT_NULL_LINK;
            l = reverse.tile.links(l).next()
          )
            if (reverse.tile.links(l).ref() === ref) incoming = true;
          if (!incoming) throw new Error('[nav] missing reverse ladder link');
        }
        links.set(ref, { lowerRef: ends[0], upperRef: ends[1] });
      }
    }
    if (links.size !== ladders.length) throw new Error('[nav] missing ladder binding');
    return links;
  } finally {
    Raw.destroy(query.defaultFilter.raw);
    query.destroy();
  }
}

/** Detour must be initialized before validating the imported mesh. */
export function validateNav(
  raw: Uint8Array,
  expected: ExpectedNav
): DecodedNav<NavMetadata> & { polygons: number; componentCount: number } {
  check(raw.length >= NAV_HEADER_BYTES && raw.length <= MAX_BYTES, 'invalid bake size');
  const d = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const { jsonSize, navSize, count, coverCount } = readNavHeader(d);
  const coverStart = NAV_HEADER_BYTES + jsonSize + navSize + count * COMPONENT_BYTES;
  check(new TextDecoder().decode(raw.subarray(0, 8)) === MAGIC, 'unsupported bake magic');

  check(
    jsonSize > 0 && jsonSize <= 65536 && jsonSize % 4 === 0 && navSize % 4 === 0 && count > 0,
    'invalid section sizes'
  );
  check(coverStart + coverCount * COVER_BYTES === raw.length, 'bake lengths disagree');
  if (expected.sha256)
    check(
      createHash('sha256').update(raw).digest('hex') === expected.sha256,
      'manifest nav hash mismatch'
    );

  const bake = unpackNav(raw),
    meta: unknown = bake.meta;
  const ladders = expected.ladders ?? [];
  validateMetadata(meta, expected, ladders);
  for (let i = 0; i < coverCount; i++) {
    const p = bake.points[i];
    check(
      [p.x, p.y, p.z, p.dx, p.dz, p.dist].every(Number.isFinite) &&
        p.dist >= 0 &&
        bake.walkingComponents.has(p.surface),
      'invalid cover point'
    );
    check(
      d.getUint32(coverStart + i * COVER_BYTES + COVER_FLAGS_OFFSET, true) <= 1,
      'invalid cover flags'
    );
    check(Math.abs(Math.hypot(p.dx, p.dz) - 1) < 0.001, 'invalid cover direction');
    for (const [k, value] of [p.x, p.y, p.z].entries())
      check(
        value >= meta.bounds.min[k] - NAV_CONFIG.ch && value <= meta.bounds.max[k] + NAV_CONFIG.ch,
        'cover outside bounds'
      );
  }
  const { navMesh } = importNavMesh(bake.nav);
  try {
    const { componentRecords, walkingComponents } = navigationComponents(navMesh);
    check(
      componentRecords.byteLength === bake.componentRecords.byteLength,
      'imported polygon count mismatch'
    );
    // Verify each ref (including ladder polys), its order, and its walking ID/sentinel.
    for (let offset = 0; offset < componentRecords.byteLength; offset += COMPONENT_BYTES) {
      check(
        bake.componentRecords.getUint32(offset, true) === componentRecords.getUint32(offset, true),
        'invalid or duplicate surface'
      );
      check(
        bake.componentRecords.getUint32(offset + 4, true) ===
          componentRecords.getUint32(offset + 4, true),
        'walking component mismatch'
      );
    }
    const links = validateNativeNav(navMesh, walkingComponents, ladders);
    const components = mergeLadderComponents(componentRecords, walkingComponents, links);
    return { ...bake, meta, polygons: count, componentCount: new Set(components.values()).size };
  } finally {
    navMesh.destroy();
  }
}
