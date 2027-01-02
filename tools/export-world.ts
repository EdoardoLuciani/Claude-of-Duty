#!/usr/bin/env bun
/** Compile and cook the authored worlds. */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import * as THREE from 'three';

import { Assembler } from '#worldgen/builder';
import { bakeMinimap } from '#worldgen/minimap-bake';
import { bakePhysicsNav } from '#worldgen/nav-bake';

import { gltfpack } from '../build/gltfpack.ts';
import { PLAYABLE_MAPS, SESSION_MODE_POLICY } from '../src/core/playable-maps.ts';
import { isMesh } from '../src/core/three-guards.ts';
import { PhysicsSystem } from '../src/physics/index.ts';
import { parseSurfaceName } from '../src/physics/surfaces.ts';
import { exportGlb } from './lib/export-glb.ts';
import { readWorldManifest } from './lib/model-metadata-parse.ts';
import { NAV_VERSION } from './lib/nav-format.ts';
import { transferInputs } from './lib/transfer-format.ts';
import { writeAtomic } from './lib/write-atomic.ts';
import { bakeMeshes } from './worldgen/blender-meshes.ts';
import type { BakedManifest } from './worldgen/metadata.ts';
import { buildCollision } from './worldgen/pack.ts';
import { PLAYABLE_MAP_BUILDERS } from './worldgen/playable-builds.ts';
import { worldSourceHash } from './worldgen/source-hash.ts';
import { bakeTransfer } from './worldgen/transfer-bake.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values: args } = parseArgs({
  options: {
    out: { type: 'string' },
    force: { type: 'boolean' },
    check: { type: 'boolean' },
  },
});
const OUT = resolve(ROOT, args.out ?? 'public/models/world');

function assetName(kind: string, data: Uint8Array, ext = 'glb.gz'): string {
  const hash = createHash('sha256').update(data).digest('hex').slice(0, 12);
  return `level-${kind}.${hash}.${ext}`;
}

function cacheReady(out: string, sourceHash: string): boolean {
  const file = join(out, 'level.json');
  if (args.force || args.check || !existsSync(file)) return false;
  const manifest = readWorldManifest(file);
  return (
    manifest.sourceHash === sourceHash &&
    // The compiler decides which assets a map has; the validator below checks that set.
    Object.values(manifest.assets).every((name): boolean => !!name && existsSync(join(out, name)))
  );
}

/** Compress the drawn world. The materials name the finishes, so they stay apart, and have
 * no maps, so it must be told to keep the texture coordinates. 16 bits hold positions within 2 mm
 * in town. */
function cookVisual(glb: Buffer): Buffer {
  const scratch = mkdtempSync(join(tmpdir(), 'world-cook-'));
  try {
    const source = join(scratch, 'source.glb');
    const cooked = join(scratch, 'cooked.glb');
    writeFileSync(source, glb);
    gltfpack(source, cooked, '-km -ke -kv -mi -vpf -vp 16 -vtf -vt 16 -cc'.split(' '));
    return readFileSync(cooked);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** JSON would turn NaN or Infinity into null. */
function finite(key: string, value: unknown): unknown {
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new Error(`[world] ${key} in the manifest is ${value}`);
  return value;
}

async function compileWorld(
  out: string,
  map: (typeof PLAYABLE_MAPS)[number],
  sourceHash: string
): Promise<void> {
  const started = performance.now();
  const A = new Assembler();
  const { metadata, playable } = PLAYABLE_MAP_BUILDERS[map.id](A);
  const visualRoot = new THREE.Group();
  visualRoot.name = 'world';
  // Keep collision/nav on the canonical buckets, independent of visual compaction.
  const collisionSource = new THREE.Scene();
  A.finalize(visualRoot, collisionSource);

  const collision = buildCollision(collisionSource);
  const collisionBuffer = await exportGlb(collision.scene);
  const collisionGzip = gzipSync(collisionBuffer, { level: 9 });
  const collisionFile = assetName('collision', collisionGzip);
  const stats = { ...A.stats, collideTris: collision.collideTris };
  const phys = new PhysicsSystem();
  collision.scene.updateWorldMatrix(true, true);
  collision.scene.traverse((object): void => {
    const surface: unknown = object.userData.surface;
    if (isMesh(object) && surface) phys.addStatic(object, parseSurfaceName(surface));
  });
  phys.rebuildStatic();
  const gatherSky = await bakeTransfer(
    map.id,
    phys.staticWorld,
    transferInputs(ROOT, collisionFile, metadata.transform),
    playable,
    !args.force && !args.check
  );
  // Workers bake navigation and light while this thread exports the visuals and minimap.
  const navBake = SESSION_MODE_POLICY[map.mode].survivalSystems
    ? bakePhysicsNav(
        phys,
        new THREE.Box3(
          new THREE.Vector3(...metadata.bounds.min),
          new THREE.Vector3(...metadata.bounds.max)
        ),
        { sourceHash, collisionAsset: collisionFile },
        metadata.volumes
      )
    : undefined;
  const skyBake = gatherSky();
  const visualScene = new THREE.Scene();
  visualScene.add(visualRoot);
  const visualGzip = gzipSync(cookVisual(await exportGlb(visualScene)), { level: 9 });
  const visualFile = assetName('visual', visualGzip);
  const minimap = bakeMinimap(phys.staticWorld, metadata);
  const minimapFile = assetName('minimap', minimap, 'png');
  const nav = await navBake;
  const navGzip = nav && gzipSync(Buffer.from(nav.buffer), { level: 9 });
  const navFile = navGzip && assetName('nav', navGzip, 'bin.gz');
  const skyGzip = await skyBake;
  const skyFile = assetName('sky', skyGzip, 'bin.gz');
  const manifest = {
    version: 2,
    sourceHash,
    ...metadata,
    mapId: map.id,
    assets: {
      visual: visualFile,
      collision: collisionFile,
      minimap: minimapFile,
      sky: skyFile,
      nav: navFile,
    },
    navigation: nav && {
      version: NAV_VERSION,
      sha256: createHash('sha256').update(nav.buffer).digest('hex'),
      polygons: nav.polygons,
      components: nav.components,
    },
    stats,
  } satisfies BakedManifest;
  const manifestData = `${JSON.stringify(manifest, finite, 2)}\n`;

  const products = new Map<string, Buffer>([
    [visualFile, visualGzip],
    [collisionFile, collisionGzip],
    [minimapFile, minimap],
    [skyFile, skyGzip],
  ]);
  if (navFile && navGzip) products.set(navFile, navGzip);
  // Publish the manifest last, once all its content-addressed assets exist.
  products.set('level.json', Buffer.from(manifestData));
  for (const [name, bytes] of products) {
    const file = join(out, name);
    if (!args.check) writeAtomic(file, bytes);
    else if (!existsSync(file) || !readFileSync(file).equals(bytes))
      throw new Error(`[world] generated asset is stale: ${file}`);
  }
  if (!args.check) {
    for (const file of readdirSync(out)) {
      if (/^level-(visual|collision|minimap|nav|sky)\./.test(file) && !products.has(file))
        rmSync(join(out, file));
    }
  }

  console.log(
    `[world] ${args.check ? 'verified' : 'exported'} ${map.label}: ` +
      `${stats.drawCalls} draws / ${stats.instances} instances, ` +
      `${stats.collideTris} collision tris, ${(visualGzip.length / 1048576).toFixed(1)} + ` +
      `${(collisionGzip.length / 1048576).toFixed(1)} MiB` +
      (nav ? `, nav ${nav.polygons} polygons / ${nav.components} components` : '') +
      ` in ${(performance.now() - started).toFixed(0)}ms`
  );
}

const sourceHash = worldSourceHash(ROOT);
bakeMeshes(); // the world tests read them too, even when both worlds are up to date
for (const map of PLAYABLE_MAPS) {
  const out = join(OUT, map.bundleDirectory);
  if (cacheReady(out, sourceHash)) console.log(`[world] up to date: ${map.label}`);
  else await compileWorld(out, map, sourceHash);
}
const results = await Promise.all(
  PLAYABLE_MAPS.map(
    ({ bundleDirectory }): Promise<number> =>
      Bun.spawn(
        [
          process.execPath,
          resolve(ROOT, 'tools/validate-world-assets.ts'),
          `--manifest=${join(OUT, bundleDirectory, 'level.json')}`,
        ],
        { cwd: ROOT, stdio: ['inherit', 'inherit', 'inherit'] }
      ).exited
  )
);
if (results.some((code): boolean => code !== 0)) process.exit(1);
