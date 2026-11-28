import * as THREE from 'three';

import { smoothstep } from '../core/math.ts';
import { FLASHLIGHT } from './tuning.ts';

/** Linear intensity profile projected by the one spotlight: soft central hotspot and wide spill. */
export function makeFlashlightProfile(): THREE.DataTexture {
  const { profileSize: size, hotspotWidth, spill, spillFadeStart } = FLASHLIGHT;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const radius = Math.hypot((2 * x + 1) / size - 1, (2 * y + 1) / size - 1);
      const hotspot = Math.exp(-0.5 * (radius / hotspotWidth) ** 2);
      const edge = 1 - smoothstep(spillFadeStart, 1, radius);
      const value = Math.round(255 * ((1 - spill) * hotspot + spill) * edge);
      const i = 4 * (y * size + x);
      pixels[i] = pixels[i + 1] = pixels[i + 2] = value;
      pixels[i + 3] = 255;
    }
  }
  const profile = new THREE.DataTexture(pixels, size, size);
  profile.name = 'mounted-flashlight-profile';
  profile.minFilter = profile.magFilter = THREE.LinearFilter;
  profile.needsUpdate = true;
  return profile;
}
