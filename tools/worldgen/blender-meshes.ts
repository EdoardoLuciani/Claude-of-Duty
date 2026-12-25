import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';

import * as THREE from 'three';

import { BLENDER_VERSION, runBlender } from '../lib/blender.ts';
import { hashFiles } from '../lib/source-hash.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const RECIPES = ['world_props', 'world_architecture'] as const;
type Recipe = (typeof RECIPES)[number];

interface BakedMesh {
  positions: number[];
  normals: number[];
  uvs: number[];
  /** Wear, grime and occlusion masks of meshes that use a tiling world material. */
  colors?: number[];
  triangles: number[];
}
/** One building-kit module: a mesh per finish, `solid` where it also collides. */
interface BakedModule {
  /** Width and height it was drawn for. */
  size: [number, number] | null;
  parts: ({ key: string; solid: boolean } & BakedMesh)[];
}

const recipeFiles = (root: string, recipe: Recipe): string[] =>
  readdirSync(join(root, 'tools/blender', recipe))
    // Prop materials only reach the atlas, which has its own cache.
    .filter((file): boolean => file.endsWith('.py') && file !== 'mats.py')
    .map((file): string => `tools/blender/${recipe}/${file}`);

/** Every recipe file that decides level geometry; part of the world source hash. */
export const meshRecipeFiles = (root: string): string[] =>
  RECIPES.flatMap((recipe): string[] => recipeFiles(root, recipe));

/** Blender writes one JSON per recipe and pinned Blender version; earlier bakes stay reusable. */
function meshFile(recipe: Recipe): string {
  const cache = join(ROOT, '.cache/blender', recipe);
  const hash = hashFiles(ROOT, recipeFiles(ROOT, recipe));
  const file = join(cache, `meshes.${hash}.${BLENDER_VERSION}.json`);
  if (existsSync(file)) return file;
  mkdirSync(cache, { recursive: true });
  const partial = `${file}.${process.pid}`;
  runBlender(join(ROOT, 'tools/blender', recipe, 'build.py'), [partial]);
  renameSync(partial, file);
  return file;
}

/** Run whichever recipes changed, so later readers find them cached. */
export function bakeMeshes(): void {
  for (const recipe of RECIPES) meshFile(recipe);
}

function geometryOf(mesh: BakedMesh): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3))
    .setAttribute('normal', new THREE.Float32BufferAttribute(mesh.normals, 3))
    .setAttribute('uv', new THREE.Float32BufferAttribute(mesh.uvs, 2))
    .setIndex(mesh.triangles);
  if (mesh.colors) geometry.setAttribute('color', new THREE.Float32BufferAttribute(mesh.colors, 3));
  geometry.userData.metreUVs = true;
  return geometry;
}

/** Fresh geometry for every prop authored in tools/blender/world_props. */
export function loadPropMeshes(): Map<string, THREE.BufferGeometry> {
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- written by our own recipe.
  const meshes: Record<string, BakedMesh> = JSON.parse(
    readFileSync(meshFile('world_props'), 'utf8')
  );
  return new Map(
    Object.entries(meshes).map(([id, mesh]): [string, THREE.BufferGeometry] => [
      id,
      geometryOf(mesh),
    ])
  );
}

export interface KitModule {
  size: [number, number] | null;
  parts: { key: string; solid: boolean; geo: THREE.BufferGeometry }[];
}
let modules: Map<string, KitModule> | undefined;

/** A module authored in tools/blender/world_architecture. The geometry is shared: copy to edit. */
export function kitModule(name: string): KitModule {
  if (!modules) {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- written by our own recipe.
    const baked: Record<string, BakedModule> = JSON.parse(
      readFileSync(meshFile('world_architecture'), 'utf8')
    );
    modules = new Map(
      Object.entries(baked).map(([id, { size, parts }]): [string, KitModule] => [
        id,
        {
          size,
          parts: parts.map(({ key, solid, ...mesh }): KitModule['parts'][number] => ({
            key,
            solid,
            geo: geometryOf(mesh),
          })),
        },
      ])
    );
  }
  const found = modules.get(name);
  if (!found) throw new Error(`[world] tools/blender/world_architecture has no "${name}"`);
  return found;
}
