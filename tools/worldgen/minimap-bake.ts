import { clamp01, lerp } from '../../src/core/math.ts';
import type { WorldManifest } from '../../src/core/model-metadata.ts';
import { makeHitRecord } from '../../src/physics/math.ts';
import type { StaticWorld } from '../../src/physics/static-world.ts';
import { MASK, surfaceIndex } from '../../src/physics/surfaces.ts';
import { encodePng } from '../lib/png.ts';

const LONG_EDGE = 1024;
const RISE = 0.65; // metres: ignore kerbs and minor ground relief
const PLATE = [27, 35, 42];
const SAND = [67, 77, 87];
const STREET = [99, 113, 126];
const MASS_LO = [50, 59, 68];
const MASS_HI = [68, 79, 90];
const WALL = [36, 45, 53];
const SAND_SURFACE = surfaceIndex('sand');

/** Pixel size of the minimap image covering the manifest's world bounds. */
export function minimapSize({ min, max }: WorldManifest['bounds']): {
  width: number;
  height: number;
} {
  const spanX = max[0] - min[0],
    spanZ = max[2] - min[2],
    ppm = LONG_EDGE / Math.max(spanX, spanZ);
  return {
    width: Math.max(1, Math.round(spanX * ppm)),
    height: Math.max(1, Math.round(spanZ * ppm)),
  };
}

/** Sample pixel centres in world X/Z, with -Z at the top (north). */
export function bakeMinimap(
  world: StaticWorld,
  { bounds, transform }: Pick<WorldManifest, 'bounds' | 'transform'>
): Buffer {
  const [minX, minY, minZ] = bounds.min,
    [maxX, maxY, maxZ] = bounds.max;
  const { width, height } = minimapSize(bounds);
  const pixels = new Uint8Array(width * height * 4);
  const heights = new Float32Array(width * height).fill(-Infinity);
  const stepX = (maxX - minX) / width,
    stepZ = (maxZ - minZ) / height;
  const groundY = transform[13]; // World Y of the level origin.
  const top = Math.max(maxY, world.aabb.maxy) + 1;
  const depth = top - minY + 1;
  const hit = makeHitRecord();
  for (let row = 0; row < height; row++) {
    const z = minZ + (row + 0.5) * stepZ;
    for (let col = 0; col < width; col++) {
      const x = minX + (col + 0.5) * stepX,
        i = row * width + col;
      let color = PLATE;
      let raised = 0;
      if (world.raycast(x, top, z, 0, -1, 0, depth, MASK.WORLD, hit)) {
        heights[i] = hit.py;
        raised = hit.py - groundY;
        if (hit.ny < 0.55) color = WALL;
        else if (raised > RISE) color = MASS_LO;
        else color = hit.surface === SAND_SURFACE ? SAND : STREET;
      }
      const t = clamp01(raised / 14);
      for (let ch = 0; ch < 3; ch++)
        pixels[i * 4 + ch] =
          color === MASS_LO ? Math.round(lerp(color[ch], MASS_HI[ch], t)) : color[ch];
      pixels[i * 4 + 3] = 255;
    }
  }
  // Vertical faces rarely intersect a vertical ray. Ink the high side of height steps.
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const i = row * width + col;
      if (
        heights[i] >
        Math.min(
          col > 0 ? heights[i - 1] : heights[i],
          col + 1 < width ? heights[i + 1] : heights[i],
          row > 0 ? heights[i - width] : heights[i],
          row + 1 < height ? heights[i + width] : heights[i]
        ) +
          RISE
      )
        pixels.set(WALL, i * 4);
    }
  }

  return encodePng(pixels, width, height);
}
