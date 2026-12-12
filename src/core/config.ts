/**
 * Central tuning + quality configuration.
 * Subsystems read from here rather than hardcoding magic numbers, so the
 * quality scaler and the capture harness can drive everything from one place.
 */

import { applyDefinedPatch } from './patch.ts';

const PHYSICS_HZ = 120;
export const FIXED_DT = 1 / PHYSICS_HZ;
/** Never simulate more than this many physics steps in one frame (spiral-of-death guard). */
export const MAX_SUBSTEPS = 8;

/** Real-world units are metres, seconds, kilograms. */
export const UNITS = {
  gravity: -9.81 * 2.1, // Games use exaggerated gravity; CoD-like feel.
  playerHeight: 1.78,
  playerCrouchHeight: 1.12,
  playerRadius: 0.32,
  eyeOffset: 0.12, // below top of capsule
};

export const QUALITY_PRESETS = {
  low: {
    renderScale: 0.72,
    shadowMapSize: 1024,
    cascades: 3,
    shadowDistance: 60,
    taa: false,
    gtao: false,
    volumetrics: false,
    anisotropy: 4,
    particleBudget: 1500,
    decalBudget: 48,
  },
  medium: {
    renderScale: 0.8,
    shadowMapSize: 2048,
    cascades: 3,
    shadowDistance: 80,
    taa: true,
    gtao: true,
    volumetrics: true,
    anisotropy: 8,
    particleBudget: 4500,
    decalBudget: 96,
  },
  high: {
    renderScale: 1.0,
    shadowMapSize: 2048,
    cascades: 3,
    shadowDistance: 130,
    taa: true,
    gtao: true,
    volumetrics: true,
    anisotropy: 16,
    particleBudget: 9000,
    decalBudget: 192,
  },
  ultra: {
    renderScale: 1.0,
    shadowMapSize: 2048,
    cascades: 4,
    shadowDistance: 160,
    taa: true,
    gtao: true,
    volumetrics: true,
    anisotropy: 16,
    particleBudget: 16000,
    decalBudget: 320,
  },
};

/** Lowest World Resolution the menu and URL accept; the temporal resolve breaks up below it. */
export const MIN_WORLD_SCALE = 0.35;

const DEFAULTS = {
  // 'high' balances GPU cost; 'ultra' retains an extra shadow cascade and
  // larger particle/decal budgets, one click away.
  quality: 'high' as const,
  worldScale: 1,
  mode: 'survival' as const,
  fov: 80, // horizontal-ish vertical FOV, CoD default feel
  // ADS magnification: hip 80 deg -> 49.6 deg while aiming = 1.61x, in line
  // with what a modern CoD shows behind the sight (its ADS lands near 48 deg).
  adsFovScale: 0.62,
  sensitivity: 0.0022,
  // Scaled to match the ADS zoom: 1 / 1.61 = 0.62, so a target under the dot
  // tracks the mouse 1:1 in screen space.
  adsSensScale: 0.62,
  invertY: false,
  /** 0..1 scale on per-shot cosmetic camera vibration. 0 is off, 1 is authored. */
  firingShake: 1,
  /** Capture mode fixes the seed and disables ambient automation; live worker AI remains asynchronous. */
  deterministic: false,
};

type QualityName = keyof typeof QUALITY_PRESETS;
type QualityPreset = (typeof QUALITY_PRESETS)[QualityName];
export interface RuntimeConfig extends Omit<typeof DEFAULTS, 'quality' | 'mode'> {
  quality: QualityName;
  mode: 'survival' | 'training';
  q: QualityPreset;
}

export function createConfig(overrides: Partial<Omit<RuntimeConfig, 'q'>> = {}): RuntimeConfig {
  const quality = overrides.quality ?? DEFAULTS.quality;
  const config: Omit<RuntimeConfig, 'q'> = { ...DEFAULTS, quality };
  applyDefinedPatch(config, overrides);
  // q is derived, never caller-owned (including untyped debug callers).
  return { ...config, q: { ...QUALITY_PRESETS[quality] } };
}
