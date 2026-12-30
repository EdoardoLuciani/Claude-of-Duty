import type { Renderer } from 'three/webgpu';

import { fixture } from './fixture.ts';

/** A native renderer boundary for graph construction without requesting a GPU. */
export function renderFixture(members: Partial<Renderer> = {}): Renderer {
  return fixture<Renderer>({
    toneMapping: 0,
    dithering: false,
    outputColorSpace: 'srgb-linear',
    ...members,
  });
}
