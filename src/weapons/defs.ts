/** Canonical weapon tuning: ballistics, handling, fire modes and the cartridge recoil comes from.
 * Shots leave along the bore, parallel to the sights and unzeroed; the recoil that stays in the
 * sightline is separate from random spread.
 */

import type { ForegripId, MuzzleId, MuzzleModel, OpticId, RailId } from './attachment-rules.ts';
import { foregripFits, type ForegripFit } from './foregrip-fit.ts';
import { FIT_MODELS } from './rail-slots.ts';

export const WEAPON_IDS = ['rifle', 'smg', 'pistol', 'lmg', 'shotgun', 'sniper', 'mcx'] as const;
export type WeaponId = (typeof WEAPON_IDS)[number];
export const PRIMARY_IDS = ['rifle', 'lmg', 'sniper', 'mcx'] as const satisfies readonly WeaponId[];
export const SECONDARY_IDS = ['pistol', 'smg', 'shotgun'] as const satisfies readonly WeaponId[];
export type WeaponMode = 'auto' | 'burst' | 'semi';
export type WeaponClass = 'carbine' | 'smg' | 'pistol' | 'lmg' | 'shotgun' | 'sniper';
type TuningVector = [number, number, number];

export type AmmoPack = 'magazine' | 'belt' | 'shell bundle';

/** What one spare holds: tube guns load loose shells, LMGs carry belts. */
export function ammoPack(def: Pick<WeaponDef, 'class' | 'reloadStyle'>): AmmoPack {
  if (def.reloadStyle === 'tube') return 'shell bundle';
  return def.class === 'lmg' ? 'belt' : 'magazine';
}

/** Authored tuning is checked against this contract, not inferred into one. */
export interface WeaponDef {
  id: WeaponId;
  label: string;
  class: WeaponClass;
  caliber: string;
  audio?: string;
  rpm: number;
  modes: [WeaponMode, ...WeaponMode[]];
  burstCount?: number;
  burstRpm?: number;
  burstDelay?: number;
  boltAction?: boolean;
  boltTime?: number;
  action?: 'pump';
  reloadStyle?: 'tube';
  magSize: number;
  pellets?: number;
  fireAnimationSpeed?: number;
  muzzleVelocity: number;
  damage: number;
  penetration: number;
  dropoff: number;
  maxRange: number;
  dragK: number;
  /** Hip cone (degrees) when it differs from `spreadAds`: a pellet gun's pattern. */
  spreadHip?: number;
  spreadAds: number;
  spreadPerShot: number;
  spreadMax: number;
  spreadDecay: number;
  /** Projectile (a shotgun's whole payload) and powder charge masses (kg), plus the powder
   * gas's exit speed (m/s) when vented at the muzzle. */
  cartridge: { projectile: number; charge: number; gasSpeed: number };
  /** Bore axis above the pivot the recoil turns the gun about (m), measured on the model:
   * to the butt plate's centre on a shouldered gun; on a pistol, aimed at eye level, to the
   * arm rig's shoulder joints. */
  boreHeight: number;
  /** Axial distance between the firing and support hands on the bare gun (m), measured from
   * `hand_R` and `hand_L` in the model. */
  handSpan: number;
  /** Axial distance from `hand_R` to `MOUNT_foregrip` (m) when a foregrip can mount. */
  foregripSpan?: number;
  fireVibe: { amp: number; duration: number; adsScale: number };
  adsTime: number;
  viewFov: number;
  hipPos: TuningVector;
  hipRot: TuningVector;
  adsCant: TuningVector;
  eyeRelief: number;
  /** Verified fits per attachment slot: a key enables that attachment on this weapon
   * and holds its fit data. Unverified fits stay absent; handling effects are catalog data. */
  fits?: {
    optic?: Partial<Record<OpticId, { eyeRelief: number }>>;
    rail?: Partial<Record<RailId, Record<string, never>>>;
    muzzle?: Partial<Record<MuzzleId, { model: MuzzleModel }>>;
    foregrip?: Partial<Record<ForegripId, ForegripFit>>;
  };
  /** Authored `IRON_sights` are hidden whenever an optic is mounted (an optional
   * `IRON_sights_removed` part replaces them); unset keeps fixed irons under an optic. */
  removableIrons?: true;
  /** A muzzle attachment hides `MUZZLE_device`. Only a suppressor reveals the optional
   * `MUZZLE_device_removed` adapter; unset keeps permanent muzzle hardware. */
  removableMuzzleDevice?: true;
  sprintPos: TuningVector;
  sprintRot: TuningVector;
  lowReadyPos: TuningVector;
  lowReadyRot: TuningVector;
  /** Loaded mass (kg) and overall length (m). Handling treats the gun as a uniform rod
   * ending `reach` metres ahead of the shoulder pivot; long guns are shouldered, so `reach`
   * defaults to `length`. Attachments add mass along it (`buildDef`). */
  mass: number;
  length: number;
  reach?: number;
  swayScale: number;
  bobScale: number;
  firingShoulderZ?: number;
  adsFiringShoulderZ?: number;
  supportShoulderZ?: number;
}

/** Untrusted DOM/URL/debug input is narrowed once before entering weapon state. */
export function isWeaponId(value: unknown): value is WeaponId {
  return typeof value === 'string' && Object.hasOwn(WEAPON_DEFS, value);
}

/** Optic eye reliefs shared by every weapon whose rail seats them at the base slot. */
const OPTIC_FITS = {
  railway: { eyeRelief: 0.215 },
  acog: { eyeRelief: 0.11 },
  scope: { eyeRelief: 0.09 },
  exps3: { eyeRelief: 0.2 },
} satisfies NonNullable<WeaponDef['fits']>['optic'];
const M4_72_FIT = { model: 'm4_72' } as const;
/** Every weapon seats both rail modules on its one rail mount. */
const RAIL_FITS = { laser: {}, tlr_rm1: {} };

export const WEAPON_DEFS: { [K in WeaponId]: WeaponDef & { id: K } } = {
  mcx: {
    id: 'mcx',
    label: 'MCX VIRTUS',
    class: 'carbine',
    caliber: '.300 BLK',
    audio: 'mcx',
    rpm: 800,
    modes: ['auto', 'semi'],
    magSize: 30,
    fireAnimationSpeed: 2.5, // finish carrier return before the next 75 ms shot
    // Subsonic game load: more drop than the M4, not a reskinned 5.56.
    muzzleVelocity: 305,
    damage: 39,
    penetration: 0.82,
    dropoff: 0.58,
    maxRange: 260,
    dragK: 0.36,
    spreadAds: 0.2,
    spreadPerShot: 0.25,
    spreadMax: 3.2,
    spreadDecay: 3.8,
    cartridge: { projectile: 0.01426, charge: 0.00062, gasSpeed: 460 }, // .300 BLK 220 gr subsonic (kg, m/s)
    boreHeight: 0.033, // measured: bore axis above the butt plate's centre (m)
    handSpan: 0.326, // measured: axial hand_R to hand_L (m)
    foregripSpan: 0.435, // measured: axial hand_R to MOUNT_foregrip (m)
    fireVibe: { amp: 0.82, duration: 0.055, adsScale: 0.38 },
    adsTime: 0.26,
    viewFov: 0.86,
    hipPos: [0.118, -0.192, -0.3],
    hipRot: [0.004, 0.003, -0.135],
    adsCant: [0, 0, 0],
    eyeRelief: 0.06,
    fits: {
      foregrip: foregripFits(FIT_MODELS.mcx),
      optic: OPTIC_FITS,
      muzzle: { suppressor: { model: 'srd762ti' }, m4_72: M4_72_FIT },
      rail: RAIL_FITS,
    },
    removableIrons: true,
    removableMuzzleDevice: true,
    sprintPos: [0.09, -0.275, -0.275],
    sprintRot: [-0.4, 0.6, 0.2],
    lowReadyPos: [0.112, -0.29, -0.289],
    lowReadyRot: [-0.46, 0.125, -0.09],
    mass: 3.2,
    length: 0.74,
    swayScale: 0.85,
    bobScale: 0.95,
  },
  rifle: {
    id: 'rifle',
    label: 'M4A1',
    class: 'carbine',
    caliber: '5.56x45',
    /* --- fire control --- */
    rpm: 800,
    modes: ['auto', 'burst', 'semi'],
    burstCount: 3,
    burstRpm: 950,
    burstDelay: 0.16,
    /* --- ammunition --- */
    magSize: 30,
    /* --- terminal ballistics --- */
    muzzleVelocity: 880,
    damage: 33,
    penetration: 1.0,
    dropoff: 0.62,
    maxRange: 420,
    dragK: 0.28,
    /* --- accuracy (degrees) --- */
    spreadAds: 0.24,
    spreadPerShot: 0.3,
    spreadMax: 3.4,
    spreadDecay: 3.6,
    cartridge: { projectile: 0.004, charge: 0.00168, gasSpeed: 1320 }, // 5.56 M855 (kg, m/s)
    boreHeight: 0.047, // measured: bore axis above the butt plate's centre (m)
    handSpan: 0.312, // measured: axial hand_R to hand_L (m)
    foregripSpan: 0.369, // measured: axial hand_R to MOUNT_foregrip (m)
    fireVibe: { amp: 1, duration: 0.062, adsScale: 0.42 },
    /* --- handling (seconds) --- */
    adsTime: 0.22,
    viewFov: 0.7, // 42° weapon FOV; keep the front post readable without extra world zoom.
    /* --- pose ---
     * Shared handling offsets for the authored M4; attachment datums and
     * wrist/finger trajectories belong to the Blender asset. */
    hipPos: [0.118, -0.185, -0.3],
    hipRot: [0.002, 0.001, -0.135],
    adsCant: [0, 0, 0.004],
    // Bring the eye closer to open the rear aperture; its bore and aim datum stay authored.
    eyeRelief: 0.03,
    fits: {
      foregrip: foregripFits(FIT_MODELS.rifle),
      muzzle: { suppressor: { model: 'srd762ti' }, m4_72: M4_72_FIT },
      optic: {
        ...OPTIC_FITS,
        // Forward rail slots (rail-slots.json) clear the ocular from the charging hand;
        // eye relief includes that forward offset.
        scope: { eyeRelief: 0.16 },
      },
      rail: RAIL_FITS,
    },
    removableIrons: true,
    removableMuzzleDevice: true,
    /* Sprint: gun dropped and angled across the body, muzzle down-left.
     * Carried over by the same delta as the hip pose so the blend does not
     * translate the weapon 90 mm sideways on the way into a sprint. */
    sprintPos: [0.09, -0.262, -0.275],
    sprintRot: [-0.4, 0.6, 0.2],
    lowReadyPos: [0.112, -0.28, -0.289],
    lowReadyRot: [-0.46, 0.125, -0.09],
    mass: 3.4,
    length: 0.8,
    swayScale: 1,
    bobScale: 1,
  },

  smg: {
    id: 'smg',
    label: 'SIG MPX',
    class: 'smg',
    audio: 'mpx',
    caliber: '9x19',
    rpm: 950,
    modes: ['auto', 'semi'],
    burstCount: 2,
    burstRpm: 1100,
    burstDelay: 0.14,
    magSize: 30,
    muzzleVelocity: 400,
    damage: 24,
    penetration: 0.45,
    dropoff: 0.48,
    maxRange: 240,
    dragK: 0.42,
    spreadAds: 0.4,
    spreadPerShot: 0.26,
    spreadMax: 3.9,
    spreadDecay: 4.4,
    cartridge: { projectile: 0.008, charge: 0.00036, gasSpeed: 600 }, // 9 mm 124 gr (kg, m/s)
    boreHeight: 0.035, // measured: bore axis above the butt plate's centre (m)
    handSpan: 0.275, // measured: axial hand_R to hand_L (m)
    foregripSpan: 0.417, // measured: axial hand_R to MOUNT_foregrip (m)
    fireVibe: { amp: 0.72, duration: 0.048, adsScale: 0.4 },
    adsTime: 0.185,
    viewFov: 0.7, // Open irons, matching the rifle iron-sight weapon FOV.
    // Reactive hip pose; the base muzzle ends at its thread protector.
    firingShoulderZ: 0.12, // MPX inspection must not stretch a behind-eye arm.
    adsFiringShoulderZ: 0.28, // ADS shoulder anchor stays behind the wrist.
    hipPos: [0.111, -0.163, -0.288],
    hipRot: [0.005, 0.002, -0.131],
    adsCant: [0, 0, 0.005],
    // Keep the deployed peep centred without letting its housing dominate ADS.
    eyeRelief: 0.095,
    fits: {
      foregrip: foregripFits(FIT_MODELS.smg),
      optic: OPTIC_FITS,
      muzzle: { suppressor: { model: 'srd762ti' }, m4_72: M4_72_FIT },
      rail: RAIL_FITS,
    },
    removableIrons: true,
    removableMuzzleDevice: true,
    sprintPos: [0.088, -0.24, -0.262],
    sprintRot: [-0.38, 0.58, 0.19],
    lowReadyPos: [0.108, -0.252, -0.276],
    lowReadyRot: [-0.44, 0.125, -0.085],
    mass: 3.0,
    length: 0.67,
    swayScale: 0.92,
    bobScale: 0.95,
  },

  lmg: {
    id: 'lmg',
    label: 'EVOLYS-7.62',
    class: 'lmg',
    caliber: '7.62x51',
    // Official EVOLYS 7.62 cyclic rate; selectable semi-auto for deliberate
    // single shots, full-auto still the default (`cycleFireMode`).
    rpm: 700,
    modes: ['auto', 'semi'],
    // FN technical data sheet: free belt or MINIMI pouch — 100 or 200 rounds.
    magSize: 100,
    // 7.62x51 from the 406 mm barrel: heavier, slower and more penetrative.
    muzzleVelocity: 780,
    damage: 48,
    penetration: 1.35,
    dropoff: 0.68,
    maxRange: 520,
    dragK: 0.22,
    spreadAds: 0.34,
    spreadPerShot: 0.32,
    spreadMax: 3.8,
    spreadDecay: 3.2,
    cartridge: { projectile: 0.0095, charge: 0.003, gasSpeed: 1250 }, // 7.62 M80 (kg, m/s)
    boreHeight: 0.044, // measured: bore axis above the butt plate's centre (m)
    handSpan: 0.401, // measured: axial hand_R to hand_L (m)
    foregripSpan: 0.496, // measured: axial hand_R to MOUNT_foregrip (m)
    fireVibe: { amp: 0.88, duration: 0.058, adsScale: 0.4 },
    adsTime: 0.32,
    viewFov: 0.7, // Open rear aperture and readable front post, without optic zoom.
    // Forward support grip clears the pouch; a less-bladed shoulder keeps
    // that authored wrist within the shared arm's reach, without sleeve stretch.
    supportShoulderZ: -0.07,
    // Bore-aligned pose; the left-side belt box remains visible at hip.
    hipPos: [0.118, -0.185, -0.3],
    hipRot: [0.002, 0.001, -0.135],
    adsCant: [0, 0, 0.004],
    eyeRelief: 0.03,
    fits: {
      foregrip: foregripFits(FIT_MODELS.lmg),
      optic: {
        ...OPTIC_FITS,
        // MOUNT_optic is the rearmost seat; each body sits whole grooves forward (rail-slots.json),
        // clear of the charging-hand sweep and the late empty-reload glove return.
        railway: { eyeRelief: 0.245 },
        exps3: { eyeRelief: 0.16 },
      },
      muzzle: { suppressor: { model: 'srd762ti' }, m4_72: M4_72_FIT },
      rail: RAIL_FITS,
    },
    removableIrons: true,
    removableMuzzleDevice: true,
    sprintPos: [0.09, -0.29, -0.285],
    sprintRot: [-0.42, 0.62, 0.22],
    lowReadyPos: [0.108, -0.305, -0.295],
    lowReadyRot: [-0.48, 0.12, -0.09],
    mass: 6.8,
    length: 1.0,
    swayScale: 0.9,
    bobScale: 0.95,
  },

  pistol: {
    id: 'pistol',
    label: 'P320 Full-Size',
    class: 'pistol',
    audio: 'pistol',
    caliber: '9x19',
    rpm: 460,
    modes: ['semi'],
    magSize: 15,
    muzzleVelocity: 360,
    damage: 28,
    penetration: 0.35,
    dropoff: 0.42,
    maxRange: 180,
    dragK: 0.46,
    spreadAds: 0.5,
    spreadPerShot: 0.42,
    spreadMax: 4.6,
    spreadDecay: 5.2,
    cartridge: { projectile: 0.008, charge: 0.00036, gasSpeed: 540 }, // 9 mm 124 gr (kg, m/s)
    boreHeight: 0.19, // measured: bore axis 1.7 cm under the sights, the shoulders 21 cm below the eye (m)
    handSpan: 0.015, // measured: axial hand_R to hand_L (m)
    fireVibe: { amp: 1.12, duration: 0.07, adsScale: 0.5 },
    adsTime: 0.16,
    viewFov: 0.7, // Larger irons without pulling a two-handed pistol back to the face.
    // Blender clips: magazine/contact beats live in the asset manifest.
    /* A pistol is held out on the arms rather than braced on the shoulder, so
     * the hip pose is FURTHER from the eye than a carbine's and the ADS eye
     * relief is most of an arm's length. 0.34 m keeps both elbows visibly bent;
     * past ~0.40 m the two-bone solve hits full extension and they lock. */
    hipPos: [0.115, -0.15, -0.38],
    supportShoulderZ: 0.14,
    hipRot: [0.005, 0.005, -0.115],
    adsCant: [0, 0, 0.003],
    eyeRelief: 0.34,
    // Fixed irons. The combo seats forward on the rail (rail-slots.json) to clear the trigger guard.
    fits: {
      rail: RAIL_FITS,
      muzzle: { suppressor: { model: 'suppressor9mm' } },
    },
    removableMuzzleDevice: true,
    sprintPos: [0.09, -0.25, -0.28],
    sprintRot: [-0.42, 0.5, 0.14],
    lowReadyPos: [0.1, -0.26, -0.32],
    lowReadyRot: [-0.44, 0.105, -0.07],
    mass: 1.1,
    length: 0.2,
    reach: 0.72, // arms extended: shoulder to muzzle
    swayScale: 1.15,
    bobScale: 1.1,
  },

  shotgun: {
    id: 'shotgun',
    label: 'M-590',
    class: 'shotgun',
    caliber: '12g',
    rpm: 120,
    modes: ['semi'],
    magSize: 6,
    pellets: 8,
    muzzleVelocity: 400,
    damage: 22,
    penetration: 0.32,
    dropoff: 0.55,
    maxRange: 90,
    dragK: 0.38,
    spreadHip: 1.2,
    spreadAds: 0.32,
    spreadPerShot: 0.06,
    spreadMax: 2.1,
    spreadDecay: 6.5,
    cartridge: { projectile: 0.031, charge: 0.0018, gasSpeed: 1220 }, // 12 ga: eight 00 pellets and the wad (kg, m/s)
    boreHeight: 0.114, // measured: bore axis above the butt plate's centre (m)
    handSpan: 0.455, // measured: axial hand_R to hand_L (m)
    foregripSpan: 0.463, // measured: axial hand_R to MOUNT_foregrip (m)
    fireVibe: { amp: 1.4, duration: 0.078, adsScale: 0.55 },
    adsTime: 0.2,
    viewFov: 0.72, // Modest ghost-ring enlargement; a closer eye worsens the prototype wrist.
    action: 'pump',
    reloadStyle: 'tube',
    // Provisional native M590 presentation: 25 mm forward of the old shotgun
    // shoulder reduces measured support-forearm stretch without moving grips.
    supportShoulderZ: -0.045,
    // Prototype conventional-stock wrist: body shoulder only, native grip stays fixed.
    firingShoulderZ: 0.45,
    hipPos: [0.118, -0.175, -0.3],
    hipRot: [0.003, 0.003, -0.125],
    adsCant: [0, 0, 0.003],
    eyeRelief: 0.28,
    // Extended integrated-sight rail seats Railway/ACOG and both PM II pedestals.
    // The optional TOR Mini stays on the fixed forward magazine-tube clamps.
    fits: {
      foregrip: foregripFits(FIT_MODELS.shotgun),
      optic: { ...OPTIC_FITS, acog: { eyeRelief: 0.1 } },
      rail: RAIL_FITS,
      muzzle: { suppressor: { model: 'suppressor12g' }, m4_72: M4_72_FIT },
    },
    sprintPos: [0.09, -0.27, -0.28],
    sprintRot: [-0.42, 0.58, 0.2],
    lowReadyPos: [0.11, -0.29, -0.29],
    lowReadyRot: [-0.48, 0.12, -0.09],
    mass: 3.7,
    length: 1.0,
    swayScale: 1.05,
    bobScale: 1.05,
  },

  sniper: {
    id: 'sniper',
    label: 'AX-338',
    class: 'sniper',
    caliber: '8.6x70',
    rpm: 48,
    modes: ['semi'],
    boltAction: true,
    boltTime: 1.1,
    magSize: 10,
    muzzleVelocity: 880,
    damage: 145,
    penetration: 2.1,
    dropoff: 0.88,
    maxRange: 900,
    dragK: 0.14,
    spreadAds: 0.06,
    spreadPerShot: 0.7,
    spreadMax: 4.6,
    spreadDecay: 2.1,
    cartridge: { projectile: 0.0162, charge: 0.00583, gasSpeed: 1320 }, // .338 LM 250 gr (kg, m/s)
    boreHeight: 0.08, // measured: bore axis above the butt plate's centre (m)
    handSpan: 0.311, // measured: axial hand_R to hand_L (m)
    foregripSpan: 0.5, // measured: axial hand_R to MOUNT_foregrip (m)
    fireVibe: { amp: 0.82, duration: 0.07, adsScale: 0.2 },
    adsTime: 0.42,
    viewFov: 0.72,
    hipPos: [0.124, -0.2, -0.34],
    hipRot: [0.002, 0, -0.13],
    adsCant: [0, 0, 0],
    eyeRelief: 0.07,
    fits: {
      foregrip: foregripFits(FIT_MODELS.sniper),
      optic: OPTIC_FITS,
      rail: RAIL_FITS,
      muzzle: { suppressor: { model: 'suppressor338' }, m4_72: M4_72_FIT },
    },
    removableIrons: true,
    removableMuzzleDevice: true,
    sprintPos: [0.088, -0.31, -0.3],
    sprintRot: [-0.46, 0.66, 0.22],
    lowReadyPos: [0.11, -0.32, -0.31],
    lowReadyRot: [-0.52, 0.12, -0.09],
    mass: 6.9,
    length: 1.25,
    swayScale: 1.22,
    bobScale: 1.1,
  },
};

/** Seconds between shots: the cyclic rate, or a bolt gun's manual cycle. */
export function shotInterval(def: Pick<WeaponDef, 'boltAction' | 'boltTime' | 'rpm'>): number {
  return def.boltAction ? (def.boltTime ?? 1.1) : 60 / def.rpm;
}

/** Hip sway gain over each weapon's `swayScale`, scaled by stance/movement steadiness. */
export const HIP_SWAY = 3;

/** Muzzle rise left by stance, the same for every gun: a lowered crouch braces the support
 * arm, and prone the chest and elbows on the ground take most of the climb that a standing
 * shooter's shoulder and arms must stop. The gun's own kick comes from its cartridge and mass. */
export const STANCE_BRACE = { stand: 1, crouch: 0.88, prone: 0.7 } as const;

/** How each shot's recoil reaches the aim, the same for every gun. A hold's control splits
 * each shot's momentum between linear shove (`controlShouldered` at ADS, `controlUnshouldered`
 * at hip) and uncontrolled pitch torque, modulated by stance brace and airborne looseness;
 * shove past `maxTravel* / brace` (m) spills into torque. `residual` is the share of rise
 * left in the camera sightline (0 keeps the camera steady so all recoil lives on the weapon
 * rig). Rise varies by `jitter` shot to shot, and swings sideways by `side` of itself around
 * a right-handed `bias`; the gun rolls toward that side by `rollShare` of the rise. `damping`
 * sets the spring peak factor for push travel, `punch` is the camera's shove per m/s of push,
 * `maxPushRate` / `maxRotRate` cap how fast the viewmodel pool drains each shot, and
 * `restabilize` scales each axis's exponential return rate (1/s per Hz). */
export const RECOIL = {
  residual: 0,
  controlShouldered: 0.62,
  controlUnshouldered: 0.42,
  maxTravelShouldered: 0.011,
  maxTravelUnshouldered: 0.018,
  airborne: 1.25,
  jitter: 0.12,
  bias: 0.12,
  side: 0.35,
  rollShare: 0.4,
  damping: 0.7,
  punch: 0.75,
  maxPushRate: 25,
  maxRotRate: 3.2,
  restabilize: 0.67,
} as const;

const RECOIL_DAMPING_ROOT = Math.sqrt(1 - RECOIL.damping ** 2);
/** Peak displacement of a unit-frequency velocity impulse on the recoil spring. */
export const RECOIL_PEAK = Math.exp(
  (-RECOIL.damping / RECOIL_DAMPING_ROOT) * Math.atan(RECOIL_DAMPING_ROOT / RECOIL.damping)
);

export const SPREAD_MODS = {
  crouch: 0.78,
  prone: 0.6,
  still: 0.82,
  walking: 1.15,
  sprinting: 2.2,
  airborne: 2.0,
  hipfire: 1,
};
