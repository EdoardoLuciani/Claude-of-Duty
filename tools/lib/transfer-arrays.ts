/** Byte-packed planes need not be aligned (in particular after UTF-8 metadata). */
export function packArrays(planes: ArrayBufferView[]): Buffer {
  return Buffer.concat(
    planes.map((p): Buffer => Buffer.from(p.buffer, p.byteOffset, p.byteLength))
  );
}
export { arrayReader } from '../../src/core/packed-planes.ts';
