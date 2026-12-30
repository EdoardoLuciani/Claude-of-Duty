import * as THREE from 'three';

import { clamp01 } from '../core/math.ts';
import { loadPngTexture } from '../core/pngtex.ts';
import type { Rng } from '../core/rng.ts';
import { Noise } from './noise.ts';

/** Runtime atlas layout/loaders. Particle/decal generation lives in tools/lib. */
export const P = {
  SMOKE_A: 0,
  SMOKE_B: 1,
  WISP: 2,
  DUST: 3,
  SPARK: 4,
  STREAK: 5,
  FLASH_LOBE: 6,
  FLASH_CORE: 7,
  CHIP: 8,
  SPLINTER: 9,
  DROPLET: 10,
  MIST: 11,
  // 12 is an unused splash tile.
  RING: 13,
  FIRE: 14,
  MOTE: 15,
};

export const D = {
  HOLE_CONCRETE: 0,
  HOLE_CONCRETE_B: 1,
  HOLE_METAL: 2,
  HOLE_WOOD: 3,
  HOLE_PLASTER: 4,
  GLASS_CRACK: 5,
  BLOOD_A: 6,
  BLOOD_B: 7,
  SCORCH: 8,
  IMPACT_DIRT: 9,
  IMPACT_SAND: 10,
  SCRAPE: 11,
  // 12 is an unused ripple tile.
  HOLE_GLASS: 13,
  SMUDGE: 14,
  TEAR: 15,
};

/** Tiles per side of the particle and decal atlases. */
export const ATLAS_COLS = 4;

function brassTexture(data: Uint8Array, size: number, name: string): THREE.DataTexture {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.name = name;
  t.needsUpdate = true;
  return t;
}

export async function loadFxAtlases(size: number): Promise<{
  particles: THREE.Texture;
  decals: { albedo: THREE.Texture; normal: THREE.Texture; orm: THREE.Texture };
}> {
  const [particles, albedo, normal, orm] = await Promise.all([
    loadPngTexture(`models/proc/fx-particles-${size}.png`, THREE.SRGBColorSpace),
    loadPngTexture(`models/proc/fx-decals-${size}-albedo.png`, THREE.SRGBColorSpace),
    loadPngTexture(`models/proc/fx-decals-${size}-normal.png`, THREE.NoColorSpace),
    loadPngTexture(`models/proc/fx-decals-${size}-orm.png`, THREE.NoColorSpace),
  ]);
  return { particles, decals: { albedo, normal, orm } };
}

/**
 * Brass casing maps: drawn seams, extractor scuffing and a machined-rim
 * roughness break so casings never read as plastic.
 */
export function buildBrassTextures(
  rng: Rng,
  size: number
): { normal: THREE.DataTexture; orm: THREE.DataTexture } {
  const n = new Noise(rng);
  const normal = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Drawing marks run along the casing axis (V), machining rings across it.
      const draw = n.fbm(u * 42, v * 3.5, 3);
      const rings = Math.sin(v * 190) * 0.5 + 0.5;
      const scuff = Math.pow(clamp01(1 - n.worleyEdge(u * 9, v * 9) * 7), 2);
      h[y * size + x] = 0.5 + (draw - 0.5) * 0.35 + (rings - 0.5) * 0.08 - scuff * 0.25;
      const i = (y * size + x) * 4;
      // AO in the scuffs, roughness up where the brass is abraded.
      orm[i] = clamp01(1 - scuff * 0.55) * 255;
      orm[i + 1] = clamp01(0.19 + 0.3 * scuff + 0.12 * draw) * 255;
      orm[i + 2] = 255;
      orm[i + 3] = 255;
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = (dx: number, dy: number): number =>
        h[((((y + dy) % size) + size) % size) * size + ((((x + dx) % size) + size) % size)];
      const gx = (at(1, 0) - at(-1, 0)) * 5;
      const gy = (at(0, 1) - at(0, -1)) * 5;
      const nx = -gx;
      const ny = -gy;
      const nz = 1;
      const l = Math.hypot(nx, ny, nz) || 1;
      const i = (y * size + x) * 4;
      normal[i] = ((nx / l) * 0.5 + 0.5) * 255;
      normal[i + 1] = ((ny / l) * 0.5 + 0.5) * 255;
      normal[i + 2] = ((nz / l) * 0.5 + 0.5) * 255;
      normal[i + 3] = 255;
    }
  }
  return {
    normal: brassTexture(normal, size, 'fx-brass-normal'),
    orm: brassTexture(orm, size, 'fx-brass-orm'),
  };
}
