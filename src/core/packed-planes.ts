type PlaneType<T> = { new (buffer: ArrayBuffer): T; BYTES_PER_ELEMENT: number };
export function arrayReader(
  bytes: Uint8Array,
  offset: number
): <T>(Type: PlaneType<T>, count: number) => T {
  return <T>(Type: PlaneType<T>, count: number): T => {
    const start = offset;
    offset += Type.BYTES_PER_ELEMENT * count;
    // Metadata and preceding byte planes need not end at the next type's alignment.
    return new Type(new Uint8Array(bytes.subarray(start, offset)).buffer);
  };
}
