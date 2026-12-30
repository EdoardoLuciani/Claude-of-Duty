import type { Vector3Like, Vector4 } from 'three';

/**
 * CPU twin of `skCloudMacro` in clouds-tsl.ts. Identical expression, so the
 * sun-occlusion factor the DirectionalLight uses is the same field the shader
 * draws. float32 vs float64 differ in the last few bits; nothing here is
 * sensitive to that.
 */
function cloudMacro(x: number, y: number): number {
  const a = Math.sin(x * 0.412 + 0.7) * Math.cos(y * 0.331 - 0.4);
  const b = Math.sin(x * 0.173 - y * 0.209 + 1.9);
  const c = Math.cos(x * 0.0871 + y * 0.1123 - 0.6);
  return Math.min(1, Math.max(0, 0.5 + 0.5 * (0.42 * a + 0.36 * b + 0.3 * c)));
}

/**
 * Approximate fraction of direct sunlight surviving the cumulus deck above a
 * world point. Uses the macro field only: the fbm detail modulates *within* a
 * cloud, but whether the sun is behind a cloud at all is a weather-scale
 * question, which is exactly what the macro field answers. `clouds` and `wind`
 * are the shader's uCloudParams and uCloudParams2.
 */
export function cloudSunOcclusion(
  worldX: number,
  worldZ: number,
  sunDir: Vector3Like,
  clouds: Vector4,
  wind: Vector4
): number {
  const h = 1.5;
  const k = h / Math.max(0.1, sunDir.y);
  const px = worldX * 0.001 + sunDir.x * k + wind.z * clouds.w;
  const pz = worldZ * 0.001 + sunDir.z * k + wind.w * clouds.w;
  const macro = cloudMacro(px * 0.22, pz * 0.22);
  const cov = Math.min(1, Math.max(0, clouds.x * (0.34 + 1.3 * macro)));
  // Expected density for a coverage threshold applied to a [0,1] fbm.
  const d = Math.min(1, Math.max(0, (cov - 0.42) / 0.62));
  return Math.exp(-d * clouds.y * 1.55);
}
