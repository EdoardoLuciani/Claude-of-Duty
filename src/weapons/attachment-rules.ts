import { hasOwn, isRecord } from '../core/guards.ts';
import { TAU } from '../core/math.ts';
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
  // Fixed 4x, on the iron-sight 0.62 as the game's 1x.
  acog: {
    adsFovScale: 0.155,
    adsSensScale: 0.155,
    optic: { kind: 'scope', reticle: 'chevron' },
    glass: {
      prefix: '11 |',
      opacity: 0.1,
      tint: { rgb: [0.035, 0.075, 0.085], roughness: 0.12, specularIntensity: 0.25 },
    },
  },
  // PM II 5-25x dialled to 8x, twice the ACOG, on the same 1x.
  scope: {
    adsFovScale: 0.0775,
    adsSensScale: 0.0775,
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

export type AttachmentId = NonNullable<AttachmentConfig[keyof AttachmentConfig]>;

/** Published or estimated mass (kg) of each part. A muzzle id mounts its weapon's fitted
 * model, so cans are weighed per model, with their length (m) to place their centre. */
const PART_MASS: Record<Exclude<AttachmentId, MuzzleId>, number> = {
  railway: 0.115,
  exps3: 0.318,
  acog: 0.41,
  scope: 1.34, // PM II 5-25x56 with its AI mount
  laser: 0.045,
  tlr_rm1: 0.125,
  dd_vertical: 0.076,
  afg2: 0.054,
};
const MUZZLE_PARTS: Record<MuzzleModel, { mass: number; length: number }> = {
  srd762ti: { mass: 0.397, length: 0.19 },
  suppressor9mm: { mass: 0.28, length: 0.16 },
  suppressor338: { mass: 0.65, length: 0.24 },
  suppressor12g: { mass: 0.85, length: 0.25 },
  m4_72: { mass: 0.068, length: 0.066 },
};
/** Where each rail slot sits, as a fraction of the gun's length back from the muzzle. */
const SLOT_BACK = { optic: 0.6, rail: 0.25, foregrip: 0.3 } as const;
const RAIL_SLOTS = ['optic', 'rail', 'foregrip'] as const satisfies readonly Slot[];
/** Judged: the arms and shoulders swing with the gun (kg m^2 about the shoulder), and the
 * upper body behind the shoulder pocket takes the rearward push (kg). */
const HOLD_INERTIA = 0.35;
const HOLD_MASS = 8;
/** Judged share of ADS time spent moving the gun; the rest is finding the sight picture. */
const ADS_MOTION = 0.6;
/** Powder gas leaves the muzzle at about this multiple of the projectile's speed. */
const GAS_SPEED = 1.5;
/** How hard the hold turns the gun back about the shoulder (N m/rad): a stock in the shoulder
 * pocket, or arms held out behind a pistol. Fitted to the M4's and P320's return. */
const HOLD_STIFFNESS = { shoulder: 1850, arms: 3700 } as const;
/** How hard the body stops the gun's rearward shove (N/m), fitted to the M4's return. */
const PUSH_STIFFNESS = 19600;
/** A sprung hold peaks at impulse / sqrt(stiffness x inertia); the body behind it gives far
 * more than one joint, so the muzzle climbs this many times that. One calibration for every
 * gun, fitted so the bare M4 keeps its aimed climb. */
const RISE_GAIN = 6.8;

/** What a part does beyond its mass, as multipliers on the authored weapon (omitted = 1):
 * how fast its sight picture comes up, and how it reshapes recoil. `gas` is the powder gas's
 * share of the recoil momentum, `push` the rearward kick, `rise` the muzzle climb,
 * `sideways` the horizontal wander, `settle` the return rate. */
const EFFECT_KEYS = ['sightPickup', 'gas', 'push', 'rise', 'sideways', 'roll', 'settle'] as const;
type PartEffect = Partial<Record<(typeof EFFECT_KEYS)[number], number>>;
const EFFECTS: Partial<Record<AttachmentId, PartEffect>> = {
  // The 68 MOA ring, visible across the whole window, gives a usable sight picture before
  // full cheek weld.
  exps3: { sightPickup: 0.94 },
  // Magnified optics have a tight eye box: the eye has to find the exit pupil.
  acog: { sightPickup: 1.06 },
  scope: { sightPickup: 1.12 },
  // The baffles slow the gas before it leaves, so it pushes less.
  suppressor: { gas: 0.75 },
  // Side ports turn most of the gas aside, and their upward angle holds the muzzle down.
  m4_72: { gas: 0.4, rise: 0.85 },
  // A vertical grip gives the support hand leverage against twist and side wander.
  dd_vertical: { sideways: 0.85, roll: 0.8, rise: 0.95 },
  // An angled grip lets the support hand pull the gun into the shoulder.
  afg2: { push: 0.85, settle: 1.2 },
};

/** A build's recoil, from its cartridge, mass and hold. `rise` is the aimed muzzle rise per
 * shot before stance (rad); `sideways` and `roll` scale the wander and twist that come with
 * it; `push` is the rearward speed the shot gives the gun and the body behind it (m/s);
 * `energy` the gun's free recoil energy (J); `freq` and `pushFreq` how fast the hold turns
 * it back and stops the shove (Hz). */
interface Recoil {
  rise: number;
  sideways: number;
  roll: number;
  push: number;
  energy: number;
  freq: number;
  pushFreq: number;
}

/** Private runtime definition. Undefined ADS scales defer to the player's iron-sight settings.
 * `mass` includes the attachments; `balance` is its centre ahead of the shoulder (m).
 * `swingInertia` is the build's moment of inertia over the bare gun's (with the arms), and
 * `swingRate` how fast the build swings through a move relative to the bare gun. */
export interface BuiltWeaponDef extends WeaponDef {
  muzzleGas: MuzzleGas;
  adsFovScale: number | undefined;
  adsSensScale: number | undefined;
  balance: number;
  swingInertia: number;
  swingRate: number;
  recoil: Recoil;
}

/** Resolve gameplay and preview from authored tuning, never from a previously fitted build.
 * Each part's mass sits at its slot along a uniform-rod gun, which gives the build's mass,
 * balance and inertia. A shot's momentum is the projectile's plus the powder gas's; acting
 * along the bore above the hold's pivot, it pushes the gun and body back and turns the
 * muzzle up. The sprung hold peaks that turn at impulse / sqrt(stiffness x inertia) and
 * returns it at sqrt(stiffness / inertia), so a heavier build rises less and recovers
 * slower. The same muscles swing the gun through a move in time that grows with the square
 * root of inertia: sway, lag, sprint and draw slow by that root against the bare gun, as does
 * the moving share of ADS time. */
export function buildDef(id: WeaponId, config: AttachmentConfig): BuiltWeaponDef {
  const base = WEAPON_DEFS[id];
  const optic = config.optic === null ? undefined : OPTICS[config.optic];
  const reach = base.reach ?? base.length;
  const centre = reach - base.length / 2;
  const bareInertia = base.mass * (centre ** 2 + base.length ** 2 / 12) + HOLD_INERTIA;
  let mass = base.mass;
  let moment = base.mass * centre;
  let inertia = bareInertia;
  const add = (kg: number, at: number): void => {
    mass += kg;
    moment += kg * at;
    inertia += kg * at * at;
  };
  const model = fittedMuzzleModel(id, config.muzzle);
  if (model) add(MUZZLE_PARTS[model].mass, reach + MUZZLE_PARTS[model].length / 2);
  for (const slot of RAIL_SLOTS) {
    const part = config[slot];
    if (part !== null) add(PART_MASS[part], reach - SLOT_BACK[slot] * base.length);
  }
  const shape = {
    sightPickup: 1,
    gas: 1,
    push: 1,
    rise: 1,
    sideways: 1,
    roll: 1,
    settle: 1,
  } satisfies Required<PartEffect>;
  for (const slot of SLOTS) {
    const part = config[slot];
    const effect = part === null ? undefined : EFFECTS[part];
    if (effect) for (const key of EFFECT_KEYS) shape[key] *= effect[key] ?? 1;
  }
  const swingInertia = inertia / bareInertia;
  const root = Math.sqrt(swingInertia);
  const { cartridge } = base;
  const impulse =
    base.muzzleVelocity * (cartridge.projectile + cartridge.charge * GAS_SPEED * shape.gas);
  const stiffness = HOLD_STIFFNESS[base.hold ?? 'shoulder'];
  const recoil = {
    rise: ((RISE_GAIN * impulse * base.boreHeight) / Math.sqrt(stiffness * inertia)) * shape.rise,
    sideways: shape.sideways,
    roll: shape.roll,
    push: (impulse / (mass + HOLD_MASS)) * shape.push,
    energy: (impulse * impulse) / (2 * mass),
    freq: (Math.sqrt(stiffness / inertia) / TAU) * shape.settle,
    pushFreq: Math.sqrt(PUSH_STIFFNESS / (mass + HOLD_MASS)) / TAU,
  };
  return {
    ...base,
    muzzleGas: muzzleGas(config.muzzle),
    adsFovScale: optic?.adsFovScale,
    adsSensScale: optic?.adsSensScale,
    adsTime: base.adsTime * shape.sightPickup * (1 + ADS_MOTION * (root - 1)),
    recoil,
    mass,
    balance: moment / mass,
    swingInertia,
    swingRate: 1 / root,
  };
}
