import type { EngineContext } from '../core/context.ts';
import type { RenderSystem } from './index-webgpu.ts';

export const VIEW_LIGHTING = Object.freeze({
  practicalCount: 2,
  skySamples: 12,
  // Unmodelled diffuse bounce when every sky ray is blocked; same floor as the
  // world's indoor fill, not an absolute light or exposure floor.
  skyBounceFloor: 0.035,
  visibilitySeconds: 0.08,
  rayDistance: 1000,
  rayBias: 0.02,
});

const NO_PRACTICALS: readonly never[] = [];

type ViewLightingContext = Pick<EngineContext, 'camera' | 'scene' | 'viewScene' | 'time' | 'peek'>;
type RenderLightingState = Pick<
  RenderSystem,
  | '_key'
  | 'indirect'
  | '_viewSkyVisibility'
  | '_viewProbeWorld'
  | '_viewProbeVersion'
  | '_viewProbePosition'
  | '_viewSkyDirections'
  | '_viewVisibilityFrame'
  | 'viewSun'
  | 'viewPracticals'
  | '_viewLightPosition'
  | 'sunDir'
>;

/** Sky accessibility is sampled at the camera; the direct key receives world CSM per fragment. */
export function updateViewLighting(r: RenderLightingState, ctx: ViewLightingContext): void {
  const p = ctx.camera.position,
    key = r._key,
    f = r.indirect;
  const physics = ctx.peek('physics'),
    tuning = VIEW_LIGHTING;
  // Fixed world-space hemisphere, so turning alone cannot change visibility.
  // Cache only identical static-world/position inputs, never navigation queries.
  if (!physics) r._viewSkyVisibility = 1;
  else if (
    r._viewProbeWorld !== physics.staticWorld ||
    r._viewProbeVersion !== physics.staticWorld.version ||
    !r._viewProbePosition.equals(p)
  ) {
    let open = 0;
    for (const d of r._viewSkyDirections)
      if (
        !physics.raycastAny(
          p.x + d.x * tuning.rayBias,
          p.y + d.y * tuning.rayBias,
          p.z + d.z * tuning.rayBias,
          d.x,
          d.y,
          d.z,
          tuning.rayDistance,
          physics.MASK.SIGHT
        )
      )
        open++;
    r._viewSkyVisibility =
      tuning.skyBounceFloor + ((1 - tuning.skyBounceFloor) * open) / tuning.skySamples;
    r._viewProbePosition.copy(p);
    r._viewProbeWorld = physics.staticWorld;
    r._viewProbeVersion = physics.staticWorld.version;
  }
  const alpha =
    r._viewVisibilityFrame === null
      ? 1
      : r._viewVisibilityFrame !== ctx.time.frame
        ? 1 - Math.exp(-Math.max(0, ctx.time.dt) / tuning.visibilitySeconds)
        : 0;
  f.viewVisibility.value += (r._viewSkyVisibility - f.viewVisibility.value) * alpha;
  ctx.viewScene.environmentIntensity = ctx.scene.environmentIntensity;
  r._viewVisibilityFrame = ctx.time.frame;
  r.viewSun.color.copy(key.color);
  r.viewSun.intensity = key.intensity;
  r.viewSun.target.position.copy(p);
  r.viewSun.position.copy(p).add(r.sunDir);

  // Only world practicals compete for the two view slots. FX owns its flash pool.
  for (const slot of r.viewPracticals) {
    slot.source = null;
    slot.score = 0;
  }
  for (const { light } of ctx.peek('world')?.practicals ?? NO_PRACTICALS) {
    if (light.intensity <= 0) continue;
    light.getWorldPosition(r._viewLightPosition);
    const distance = r._viewLightPosition.distanceTo(p);
    // Match native punctual attenuation for selection and the FX light estimate.
    let attenuation = 1 / Math.max(distance ** light.decay, 0.01);
    if (light.distance > 0) attenuation *= Math.max(0, 1 - (distance / light.distance) ** 4) ** 2;
    const irradiance = light.intensity * attenuation;
    const score = irradiance * Math.max(light.color.r, light.color.g, light.color.b);
    // Replace the weakest pooled slot; the first slot seeds the scan.
    let slot = r.viewPracticals.at(0);
    if (!slot) continue;
    for (const candidate of r.viewPracticals) if (candidate.score < slot.score) slot = candidate;
    if (score <= slot.score) continue;
    slot.source = light;
    slot.score = score;
    slot.irradiance = irradiance;
    slot.light.position.copy(r._viewLightPosition);
  }

  for (const slot of r.viewPracticals) {
    const source = slot.source,
      light = slot.light;
    light.intensity = source ? source.intensity : 0;
    if (!source) continue;
    light.color.copy(source.color);
    light.distance = source.distance;
    light.decay = source.decay;
  }
}

/** Only FX needs a CPU incident estimate. Trace its key on demand at flash time. */
export function estimateViewLight(r: RenderLightingState, ctx: ViewLightingContext): number {
  const physics = ctx.peek('physics'),
    p = ctx.camera.position,
    tuning = VIEW_LIGHTING,
    key = r.viewSun,
    f = r.indirect;
  const blocked = physics?.raycastAny(
    p.x + r.sunDir.x * tuning.rayBias,
    p.y + r.sunDir.y * tuning.rayBias,
    p.z + r.sunDir.z * tuning.rayBias,
    r.sunDir.x,
    r.sunDir.y,
    r.sunDir.z,
    tuning.rayDistance,
    physics.MASK.SIGHT
  );
  const sky = f.sky.value,
    open = f.viewVisibility.value,
    sun = blocked ? 0 : key.intensity;
  let red = sky.x * open + key.color.r * sun,
    green = sky.y * open + key.color.g * sun,
    blue = sky.z * open + key.color.b * sun;
  for (const slot of r.viewPracticals) {
    const source = slot.source;
    if (!source) continue;
    red += source.color.r * slot.irradiance;
    green += source.color.g * slot.irradiance;
    blue += source.color.b * slot.irradiance;
  }
  return Math.max(red, green, blue);
}
