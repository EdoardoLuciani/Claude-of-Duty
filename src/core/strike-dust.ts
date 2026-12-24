/** The dust cloud a heavy blast raises, as fractions of its radius. Nobody sees through it: FX
 * fills this volume and the AI tests sight lines against it. */
export const STRIKE_DUST = {
  radius: 0.42,
  /** Its centre above the impact. */
  height: 0.17,
  /** How long it stays opaque. */
  seconds: 6,
} as const;
