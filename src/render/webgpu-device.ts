import { Renderer, StandardNodeLibrary, WebGPUBackend } from 'three/webgpu';

import type { RuntimeConfig } from '../core/config.ts';
import { errorMessage } from '../core/guards.ts';

/** Why this browser cannot run the game, or null when it can try. */
export function webGpuUnsupported(): string | null {
  return (globalThis.navigator as Partial<Navigator>).gpu
    ? null
    : 'WebGPU is required to play. Use a WebGPU-capable browser and device.';
}

/**
 * Use Three's public WebGPU backend directly: WebGPURenderer would install an
 * automatic WebGL2 fallback. Initialize before materials or the game loop.
 */
export async function createWebGpuRenderer(
  canvas: HTMLCanvasElement,
  onDeviceLost?: (error: Error) => void
): Promise<Renderer> {
  const unsupported = webGpuUnsupported();
  if (unsupported) throw new Error(unsupported);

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

/** A starting preset from what WebGPU reveals, which is the GPU family, not its speed.
 * Integrated Intel, phone-class and software adapters start on Low and Apple on Medium;
 * everything else, including AMD APUs that report the same architectures as discrete
 * cards, keeps High. Null when there is no adapter to judge.
 */
export async function suggestQuality(): Promise<RuntimeConfig['quality'] | null> {
  try {
    const adapter = await (globalThis.navigator as Partial<Navigator>).gpu?.requestAdapter({
      powerPreference: 'high-performance',
    });
    if (!adapter) return null;
    const { vendor, architecture, isFallbackAdapter } = adapter.info;
    if (isFallbackAdapter || ['qualcomm', 'arm', 'imagination'].includes(vendor)) return 'low';
    // Discrete Arc reports gen-12hp (Alchemist) or xe-2hpg; every other Intel GPU is integrated.
    if (vendor === 'intel') return /12hp|hpg/.test(architecture) ? 'high' : 'low';
    return vendor === 'apple' ? 'medium' : 'high';
  } catch {
    return null; // A suggestion is optional; e.g. older WebGPU builds lack adapter.info.
  }
}

/** Create native render pipelines asynchronously while `draw` runs, then await
 * them all; Dawn compiles them in parallel. Draws skip pipelines that are not
 * ready yet, so this suits warmup draws only, never gameplay frames. */
export async function compilePipelinesAsync(
  renderer: Renderer,
  draw: () => Promise<void>
): Promise<void> {
  const backend = renderer.backend;
  const create = backend.createRenderPipeline.bind(backend);
  const pending: Array<Promise<void>> = [];
  backend.createRenderPipeline = (renderObject, promises): void =>
    create(renderObject, promises ?? pending);
  try {
    await draw();
  } finally {
    backend.createRenderPipeline = create;
  }
  // Three resolves each promise even when its pipeline fails, after logging it.
  await Promise.all(pending);
}
