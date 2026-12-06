#!/usr/bin/env bun
/** Compile the authored worlds and cook meshoptimizer collision. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';

import * as THREE from 'three';

import { Assembler } from '#worldgen/builder';
import { bakeMinimap } from '#worldgen/minimap-bake';
import { bakePhysicsNav } from '#worldgen/nav-bake';

import { isRecord } from '../src/core/guards.ts';
import { PLAYABLE_MAPS, SESSION_MODE_POLICY } from '../src/core/playable-maps.ts';
import type { PlayableMap } from '../src/core/playable-maps.ts';
import { isMesh } from '../src/core/three-guards.ts';
import type { MaterialOptions } from '../src/materials/index.ts';
import { PhysicsSystem } from '../src/physics/index.ts';
import { surfaceIndex } from '../src/physics/surfaces.ts';
import { exportGlb } from './lib/export-glb.ts';
import { NAV_VERSION } from './lib/nav-format.ts';
import {
  skyConfigHash,
  transferInputs,
  validateTransfer,
  TRANSFER_GZIP_LIMIT,
  TRANSFER_LIMIT,
  type TransferInputs,
} from './lib/transfer-format.ts';
import { writeAtomic } from './lib/write-atomic.ts';
import { buildCollision } from './worldgen/pack.ts';
import { PLAYABLE_MAP_BUILDERS } from './worldgen/playable-builds.ts';
import { worldSourceHash } from './worldgen/source-hash.ts';
import { bakeTransfer } from './worldgen/transfer-bake.ts';
import { overheadRegions } from './worldgen/transfer-charts.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values: args } = parseArgs({
  options: { out: { type: 'string' }, force: { type: 'boolean' }, check: { type: 'boolean' } },
});
const OUT = resolve(ROOT, args.out ?? 'public/models/world');

function run(command: string, commandArgs: string[]): Promise<void> {
  return new Promise((done, reject): void => {
    const child = spawn(command, commandArgs, { cwd: ROOT, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code): void =>
      code === 0 ? done() : reject(new Error(`${command} exited with ${code}`))
    );
  });
}

function assetName(kind: string, data: Uint8Array, ext = 'glb.gz'): string {
  const hash = createHash('sha256').update(data).digest('hex').slice(0, 12);
  return `level-${kind}.${hash}.${ext}`;
}

function cacheReady(out: string, map: PlayableMap, sourceHash: string): boolean {
  if (args.force || args.check) return false;
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(out, 'level.json'), 'utf8'));
    if (
      !isRecord(manifest) ||
      manifest.sourceHash !== sourceHash ||
      manifest.mapId !== map.id ||
      !isRecord(manifest.assets)
    )
      return false;
    // The compiler decides which assets a map has; the validator below checks that set.
    return Object.values(manifest.assets).every(
      (file): boolean => typeof file === 'string' && existsSync(join(out, file))
    );
  } catch {
    return false;
  }
}

/** The world may be stale while the bound sky product is still current. Never reuse on --check. */
function cachedSky(out: string, inputs: TransferInputs): Buffer | undefined {
  if (args.force || args.check) return;
  try {
    const old: unknown = JSON.parse(readFileSync(join(out, 'level.json'), 'utf8'));
    if (!isRecord(old) || !isRecord(old.assets)) return;
    const name = old.assets.sky;
    if (typeof name !== 'string' || !/^level-sky\.[a-f\d]{12}\.bin\.gz$/.test(name)) return;
    const gz = readFileSync(join(out, name));
    if (gz.length > TRANSFER_GZIP_LIMIT || assetName('sky', gz, 'bin.gz') !== name) return;
    validateTransfer(gunzipSync(gz, { maxOutputLength: TRANSFER_LIMIT }), inputs);
    console.log(`[transfer] reused ${name}`);
    return gz;
  } catch {
    return;
  }
}

async function compileWorld(
  out: string,
  map: (typeof PLAYABLE_MAPS)[number],
  sourceHash: string
): Promise<void> {
  const started = performance.now();
  const materialCache = new Map<string, THREE.MeshStandardMaterial>();
  const materials = {
    get(name: string, options: MaterialOptions = {}): THREE.MeshStandardMaterial {
      const key = `${name}|${!!options.vertexMasks}`;
      return materialCache.getOrInsertComputed(
        key,
        (): THREE.MeshStandardMaterial =>
          new THREE.MeshStandardMaterial({ name, vertexColors: !!options.vertexMasks })
      );
    },
  };
  const A = new Assembler({ materials });

  try {
    const { metadata, sky: authored } = PLAYABLE_MAP_BUILDERS[map.id](A);
    const visualRoot = new THREE.Group();
    visualRoot.name = 'world';
    // Keep collision/nav on the canonical buckets, independent of visual compaction.
    const collisionSource = new THREE.Scene();
    A.finalize(visualRoot, collisionSource);
    A.releaseCache();

    const visualScene = new THREE.Scene();
    visualScene.add(visualRoot);
    const [visualBuffer, collision] = await Promise.all([
      exportGlb(visualScene),
      buildCollision(collisionSource),
    ]);
    const collisionBuffer = await exportGlb(collision.scene);
    const visualGzip = gzipSync(visualBuffer, { level: 9 });
    const collisionGzip = gzipSync(collisionBuffer, { level: 9 });
    const visualFile = assetName('visual', visualGzip);
    const collisionFile = assetName('collision', collisionGzip);
    const stats = { ...A.stats, collideTris: collision.collideTris };
    const phys = new PhysicsSystem();
    collision.scene.updateWorldMatrix(true, true);
    collision.scene.traverse((object): void => {
      const surface: unknown = object.userData.surface;
      if (isMesh(object) && surface) phys.addStatic(object, surfaceIndex(surface));
    });
    phys.rebuildStatic();
    const bounds = new THREE.Box3(
      new THREE.Vector3().fromArray(metadata.bounds.min),
      new THREE.Vector3().fromArray(metadata.bounds.max)
    );
    const minimap = bakeMinimap(phys.staticWorld, bounds, metadata);
    const minimapFile = assetName('minimap', minimap.png, 'png');
    const nav = SESSION_MODE_POLICY[map.mode].survivalSystems
      ? await bakePhysicsNav(
          phys,
          bounds,
          { sourceHash, collisionAsset: collisionFile },
          metadata.volumes
        )
      : undefined;
    const navGzip = nav && gzipSync(Buffer.from(nav.buffer), { level: 9 });
    const navFile = navGzip && assetName('nav', navGzip, 'bin.gz');
    const skyStarted = performance.now();
    const sky = {
      ...authored,
      regions: authored.regions(overheadRegions(phys.staticWorld, metadata.transform)),
    };
    const configHash = skyConfigHash(sky);
    const inputs = transferInputs(ROOT, collisionFile, metadata.transform, configHash);
    const reusedSky = cachedSky(out, inputs);
    const skyGzip =
      reusedSky ?? gzipSync(await bakeTransfer(phys.staticWorld, sky, inputs), { level: 9 });
    if (!reusedSky)
      console.log(
        `[transfer] ${map.label} total including gzip: ${((performance.now() - skyStarted) / 1000).toFixed(2)}s`
      );
    if (skyGzip.length > TRANSFER_GZIP_LIMIT) throw new Error('sky transfer exceeds gzip budget');
    const skyFile = assetName('sky', skyGzip, 'bin.gz');
    const manifestData =
      JSON.stringify(
        {
          version: 2,
          coordinateSystem: 'three-y-up-metres',
          sourceHash,
          ...metadata,
          mapId: map.id,
          skyConfigHash: configHash,
          assets: {
            visual: visualFile,
            collision: collisionFile,
            minimap: minimapFile,
            sky: skyFile,
            nav: navFile,
          },
          minimap: minimap.metadata,
          navigation: nav && {
            version: NAV_VERSION,
            sha256: createHash('sha256').update(nav.buffer).digest('hex'),
            polygons: nav.polygons,
            components: nav.components,
            coverPoints: nav.coverCount,
          },
          stats,
        },
        null,
        2
      ) + '\n';

    const products = new Map<string, Buffer>([
      [visualFile, visualGzip],
      [collisionFile, collisionGzip],
      [minimapFile, minimap.png],
      [skyFile, skyGzip],
    ]);
    if (navFile && navGzip) products.set(navFile, navGzip);
    // Publish the manifest last, once all its content-addressed assets exist.
    products.set('level.json', Buffer.from(manifestData));
    for (const [name, bytes] of products) {
      if (name === skyFile && reusedSky) continue;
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
        (nav
          ? `, nav ${nav.polygons} polygons / ${nav.components} components / ${nav.coverCount} cover`
          : '') +
        ` in ${(performance.now() - started).toFixed(0)}ms`
    );
  } finally {
    A.dispose();
    for (const material of materialCache.values()) material.dispose();
  }
}

const sourceHash = worldSourceHash(ROOT);
for (const map of PLAYABLE_MAPS) {
  const out = join(OUT, map.bundleDirectory);
  if (cacheReady(out, map, sourceHash)) console.log(`[world] up to date: ${map.label}`);
  else await compileWorld(out, map, sourceHash);
}
await Promise.all(
  PLAYABLE_MAPS.map((map): Promise<void> =>
    run(process.execPath, [
      resolve(ROOT, 'tools/validate-world-assets.ts'),
      `--manifest=${join(OUT, map.bundleDirectory, 'level.json')}`,
      `--map=${map.id}`,
    ])
  )
);
