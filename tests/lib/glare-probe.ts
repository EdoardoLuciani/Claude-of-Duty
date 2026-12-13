import { float, screenCoordinate, select, uniform, vec2, vec4 } from 'three/tsl';
import { DoubleSide, FloatType, RenderPipeline, RenderTarget, type Renderer } from 'three/webgpu';

import { createGlare } from '../../src/render/glare-webgpu.ts';
import { measureCloth, measureFog } from './lighting-probe.ts';

interface GlareRing {
  angle: number;
  perSteradian: number;
  angularVariation: number;
}

/** Sample the full linear PSF with a small round source off the mip bin centres. */
async function measureGlare(renderer: Renderer): Promise<
  {
    gain: number;
    energyRatio: number;
    rings: GlareRing[];
  }[]
> {
  const size = 512;
  const x = 253,
    y = size / 2 - 0.5;
  const previous = renderer.getRenderTarget();
  const centre = vec2(x + 0.5, size / 2);
  const radius = 6;
  const circle = screenCoordinate.xy.sub(centre).length().lessThan(radius);
  const intensity = uniform(0);
  const effect = createGlare(vec4(select(circle, intensity, float(0)).toVec3(), 1));
  const target = new RenderTarget(size, size, { type: FloatType, depthBuffer: false });
  const pipeline = new RenderPipeline(renderer, effect.node);
  pipeline.outputColorTransform = false;
  let sourcePixels = 0;
  for (let b = Math.floor(y) - radius; b <= y + radius; b++)
    for (let a = x - radius; a <= x + radius; a++)
      if (Math.hypot(a - x, b - y) < radius) sourcePixels++;
  const report = [];
  try {
    const projectionY = 1.5;
    const focal = (projectionY * size) / 2;
    effect.setSize(size, size, projectionY);
    for (const gain of [2 ** -8, 1, 16]) {
      // The glare RTTs update once per native frame. A fast GPU readback need
      // not cross a frame boundary; never measure the preceding gain's PSF.
      await new Promise<number>((next): number => requestAnimationFrame(next));
      intensity.value = 16 * gain;
      renderer.setRenderTarget(target);
      pipeline.render();
      const rgba = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size);
      const totalInput = sourcePixels * intensity.value;
      let totalOutput = 0;
      for (let i = 0; i < rgba.length; i += 4) totalOutput += rgba[i];
      const at = (a: number, b: number): number => {
        const row = Math.floor(b);
        const offset = (a + row * size) * 4;
        return (rgba[offset] + rgba[offset + size * 4]) * 0.5;
      };
      const rings = [20, 30, 40].map((r): GlareRing => {
        const samples = Array.from({ length: 8 }, (_, i): number => {
          const angle = (i * Math.PI) / 4;
          return at(x + Math.round(r * Math.cos(angle)), y + Math.round(r * Math.sin(angle)));
        });
        const mean = samples.reduce((sum, value): number => sum + value, 0) / samples.length;
        const variance =
          samples.reduce((sum, value): number => sum + (value - mean) ** 2, 0) / samples.length;
        // Source illuminance is radiance times its projected solid angle for
        // this near-axis disc. Report the same units as Stiles–Holladay.
        return {
          angle: (Math.atan(r / focal) * 180) / Math.PI,
          perSteradian: (mean * focal ** 2) / totalInput,
          angularVariation: Math.sqrt(variance) / mean,
        };
      });
      report.push({
        gain,
        energyRatio: totalOutput / totalInput,
        rings,
      });
    }
    return report;
  } finally {
    renderer.setRenderTarget(previous);
    pipeline.dispose();
    effect.dispose();
    target.dispose();
  }
}

export async function measureLighting(): Promise<{
  glare: Awaited<ReturnType<typeof measureGlare>>;
  cloth: Awaited<ReturnType<typeof measureCloth>>;
  fog: Awaited<ReturnType<typeof measureFog>>;
}> {
  const engine = window.__ENGINE__!;
  const { renderer } = engine.ctx.get('render');
  const fabric = engine.ctx
    .get('materials')
    .get('fabric', { three: { side: DoubleSide, physical: true } });
  return {
    glare: await measureGlare(renderer),
    cloth: await measureCloth(renderer, fabric),
    fog: await measureFog(renderer),
  };
}
