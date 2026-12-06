import { float, screenCoordinate, select, vec2, vec4 } from 'three/tsl';
import {
  FloatType,
  RenderPipeline,
  RenderTarget,
  WebGPUBackend,
  WebGPURenderer,
} from 'three/webgpu';

import { createBloom } from '../../src/render/bloom-webgpu.ts';

/** Sample the real bloom pass in linear space with a small round highlight,
 * away from the centre of the mip bins. No scene lighting or tone mapping. */
export async function measureBloom(): Promise<{
  peak: number;
  rings: { mean: number; angularVariation: number }[];
}> {
  const size = 512;
  const x = 253,
    y = size / 2 - 0.5;
  const renderer = new WebGPURenderer();
  renderer.setSize(size, size);
  await renderer.init();
  if (!(renderer.backend instanceof WebGPUBackend)) throw Error('bloom probe requires WebGPU');
  const centre = vec2(x + 0.5, size / 2);
  const circle = screenCoordinate.xy.sub(centre).length().lessThan(6);
  const effect = createBloom(vec4(select(circle, float(16), float(0)).toVec3(), 1), 1, 1.6);
  const target = new RenderTarget(size, size, { type: FloatType, depthBuffer: false });
  const pipeline = new RenderPipeline(renderer, vec4(effect.node.rgb, 1));
  pipeline.outputColorTransform = false;
  try {
    effect.setSize(size, size);
    renderer.setRenderTarget(target);
    pipeline.render();
    const rgba = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size);
    const at = (a: number, b: number): number => {
      const row = Math.floor(b);
      const offset = (a + row * size) * 4;
      // The source straddles the two centre rows, so probe at half rows too.
      return (rgba[offset] + rgba[offset + size * 4]) * 0.5;
    };
    const rings = [20, 30, 40].map((radius): { mean: number; angularVariation: number } => {
      const samples = Array.from({ length: 8 }, (_, i): number => {
        const angle = (i * Math.PI) / 4;
        return at(
          x + Math.round(radius * Math.cos(angle)),
          y + Math.round(radius * Math.sin(angle))
        );
      });
      const mean = samples.reduce((sum, value): number => sum + value, 0) / samples.length;
      const variance =
        samples.reduce((sum, value): number => sum + (value - mean) ** 2, 0) / samples.length;
      return { mean, angularVariation: Math.sqrt(variance) / mean };
    });
    return { peak: at(x, y), rings };
  } finally {
    pipeline.dispose();
    effect.dispose();
    target.dispose();
    await renderer.dispose();
  }
}
