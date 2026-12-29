import { SpotLight, Vector3 } from 'three/webgpu';
import type { PointLight } from 'three/webgpu';

import type { EngineContext } from '../core/context.ts';
import type { RenderSystem } from './index-webgpu.ts';

export const VIEW_PRACTICALS = 2;

type ViewLightingContext = Pick<EngineContext, 'camera' | 'scene' | 'viewScene' | 'get'>;
type RenderLightingState = Pick<
  RenderSystem,
  '_key' | 'viewSun' | 'viewPracticals' | '_viewLightPosition' | 'sunDir'
>;

const _aim = new Vector3();
const _toPoint = new Vector3();

function spotCone(light: PointLight | SpotLight, pos: Vector3, p: Vector3): number {
  if (!(light instanceof SpotLight)) return 1;
  _toPoint.subVectors(p, pos);
  if (_toPoint.lengthSq() < 1e-12) return 1;
  _aim.setFromMatrixPosition(light.target.matrixWorld).sub(pos).normalize();
  const c0 = Math.cos(light.angle),
    c1 = Math.cos(light.angle * (1 - light.penumbra));
  const t = Math.max(
    0,
    Math.min(1, (_toPoint.normalize().dot(_aim) - c0) / Math.max(c1 - c0, 1e-4))
  );
  return t * t * (3 - 2 * t);
}

/** Indirect radiance is gathered at the camera; the direct key receives world CSM per fragment. */
export function updateViewLighting(r: RenderLightingState, ctx: ViewLightingContext): void {
  const p = ctx.camera.position,
    key = r._key,
    world = ctx.get('world');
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
  for (const { light } of world.practicals) {
    if (light.intensity <= 0) continue;
    light.getWorldPosition(r._viewLightPosition);
    const factor =
      spotCone(light, r._viewLightPosition, p) * (world.lampShadows?.visibility(light, p) ?? 1);
    if (factor <= 0) continue;
    const distance = r._viewLightPosition.distanceTo(p);
    // Rank sources by native punctual attenuation at the camera.
    let attenuation = 1 / Math.max(distance ** light.decay, 0.01);
    if (light.distance > 0) attenuation *= Math.max(0, 1 - (distance / light.distance) ** 4) ** 2;
    const score =
      light.intensity *
      attenuation *
      factor *
      Math.max(light.color.r, light.color.g, light.color.b);
    // Replace the weakest pooled slot; the first slot seeds the scan.
    let slot = r.viewPracticals[0];
    for (const candidate of r.viewPracticals) if (candidate.score < slot.score) slot = candidate;
    if (score <= slot.score) continue;
    slot.source = light;
    slot.score = score;
    slot.factor = factor;
    slot.light.position.copy(r._viewLightPosition);
  }

  for (const slot of r.viewPracticals) {
    const source = slot.source,
      light = slot.light;
    light.intensity = source ? source.intensity * slot.factor : 0;
    if (!source) continue;
    light.color.copy(source.color);
    light.distance = source.distance;
    light.decay = source.decay;
  }
}
