import { ivec2, textureLoad, uniformTexture } from 'three/tsl';
import { DataTexture, DataUtils, HalfFloatType, PerspectiveCamera, RGBAFormat } from 'three/webgpu';
import type { Renderer } from 'three/webgpu';

import { TemporalResolve } from '../../src/render/temporal-resolve.ts';
import { BakePass, floatTarget } from '../../src/sky/bake.ts';

/** A changing centre sample bracketed by black and white. Clipping to the
 * spatial range cannot by itself pass the accumulation or exposure checks. */
export async function measureTemporal(renderer: Renderer): Promise<{
  accumulated: number;
  exposed: number;
  switched: number;
  cold: number;
  occluded: number;
  firstOpaque: number;
  moving: number;
}> {
  const size = 16;
  const plane = (w: number, red = 0): DataTexture => {
    const data = new Uint16Array(w * w * 4);
    for (let i = 0; i < data.length; i += 4) data[i] = DataUtils.toHalfFloat(red);
    const target = new DataTexture(data, w, w, RGBAFormat, HalfFloatType);
    target.needsUpdate = true;
    return target;
  };
  const full = plane(size),
    half = plane(size / 2),
    zero = plane(size),
    halfZero = plane(size / 2),
    // Device depth: the sky at the far plane, and a wall in front of it.
    sky = plane(size, 1),
    halfSky = plane(size / 2, 1),
    opaque = plane(size, 0.97),
    across = plane(size, (2 * 4) / size);
  const input = uniformTexture(full),
    guide = uniformTexture(sky),
    motion = uniformTexture(zero);
  const pass = new TemporalResolve(new PerspectiveCamera(), input, guide, motion);
  const read = new BakePass('Read temporal centre', textureLoad(pass.output, ivec2(8, 8)));
  const target = floatTarget(1, 1);
  const draw = (
    src: DataTexture,
    center: number,
    gain: number,
    surface = src === full ? sky : halfSky,
    flow = src === full ? zero : halfZero
  ): void => {
    const w = src.width;
    const data = src.image.data;
    if (!(data instanceof Uint16Array)) throw Error('expected a half-float fixture');
    for (let y = 0; y < w; y++)
      for (let x = 0; x < w; x++) {
        const value = x === w / 2 ? center : x < w / 2 ? 0 : 1;
        data[(y * w + x) * 4] = DataUtils.toHalfFloat(value * gain);
      }
    src.needsUpdate = true;
    input.value = src;
    guide.value = surface;
    motion.value = flow;
    pass.begin(size, size, w, w, gain);
    try {
      // The game renderer is already initialized; upload the fixtures before the raw dispatch.
      for (const fixture of [src, surface, flow]) renderer.initTexture(fixture);
      pass.dispatch(renderer);
    } finally {
      pass.end();
    }
  };
  const pixel = async (): Promise<number> => {
    read.render(renderer, target);
    return (await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1))[0];
  };
  try {
    for (let i = 0; i < 64; i++) draw(full, 0.25, 1);
    draw(full, 0.75, 1);
    const accumulated = await pixel();
    // A gain step is not a scene-radiance change. No dark history tail.
    draw(full, 0.25, 4);
    const exposed = await pixel();
    // Same output size, different sampling lattice. Its first result must
    // equal a cold start, even when the old colour lies inside the new range.
    draw(half, 0.8, 1);
    const switched = await pixel();
    pass.reset();
    draw(half, 0.8, 1);
    const cold = await pixel();
    // A newly occluding plane has no matching old surface, even though the
    // old sky colour is inside the bracket. Compare at the same jitter phase.
    for (let i = 0; i < 32; i++) draw(full, 0.25, 1);
    draw(full, 0.75, 1, opaque);
    const occluded = await pixel();
    pass.reset();
    draw(full, 0.75, 1, opaque);
    const firstOpaque = await pixel();
    for (let i = 1; i < 32; i++) draw(full, 0.75, 1, opaque);
    // The camera is fixed, but the plane moves four pixels right. Its centre
    // must inherit the dark region from the LEFT, not the old bright centre.
    draw(full, 0.5, 1, opaque, across);
    return { accumulated, exposed, switched, cold, occluded, firstOpaque, moving: await pixel() };
  } finally {
    read.material.dispose();
    target.dispose();
    pass.dispose();
    for (const fixture of [full, half, zero, halfZero, sky, halfSky, opaque, across])
      fixture.dispose();
  }
}
