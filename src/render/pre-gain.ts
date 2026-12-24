import { float, max, min, renderGroup, uniform, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';

// Linear RGB storage multiplier, not a display shoulder. Shared by foreground, world and fog.
// Render group: one upload per render, not per object (rigid meshes get shared refreshes only).
export const preGain = uniform(1).setGroup(renderGroup);
/** Largest finite IEEE-754 half-float; prevents +Infinity from poisoning rgba16float targets. */
export const HALF_FLOAT_MAX = 65504;
/** Pre-exposed HDR storage: scale linear RGB by preGain and keep it finite in half float. */
export const packHdr = (c: Node<'vec4'>): Node<'vec4'> =>
  vec4(c.rgb.mul(preGain).clamp(0, HALF_FLOAT_MAX), c.a);

/** Undoes camera gain above unity: fixed on-screen level for overlays such as scope reticles. */
export const displayReferred = float(1).div(max(preGain, 1));

/** Pre-exposed level an auto-dimming display's peak settles at in dark-adapted views. */
const DIMMED_PEAK = 4;
/** Ambient-sensing display/indicator dimmer: full authored radiance until the camera gain
 * would expose its `peak` (scene units) past a fixed level, then scaled as a whole so its
 * own modulation survives. Night-adapted gain otherwise turns sunlight-legible LEDs into
 * huge glare. */
export const autoDimmer = (peak: number | Node<'float'>): Node<'float'> =>
  min(1, float(DIMMED_PEAK).div(peak).div(preGain));
