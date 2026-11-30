import type { Renderer } from 'three/webgpu';
import type { NodeBuilder } from 'three/webgpu';

// Diagnostic node-builder activity, NOT GPU pipeline compilation or GPU time.
// Preserve existing observers; a disposed observer is inert even if another
// wrapper still holds it. Only restore the callback when we still own it.
export function trackNodeBuilders(renderer: Renderer | null | undefined): {
  readonly count: number | null;
  dispose(): void;
} {
  const supported =
    !!renderer?.backend &&
    'isWebGPUBackend' in renderer.backend &&
    renderer.backend.isWebGPUBackend === true &&
    !!renderer.debug;
  let count: number | null = supported ? 0 : null;
  let active = true;
  const previous = renderer?.debug.onNodeBuilderCreated ?? null;
  function observe(this: unknown, builder: NodeBuilder, object: unknown): unknown {
    if (active && count !== null) count++;
    return previous?.call(this, builder, object);
  }
  if (supported) renderer.debug.onNodeBuilderCreated = observe;
  return {
    get count(): number | null {
      return count;
    },
    dispose(): void {
      active = false;
      if (supported && renderer.debug.onNodeBuilderCreated === observe)
        renderer.debug.onNodeBuilderCreated = previous;
    },
  };
}
