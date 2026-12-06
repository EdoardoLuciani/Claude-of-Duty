/** Byte-packed planes need not be aligned (in particular after UTF-8 metadata). */
export function packArrays(planes: ArrayBufferView[]): Buffer {
  return Buffer.concat(
    planes.map((p): Buffer => Buffer.from(p.buffer, p.byteOffset, p.byteLength))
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
    // Copy into an aligned buffer. Uint8Array.from walks a Node Buffer element by element.
    return new Type(new Uint8Array(bytes.subarray(start, offset)).buffer);
  };
}
