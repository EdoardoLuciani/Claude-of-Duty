import { SpotLight, Vector3 } from 'three/webgpu';
import type { PointLight } from 'three/webgpu';

import type { EngineContext } from '../core/context.ts';
import type { RenderSystem } from './index-webgpu.ts';

export const VIEW_PRACTICALS = 2;

type ViewLightingContext = Pick<EngineContext, 'camera' | 'scene' | 'viewScene' | 'get'>;
type RenderLightingState = Pick<
  RenderSystem,
  '_key' | 'viewSun' | 'viewPracticals' | '_viewLightPosition' | 'sunDir' | 'lampShadows'
>;

const _spotAim = new Vector3();
const _spotToPoint = new Vector3();

/** Spot cone falloff at `point`, matching Three's clustered lighting smoothstep. */
function coneAttenuation(light: PointLight | SpotLight, position: Vector3, point: Vector3): number {
  if (!(light instanceof SpotLight)) return 1;
  _spotToPoint.subVectors(point, position);
  if (_spotToPoint.lengthSq() < 1e-12) return 1;
  _spotToPoint.normalize();
  _spotAim.setFromMatrixPosition(light.target.matrixWorld).sub(position).normalize();
  const coneCos = Math.cos(light.angle);
  const penumbraCos = Math.cos(light.angle * (1 - light.penumbra));
  const t = Math.max(
    0,
    Math.min(1, (_spotToPoint.dot(_spotAim) - coneCos) / Math.max(penumbraCos - coneCos, 1e-4))
  );
  return t * t * (3 - 2 * t);
}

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
    const cone = coneAttenuation(light, r._viewLightPosition, p);
    if (cone <= 0) continue;
    const distance = r._viewLightPosition.distanceTo(p);
    // Rank sources by native punctual attenuation at the camera.
    let attenuation = 1 / Math.max(distance ** light.decay, 0.01);
    if (light.distance > 0) attenuation *= Math.max(0, 1 - (distance / light.distance) ** 4) ** 2;
    const visibility = (r.lampShadows?.visibility(light, p) ?? 1) * cone;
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
    if (!source) {
      light.intensity = 0;
      continue;
    }
    const cone = coneAttenuation(source, light.position, p);
    light.intensity = source.intensity * (r.lampShadows?.visibility(source, p) ?? 1) * cone;
    light.color.copy(source.color);
    light.distance = source.distance;
    light.decay = source.decay;
  }
}
