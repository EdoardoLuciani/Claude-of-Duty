// Declaration gaps verified against Three.js r187 (0.187.0).
// Keep these signatures narrow and review them when upgrading Three/@types.
import type { Node, TextureNode } from 'three/webgpu';
import 'three/src/nodes/core/NodeBuilder.js';
import 'three/src/nodes/core/Node.js';
import 'three/examples/jsm/tsl/display/TRAANode.js';
import 'three/src/renderers/common/Backend.js';
import 'three/src/nodes/lighting/ShadowNode.js';
import 'three/examples/jsm/csm/CSMShadowNode.js';
import 'three/src/renderers/common/extras/PMREMGenerator.js';

// PMREM r187 renders each level through a separate cube draw.
declare module 'three/src/renderers/common/extras/PMREMGenerator.js' {
  export default interface PMREMGenerator {
    _getSourceTarget(): import('three/webgpu').CubeRenderTarget;
    _renderCube(
      target: import('three/webgpu').CubeRenderTarget,
      lod: number,
      material: import('three/webgpu').NodeMaterial
    ): void;
  }
}

// src/nodes/core/NodeBuilder.js: shaderStage, hasGeometryAttribute.
declare module 'three/src/nodes/core/NodeBuilder.js' {
  export default interface NodeBuilder {
    shaderStage: 'vertex' | 'fragment' | 'compute' | null;
    hasGeometryAttribute(name: string): boolean;
  }
}

// TSLCore registers these conversions on all nodes, including native WGSL calls.
// Matrix column indexing is registered by ArrayElementNode.
declare module 'three/src/nodes/core/Node.js' {
  interface NodeElements {
    toFloat(): Node<'float'>;
    toVec2(): Node<'vec2'>;
    toIVec2(): Node<'ivec2'>;
    toVec3(): Node<'vec3'>;
    toVec4(): Node<'vec4'>;
  }
  interface Mat4Extensions {
    element(index: Node<'int'> | number): Node<'vec4'>;
  }
}

// examples/jsm/tsl/display/TRAANode.js: published resolve/history methods.
declare module 'three/examples/jsm/tsl/display/TRAANode.js' {
  export default interface TRAANode {
    getTextureNode(): TextureNode;
    setSize(width: number, height: number): void;
    clearViewOffset(): void;
  }
}

// src/renderers/common/Backend.js: a promises array selects async pipeline
// creation and receives its always-resolving promise.
declare module 'three/src/renderers/common/Backend.js' {
  export default interface Backend {
    createRenderPipeline(renderObject: unknown, promises: Array<Promise<void>> | null): void;
    // DataMap: the backend's per-resource record, e.g. a texture's GPUTexture.
    get(object: object): { texture?: unknown; buffer?: unknown };
  }
}

// src/nodes/lighting/ShadowNode.js: the cascade's light shadow, its target and
// the overridable draw that updateShadow() calls with renderer state applied.
declare module 'three/src/nodes/lighting/ShadowNode.js' {
  export default interface ShadowNode {
    shadow: import('three').LightShadow;
    shadowMap: import('three').RenderTarget;
    renderShadow(frame: import('three/webgpu').NodeFrame): void;
  }
}

// examples/jsm/csm/CSMShadowNode.js: one ShadowNode per cascade after setup.
declare module 'three/examples/jsm/csm/CSMShadowNode.js' {
  export interface CSMShadowNode {
    _shadowNodes: Array<import('three/src/nodes/lighting/ShadowNode.js').default>;
  }
}

// The DOM lib types GPU devices and descriptors but omits the flag namespaces.
declare global {
  const GPUBufferUsage: Readonly<
    Record<'MAP_READ' | 'COPY_SRC' | 'COPY_DST' | 'UNIFORM' | 'STORAGE', number>
  >;
  const GPUShaderStage: Readonly<Record<'VERTEX' | 'FRAGMENT', number>>;
  const GPUMapMode: Readonly<Record<'READ', number>>;
}
