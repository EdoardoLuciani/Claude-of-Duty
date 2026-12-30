/** Probes sit at the centres of a one-metre lattice in level space. Each stores the irradiance
 * on the six axis directions as a linear response to the sky and to a unit sun beam. */
export const VERSION = 13;
export const HEADER = 16;
export const FACES = 6;
/** Sky sectors, by the sine of their elevation: narrower near the horizon, where dusk is. */
export const SKY_ROWS = [0, 0.25, 0.5, 1] as const,
  SKY_AZ = 8,
  SECTORS = SKY_AZ * (SKY_ROWS.length - 1);
/** Sun positions along the authored day. */
export const HOURS = 32;
/** A face record: peak word, then sky and solar weights as 4-bit square roots of their peak. */
export const SKY_AT = 4,
  SUN_AT = SKY_AT + SECTORS / 2,
  FACE_BYTES = SUN_AT + HOURS / 2,
  LEVELS = 15;
/** Peak word: logarithmic sky and sun peaks, then the visible fraction of the sky. */
export const PEAK_STEPS = 16,
  PEAK_OFFSET = 14;
/** Distance to the first surface along -X, +X, -Y, +Y, -Z, +Z, in five bits each: zero is clear
 * for the whole metre to the next probe, larger is closer. */
export const REACH_BITS = 5,
  REACH_MAX = 31;
/** How the shader and the tracer both look a surface up. It reads the volume this far off, so that
 * probes behind it weigh little. A probe loses this many halvings per multiple of its reach that
 * the point lies beyond it, up to a limit. The shortest reach counts as this many steps. */
export const LOOKUP_BIAS = 0.2,
  PAST_FALLOFF = 30,
  PAST_LIMIT = 60,
  REACH_LEAST = 0.5;

export interface TransferField {
  /** Lattice corner in level space, and its probe counts. */
  origin: Int32Array;
  size: Int32Array;
  hours: Float32Array;
  /** Ascending lattice addresses of the probes in free space near geometry. */
  sites: Uint32Array;
  reach: Uint32Array;
  /** All probes of a face together, FACE_BYTES each. */
  faces: Uint8Array;
}

/** Stored planes group equal bytes of successive records for gzip. */
export function fromPlanes(data: Uint8Array, stride: number): Uint8Array {
  const out = new Uint8Array(data.length),
    n = data.length / stride;
  for (let c = 0; c < stride; c++)
    for (let i = 0; i < n; i++) out[i * stride + c] = data[c * n + i];
  return out;
}

export function readTransfer(bytes: Uint8Array): TransferField {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    n = header.getUint32(8, true),
    start = HEADER + header.getUint32(12, true),
    end = start + 24 + 4 * HOURS + 8 * n,
    // A copy, as the metadata need not end on a whole word.
    words = new Uint8Array(bytes.subarray(start, end)).buffer,
    origin = new Int32Array(words, 0, 3),
    size = new Int32Array(words, 12, 3),
    hours = new Float32Array(words, 24, HOURS);
  let site = 0;
  const sites = new Uint32Array(words, 24 + 4 * HOURS, n).map((delta): number => (site += delta)),
    reach = new Uint32Array(words, 24 + 4 * HOURS + 4 * n, n),
    faces = fromPlanes(bytes.subarray(end, end + n * FACES * FACE_BYTES), FACE_BYTES);
  // Stored as the change since the hour before, which gzip packs tighter.
  for (let o = 0; o < faces.length; o += FACE_BYTES)
    for (let b = SUN_AT, last = 0; b < FACE_BYTES; b++) {
      const change = faces[o + b],
        low = (last + change) & 15;
      last = (low + (change >> 4)) & 15;
      faces[o + b] = low | (last << 4);
    }
  return {
    origin,
    size,
    hours,
    sites,
    reach,
    faces,
  };
}
