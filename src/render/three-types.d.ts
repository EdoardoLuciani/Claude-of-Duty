// Declaration gaps verified against Three.js r188 (0.188.0).
// Keep these signatures narrow and review them when upgrading Three/@types.
import type { Node } from 'three/webgpu';
import 'three/src/nodes/core/Node.js';
import 'three/src/renderers/common/Backend.js';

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

declare module 'three/src/renderers/common/Backend.js' {
  export default interface Backend {
    device: GPUDevice;
    // DataMap: the backend's per-resource record, e.g. a texture's GPUTexture.
    get(object: object): { texture?: GPUTexture };
  }
}

// The DOM lib types GPU devices and descriptors but omits the flag namespaces.
declare global {
  const GPUBufferUsage: Readonly<
    Record<
      'MAP_READ' | 'COPY_SRC' | 'COPY_DST' | 'INDEX' | 'VERTEX' | 'UNIFORM' | 'STORAGE',
      number
    >
  >;
  const GPUTextureUsage: Readonly<
    Record<'COPY_DST' | 'TEXTURE_BINDING' | 'RENDER_ATTACHMENT', number>
  >;
  const GPUColorWrite: Readonly<Record<'ALL', number>>;
  const GPUShaderStage: Readonly<Record<'VERTEX' | 'FRAGMENT' | 'COMPUTE', number>>;
  const GPUMapMode: Readonly<Record<'READ', number>>;
}
