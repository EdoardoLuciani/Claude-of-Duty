import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';

import * as THREE from 'three';

import { BLENDER_VERSION, runBlender } from '../lib/blender.ts';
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

/** Blender writes one JSON per recipe and pinned Blender version; earlier bakes stay reusable. */
export function propMeshFile(): string {
  const recipe = hashFiles(ROOT, propRecipeFiles(ROOT));
  const file = join(CACHE, `meshes.${recipe}.${BLENDER_VERSION}.json`);
  if (existsSync(file)) return file;
  mkdirSync(CACHE, { recursive: true });
  const partial = `${file}.${process.pid}`;
  runBlender(join(ROOT, RECIPE, 'build.py'), [partial]);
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
