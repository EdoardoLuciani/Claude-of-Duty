import type { NodeBuilder, Renderer } from 'three/webgpu';

// Diagnostic node-builder activity, NOT GPU pipeline compilation or GPU time.
// Preserve existing observers; a disposed observer is inert even if another
// wrapper still holds it. Only restore the callback when we still own it.
export function trackNodeBuilders(renderer: Renderer): {
  readonly count: number;
  dispose(): void;
} {
  let count = 0;
  let active = true;
  const previous = renderer.debug.onNodeBuilderCreated;
  function observe(this: unknown, builder: NodeBuilder, object: unknown): unknown {
    if (active) count++;
    return previous?.call(this, builder, object);
  }
  renderer.debug.onNodeBuilderCreated = observe;
  return {
    get count(): number {
      return count;
    },
    dispose(): void {
      active = false;
      if (renderer.debug.onNodeBuilderCreated === observe)
        renderer.debug.onNodeBuilderCreated = previous;
    },
  };
}
