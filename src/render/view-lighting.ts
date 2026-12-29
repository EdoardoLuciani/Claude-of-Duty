import type { EngineContext } from '../core/context.ts';
import type { RenderSystem } from './index-webgpu.ts';

export const VIEW_PRACTICALS = 2;

type ViewLightingContext = Pick<EngineContext, 'camera' | 'scene' | 'viewScene' | 'get'>;
type RenderLightingState = Pick<
  RenderSystem,
  '_key' | 'viewSun' | 'viewPracticals' | '_viewLightPosition' | 'sunDir' | 'lampShadows'
>;

/** Indirect radiance is gathered at the camera; the direct key receives world CSM per fragment. */
export function updateViewLighting(r: RenderLightingState, ctx: ViewLightingContext): void {
  const p = ctx.camera.position,
    key = r._key;
  ctx.viewScene.environmentIntensity = ctx.scene.environmentIntensity;
  r.viewSun.color.copy(key.color);
  r.viewSun.intensity = key.intensity;
  r.viewSun.target.position.copy(p);
  r.viewSun.position.copy(p).add(r.sunDir);

  // Only world practicals compete for the two view slots. FX owns its flash pool.
  for (const slot of r.viewPracticals) {
    slot.source = null;
    slot.score = 0;
  }
  for (const { light } of ctx.get('world').practicals) {
    if (light.intensity <= 0) continue;
    light.getWorldPosition(r._viewLightPosition);
    const distance = r._viewLightPosition.distanceTo(p);
    // Rank sources by native punctual attenuation at the camera.
    let attenuation = 1 / Math.max(distance ** light.decay, 0.01);
    if (light.distance > 0) attenuation *= Math.max(0, 1 - (distance / light.distance) ** 4) ** 2;
    const visibility = r.lampShadows?.visibility(light, p) ?? 1;
    const irradiance = light.intensity * attenuation * visibility;
    const score = irradiance * Math.max(light.color.r, light.color.g, light.color.b);
    // Replace the weakest pooled slot; the first slot seeds the scan.
    let slot = r.viewPracticals[0];
    for (const candidate of r.viewPracticals) if (candidate.score < slot.score) slot = candidate;
    if (score <= slot.score) continue;
    slot.source = light;
    slot.score = score;
    slot.light.position.copy(r._viewLightPosition);
  }

  for (const slot of r.viewPracticals) {
    const source = slot.source,
      light = slot.light;
    light.intensity = source ? source.intensity * (r.lampShadows?.visibility(source, p) ?? 1) : 0;
    if (!source) continue;
    light.color.copy(source.color);
    light.distance = source.distance;
    light.decay = source.decay;
  }
}
