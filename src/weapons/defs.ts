/** Canonical weapon tuning: ballistics, handling, fire modes and deterministic recoil patterns.
 * zeroRange is the sight-line crossing; learned sightline recoil is separate from random spread.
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
  zeroRange: number;
  /** Hip cone (degrees) when it differs from `spreadAds`: a pellet gun's pattern. */
  spreadHip?: number;
  spreadAds: number;
  spreadPerShot: number;
  spreadMax: number;
  spreadDecay: number;
  recoil: {
    pitch: number;
    yaw: number;
    kickBack: number;
    kickUp: number;
    roll: number;
    punch: number;
    freq: number;
    damping: number;
    adsScale: number;
    crouchScale: number;
    patternLength: number;
    patternSeed: number;
    climbShape: [number, ...number[]];
    drift: number;
  };
  fireVibe: { amp: number; duration: number; adsScale: number };
  adsTime: number;
  viewFov: number;
  drawTime: number;
  holsterTime: number;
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
    zeroRange: 50, // subsonic: 20 cm low at 100 m, 74 cm at 150 m
    spreadAds: 0.2,
    spreadPerShot: 0.25,
    spreadMax: 3.2,
    spreadDecay: 3.8,
    recoil: {
      pitch: 0.0105,
      yaw: 0.0025,
      kickBack: 0.014,
      kickUp: 0.004,
      roll: 0.026,
      punch: 0.32,
      freq: 6.8,
      damping: 0.73,
      adsScale: 0.72,
      crouchScale: 0.86,
      patternLength: 30,
      patternSeed: 0x300bc,
      climbShape: [1.3, 1.18, 1.08, 1],
      drift: 0.45,
    },
    fireVibe: { amp: 0.82, duration: 0.055, adsScale: 0.38 },
    adsTime: 0.26,
    viewFov: 0.86,
    drawTime: 0.62,
    holsterTime: 0.4,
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
    zeroRange: 200, // flat to ~250 m; 18 cm low at 300 m
    /* --- accuracy (degrees) --- */
    spreadAds: 0.24,
    spreadPerShot: 0.3,
    spreadMax: 3.4,
    spreadDecay: 3.6,
    /* --- recoil --- */
    recoil: {
      // 5.56 has a sharp carrier/buffer impulse followed by a controlled climb.
      // The camera values are deliberately separate from spread: recoil moves
      // the player's actual sightline and can be countered with the mouse.
      pitch: 0.0132, // radians of sightline movement per shot (0.76 deg)
      yaw: 0.0027,
      kickBack: 0.021, // metres the viewmodel travels rearward
      kickUp: 0.0082,
      roll: 0.032,
      punch: 0.38,
      freq: 6.6,
      damping: 0.68,
      // ADS/crouch brace the shoulder and scale sightline movement.
      adsScale: 0.78,
      crouchScale: 0.88,
      patternLength: 30,
      patternSeed: 0x4d34a1,
      climbShape: [1.45, 1.3, 1.15, 1.05, 1.0], // first-shots multiplier
      drift: 0.55, // how much the pattern wanders horizontally
    },
    fireVibe: { amp: 1, duration: 0.062, adsScale: 0.42 },
    /* --- handling (seconds) --- */
    adsTime: 0.22,
    viewFov: 0.7, // 42° weapon FOV; keep the front post readable without extra world zoom.
    drawTime: 0.62,
    holsterTime: 0.4,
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
    zeroRange: 50, // 11 cm low at 100 m, 42 cm at 150 m
    spreadAds: 0.4,
    spreadPerShot: 0.26,
    spreadMax: 3.9,
    spreadDecay: 4.4,
    recoil: {
      // The short 9 mm action cycles quickly: less vertical impulse than the
      // carbine, more side-to-side movement, and a quicker return to target.
      pitch: 0.0085,
      yaw: 0.0031,
      kickBack: 0.015,
      kickUp: 0.006,
      roll: 0.026,
      punch: 0.27,
      freq: 7.75,
      damping: 0.69,
      adsScale: 0.74,
      crouchScale: 0.86,
      patternLength: 32,
      patternSeed: 0x9ac31f,
      climbShape: [1.3, 1.18, 1.08, 1.0],
      drift: 0.8,
    },
    fireVibe: { amp: 0.72, duration: 0.048, adsScale: 0.4 },
    adsTime: 0.185,
    viewFov: 0.7, // Open irons, matching the rifle iron-sight weapon FOV.
    drawTime: 0.52,
    holsterTime: 0.34,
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
    zeroRange: 200, // flat to 250 m; 24 cm low at 300 m
    spreadAds: 0.34,
    spreadPerShot: 0.32,
    spreadMax: 3.8,
    spreadDecay: 3.2,
    // Uniform pitch produces a deterministic ~6 deg/s climb with no taper.
    recoil: {
      pitch: 0.0095,
      yaw: 0.0032,
      kickBack: 0.026,
      kickUp: 0.009,
      roll: 0.036,
      punch: 0.46,
      freq: 6.05,
      damping: 0.64,
      adsScale: 0.8,
      crouchScale: 0.88,
      patternLength: 40,
      patternSeed: 0x3a9e17,
      climbShape: [1],
      drift: 0.5,
    },
    fireVibe: { amp: 0.88, duration: 0.058, adsScale: 0.4 },
    adsTime: 0.32,
    viewFov: 0.7, // Open rear aperture and readable front post, without optic zoom.
    drawTime: 0.75,
    holsterTime: 0.5,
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
    zeroRange: 25, // the 5-50 m band: 2 cm low at 50 m
    spreadAds: 0.5,
    spreadPerShot: 0.42,
    spreadMax: 4.6,
    spreadDecay: 5.2,
    recoil: {
      // With no stock, the pistol rotates around the wrists. It has the largest
      // single-shot muzzle flip, but its low cyclic rate prevents rifle-like
      // sustained climb unless the trigger is tapped very quickly.
      pitch: 0.021,
      yaw: 0.0042,
      kickBack: 0.014,
      kickUp: 0.014,
      roll: 0.022,
      punch: 0.34,
      freq: 6.45,
      damping: 0.68,
      adsScale: 0.72,
      crouchScale: 0.9,
      patternLength: 17,
      patternSeed: 0x1f77bc,
      climbShape: [1.0],
      drift: 1.2,
    },
    fireVibe: { amp: 1.12, duration: 0.07, adsScale: 0.5 },
    adsTime: 0.16,
    viewFov: 0.7, // Larger irons without pulling a two-handed pistol back to the face.
    // Blender clips: magazine/contact beats live in the asset manifest.
    drawTime: 0.5,
    holsterTime: 0.4,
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
    zeroRange: 50, // the pattern, not the drop, decides past it
    spreadHip: 1.2,
    spreadAds: 0.32,
    spreadPerShot: 0.06,
    spreadMax: 2.1,
    spreadDecay: 6.5,
    recoil: {
      pitch: 0.028,
      yaw: 0.0055,
      kickBack: 0.038,
      kickUp: 0.016,
      roll: 0.04,
      punch: 0.55,
      freq: 5.35,
      damping: 0.6,
      adsScale: 0.82,
      crouchScale: 0.9,
      patternLength: 7,
      patternSeed: 0x590b00,
      climbShape: [1],
      drift: 1.1,
    },
    fireVibe: { amp: 1.4, duration: 0.078, adsScale: 0.55 },
    adsTime: 0.2,
    viewFov: 0.72, // Modest ghost-ring enlargement; a closer eye worsens the prototype wrist.
    drawTime: 0.7,
    holsterTime: 0.45,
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
    zeroRange: 300, // 12 cm high at 150 m, 25 cm low at 400 m
    spreadAds: 0.06,
    spreadPerShot: 0.7,
    spreadMax: 4.6,
    spreadDecay: 2.1,
    recoil: {
      pitch: 0.038,
      yaw: 0.0062,
      kickBack: 0.048,
      kickUp: 0.022,
      roll: 0.052,
      punch: 0.82,
      freq: 4.95,
      damping: 0.56,
      adsScale: 0.86,
      crouchScale: 0.9,
      patternLength: 10,
      patternSeed: 0x3381a9,
      climbShape: [1],
      drift: 0.28,
    },
    fireVibe: { amp: 0.82, duration: 0.07, adsScale: 0.2 },
    adsTime: 0.42,
    viewFov: 0.72,
    drawTime: 0.88,
    holsterTime: 0.56,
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

/** Seeded recoil: early vertical climb settles into a repeatable sideways S.
 * Returns n [pitch, yaw] pairs (n*2 floats) in radians, identical in gameplay and capture mode.
 */
interface RecoilDefinition {
  recoil: {
    patternLength: number;
    patternSeed: number;
    climbShape: WeaponDef['recoil']['climbShape'];
    pitch: number;
    yaw: number;
    drift: number;
  };
}
interface PatternRng {
  float(): number;
  signed(): number;
}
type PatternRngConstructor = new (seed: number) => PatternRng;
export function buildRecoilPattern(
  def: RecoilDefinition,
  Rng: PatternRngConstructor
): Float32Array {
  const r = def.recoil;
  const n = r.patternLength;
  const rng = new Rng(r.patternSeed);
  const out = new Float32Array(n * 2);
  // Two out-of-phase wanders make the horizontal read as a learnable snake
  // rather than as noise.
  const phase = rng.float() * Math.PI * 2;
  const phase2 = rng.float() * Math.PI * 2;
  const bias = rng.signed() * 0.35;
  for (let i = 0; i < n; i++) {
    const shot = i;
    const climb = r.climbShape[Math.min(shot, r.climbShape.length - 1)];
    // Vertical: strong early, tapering, with a per-shot signature bump.
    const sig = 0.88 + rng.float() * 0.24;
    out[i * 2] = r.pitch * climb * sig;
    // Horizontal: a smooth snake plus a fixed per-shot signature.
    const t = i / Math.max(1, n - 1);
    const snake =
      Math.sin(phase + t * Math.PI * 2.6) * 0.75 + Math.sin(phase2 + t * Math.PI * 5.1) * 0.35;
    out[i * 2 + 1] = r.yaw * (snake * r.drift * 3.2 + bias + rng.signed() * 0.25);
  }
  return out;
}

/** Seconds between shots: the cyclic rate, or a bolt gun's manual cycle. */
export function shotInterval(def: Pick<WeaponDef, 'boltAction' | 'boltTime' | 'rpm'>): number {
  return def.boltAction ? (def.boltTime ?? 1.1) : 60 / def.rpm;
}

/** Hip sway gain over each weapon's `swayScale`, scaled by stance/movement steadiness. */
export const HIP_SWAY = 3;

export const SPREAD_MODS = {
  crouch: 0.78,
  prone: 0.6,
  still: 0.82,
  walking: 1.15,
  sprinting: 2.2,
  airborne: 2.0,
  hipfire: 1,
};
