#!/usr/bin/env bun
/** Validate generated runtime world assets without regenerating them. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

import { init } from '@recast-navigation/core';

import { errorMessage } from '../src/core/guards.ts';
import type { WorldManifest } from '../src/core/model-metadata.ts';
import { PLAYABLE_MAPS, SESSION_MODE_POLICY } from '../src/core/playable-maps.ts';
import { SURFACE_NAMES } from '../src/physics/surfaces.ts';
import { PALETTE } from '../src/world/palette.ts';
import { readWorldManifest } from './lib/model-metadata-parse.ts';
import { checkedLadderDescriptors, validateNav } from './lib/nav-format.ts';
import {
  TRANSFER_GZIP_LIMIT,
  TRANSFER_LIMIT,
  transferInputs,
  validateTransfer,
} from './lib/transfer-format.ts';
import { minimapSize } from './worldgen/minimap-bake.ts';
import { worldSourceHash } from './worldgen/source-hash.ts';

/** The parts of our exporter's glTF that the checks read. */
interface Gltf {
  nodes: {
    name?: string;
    mesh?: number;
    extras?: Record<string, unknown>;
    extensions?: { EXT_mesh_gpu_instancing?: { attributes: Record<string, number> } };
  }[];
  meshes: { primitives: { indices: number; attributes: Record<string, number> }[] }[];
  accessors: { count: number; type: string }[];
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values: args } = parseArgs({
  options: { manifest: { type: 'string', default: 'public/models/world/level.json' } },
});
const manifestPath = resolve(ROOT, args.manifest);
const meta = readWorldManifest(manifestPath);
const errors: string[] = [];
const paletteKeys: ReadonlySet<unknown> = new Set(Object.keys(PALETTE));
const surfaces: ReadonlySet<unknown> = new Set(SURFACE_NAMES);
let compressedBytes = 0;

const fail = (message: string): number => errors.push(message);

/** Read a product, whose name ends in `.<first 12 hex of sha256(bytes)>.<ext>`. */
function readAsset(kind: keyof WorldManifest['assets'], ext: string): Buffer {
  const name = meta.assets[kind];
  if (!name) throw new Error(`the manifest names no ${kind} asset`);
  const bytes = readFileSync(join(dirname(manifestPath), name));
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  if (!name.endsWith(`.${hash}.${ext}`))
    fail(`${kind} filename does not match its content hash: ${name}`);
  compressedBytes += bytes.length;
  return bytes;
}

function readGltf(kind: 'visual' | 'collision'): Gltf {
  const glb = gunzipSync(readAsset(kind, 'glb.gz'));
  // oxlint-disable-next-line typescript/no-unsafe-return -- written by the exporter.
  return JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
}

interface MeshNode {
  label: string;
  extras: Record<string, unknown>;
  primitives: Gltf['meshes'][number]['primitives'];
  triangles: number;
  /** Absent when the node is not instanced. */
  instances: number | undefined;
}

function meshNodes({ nodes, meshes, accessors }: Gltf, kind: string): MeshNode[] {
  const found: MeshNode[] = [];
  for (const { name, mesh, extras = {}, extensions } of nodes) {
    if (mesh === undefined) continue;
    const label = `${kind} node ${name}`;
    const { primitives } = meshes[mesh];
    let triangles = 0;
    for (const { indices } of primitives) {
      const { count } = accessors[indices];
      if (count % 3 !== 0) fail(`${label} has ${count} indices, which is not divisible by three`);
      triangles += count / 3;
    }
    const instanced = extensions?.EXT_mesh_gpu_instancing;
    const counts = Object.values(instanced?.attributes ?? {}).map(
      (i): number => accessors[i].count
    );
    if (new Set(counts).size > 1) fail(`${label} has inconsistent GPU instance accessor counts`);
    found.push({ label, extras, primitives, triangles, instances: counts.at(0) });
  }
  return found;
}

function inspectVisual(gltf: Gltf): Omit<WorldManifest['stats'], 'collideTris'> {
  const nodes = meshNodes(gltf, 'visual');
  const stats = { drawCalls: nodes.length, staticTris: 0, instTris: 0, instances: 0 };
  for (const { label, extras, triangles, instances } of nodes) {
    if (!paletteKeys.has(extras.palette))
      fail(`${label} has unknown or missing palette "${String(extras.palette)}"`);
    const { owLodDist } = extras;
    if (owLodDist !== undefined && !(typeof owLodDist === 'number' && owLodDist > 0))
      fail(`${label} has an invalid owLodDist`);
    if (instances === undefined) stats.staticTris += triangles;
    else {
      stats.instances += instances;
      stats.instTris += triangles * instances;
    }
  }
  return stats;
}

function inspectCollision(gltf: Gltf): number {
  let collideTris = 0;
  for (const { label, extras, primitives, triangles, instances = 1 } of meshNodes(
    gltf,
    'collision'
  )) {
    const { surface, ballisticSurface, sheetThickness } = extras;
    if (!surfaces.has(surface))
      fail(`${label} has unknown or missing surface "${String(surface)}"`);
    if (!surfaces.has(ballisticSurface)) fail(`${label} has missing or invalid ballisticSurface`);
    if (!(typeof sheetThickness === 'number' && sheetThickness >= 0))
      fail(`${label} must declare a non-negative sheetThickness`);
    for (const { attributes } of primitives) {
      const solid = gltf.accessors.at(attributes._SOLID ?? NaN);
      if (solid?.type !== 'SCALAR' || solid.count !== gltf.accessors[attributes.POSITION].count)
        fail(`${label} must preserve per-vertex solid IDs`);
    }
    collideTris += triangles * instances;
  }
  return collideTris;
}

function requireUnique(items: readonly { id: string }[], label: string): void {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (seen.has(id)) fail(`duplicate ${label} id "${id}"`);
    seen.add(id);
  }
}

async function attempt<T>(label: string, run: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    fail(`${label} is invalid: ${errorMessage(error)}`);
    return undefined;
  }
}

const sourceHash = worldSourceHash(ROOT);
if (meta.sourceHash !== sourceHash)
  fail(
    `manifest sourceHash is ${meta.sourceHash}, expected ${sourceHash}; run bun tools/export-world.ts`
  );

const map = PLAYABLE_MAPS.find((entry): boolean => entry.id === meta.mapId);
if (!map) fail(`unknown playable map ID ${meta.mapId}`);
const survival = !!map && SESSION_MODE_POLICY[map.mode].survivalSystems;
for (let i = 0; i < 3; i++)
  if (meta.bounds.min[i] > meta.bounds.max[i]) fail(`manifest bounds are inverted on axis ${i}`);
const intel = meta.WORLD?.MARKERS?.INTEL ?? [];
// Intel exists only alongside the survival systems that consume it.
const intelCount = survival ? 14 : 0;
if (intel.length !== intelCount)
  fail(`WORLD.MARKERS.INTEL must contain ${intelCount} authored points, found ${intel.length}`);
requireUnique(intel, 'intel marker');
requireUnique(meta.spawns, 'spawn');
requireUnique(
  (meta.buildings ?? []).map(({ spec }): { id: string } => spec),
  'building'
);

const visual = await attempt('visual GLB', () => inspectVisual(readGltf('visual')));
const collideTris = await attempt('collision GLB', () => inspectCollision(readGltf('collision')));
const actual = { ...visual, collideTris };
for (const key of ['staticTris', 'instTris', 'instances', 'drawCalls', 'collideTris'] as const)
  if (meta.stats[key] !== actual[key])
    fail(`manifest stats.${key} is ${meta.stats[key]}, but the GLB contains ${actual[key]}`);
await attempt('minimap PNG', async (): Promise<void> => {
  const { format, width, height } = await new Bun.Image(readAsset('minimap', 'png')).metadata();
  const size = minimapSize(meta.bounds);
  if (format !== 'png' || width !== size.width || height !== size.height)
    throw new Error(`dimensions must be ${size.width}×${size.height}`);
});
await attempt('sky transfer', (): void => {
  const bytes = readAsset('sky', 'bin.gz');
  if (bytes.length > TRANSFER_GZIP_LIMIT) throw new Error('gzip budget');
  validateTransfer(
    gunzipSync(bytes, { maxOutputLength: TRANSFER_LIMIT }),
    transferInputs(ROOT, meta.assets.collision, meta.transform, meta.skyConfigHash)
  );
});
let navPolygons = 0;
if (survival)
  await attempt('nav bake', async (): Promise<void> => {
    const { navigation, assets, volumes = [] } = meta;
    await init();
    const { polygons, points, componentCount } = validateNav(
      gunzipSync(readAsset('nav', 'bin.gz')),
      {
        ...(navigation && { sha256: navigation.sha256 }),
        sourceHash: meta.sourceHash,
        collisionAsset: assets.collision,
        ladders: checkedLadderDescriptors(volumes),
      }
    );
    if (
      !points.length ||
      polygons !== navigation?.polygons ||
      points.length !== navigation.coverPoints ||
      componentCount !== navigation.components
    )
      throw new Error('statistics disagree');
    navPolygons = polygons;
  });

if (errors.length) {
  for (const message of errors) console.error(`[validate-world] ${message}`);
  console.error(
    `[validate-world] failed with ${errors.length} error${errors.length === 1 ? '' : 's'}`
  );
  process.exit(1);
}

const { drawCalls, instances } = meta.stats;
console.log(
  `[validate-world] ok — ${drawCalls} draws, ${instances} instances, ` +
    `${meta.stats.collideTris} collision tris, ${(compressedBytes / 1048576).toFixed(1)} MiB compressed` +
    (survival ? `, nav ${navPolygons} polygons` : '')
);
