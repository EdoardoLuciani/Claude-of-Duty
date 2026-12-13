import { wgsl, wgslFn } from 'three/tsl';
import {
  DataTexture,
  RGBAIntegerFormat,
  RGBAFormat,
  UnsignedIntType,
  HalfFloatType,
} from 'three/webgpu';
export const WIDTH = 512;
export const height = (texels: number): number => Math.ceil(texels / WIDTH);
export function halfPlane(texels: number): Float16Array {
  return new Float16Array(WIDTH * height(texels) * 4);
}
export function plane(data: Float16Array | Uint32Array): DataTexture {
  const half = data instanceof Float16Array;
  const tex = new DataTexture(
    half ? new Uint16Array(data.buffer) : data,
    WIDTH,
    data.length / (4 * WIDTH),
    half ? RGBAFormat : RGBAIntegerFormat,
    half ? HalfFloatType : UnsignedIntType
  );
  // Immutable field planes have no CPU consumer after the initial upload.
  tex.onUpdate = (): void => {
    tex.image.data = null;
  };
  tex.needsUpdate = true;
  return tex;
}

export const address = wgsl(
  `fn transferAddress(i:u32)->vec2u {return vec2u(i % ${WIDTH}u,i / ${WIDTH}u);}`
);
export const transferTexel = wgslFn(
  'fn transferTexel(i:u32)->vec2i{return vec2i(transferAddress(i));}',
  [address]
);
