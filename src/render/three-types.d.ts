// Declaration gaps verified against Three.js r188 (0.188.0).
// Keep these signatures narrow and review them when upgrading Three/@types.
import type { Node } from 'three/webgpu';
import 'three/src/nodes/core/NodeBuilder.js';
import 'three/src/nodes/core/Node.js';
import 'three/src/renderers/common/Backend.js';
import 'three/src/nodes/lighting/ShadowNode.js';
import 'three/examples/jsm/csm/CSMShadowNode.js';
import 'three/examples/jsm/tsl/lighting/ClusteredLightsNode.js';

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
    toIVec2(): Node<'ivec2'>;
    toVec3(): Node<'vec3'>;
    toVec4(): Node<'vec4'>;
  }
  interface Mat4Extensions {
    element(index: Node<'int'> | number): Node<'vec4'>;
  }
}

// src/renderers/common/Backend.js: a promises array selects async pipeline
// creation and receives its always-resolving promise.
declare module 'three/src/renderers/common/Backend.js' {
  export default interface Backend {
    device: GPUDevice;
    createRenderPipeline(renderObject: unknown, promises: Array<Promise<void>> | null): void;
    draw(renderObject: import('./world-drawing-pipeline.ts').RenderObject, info: unknown): void;
    // DataMap: the backend's per-resource record, e.g. a texture's GPUTexture.
    get(object: object): {
      texture?: GPUTexture;
      buffer?: GPUBuffer | null;
      group?: GPUBindGroup;
    };
  }
}

// src/nodes/lighting/ShadowNode.js: the cascade's shadow target and
// the overridable draw that updateShadow() calls with renderer state applied.
declare module 'three/src/nodes/lighting/ShadowNode.js' {
  export default interface ShadowNode {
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

// examples/jsm/tsl/lighting/ClusteredLightsNode.js: the per-light texture, its upload
// (lights sorted by depth) and its shader read.
declare module 'three/examples/jsm/tsl/lighting/ClusteredLightsNode.js' {
  export default interface ClusteredLightsNode {
    _lightsTexture: { image: { data: Float32Array; width: number } };
    _lightSortOrder: number[];
    _updateLightsTexture(camera: import('three').Camera): void;
    _getLightData(index: Node<'int'>): { spotOffset: Node<'float'> };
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
