import { hasOwn, isRecord } from '../core/guards.ts';
import { WEAPON_DEFS, type WeaponDef, type WeaponId } from './defs.ts';

export const OPTIC_IDS = ['railway', 'acog', 'scope', 'exps3'] as const;
export type OpticId = (typeof OPTIC_IDS)[number];
export const RAIL_IDS = ['laser', 'tlr_rm1'] as const;
export type RailId = (typeof RAIL_IDS)[number];
export type MuzzleId = 'suppressor' | 'm4_72';
export const FOREGRIP_IDS = ['dd_vertical', 'afg2'] as const;
export type ForegripId = (typeof FOREGRIP_IDS)[number];
export const MUZZLE_MODELS = [
  'srd762ti',
  'suppressor9mm',
  'suppressor338',
  'suppressor12g',
  'm4_72',
] as const;
export type MuzzleModel = (typeof MUZZLE_MODELS)[number];

/** What each rail module emits. Every module projects a laser from `SOCKET_laser`; a
 * flashlight also needs `SOCKET_flashlight`. Only some lasers start on when mounted. */
export const RAIL_MODULES: Record<RailId, { flashlight: boolean; laserOnMount: boolean }> = {
  laser: { flashlight: false, laserOnMount: true },
  tlr_rm1: { flashlight: true, laserOnMount: false },
};

/** Where the propellant gas goes: out of a bare muzzle, trapped by a suppressor, or vented
 * sideways through a brake's ports. It selects the report, the flash and how far it carries. */
export type MuzzleGas = 'open' | 'trapped' | 'ported';
const MUZZLE_GAS: Record<MuzzleId, MuzzleGas> = { suppressor: 'trapped', m4_72: 'ported' };

function muzzleGas(muzzle: MuzzleId | null): MuzzleGas {
  return muzzle === null ? 'open' : MUZZLE_GAS[muzzle];
}

/** Whether a muzzle device suppresses; only a suppressor reveals `MUZZLE_device_removed`. */
export function suppresses(muzzle: MuzzleId | null): boolean {
  return muzzleGas(muzzle) === 'trapped';
}

/** Null means the authored base weapon (`optic: null` aims through its irons). */
export interface AttachmentConfig {
  readonly optic: OpticId | null;
  readonly muzzle: MuzzleId | null;
  readonly rail: RailId | null;
  readonly foregrip: ForegripId | null;
}
export const BASE_ATTACHMENTS: AttachmentConfig = Object.freeze({
  optic: null,
  muzzle: null,
  rail: null,
  foregrip: null,
});

/** One rule for every slot: null keeps the base weapon; an id needs a fit record entry. */
function hasFit(fits: object | undefined, value: unknown): boolean {
  return value === null || (typeof value === 'string' && fits !== undefined && hasOwn(fits, value));
}

/** Narrow URL/debug input once; reject unsupported slots and incompatible weapons. */
export function isAttachmentConfig(value: unknown, id: WeaponId): value is AttachmentConfig {
  // A missing slot reads as undefined, which every check below rejects.
  if (!isRecord(value)) return false;
  const { fits } = WEAPON_DEFS[id];
  // Only own slots survive the immutable build snapshot made by the callers.
  return SLOTS.every((slot): boolean => hasOwn(value, slot) && hasFit(fits?.[slot], value[slot]));
}

/** A magnified scope draws its own overlay; a collimated sight projects a reticle that
 * shows wherever it lands inside its clear window and is cut at the window's edge. */
export type OpticData =
  | { kind: 'scope'; reticle: 'chevron' | 'p4fl' }
  | {
      kind?: undefined;
      reticle?: undefined;
      /** Clear opening as a rounded rectangle on the lens plane (metres). */
      window: { halfWidth: number; halfHeight: number; corner: number };
      dotMoa: number;
      ringMoa?: number;
      minDotPixels: number;
      dotOpacity: number;
    };

export const OPTICS: Record<
  OpticId,
  {
    adsFovScale: number;
    adsSensScale: number;
    optic: OpticData;
    /** Lens material (by source-name prefix): the overlay owns the magnified picture,
     * so glass keeps thin alpha and never adds a full-scene transmission pass. */
    glass: {
      prefix: string;
      opacity: number;
      tint?: { rgb: [number, number, number]; roughness: number; specularIntensity: number };
    };
  }
> = {
  exps3: {
    adsFovScale: 0.62,
    adsSensScale: 0.62,
    optic: {
      window: { halfWidth: 0.015, halfHeight: 0.011, corner: 0.0054 },
      dotMoa: 1,
      ringMoa: 68,
      minDotPixels: 2,
      dotOpacity: 0.9,
    },
    glass: { prefix: '10 |', opacity: 0.13 },
  },
  railway: {
    adsFovScale: 0.62,
    adsSensScale: 0.62,
    optic: {
      window: { halfWidth: 0.0145, halfHeight: 0.0145, corner: 0.0145 },
      dotMoa: 4,
      minDotPixels: 4,
      dotOpacity: 0.9,
    },
    glass: { prefix: '10 |', opacity: 0.13 },
  },
  acog: {
    adsFovScale: 0.28,
    adsSensScale: 0.28,
    optic: { kind: 'scope', reticle: 'chevron' },
    glass: {
      prefix: '11 |',
      opacity: 0.1,
      tint: { rgb: [0.035, 0.075, 0.085], roughness: 0.12, specularIntensity: 0.25 },
    },
  },
  scope: {
    adsFovScale: 0.25,
    adsSensScale: 0.25,
    optic: { kind: 'scope', reticle: 'p4fl' },
    glass: { prefix: '10 |', opacity: 0.13 },
  },
};

export const SLOTS = [
  'optic',
  'muzzle',
  'rail',
  'foregrip',
] as const satisfies readonly (keyof AttachmentConfig)[];
export type Slot = (typeof SLOTS)[number];

/** One value per attachment slot. */
export function perSlot<T>(make: (slot: Slot) => T): Record<Slot, T> {
  return {
    optic: make('optic'),
    muzzle: make('muzzle'),
    rail: make('rail'),
    foregrip: make('foregrip'),
  };
}

/** The model a weapon mounts for a muzzle id; null for stock, undefined for no verified fit. */
export function fittedMuzzleModel(
  id: WeaponId,
  muzzle: MuzzleId | null
): MuzzleModel | null | undefined {
  return muzzle && WEAPON_DEFS[id].fits?.muzzle?.[muzzle]?.model;
}

/** Handling trade-offs each attachment multiplies into the authored weapon; an omitted
 * field leaves that value unchanged. Optic magnification and laser/suppressor
 * presentation live with their own data, not here. */
const HANDLING: Record<
  NonNullable<AttachmentConfig[keyof AttachmentConfig]>,
  { adsTime?: number; recoil?: number; verticalRecoil?: number }
> = {
  railway: {},
  // The 68 MOA ring, visible across the whole window, gives a usable sight picture
  // before full cheek weld; that outweighs the extra ~200 g over the Railway.
  exps3: { adsTime: 0.94 },
  acog: { adsTime: 1.1 },
  scope: { adsTime: 1.18 },
  // Can mass at the muzzle slows aiming; its gas trap softens every shot.
  suppressor: { adsTime: 1.08, recoil: 0.88 },
  m4_72: { adsTime: 1.16, verticalRecoil: 0.68 },
  laser: {},
  tlr_rm1: {},
  dd_vertical: { adsTime: 1.06, recoil: 0.91 },
  afg2: { adsTime: 1.02, recoil: 0.96 },
};
/** Kick magnitudes a recoil effect scales; spring, bracing and pattern shape stay authored. */
const RECOIL_MAGNITUDES = ['pitch', 'yaw', 'kickBack', 'kickUp', 'roll', 'punch'] as const;

/** Private runtime definition. Undefined ADS scales defer to the player's iron-sight settings. */
export interface BuiltWeaponDef extends WeaponDef {
  muzzleGas: MuzzleGas;
  adsFovScale: number | undefined;
  adsSensScale: number | undefined;
}

/** Resolve gameplay and preview from authored tuning, never from a previously fitted build. */
export function buildDef(id: WeaponId, config: AttachmentConfig): BuiltWeaponDef {
  const base = WEAPON_DEFS[id];
  const optic = config.optic === null ? undefined : OPTICS[config.optic];
  let adsTime = base.adsTime;
  let recoilScale = 1;
  let verticalScale = 1;
  for (const slot of SLOTS) {
    const attachment = config[slot];
    if (attachment === null) continue;
    const effect = HANDLING[attachment];
    adsTime *= effect.adsTime ?? 1;
    recoilScale *= effect.recoil ?? 1;
    verticalScale *= effect.verticalRecoil ?? 1;
  }
  const recoil = { ...base.recoil };
  for (const key of RECOIL_MAGNITUDES) recoil[key] *= recoilScale;
  recoil.pitch *= verticalScale;
  recoil.kickUp *= verticalScale;
  return {
    ...base,
    muzzleGas: muzzleGas(config.muzzle),
    adsFovScale: optic?.adsFovScale,
    adsSensScale: optic?.adsSensScale,
    adsTime,
    recoil,
  };
}
