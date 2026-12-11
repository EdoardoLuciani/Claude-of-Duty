import { renderGroup, uniform, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';

// Linear RGB storage multiplier, not a display shoulder. Shared by foreground, world and fog.
// Render group: one upload per render, not per object (rigid meshes get shared refreshes only).
export const preGain = uniform(1).setGroup(renderGroup);
/** Largest finite IEEE-754 half-float; prevents +Infinity from poisoning rgba16float targets. */
export const HALF_FLOAT_MAX = 65504;
/** Pre-exposed HDR storage: scale linear RGB by preGain and keep it finite in half float. */
export const packHdr = (c: Node<'vec4'>): Node<'vec4'> =>
  vec4(c.rgb.mul(preGain).clamp(0, HALF_FLOAT_MAX), c.a);
