import { uniform } from 'three/tsl';
// Linear RGB storage multiplier, not a display shoulder. Shared by foreground, world and fog.
export const preGain = uniform(1);
