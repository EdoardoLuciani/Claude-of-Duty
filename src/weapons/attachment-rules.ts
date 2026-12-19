import { hasOwn, isRecord } from '../core/guards.ts';
import { TAU, clamp01, lerp } from '../core/math.ts';
import { SURFACE, SURFACE_PROPS } from '../physics/surfaces.ts';
import { RECOIL, WEAPON_DEFS, type WeaponDef, type WeaponId } from './defs.ts';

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
  srd762ti: { mass: 0.397, length: 0.236 },
  suppressor9mm: { mass: 0.28, length: 0.135 },
  suppressor338: { mass: 0.65, length: 0.28 },
  suppressor12g: { mass: 0.85, length: 0.22 },
  m4_72: { mass: 0.068, length: 0.066 },
};
const RAIL_SLOTS = ['optic', 'rail', 'foregrip'] as const satisfies readonly Slot[];
/** Judged: the arms and shoulders swing with the gun (kg m^2 about the shoulder), and the
 * upper body behind the shoulder pocket takes the rearward push (kg). */
const HOLD_INERTIA = 0.35;
const HOLD_MASS = 8;
/** Judged share of ADS time spent moving the gun; the rest is finding the sight picture. */
const ADS_MOTION = 0.6;
/** How hard the hold turns the gun back about the pivot (N m/rad), and stops its rearward
 * shove (N/m), fitted so the bare M4 returns at its authored frequency on both axes. */
const HOLD_STIFFNESS = 1397.6;
const PUSH_STIFFNESS = 13795;
/** Reference bare M4 anchoring derived handling, penetration and blast shake. */
const REF = WEAPON_DEFS.rifle;
const REF_MASS = REF.mass;
const REF_INERTIA = REF.mass * ((REF.length / 2) ** 2 + REF.length ** 2 / 12) + HOLD_INERTIA;
const REF_ADS = 0.22;
const REF_VELOCITY = REF.muzzleVelocity;
const REF_SD = REF.cartridge.projectile / REF.cartridge.diameter ** 2;
/** Damage scales directly with kinetic energy deposited in a 25 cm torso (50 dmg / kJ), using
 * the shared flesh penetration depth. */
const TORSO_DEPTH = 0.25;
const FLESH_DEPTH = SURFACE_PROPS[SURFACE.flesh].penDepth;
const DAMAGE_PER_J = 0.05;
/** Sea-level air density (kg/m^3) for quadratic drag `k_q = (rho * Cd * A) / (2 * m)` (1/m). */
const AIR_DENSITY = 1.225;
/** Lead (kg/m^3): a shot pellet is a sphere of the cartridge's diameter. */
const LEAD_DENSITY = 11340;
/** Smokeless powder releases about this much energy (J/kg); what the projectile does not carry
 * leaves the muzzle as blast. Blast pressure and report distance scale with its cube root
 * (Hopkinson-Cranz). */
const PROPELLANT_ENERGY = 3.8e6;
function blastEnergy(def: WeaponDef): number {
  const { charge, projectile } = def.cartridge;
  return charge * PROPELLANT_ENERGY - 0.5 * projectile * def.muzzleVelocity ** 2;
}
const BLAST_REF_ENERGY = blastEnergy(REF);
/** Judged: blast a brake vents sideways reaches the eye this much harder than the forward jet. */
const PORT_BLAST = 1.5;
/** Travel-cap calibration converting rearward push speed over angular frequency to metres. */
const PUSH_TRAVEL = 0.3658;
/** A sprung hold peaks at torque / sqrt(stiffness x inertia); the body behind it gives far
 * more than one joint, so the muzzle climbs this many times that. One calibration for every
 * gun, fitted so the bare M4 keeps its aimed climb under the conserved control split. */
const RISE_GAIN = 25.09;
/** Support-hand leverage scales with axial distance between the hands (m): wider spacing
 * absorbs more pitch torque, adds rotational and translational return speed, and raises the
 * minimum share of recoil controlled linearly. */
const HAND_TORQUE_BASE = 0.65;
const mapRange = (v: number, a: number, b: number, lo: number, hi: number): number =>
  lo + clamp01((v - a) / (b - a)) * (hi - lo);
const handTorqueKeep = (span: number, gripStrength: number): number =>
  1 - mapRange(span, 0.05, 0.5, 0.35, 0.75) * HAND_TORQUE_BASE * gripStrength;
const handRotSettle = (span: number): number => 1 + 0.35 * mapRange(span, 0.02, 0.7, 0, 1);
const handPushSettle = (span: number): number => 1 + 0.25 * mapRange(span, 0.02, 0.4, 0, 1);
const handControlFloor = (span: number): number => mapRange(span, 0.02, 0.5, 0.05, 0.3);
const REF_HAND_TORQUE = handTorqueKeep(REF.handSpan, 1);

/** What a part does beyond its mass and hand spacing. `gas` scales the vented powder gas
 * share of recoil momentum and `portUp` is the share of intercepted gas vented upward to
 * counter muzzle rise at the muzzle lever arm. The remaining fields separate absorption
 * (`push`, `gripStrength`, `sideways`, `roll`) from restabilization (`pushSettle`,
 * `rotSettle`). */
const EFFECT_KEYS = [
  'sightPickup',
  'gas',
  'portUp',
  'blast',
  'push',
  'gripStrength',
  'sideways',
  'roll',
  'rotSettle',
  'pushSettle',
] as const;
type PartEffect = Partial<Record<(typeof EFFECT_KEYS)[number], number>>;
const EFFECTS: Partial<Record<AttachmentId, PartEffect>> = {
  // The 68 MOA ring, visible across the whole window, gives a usable sight picture before
  // full cheek weld.
  exps3: { sightPickup: 0.94 },
  // Magnified optics have a tight eye box: the eye has to find the exit pupil.
  acog: { sightPickup: 1.06 },
  scope: { sightPickup: 1.12 },
  // The baffles slow and cool the gas before it leaves, softening both push and concussion.
  suppressor: { gas: 0.75, blast: 0.55 },
  // Side ports turn most of the gas aside; a small upward bias pulls the muzzle down using
  // the same intercepted gas.
  m4_72: { gas: 0.4, portUp: 0.015 },
  // A vertical grip strengthens the support hand's leverage against twist, climb and wander.
  dd_vertical: { gripStrength: 1.25, sideways: 0.85, roll: 0.8 },
  // An angled grip lets the support hand pull the gun into the shoulder, cutting shove and
  // speeding return on both axes.
  afg2: { push: 0.85, rotSettle: 1.15, pushSettle: 1.15 },
};

/** A build's recoil, from its cartridge, mass and hold. `rise` and `push` are the cold
 * (0 prior travel) aimed per-shot values before stance; `impulse`, `portTorque`, `boreHeight`,
 * `pushScale`, `riseScale` and `controlFloor` drive the per-shot control split and shoulder
 * travel overflow at fire time. `energy` is free recoil energy (J); `freq` and `pushFreq`
 * are the hold's rotational and translational return rates (Hz). */
interface Recoil {
  rise: number;
  sideways: number;
  roll: number;
  push: number;
  energy: number;
  freq: number;
  pushFreq: number;
  impulse: number;
  portTorque: number;
  boreHeight: number;
  pushScale: number;
  riseScale: number;
  controlFloor: number;
}

export interface ShotRecoil {
  push: number;
  travel: number;
  rise: number;
}

/** Split one shot's conserved momentum budget into linear push (m/s), rearward travel (m)
 * and pitch rise (rad), routing stance/airborne `brace` through control and travel capacity
 * so braced holds absorb more linearly and excess rearward travel spills into rotational
 * torque. Writes into `out` to avoid per-shot allocations. */
export function resolveShotRecoil(
  r: Recoil,
  ads: number,
  currentTravel: number,
  out: ShotRecoil,
  brace: number = 1
): void {
  const baseControl = lerp(RECOIL.controlUnshouldered, RECOIL.controlShouldered, ads);
  const control = Math.max(r.controlFloor, 1 - clamp01((1 - baseControl) * brace));
  const maxTravel = lerp(RECOIL.maxTravelUnshouldered, RECOIL.maxTravelShouldered, ads) / brace;
  const pLinear = r.impulse * control;
  const pRotate = r.impulse * (1 - control);
  const wantPush = pLinear * r.pushScale;
  const wantDist = (wantPush * PUSH_TRAVEL) / (TAU * r.pushFreq);
  const room = Math.max(0, maxTravel - currentTravel);
  const appliedDist = Math.min(wantDist, room);
  const overflow = wantDist > 0 ? (wantDist - appliedDist) / wantDist : 0;
  out.push = wantPush;
  out.travel = appliedDist;
  out.rise =
    Math.max(0, (pRotate + pLinear * overflow) * r.boreHeight - r.portTorque) * r.riseScale;
}

/** Private runtime definition. Undefined ADS scales defer to the player's iron-sight settings.
 * `mass` includes the attachments; `balance` is its centre ahead of the shoulder (m).
 * `swingInertia` is the build's moment of inertia over the bare M4's (with the arms),
 * `swingRate` how fast it swings through a move against the M4, and `clipRate` how fast it
 * plays its own authored draw/holster clips against the bare gun they were authored on. */
export interface BuiltWeaponDef extends WeaponDef {
  damage: number;
  penetration: number;
  dragK: number;
  adsTime: number;
  swayScale: number;
  bobScale: number;
  fireVibeAmp: number;
  /** How far the report carries against the M4's: its blast distance scales with the gas
   * energy's cube root. */
  reportScale: number;
  muzzleGas: MuzzleGas;
  adsFovScale: number | undefined;
  adsSensScale: number | undefined;
  balance: number;
  swingInertia: number;
  swingRate: number;
  clipRate: number;
  recoil: Recoil;
}

/** Resolve gameplay and preview from authored tuning, never from a previously fitted build.
 * Each part's mass sits at its slot along a uniform-rod gun, which gives the build's mass,
 * balance and inertia. A shot's momentum is the projectile's plus the powder gas's at its
 * exit speed; muzzle devices act on the gas share, and upward brake ports counter pitch
 * torque using the intercepted gas at the muzzle lever arm. The support hand's axial spacing
 * reduces torque and speeds both rotational and translational return. Pitch scales with
 * torque / sqrt(stiffness x inertia), while both axes decay exponentially at rates
 * proportional to sqrt(stiffness / inertia). The same muscles swing the gun through a move in time that grows with the square root of
 * inertia: sway, lag, sprint and draw slow by that root against the bare gun, as does the
 * moving share of ADS time. */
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
  const device = model ? MUZZLE_PARTS[model].length : 0;
  if (model) add(MUZZLE_PARTS[model].mass, reach + device / 2);
  for (const slot of RAIL_SLOTS) {
    const part = config[slot];
    const back = base.slotBack[slot];
    if (part !== null && back !== undefined) add(PART_MASS[part], reach - back);
  }
  const shape = {
    sightPickup: 1,
    gas: 1,
    portUp: 0,
    blast: 1,
    push: 1,
    gripStrength: 1,
    sideways: 1,
    roll: 1,
    rotSettle: 1,
    pushSettle: 1,
  } satisfies Required<PartEffect>;
  for (const slot of SLOTS) {
    const part = config[slot];
    const effect = part === null ? undefined : EFFECTS[part];
    if (!effect) continue;
    for (const key of EFFECT_KEYS) {
      const value = effect[key];
      if (value === undefined) continue;
      if (key === 'portUp') shape.portUp += value;
      else shape[key] *= value;
    }
  }
  const span =
    config.foregrip !== null && base.foregripSpan !== undefined ? base.foregripSpan : base.handSpan;
  const swingInertia = inertia / REF_INERTIA;
  const swingRate = 1 / Math.sqrt(swingInertia);
  const clipRate = Math.sqrt(bareInertia / inertia);
  const { cartridge } = base;
  const pProj = base.muzzleVelocity * cartridge.projectile;
  const pGas = cartridge.charge * cartridge.gasSpeed;
  const impulse = pProj + pGas * shape.gas;
  // The ports vent at the brake's middle, ahead of the muzzle.
  const portTorque = pGas * (1 - shape.gas) * shape.portUp * (reach + device / 2);
  const gasKind = muzzleGas(config.muzzle);
  // Side-ported brakes vent intercepted muzzle-jet gas toward the shooter; trapped gas in a
  // suppressor cuts blast shake directly via `shape.blast`.
  const gasEnergy = blastEnergy(base);
  const gasJetEnergy = 0.5 * cartridge.charge * cartridge.gasSpeed ** 2;
  const projEnergy = 0.5 * cartridge.projectile * base.muzzleVelocity ** 2;
  // The payload (pellets and wad) carries the recoil; each pellet flies on its own mass.
  const unitMass = base.pellets
    ? (LEAD_DENSITY * Math.PI * cartridge.diameter ** 3) / 6
    : cartridge.projectile;
  const unitEnergy = 0.5 * unitMass * base.muzzleVelocity ** 2;
  const unitSd = unitMass / cartridge.diameter ** 2;
  const penetration = (base.muzzleVelocity / REF_VELOCITY) * (unitSd / REF_SD);
  const area = Math.PI * (cartridge.diameter / 2) ** 2;
  const dragK = (AIR_DENSITY * cartridge.cd * area) / (2 * unitMass);
  // Kinetic energy dumped across a 25 cm torso (stopping rounds deposit 100%, over-penetrating
  // rounds carry the exit velocity's kinetic energy out the back).
  const torsoFraction = Math.min(1, TORSO_DEPTH / Math.max(1e-6, FLESH_DEPTH * penetration));
  const depositedFraction = 1 - (1 - torsoFraction) ** 2;
  const damage = Math.round(unitEnergy * depositedFraction * DAMAGE_PER_J);
  // Only the moving share of ADS time follows the build's swing; finding the sight does not.
  const adsTime = REF_ADS * shape.sightPickup * (1 + ADS_MOTION * (Math.sqrt(swingInertia) - 1));
  const torqueKeep = handTorqueKeep(span, shape.gripStrength);
  const swayScale =
    Math.pow(swingInertia, 0.25) * Math.sqrt(handTorqueKeep(span, 1) / REF_HAND_TORQUE);
  const bobScale = Math.pow(mass / REF_MASS, 0.25);
  const sideBlast =
    gasKind === 'ported'
      ? 1 + (PORT_BLAST * gasJetEnergy * (1 - shape.gas)) / (projEnergy + gasJetEnergy)
      : 1;
  const reportScale = Math.cbrt(gasEnergy / BLAST_REF_ENERGY);
  const fireVibeAmp = reportScale * shape.blast * sideBlast;
  const recoil: Recoil = {
    rise: 0,
    sideways: shape.sideways,
    roll: shape.roll,
    push: 0,
    energy: (impulse * impulse) / (2 * mass),
    freq: (Math.sqrt(HOLD_STIFFNESS / inertia) / TAU) * handRotSettle(span) * shape.rotSettle,
    pushFreq:
      (Math.sqrt(PUSH_STIFFNESS / (mass + HOLD_MASS)) / TAU) *
      handPushSettle(span) *
      shape.pushSettle,
    impulse,
    portTorque,
    boreHeight: base.boreHeight,
    pushScale: shape.push / (mass + HOLD_MASS),
    riseScale: (RISE_GAIN * torqueKeep) / Math.sqrt(HOLD_STIFFNESS * inertia),
    controlFloor: handControlFloor(span),
  };
  const cold: ShotRecoil = { push: 0, travel: 0, rise: 0 };
  resolveShotRecoil(recoil, 1, 0, cold);
  recoil.push = cold.push;
  recoil.rise = cold.rise;
  return {
    ...base,
    damage,
    penetration,
    dragK,
    swayScale,
    bobScale,
    fireVibeAmp,
    reportScale,
    muzzleGas: gasKind,
    adsFovScale: optic?.adsFovScale,
    adsSensScale: optic?.adsSensScale,
    adsTime,
    recoil,
    mass,
    balance: moment / mass,
    swingInertia,
    swingRate,
    clipRate,
  };
}
