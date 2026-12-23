import { hasOwn, isRecord } from '../core/guards.ts';
import { clamp01, lerp, SPEED_OF_SOUND, TAU } from '../core/math.ts';
import { SURFACE, SURFACE_PROPS } from '../physics/surfaces.ts';
import { RECOIL, WEAPON_DEFS, type WeaponDef, type WeaponId } from './defs.ts';
import { railOffset } from './rail-slots.ts';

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
/** Representative human hold parameters (the same for every gun): shoulder-pocket linear
 * stiffness against rearward shove (N/m), active rotational recovery rate (Hz at 1 kg m^2),
 * and grip yield converting angular impulse to muzzle rise (rad / (N m s) at 1 kg m^2). */
const PUSH_STIFFNESS = 14000;
const ROT_RECOVERY = 6;
const RISE_SCALE = 0.67;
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
 * leaves the muzzle as blast. Blast pressure scales with its cube root (Hopkinson-Cranz). */
const PROPELLANT_ENERGY = 3.8e6;
function blastEnergy(def: WeaponDef): number {
  const { charge, projectile } = def.cartridge;
  return charge * PROPELLANT_ENERGY - 0.5 * projectile * def.muzzleVelocity ** 2;
}
const BLAST_REF_ENERGY = blastEnergy(REF);
/** Judged: blast a brake vents sideways reaches the eye and nearby listeners this much harder
 * than the forward jet. */
const PORT_BLAST = 1.5;
/** Far from a burst of TNT-equivalent mass W (kg), Hopkinson-Cranz peak overpressure falls
 * off with distance as `0.83 p0 W^(1/3) / r` (Kinney-Graham far field), here per cube root
 * of blast energy (Pa m / J^(1/3)). */
const SEA_LEVEL_PRESSURE = 101325;
const BLAST_PRESSURE = (0.83 * SEA_LEVEL_PRESSURE) / Math.cbrt(4.184e6);
/** A supersonic projectile's bow N-wave (Whitham) peaks at
 * `0.53 p0 (M^2 - 1)^(1/8) d / (b^(3/4) l^(1/4))` at miss distance `b`. `l` is taken as the
 * length of an equal-mass lead cylinder of the bore. */
const CRACK_PRESSURE = 0.53 * SEA_LEVEL_PRESSURE;
/** Judged, for every gun alike: soldiers react to a report that still peaks at this level (dB)
 * after air, ground and clutter have taken their share of it (dB/m). */
const HEARD_LEVEL = 110;
const SOUND_LOSS = 0.2;
/** Distance (m) at which a peak of `pressure` (Pa at 1 m) fades to the heard level, losing
 * `spreading` dB per tenfold distance on top of `SOUND_LOSS`. */
function heardRange(pressure: number, spreading: number): number {
  const excess = 20 * Math.log10(pressure / 20e-6) - HEARD_LEVEL;
  // The loss is concave in distance, so Newton climbs to the root from below.
  let r = 1;
  for (let i = 0; i < 12; i++)
    r +=
      (excess - spreading * Math.log10(r) - SOUND_LOSS * r) /
      (spreading / (Math.LN10 * r) + SOUND_LOSS);
  return r;
}
/** Support-hand leverage scales with axial distance between the hands (m): wider spacing
 * absorbs more pitch torque and adds rotational return speed. */
const HAND_TORQUE_BASE = 0.65;
const mapRange = (v: number, a: number, b: number, lo: number, hi: number): number =>
  lo + clamp01((v - a) / (b - a)) * (hi - lo);
const handTorqueKeep = (span: number, gripStrength: number): number =>
  1 - mapRange(span, 0.05, 0.5, 0.35, 0.75) * HAND_TORQUE_BASE * gripStrength;
const REF_HAND_TORQUE = handTorqueKeep(REF.handSpan, 1);
const handRotSettle = (span: number): number => 1 + 0.35 * mapRange(span, 0.02, 0.7, 0, 1);

/** What a part does beyond its mass and hand spacing. `gas` scales the vented powder gas
 * share of recoil momentum and `portUp` is the share of intercepted gas vented upward to
 * counter muzzle rise at the muzzle lever arm. The remaining fields separate angular
 * absorption (`gripStrength`, `sideways`, `roll`) from restabilization (`pushSettle`,
 * `rotSettle`). */
const EFFECT_KEYS = [
  'sightPickup',
  'gas',
  'portUp',
  'blast',
  'report',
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
  // The baffles slow and cool the gas before it leaves, softening both push and concussion,
  // and take about 30 dB off the muzzle blast's peak; they cannot quiet the projectile.
  suppressor: { gas: 0.75, blast: 0.55, report: 0.03 },
  // Side ports turn most of the gas aside; a small upward bias pulls the muzzle down using
  // the same intercepted gas.
  m4_72: { gas: 0.4, portUp: 0.015 },
  // A vertical grip strengthens the support hand's leverage against twist, climb and wander.
  dd_vertical: { gripStrength: 1.25, sideways: 0.85, roll: 0.8 },
  // An angled grip lets the support hand pull the gun into the shoulder pocket, stiffening
  // rearward hold (shorter travel and faster return) and speeding rotational recovery.
  afg2: { rotSettle: 1.15, pushSettle: 1.2 },
};

/** A build's recoil, from its cartridge, mass and hold. `rise` and `push` are the aimed
 * per-shot values before stance; `impulse`, `portTorque`, `boreHeight`, `pushScale` and
 * `riseScale` drive the per-shot control split at fire time. `energy` is free recoil
 * energy (J); `freq` and `pushFreq` are the hold's rotational and translational return
 * rates (Hz). */
interface Recoil {
  rise: number;
  sideways: number;
  roll: number;
  energy: number;
  freq: number;
  pushFreq: number;
  impulse: number;
  portTorque: number;
  boreHeight: number;
  pushScale: number;
  riseScale: number;
}

export interface ShotRecoil {
  push: number;
  travel: number;
  rise: number;
}

/** Split one shot's conserved momentum budget into linear push (m/s), rearward travel (m)
 * and pitch rise (rad), routing stance/airborne `brace` through control so braced holds
 * absorb more linearly. Writes into `out` to avoid per-shot allocations. */
export function resolveShotRecoil(
  r: Recoil,
  ads: number,
  out: ShotRecoil,
  brace: number = 1
): void {
  const baseControl = lerp(RECOIL.controlUnshouldered, RECOIL.controlShouldered, ads);
  const control = 1 - clamp01((1 - baseControl) * brace);
  const pLinear = r.impulse * control;
  const pRotate = r.impulse * (1 - control);
  out.push = pLinear * r.pushScale;
  // Critically damped linear shove peaks at v / (e * omega).
  out.travel = out.push / (Math.E * TAU * r.pushFreq);
  out.rise = Math.max(0, pRotate * r.boreHeight - r.portTorque) * r.riseScale;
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
  /** How far soldiers hear the muzzle blast (m), which gives the shooter's position away. */
  reportRange: number;
  /** How far the projectile's crack carries from the point on its path that a listener hears
   * it from (m); 0 for a subsonic round. */
  crackRange: number;
  /** Path travelled per metre of miss before that point's sound arrives: the Mach cone's slope. */
  crackLead: number;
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
 * reduces torque and speeds rotational return. Pitch scales with torque / sqrt(stiffness
 * x inertia), while both axes decay exponentially at rates proportional to sqrt(stiffness /
 * inertia). The same muscles swing the gun through a move in time that grows with the square
 * root of inertia: sway, lag, sprint, ADS and draw slow by that root against the bare M4. */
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
    if (part !== null && back !== undefined) {
      add(PART_MASS[part], reach - back + railOffset(id, part));
    }
  }
  const shape = {
    sightPickup: 1,
    gas: 1,
    portUp: 0,
    blast: 1,
    report: 1,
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
    config.foregrip !== null && base.foregripSpan !== undefined
      ? base.foregripSpan + railOffset(id, config.foregrip)
      : base.handSpan;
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
  const adsTime = REF_ADS * shape.sightPickup * Math.sqrt(swingInertia);
  const torqueKeep = handTorqueKeep(span, shape.gripStrength);
  const swayScale =
    Math.pow(swingInertia, 0.25) * Math.sqrt(handTorqueKeep(span, 1) / REF_HAND_TORQUE);
  const bobScale = Math.pow(mass / REF_MASS, 0.25);
  const sideBlast =
    gasKind === 'ported'
      ? 1 + (PORT_BLAST * gasJetEnergy * (1 - shape.gas)) / (projEnergy + gasJetEnergy)
      : 1;
  const fireVibeAmp = Math.cbrt(gasEnergy / BLAST_REF_ENERGY) * shape.blast * sideBlast;
  const reportRange = heardRange(
    BLAST_PRESSURE * Math.cbrt(gasEnergy) * shape.report * sideBlast,
    20
  );
  const mach = base.muzzleVelocity / SPEED_OF_SOUND;
  let crackRange = 0;
  let crackLead = 0;
  if (mach > 1) {
    const beta = Math.sqrt(mach * mach - 1);
    crackLead = 1 / beta;
    const length = unitMass / (LEAD_DENSITY * area);
    // The crack leaves the path at the Mach angle, so it travels `mach / beta` per metre of miss.
    crackRange = heardRange(
      (CRACK_PRESSURE * beta ** 0.25 * cartridge.diameter * (mach / beta) ** 0.75) / length ** 0.25,
      15
    );
  }
  const recoil: Recoil = {
    rise: 0,
    sideways: shape.sideways,
    roll: shape.roll,
    energy: (impulse * impulse) / (2 * mass),
    freq: (ROT_RECOVERY / Math.sqrt(inertia)) * handRotSettle(span) * shape.rotSettle,
    pushFreq: (Math.sqrt(PUSH_STIFFNESS / (mass + HOLD_MASS)) / TAU) * shape.pushSettle,
    impulse,
    portTorque,
    boreHeight: base.boreHeight,
    pushScale: 1 / (mass + HOLD_MASS),
    riseScale: (RISE_SCALE * torqueKeep) / Math.sqrt(inertia),
  };
  const cold: ShotRecoil = { push: 0, travel: 0, rise: 0 };
  resolveShotRecoil(recoil, 1, cold);
  recoil.rise = cold.rise;
  return {
    ...base,
    damage,
    penetration,
    dragK,
    swayScale,
    bobScale,
    fireVibeAmp,
    reportRange,
    crackRange,
    crackLead,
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
