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
  const render = engine.ctx.get('render');
  const start = performance.now();
  const cleanups: Array<() => void> = [];
  try {
    // Register materials before their owning hooks stage hidden variants.
    render.patchMaterials(engine.scene);
    render.patchMaterials(engine.viewScene);
    // Each subsystem stages hidden variants without spawning an actor, altering
    // the clock, or rendering a gameplay frame. One graph warm then builds them
    // all: every warm draws two frames at display rate.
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
  }
}
