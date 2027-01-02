import type { Engine } from './engine.ts';
import { errorMessage } from './guards.ts';

/** Upload everything play can show and create the renderer's pipelines. */
export async function prewarm(
  engine: Engine
): Promise<{ ok: false; reason: string } | { ok: true; ms: number }> {
  const render = engine.ctx.get('render');
  const start = performance.now();
  const cleanups: Array<() => void> = [];
  try {
    // Each subsystem stages what is not in a scene yet, without spawning an actor or altering
    // the clock.
    for (const system of engine.registry.ordered) {
      if (engine.error) return { ok: false, reason: engine.error.message };
      const cleanup = await system.prewarmMaterials?.(engine.ctx);
      if (cleanup) cleanups.push(cleanup);
    }
    render.prepare();
    return { ok: true, ms: Math.round(performance.now() - start) };
  } catch (error) {
    return { ok: false, reason: errorMessage(error) };
  } finally {
    for (const cleanup of cleanups.reverse()) cleanup();
  }
}
