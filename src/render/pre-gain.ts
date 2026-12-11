import { renderGroup, uniform } from 'three/tsl';
// Linear RGB storage multiplier, not a display shoulder. Shared by foreground, world and fog.
// Render group: one upload per render, not per object (rigid meshes get shared refreshes only).
export const preGain = uniform(1).setGroup(renderGroup);
/** Largest finite IEEE-754 half-float; prevents +Infinity from poisoning rgba16float targets. */
export const HALF_FLOAT_MAX = 65504;
