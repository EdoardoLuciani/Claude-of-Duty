import { wgsl, wgslFn } from 'three/tsl';
import {
  DataTexture,
  RGBAIntegerFormat,
  RGBAFormat,
  UnsignedIntType,
  FloatType,
  HalfFloatType,
} from 'three/webgpu';
export const WIDTH = 512;
export const height = (texels: number): number => Math.ceil(texels / WIDTH);
export function halfPlane(texels: number): Float16Array {
  return new Float16Array(WIDTH * height(texels) * 4);
}
export function plane(
  data: Float16Array | Float32Array | Uint32Array,
  immutable = true
): DataTexture {
  const integer = data instanceof Uint32Array;
  const tex = new DataTexture(
    data instanceof Float16Array ? new Uint16Array(data.buffer) : data,
    WIDTH,
    data.length / (4 * WIDTH),
    integer ? RGBAIntegerFormat : RGBAFormat,
    integer ? UnsignedIntType : data instanceof Float32Array ? FloatType : HalfFloatType
  );
  // Immutable field planes have no CPU consumer after the initial upload.
  if (immutable)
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
