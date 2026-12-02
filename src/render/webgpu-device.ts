import { Renderer, WebGPUBackend, StandardNodeLibrary } from 'three/webgpu';

import { errorMessage } from '../core/guards.ts';

/**
 * Use Three's public WebGPU backend directly: WebGPURenderer would install an
 * automatic WebGL2 fallback. Initialize before materials or the game loop.
 */
export async function createWebGpuRenderer(
  canvas: HTMLCanvasElement,
  onDeviceLost?: (error: Error) => void
): Promise<Renderer> {
  if (!(globalThis.navigator as Partial<Navigator>).gpu) {
    throw new Error('WebGPU is required to play. Use a WebGPU-capable browser and device.');
  }

  const parameters = {
    canvas,
    alpha: false,
    depth: true,
    stencil: false,
    antialias: false,
    powerPreference: 'high-performance' as const,
  };
  const renderer = new Renderer(new WebGPUBackend(parameters), parameters);
  renderer.library = new StandardNodeLibrary();
  let lost = null;
  const defaultDeviceLost = renderer.onDeviceLost;
  renderer.onDeviceLost = (info): void => {
    if (info.reason === 'destroyed') return; // Explicit disposal is not a failure.
    defaultDeviceLost.call(renderer, info); // Preserve Three's lost-device state.
    lost = new Error(`WebGPU device lost (${info.reason}): ${info.message}`);
    onDeviceLost?.(lost);
  };
  try {
    await renderer.init();
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- set by the device-lost callback during init
    if (lost) throw lost;
  } catch (error) {
    // No WebGL fallback was registered; failed device initialization cannot
    // enter gameplay or construct a WebGL context.
    throw new Error(`WebGPU initialization failed: ${errorMessage(error)}`, { cause: error });
  }
  return renderer;
}

/** Create native render pipelines asynchronously while `draw` runs, then await
 * them all; Dawn compiles them in parallel. Draws skip pipelines that are not
 * ready yet, so this suits warmup draws only, never gameplay frames. */
export async function compilePipelinesAsync(
  renderer: Renderer,
  draw: () => Promise<void>
): Promise<void> {
  const backend = renderer.backend;
  if (!(backend instanceof WebGPUBackend)) return draw();
  const utils = backend.pipelineUtils;
  const create = utils.createRenderPipeline.bind(utils);
  const pending: Array<Promise<void>> = [];
  utils.createRenderPipeline = (renderObject, promises): void =>
    create(renderObject, promises ?? pending);
  try {
    await draw();
  } finally {
    utils.createRenderPipeline = create;
  }
  // Three resolves each promise even when its pipeline fails, after logging it.
  await Promise.all(pending);
}
