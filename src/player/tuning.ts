/** Player tuning uses metres/seconds; reference locomotion was calibrated from 20 units/foot.
 * Gravity comes from UNITS.gravity so jump and collision simulation share one arc.
 */

import { UNITS } from '../core/config.ts';
import { DEG } from '../core/math.ts';

export const GRAVITY = UNITS.gravity; // negative
const JUMP_APEX = 0.6;
/** v = sqrt(2 g h) — solved from the apex so tuning the apex is meaningful. */
export const JUMP_SPEED = Math.sqrt(2 * Math.abs(GRAVITY) * JUMP_APEX);

export const STANCE = {
  stand: {
    height: UNITS.playerHeight, // 1.78
    eye: UNITS.playerHeight - UNITS.eyeOffset, // 1.66
    speed: 4.57,
    stepHeight: 0.42,
    strideLength: 1.48,
  },
  crouch: {
    height: UNITS.playerCrouchHeight, // 1.12
    eye: UNITS.playerCrouchHeight - 0.1, // 1.02
    speed: 2.44,
    stepHeight: 0.3,
    strideLength: 1.05,
  },
  prone: {
    height: 0.7, // capsule floor: 2 * radius = 0.64
    eye: 0.4,
    speed: 1.01,
    stepHeight: 0.14,
    strideLength: 0.78,
  },
} as const;

export type PlayerStance = keyof typeof STANCE;

export const MOVE = {
  sprintSpeed: 7.01,

  /** Directional scaling — you are slower sideways and slower still backwards. */
  strafeScale: 0.92,
  backScale: 0.8,
  /** ADS movement penalty (CoD: ~45 % of base, a touch more forgiving here). */
  adsScale: 0.5,

  /**
   * Ground response. 92 m/s^2 reaches base run speed in 50 ms — effectively
   * instant, which is what makes CoD feel "tight". Deceleration is deliberately
   * lower so there is a short slide-off tail instead of a dead stop.
   */
  groundAccel: 92,
  groundDecel: 52,
  /** Easing from a sprint to a walk; the carried speed can still become a slide. */
  sprintCoastDecel: 12,
  /** Extra braking when the stick is released entirely. */
  stopDecel: 30,
  /** Air control: a quarter of ground authority, and it cannot add speed. */
  airAccelScale: 0.25,
  airSpeedCap: 3.4,
  terminalSpeed: 55,

  /** Grace windows that hide input/timing error. */
  coyoteTime: 0.09,
  jumpBuffer: 0.13,
  jumpCooldown: 0.28,

  /** How far off dead-ahead the stick may be before sprint drops. */
  sprintForwardDot: 0.55,
  sprintStartDelay: 0.05,

  slide: {
    /** Speed at which the slide gives up and becomes a crouch walk. */
    exitSpeed: 2.95,
    duration: 1.1,
    /**
     * Sliding friction (m/s^2). With the surface term, a sprint-speed entry bleeds to
     * the exit speed in about 1 s on concrete, inside the hard cap above.
     */
    brake: 2.9,
    cooldown: 0.55,
    /** Above walking speed: only carried momentum can start a slide. */
    minSpeedToStart: 5.2,
    /** Steering authority while sliding — enough to curve, not to turn around. */
    steer: 2.6,
    /** Downhill acceleration keeps slides alive on ramps. */
    slopeAssist: 9.0,
  },

  mantle: {
    /** Anything up to this is stepped/vaulted without a rooted animation. */
    autoVaultMax: 0.72,
    minHeight: 0.34,
    maxHeight: 1.85,
    /** Forward reach of the ledge probe from the capsule surface. */
    reach: 0.62,
    /** How far past the lip a top must reach to be stood on. */
    landDepth: 0.46,
    /** Farthest landing past the lip of a vault, clear of a wall and the sills on both faces. */
    vaultDepth: 1.1,
    vaultTime: 0.34,
    mantleTime: 0.62,
    highMantleTime: 0.82,
    cooldown: 0.2,
    /** Minimum forward speed for an automatic (no key press) vault. */
    autoSpeed: 2.4,
    /**
     * How close the face has to be for an *unprompted* vault to fire. Tight on
     * purpose: it is the main thing that stops a staircase reading as a series
     * of vaultable ledges.
     */
    proactiveDistance: 0.2,
    /** Extra reach per m/s of closing speed (seconds of travel, effectively). */
    proactiveLookahead: 0.035,
  },

  climb: {
    speed: 2.2,
    /** Horizontal step onto the slab at the top. */
    dismount: 1.1,
    /** Step back into the room at the foot. */
    footStep: 0.605,
    /** Hop-off: into the room, never through the wall. */
    jumpOff: 0.55,
    jumpOffSpeed: 2.4,
    jumpOffRise: 2.2,
    cooldown: 0.28,
  },

  lean: {
    /** Lateral camera travel at full lean — enough to clear a doorframe. */
    offset: 0.34,
    roll: 13 * DEG,
    drop: 0.035,
    rate: 0.085, // tau
    probeRadius: 0.17,
  },

  /** Stance transition time constants (seconds to 63 %). */
  stanceTau: {
    standCrouch: 0.062,
    crouchStand: 0.072,
    prone: 0.16,
  },
} as const;

export const CAMERA = {
  /**
   * View bob. Figure-eight (1:2 Lissajous) locked to the footstep cadence, so
   * the eye is at a horizontal extreme exactly when a foot lands. Amplitudes
   * are metres at base run speed — deliberately small; anything larger reads as
   * nausea rather than weight.
   */
  bob: {
    ampX: 0.0165,
    ampY: 0.0115,
    ampZ: 0.006,
    roll: 0.42 * DEG,
    pitch: 0.16 * DEG,
    speedExp: 0.85,
    speedCap: 1.55,
    adsScale: 0.22,
    airFade: 0.11, // tau to fade bob out in the air
  },

  /** Per-footstep vertical micro-shift, on top of the bob. */
  step: {
    impulse: 0.085, // m/s injected into the landing spring
    freq: 5.4,
    damping: 0.62,
    sprintScale: 1.7,
  },

  /** How fast the eye follows the feet over kerbs, debris and stairs. Lower is smoother, but
   * sinks the view further on a long flight of stairs. */
  stepLag: { freq: 6 },

  land: {
    /** Fall speed at which a landing starts to register at all. */
    minSpeed: 2.2,
    /** Fall speed that produces a full-strength dip. */
    fullSpeed: 12.5,
    dipImpulse: 2.35, // m/s into the dip spring
    pitch: 3.4 * DEG,
    roll: 0.9 * DEG,
    freq: 3.05,
    damping: 0.52,
    trauma: 0.34,
    /** Hard landings cost health (CoD only damages above ~14 m/s). */
    damageSpeed: 15.0,
    damagePerSpeed: 7.0,
  },

  /** Lean-into-the-turn. Small; it is felt, not seen. */
  roll: {
    strafe: 1.05 * DEG,
    yawRate: 0.055, // radians of roll per radian/second of yaw
    yawRateMax: 1.5 * DEG,
    tau: 0.11,
    slide: 5.2 * DEG,
    air: 0.9 * DEG,
  },

  recoil: {
    /** Positional punch (camera pushed back along view) uses a stiffer spring. */
    punchFreq: 12,
    punchDamping: 0.62,
  },

  shake: {
    decay: 1.85,
    rot: 1.35, // degrees at trauma = 1
    pos: 0.022,
    freq: 22,
  },

  /** Heavy ordnance: the ground shock reaches far past the blast radius. The view always
   * returns to the aim it had. */
  blast: {
    range: 60, // m
    exponent: 1.2,
    jolt: 6 * DEG,
    punch: 0.05,
    rot: 6 * DEG, // rumble at full strength
    pos: 0.07,
    freq: 13,
    tau: 0.55, // rumble decay, s
  },

  /** Per-shot concussion shake. Overlapping shots refresh a 0..1 envelope; amplitude comes
   * from each build's muzzle gas energy and muzzle device. */
  fireVibe: {
    duration: 0.16,
    freq: 14,
    pitch: 0.32 * DEG,
    roll: 0.65 * DEG,
    yaw: 0.4 * DEG,
    adsScale: 0.45,
    opticScale: 0.55, // extra ADS multiply when adsFovScale < 0.5
  },

  breath: {
    /** Resting respiration ~14/min while idle. */
    freqA: 0.235,
    freqB: 0.155,
    amp: 0.0021, // radians
    posAmp: 0.0035, // metres
    /** Scoped optics magnify hold error — sway grows when aiming. */
    adsScale: 1.85,
    /** Wounded players cannot hold still. */
    lowHealthScale: 2.6,
    moveDamp: 0.78,
    suppressionScale: 2.2,
  },

  fov: {
    /** Multipliers on config.fov. */
    sprint: 1.055,
    slide: 1.085,
    air: 1.015,
    /** Time constants — ADS must be crisp, sprint can breathe. */
    adsTau: 0.052,
    moveTau: 0.13,
  },

  pitchLimit: 88 * DEG,
} as const;

export const HEALTH = {
  max: 100,
  /** Ballistic plates: bought at the market, 50 HP per plate, 3 plates max.
   *  Spawn and restart issue one plate. */
  maxArmour: 150,
  plateSize: 50,
  /** Fraction stripped while any plate remains. */
  armourReduction: 0.25,
  lowThreshold: 0.5,
  suppression: {
    /** Suppression added by a round cracking past / hitting nearby. */
    perNearMiss: 0.28,
    perHit: 0.5,
    perExplosion: 0.85,
    radius: 3.2,
    decay: 0.62, // per second
    /** How much suppression is allowed to move the camera. */
    shakeScale: 0.28,
  },

  /** Low-health screen treatment (see LowHealthPass). */
  effect: {
    /** The rest after a beat must stay longer than the gap between its two thumps,
     * or the pairs run together into an even tick. */
    heartbeatMin: 0.95, // Hz at the low-health threshold
    heartbeatMax: 1.5, // Hz at death's door
    /** Onsets of the two thumps in the heartbeat recording, in seconds. */
    thumps: [0.05, 0.3],
    hitFlash: 0.85,
    hitFlashTau: 0.22,
    /** Blood thrown from the side of a hit clears over this time constant. */
    splashTau: 1.1,
    /** Time constant of the treatment clearing after a heal. */
    recoverTau: 0.7,
    /** Seconds after the last health hit before the treatment settles. */
    woundSettle: 3.5,
    /** Treatment remaining after a light wound settles. */
    persistScale: 0.7,
  },
} as const;

/** Player-activated bandage. Inventory lives on the player; the market sells refills. */
export const HEALING = {
  amount: 50,
  duration: 3,
  startCount: 2,
  maxCount: 4,
} as const;

export const FOOTSTEP = {
  /** Foot is offset laterally from the capsule centre so FX/audio pan. */
  lateral: 0.13,
  /** Surface probe length below the foot. */
  probe: 0.9,
  /** A step is only "running" (louder, dustier) above this speed. */
  runSpeed: 5.4,
  /** Landing suppresses the next step so you do not get a double transient. */
  landHold: 0.12,
} as const;
