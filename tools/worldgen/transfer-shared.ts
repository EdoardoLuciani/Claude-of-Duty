// Transfer workers share typed views; each caller specifies elements, not bytes.
// Concrete constructors preserve typed-array types for Bun's AOT compiler.
export function sharedInt32(length: number): Int32Array {
  return new Int32Array(new SharedArrayBuffer(length * Int32Array.BYTES_PER_ELEMENT));
}
export function sharedUint8(length: number): Uint8Array {
  return new Uint8Array(new SharedArrayBuffer(length * Uint8Array.BYTES_PER_ELEMENT));
}
export function sharedUint32(length: number): Uint32Array {
  return new Uint32Array(new SharedArrayBuffer(length * Uint32Array.BYTES_PER_ELEMENT));
}
export function sharedFloat32(length: number): Float32Array {
  return new Float32Array(new SharedArrayBuffer(length * Float32Array.BYTES_PER_ELEMENT));
}
export function sharedFloat64(length: number): Float64Array {
  return new Float64Array(new SharedArrayBuffer(length * Float64Array.BYTES_PER_ELEMENT));
}
/** Copy into shared memory. */
export function share<T extends { length: number; set(from: ArrayLike<number>): void }>(
  allocate: (length: number) => T,
  from: ArrayLike<number>
): T {
  const to = allocate(from.length);
  to.set(from);
  return to;
}
