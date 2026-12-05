import { RenderTarget } from 'three/webgpu';

import type { EngineSystems } from './context.ts';
import type { Engine } from './engine.ts';
import { errorMessage } from './guards.ts';

/** Strict-WebGPU material warmup; never creates or requests a WebGL context. */
export async function prewarm(
  engine: Engine
): Promise<
  | { ok: false; reason: string }
  | { ok: true; ms: number; graph: Awaited<ReturnType<EngineSystems['render']['warmGraph']>> }
> {
  const render = engine.ctx.peek('render');
  const renderer = render?.renderer;
  if (!renderer) return { ok: false, reason: 'no renderer' };
  const start = performance.now();
  const scratch = new RenderTarget(1, 1, { depthBuffer: false });
  const target = renderer.getRenderTarget();
  const camera = engine.camera;
  const pos = camera.position.clone(),
    quat = camera.quaternion.clone(),
    fov = camera.fov;
  const cleanups: Array<() => void> = [];
  try {
    // Register materials before their owning hooks stage hidden variants.
    // Pose compiles built unused fallback-light / non-graph variants.
    render.patchMaterials(engine.scene);
    render.patchMaterials(engine.viewScene);
    renderer.setRenderTarget(scratch);
    // Each subsystem stages hidden variants without spawning an actor, altering
    // the clock, or rendering a gameplay frame. One graph warm then builds them
    // all: every warm draws a full TRAA jitter cycle at display rate.
    for (const system of engine.registry.ordered) {
      if (engine.error) return { ok: false, reason: engine.error.message };
      const cleanup = await system.prewarmMaterials?.(engine.ctx);
      if (cleanup) cleanups.push(cleanup);
    }
    const graph = await render.warmGraph();
    return { ok: true, ms: Math.round(performance.now() - start), graph };
  } catch (error) {
    return { ok: false, reason: errorMessage(error) };
  } finally {
    for (const cleanup of cleanups.reverse()) cleanup();
    camera.position.copy(pos);
    camera.quaternion.copy(quat);
    camera.fov = fov;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    renderer.setRenderTarget(target ?? null);
    scratch.dispose();
  }
}
