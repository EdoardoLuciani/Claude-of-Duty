import type { Renderer } from 'three/webgpu';

interface RendererCounters {
  rendererFrame: number;
  renderCallsTotal: number;
  renderCallsFrame: number;
  drawCallsFrame: number;
  triangles: number;
  computeCallsTotal: number;
  computeCallsFrame: number;
  shaderStagesLive: number;
}

/** Three resets the per-frame counters before the next frame; read them after rendering.
 * Diagnostic snapshots only: never reset renderer.info to obtain convenient counts. */
export function rendererCounters({ info }: Renderer): RendererCounters {
  return {
    rendererFrame: info.frame,
    renderCallsTotal: info.render.calls,
    renderCallsFrame: info.render.frameCalls,
    drawCallsFrame: info.render.drawCalls,
    triangles: info.render.triangles,
    computeCallsTotal: info.compute.calls,
    computeCallsFrame: info.compute.frameCalls,
    shaderStagesLive: info.memory.programs,
  };
}
