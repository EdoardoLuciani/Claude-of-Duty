type PlaneType<T> = {
  new (buffer: ArrayBufferLike, offset: number, length: number): T;
  BYTES_PER_ELEMENT: number;
};
export function arrayReader(
  bytes: Uint8Array,
  offset: number
): <T>(Type: PlaneType<T>, count?: number) => T {
  return <T>(Type: PlaneType<T>, count = (bytes.length - offset) / Type.BYTES_PER_ELEMENT): T => {
    const start = offset;
    offset += Type.BYTES_PER_ELEMENT * count;
    const span = bytes.subarray(start, offset);
    // Metadata and preceding byte planes need not end at the next type's alignment.
    const view = span.byteOffset % Type.BYTES_PER_ELEMENT ? new Uint8Array(span) : span;
    return new Type(view.buffer, view.byteOffset, view.byteLength / Type.BYTES_PER_ELEMENT);
  };
}
