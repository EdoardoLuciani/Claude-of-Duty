import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

import * as THREE from 'three';

import { BLENDER, BLENDER_VERSION } from '../lib/blender.ts';
import { hashFiles } from '../lib/source-hash.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const RECIPE = 'tools/blender/world_props';
const CACHE = join(ROOT, '.cache/blender/world_props');

interface PropMesh {
  positions: number[];
  normals: number[];
  uvs: number[];
  /** Wear, grime and occlusion masks of props that use a tiling world material. */
  colors?: number[];
  triangles: number[];
}

/** Recipe files that decide the prop meshes; part of the world source hash. The materials in
 * mats.py only reach the atlas, which has its own cache. */
export function propRecipeFiles(root: string): string[] {
  return readdirSync(join(root, RECIPE))
    .filter((file): boolean => file.endsWith('.py') && file !== 'mats.py')
    .map((file): string => `${RECIPE}/${file}`);
}

/** Blender writes one JSON per recipe and Blender version, so a stale library can never load. */
export function propMeshFile(): string {
  const recipe = hashFiles(ROOT, propRecipeFiles(ROOT));
  const file = join(CACHE, `meshes.${recipe}.${BLENDER_VERSION}.json`);
  if (existsSync(file)) return file;
  rmSync(CACHE, { recursive: true, force: true });
  mkdirSync(CACHE, { recursive: true });
  const partial = `${file}.${process.pid}`;
  const script = join(ROOT, RECIPE, 'build.py');
  const { error, status, stdout, stderr } = spawnSync(
    BLENDER,
    ['-b', '--python-exit-code', '1', '--python', script, '--', partial],
    { encoding: 'utf8' }
  );
  if (error) throw error;
  if (status !== 0) throw new Error(`[props] ${RECIPE} failed\n${stdout}\n${stderr}`);
  renameSync(partial, file);
  return file;
}

/** Fresh geometry for every prop authored in tools/blender/world_props. */
export function loadPropMeshes(): Map<string, THREE.BufferGeometry> {
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- written by our own recipe.
  const meshes: Record<string, PropMesh> = JSON.parse(readFileSync(propMeshFile(), 'utf8'));
  return new Map(
    Object.entries(meshes).map(([id, mesh]): [string, THREE.BufferGeometry] => {
      const geometry = new THREE.BufferGeometry()
        .setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3))
        .setAttribute('normal', new THREE.Float32BufferAttribute(mesh.normals, 3))
        .setAttribute('uv', new THREE.Float32BufferAttribute(mesh.uvs, 2))
        .setIndex(mesh.triangles);
      if (mesh.colors)
        geometry.setAttribute('color', new THREE.Float32BufferAttribute(mesh.colors, 3));
      return [id, geometry];
    })
  );
}
