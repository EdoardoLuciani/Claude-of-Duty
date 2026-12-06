/** Byte-packed planes need not be aligned (in particular after UTF-8 metadata). */
export function packArrays(planes: ArrayBufferView[], size?: number): Buffer {
  return Buffer.concat(
    planes.map((p): Buffer => Buffer.from(p.buffer, p.byteOffset, p.byteLength)),
    size
  );
}
type PlaneType<T> = { new (buffer: ArrayBuffer): T; BYTES_PER_ELEMENT: number };
export function arrayReader(
  bytes: Uint8Array,
  offset: number
): <T>(Type: PlaneType<T>, count: number) => T {
  return <T>(Type: PlaneType<T>, count: number): T => {
    const start = offset;
    offset += Type.BYTES_PER_ELEMENT * count;
    return new Type(Uint8Array.from(bytes.subarray(start, offset)).buffer);
  };
}
