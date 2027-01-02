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
 * Three's renderer, for the device, texture uploads and the occasional bake; it never draws the
 * game, so its own canvas stays blank. WebGPURenderer would install an automatic WebGL2 fallback.
 */
export async function createWebGpuRenderer(
  onDeviceLost: (error: Error) => void
): Promise<Renderer> {
  const unsupported = webGpuUnsupported();
  if (unsupported) throw new Error(unsupported);

  const renderer = new Renderer(
    new WebGPUBackend({
      canvas: new OffscreenCanvas(1, 1),
      powerPreference: 'high-performance',
    })
  );
  renderer.library = new StandardNodeLibrary();
  let lost = null;
  const defaultDeviceLost = renderer.onDeviceLost;
  renderer.onDeviceLost = (info): void => {
    defaultDeviceLost.call(renderer, info); // Preserve Three's lost-device state.
    lost = new Error(`WebGPU device lost (${info.reason}): ${info.message}`);
    onDeviceLost(lost);
  };
  try {
    await renderer.init();
    // Set by the device-lost callback during init.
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
