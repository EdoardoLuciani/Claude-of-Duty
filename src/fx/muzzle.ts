import type { Vector3Like as Vec3Like } from 'three';

import { luminance, TAU } from '../core/math.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import type { MuzzleGas } from '../weapons/attachment-rules.ts';
import { P } from './atlas.ts';
import type { FxSystem } from './index.ts';
import {
  ADDITIVE_LUMINANCE_UNIT,
  PARTICLE_FLAG_BORN_VISIBLE,
  resetSpawn,
  setSpawnColorRamp,
  setSpawnPosition,
  setSpawnVelocity,
  type SP,
} from './particles.ts';
import { basis, blackbody, C, C2, clampCone, cone, COS55, towardHemi, V } from './util.ts';

/** Muzzle flash layers a small incandescent core, asymmetric tongues, gas jet, grains and smoke.
 * FLASH_LOBE is a one-sided tongue rooted at -X, never a radial star. Independently roll
 * lobes about the bore and pitch them 23-49 degrees; keep surrounding gas dimmer than the core.
 * First-person flame and light are brief; smoke lingers on its own.
 */

interface MuzzleProfile {
  scale: number;
  lobes: number;
  jet: number;
  light: number;
  smoke: number;
  temp: number;
  sparks: number;
}
interface MuzzleWeapon {
  id?: string;
  muzzleGas?: MuzzleGas;
  class?: string;
}
type MuzzleFx = Pick<
  FxSystem,
  | 'rng'
  | 'pScale'
  | 'ctx'
  | 'emitAdd'
  | 'emitViewAdd'
  | 'emitLit'
  | 'emitViewLit'
  | 'lights'
  | 'render'
  | 'viewFlash'
  | '_fromView'
  | 'haze'
>;
interface MuzzleOptions {
  position: Vec3Like;
  direction: Vec3Like;
  weapon?: string | MuzzleWeapon | undefined;
  intensity?: number | undefined;
  scale?: number | undefined;
  light?: number | undefined;
  view?: boolean;
  lightPos?: Vec3Like;
}

/** Bore-axis frame + the lobe direction, reused every shot (never allocate). */
const BORE = { tx: 0, ty: 0, tz: 0, bx: 0, by: 0, bz: 0 };
const LOBE = { x: 0, y: 0, z: 0 };

/** FLASH_LOBE runs root(-X) to tip(+X) in texture space. As a screen-space billboard,
 * it needs the view-space angle of its world direction, including roll about the bore.
 */
export function screenAngle(
  fx: Pick<MuzzleFx, 'ctx'>,
  view: boolean,
  dx: number,
  dy: number,
  dz: number
): number {
  const cam = view ? fx.ctx.viewCamera : fx.ctx.camera;
  cam.updateMatrixWorld();
  const m = cam.matrixWorldInverse.elements;
  const vx = m[0] * dx + m[4] * dy + m[8] * dz;
  const vy = m[1] * dx + m[5] * dy + m[9] * dz;
  return Math.atan2(vy, vx);
}

/** Per-class signature; unknown weapons use rifle. Both spill lights use the same peak scene intensity. */
const MUZZLE_PROFILES = {
  rifle: { scale: 1.0, lobes: 3, jet: 1.0, light: 200, smoke: 1.0, temp: 1.0, sparks: 8 },
  carbine: { scale: 0.92, lobes: 3, jet: 0.9, light: 175, smoke: 0.9, temp: 1.02, sparks: 7 },
  smg: { scale: 0.78, lobes: 3, jet: 0.75, light: 135, smoke: 0.7, temp: 1.05, sparks: 6 },
  pistol: { scale: 0.66, lobes: 2, jet: 0.6, light: 100, smoke: 0.55, temp: 1.06, sparks: 5 },
  shotgun: { scale: 1.5, lobes: 4, jet: 1.35, light: 330, smoke: 1.8, temp: 0.92, sparks: 14 },
  sniper: { scale: 1.35, lobes: 3, jet: 1.6, light: 290, smoke: 1.4, temp: 0.95, sparks: 10 },
  lmg: { scale: 1.15, lobes: 4, jet: 1.1, light: 235, smoke: 1.2, temp: 0.98, sparks: 9 },
  suppressed: { scale: 0.34, lobes: 2, jet: 0.4, light: 36, smoke: 1.6, temp: 1.1, sparks: 2 },
} satisfies Record<string, MuzzleProfile>;
/** Substring-match order (declaration order), hoisted so per-shot lookup allocates nothing. */
const PROFILE_ENTRIES: ReadonlyArray<{ key: string; profile: MuzzleProfile }> = [
  { key: 'rifle', profile: MUZZLE_PROFILES.rifle },
  { key: 'carbine', profile: MUZZLE_PROFILES.carbine },
  { key: 'smg', profile: MUZZLE_PROFILES.smg },
  { key: 'pistol', profile: MUZZLE_PROFILES.pistol },
  { key: 'shotgun', profile: MUZZLE_PROFILES.shotgun },
  { key: 'sniper', profile: MUZZLE_PROFILES.sniper },
  { key: 'lmg', profile: MUZZLE_PROFILES.lmg },
  { key: 'suppressed', profile: MUZZLE_PROFILES.suppressed },
];

// The measured rifle pulse in Pemčák et al. (2024), Fig. 6, is nearly gone by 6 ms.
// https://doi.org/10.3849/aimt.01843
export const VIEW_FLASH_TIME = 0.005;
export const VIEW_FLASH_DECAY = 2 / VIEW_FLASH_TIME;

// Pemčák et al., §2.3: about 200 klx at 0.25 m side-on (large absolute uncertainty).
// Point-source equivalent at a nominal quarter metre, NOT an isotropic measurement.
const FLASH_PEAK_CD = 200_000 * 0.25 ** 2;
// Judged, not measured: a flash hider trims the whole flame (spill and sprites alike).
const FLASH_HIDER = 0.96;
// Judged sprite-only share: the shooter sees the flame end-on, behind the bore.
const REAR_VIEW = 0.29;
// Judged: a brake replaces the flash hider and vents the flame through its side ports, so it
// is brighter and the forward jet keeps only what the ports do not take. The M4-72's ports
// sit ~11 degrees above horizontal on each side (`elevation`, radians) with a closed bottom.
const PORTED = { flash: 1.5, jet: 0.55, elevation: 0.19 };
// Photosensitive safety, not physics: dark-adapted, a real flash floods the whole frame, and
// automatic fire repeats it far above 3 Hz. Cap the player's flash intensity times the camera
// gain (its displayed brightness); open daylight sits far below it, dim interiors only just reach it. The cap is
// set on the rifle and scales every class alike, so suppressors and pistols stay dimmer.
const FLASH_DISPLAY_LIMIT = 30;
// Model the narrow spike inside the visible window, not five milliseconds at peak.
// The decay time and emitting area are VFX approximations, not measured flame properties.
const FLASH_EFOLD = 0.00045;
// Flame layer recipe shared by the spawns and the first-person candela budget below.
const HEART_SIZE = 0.036,
  HEART_END = 0.056,
  HEART_CURVE = 0.4,
  HEART_AMP = 38;
const CROWN_SIZE = 0.085,
  CROWN_END = 0.135,
  CROWN_CURVE = 0.35,
  CROWN_AMP = 17;
// Lobe sizes are MIN + SPAN * r (start) and MIN + SPAN * r^1.5 (end), times choke.
const LOBE_SIZE = 0.06,
  LOBE_SIZE_SPAN = 0.05,
  LOBE_END = 0.18,
  LOBE_END_SPAN = 0.14,
  LOBE_CURVE = 0.35,
  LOBE_CHOKE_MEAN = 0.9,
  VIEW_LOBE_AMP = 3,
  VIEW_LOBE_AMP_SPAN = 2.5;
const JET_SIZE = 0.045,
  JET_STRETCH = 0.28,
  JET_SPEED = 7,
  JET_R = 1,
  JET_G = 0.8,
  JET_B = 0.5,
  VIEW_JET_AMP = 3.5;
// Mean alpha times linear atlas luminance for FLASH_CORE (~0.055), FLASH_LOBE (~0.19),
// and STREAK (~0.068) so all flame layers conserve the total candela budget.
const CORE_COVERAGE = 0.055;
const LOBE_COVERAGE = 0.19;
const STREAK_COVERAGE = 0.068;
// Particle size at normalized age: mix(size0, size1, age^sizeCurve), as in the vertex stage.
const sizeAt = (s0: number, s1: number, curve: number, age: number): number =>
  s0 + (s1 - s0) * age ** curve;
// The single displayed view frame samples each layer near this normalized age.
const BIRTH_AGE = 0.06;
const HEART_AT_BIRTH = sizeAt(HEART_SIZE, HEART_END, HEART_CURVE, BIRTH_AGE);
const CROWN_AT_BIRTH = sizeAt(CROWN_SIZE, CROWN_END, CROWN_CURVE, BIRTH_AGE);
// E[r^1.5] = 1 / 2.5 for uniform r.
const LOBE_AT_BIRTH =
  sizeAt(LOBE_SIZE + LOBE_SIZE_SPAN / 2, LOBE_END + LOBE_END_SPAN / 2.5, LOBE_CURVE, BIRTH_AGE) *
  LOBE_CHOKE_MEAN;
const VIEW_LOBE_INTENSITY = (VIEW_LOBE_AMP + VIEW_LOBE_AMP_SPAN / 2) * LOBE_CHOKE_MEAN;
const JET_Y = luminance(JET_R, JET_G, JET_B);

/** Third-person reference for the multipliers the first-person flash overrides. */
const WORLD = { size: 1, reach: 1, lightLife: 0.09, lightDecay: 16 };

/** First-person flash relative to the third-person recipe. */
const VIEW = {
  size: 0.64,
  reach: 0.7, // world spill cutoff distance
  lightLife: VIEW_FLASH_TIME,
  lightDecay: VIEW_FLASH_DECAY,
  alphaCurve: 1.5, // any frame sampling the end of the pulse sees only a faint tail
};

function profileFor(weapon?: string | MuzzleWeapon): MuzzleProfile {
  if (!weapon) return MUZZLE_PROFILES.rifle;
  if (typeof weapon !== 'string' && weapon.muzzleGas === 'trapped')
    return MUZZLE_PROFILES.suppressed;
  const key = typeof weapon === 'string' ? weapon : (weapon.class ?? weapon.id);
  if (!key) return MUZZLE_PROFILES.rifle;
  const k = key.toLowerCase();
  for (const entry of PROFILE_ENTRIES) if (k.includes(entry.key)) return entry.profile;
  return MUZZLE_PROFILES.rifle;
}

/** First-person flame lives one pulse, so it is drawn on a single frame near birth: each
 * layer's life, growth, drag, spin and end radiance only shape the third-person flash.
 */
function emitFlame(fx: MuzzleFx, s: typeof SP, view: boolean): void {
  if (view) {
    s.life = VIEW_FLASH_TIME;
    s.flags |= PARTICLE_FLAG_BORN_VISIBLE;
    s.alphaCurve = VIEW.alphaCurve;
    fx.emitViewAdd(s);
  } else {
    fx.emitAdd(s);
  }
}

/** Muzzle crown is world-space; bore direction is unit length. view selects first-person layers.
 * Keep geometric scale, sprite intensity and light gain independent: distant flashes must stay
 * legible without over-lighting the shooter's nearby chest.
 */
export function muzzleFlash(fx: MuzzleFx, o: MuzzleOptions): MuzzleProfile {
  const rng = fx.rng;
  const prof = profileFor(o.weapon);
  const p = o.position;
  const d = o.direction;
  const gain = (o.intensity ?? 1) * (0.86 + rng.float() * 0.28); // shot-to-shot
  const view = o.view === true;
  const look = view ? VIEW : WORLD;
  // Approximate averaging a brief pulse over the frame. At low FPS, the
  // displayed frame persists longer, so show less glare rather than more.
  const shutter = fx.ctx.time.dt;
  const ported = typeof o.weapon !== 'string' && o.weapon?.muzzleGas === 'ported';
  const device = ported ? PORTED.flash : FLASH_HIDER;
  const classCd = (prof.light / MUZZLE_PROFILES.rifle.light) * FLASH_PEAK_CD * device;
  const pulse =
    shutter > 0
      ? (-Math.expm1(-Math.min(shutter, VIEW_FLASH_TIME) / FLASH_EFOLD) * FLASH_EFOLD) / shutter
      : 1;
  // The cap holds a brighter muzzle device to the same displayed level as the flash hider.
  const displayed = ((FLASH_PEAK_CD * device) / SCENE_LUX) * fx.render.cameraGain;
  const exposure = view ? Math.min(1, FLASH_DISPLAY_LIMIT / displayed) * pulse : 1;
  const lightGain = gain * (o.light ?? 1) * exposure;
  // Scale enemy embers with flash gain instead of retaining player-strength streaks.
  const emberGain = 0.22 + 0.78 * Math.min(1, gain);
  // Roll size jitter once, independently of radiance jitter in `gain`.
  const sc = prof.scale * (o.scale ?? o.intensity ?? 1) * (0.88 + rng.float() * 0.24);
  const flameScale = sc * look.size;
  const emitLit = view ? fx.emitViewLit : fx.emitLit;
  const temp = prof.temp * (0.96 + rng.float() * 0.09);
  // Blackbody ramp: 3800-4400 K at the crown, cooling to 2200 K at the lobe tips.
  // Per-shot temperature variation keeps automatic fire from repeating.
  const coreK = 3800 + rng.float() * 600;
  blackbody(C, coreK * temp);
  const cr = C.r;
  const cg = C.g;
  const cb = C.b;
  const coreY = luminance(cr, cg, cb);
  blackbody(C, coreK * 0.62 * temp); // ~2400 K: the choked gas around the core
  const gr = C.r;
  const gg = C.g;
  const gb = C.b;
  // Keep 3-4 unevenly spaced tongues. Rolled before area normalization so
  // the actual emitted layer count enters the candela budget.
  // A brake vents two jets per side.
  const ports = ported ? 4 : Math.min(4, Math.max(3, prof.lobes + (rng.float() < 0.45 ? 1 : 0)));
  // I = sum of amplitude x photopic tint x luminous projected area over the flame layers
  // (heart, crown, lobes, jet) at birth; flameGain scales the amplitudes to the class candela.
  const crownY = luminance(gr, gg, gb);
  const jet = JET_SIZE * prof.jet * (ported ? PORTED.jet : 1);
  const unitCd =
    flameScale ** 2 *
    (CORE_COVERAGE *
      (HEART_AMP * coreY * HEART_AT_BIRTH ** 2 + CROWN_AMP * crownY * CROWN_AT_BIRTH ** 2) +
      ports * LOBE_COVERAGE * VIEW_LOBE_INTENSITY * crownY * LOBE_AT_BIRTH ** 2 +
      STREAK_COVERAGE * VIEW_JET_AMP * JET_Y * jet ** 2 * (1 + JET_STRETCH * prof.jet * JET_SPEED));
  const flameGain =
    gain * exposure * (view ? (REAR_VIEW * classCd) / (unitCd * ADDITIVE_LUMINANCE_UNIT) : 1);
  blackbody(C2, 2200); // the shredding, burnt-out lobe tips
  const tr = C2.r;
  const tg = C2.g;
  const tb = C2.b;

  // Keep the hottest part centred on the barrel crown.
  let s = resetSpawn();
  setSpawnPosition(s, p.x, p.y, p.z);
  s.tile = P.FLASH_CORE;
  s.size0 = CROWN_SIZE * flameScale;
  s.size1 = CROWN_END * flameScale;
  s.sizeCurve = CROWN_CURVE;
  s.life = 0.062;
  s.drag = 10;
  setSpawnColorRamp(s, gr, gg, gb, tr, tg, tb);
  s.i0 = CROWN_AMP * flameGain;
  s.i1 = 4.5 * flameGain;
  s.alphaCurve = 0.7;
  s.soft = 0.15;
  s.rot = rng.float() * TAU; // per-shot roll: the churn never repeats
  s.spin = rng.signed() * 3.0;
  s.seed = rng.float();
  emitFlame(fx, s, view);
  // Smaller, brighter heart inside the surrounding gas.
  s = resetSpawn();
  setSpawnPosition(s, p.x, p.y, p.z);
  s.tile = P.FLASH_CORE;
  s.size0 = HEART_SIZE * flameScale;
  s.size1 = HEART_END * flameScale;
  s.sizeCurve = HEART_CURVE;
  s.life = 0.046;
  s.drag = 12;
  setSpawnColorRamp(s, cr, cg, cb, gr, gg, gb);
  s.i0 = HEART_AMP * flameGain;
  s.i1 = 6 * flameGain;
  s.alphaCurve = 0.6;
  s.soft = 0.12;
  s.rot = rng.float() * TAU;
  s.spin = rng.signed() * 4.0;
  s.seed = rng.float();
  emitFlame(fx, s, view);

  // Petal count, roll and choke vary per shot to avoid a symmetric starburst. The bore frame's
  // tangent is horizontal and its bitangent points up, so a brake's ports have fixed rolls.
  basis(BORE, d.x, d.y, d.z);
  const rollBase = rng.float() * TAU;
  const weak = rng.int(0, ports - 1); // one port always gets less gas
  const big = rng.int(0, ports - 1); // and one always gets the long tongue
  for (let i = 0; i < ports; i++) {
    const roll = ported
      ? (i % 2 ? Math.PI - PORTED.elevation : PORTED.elevation) + rng.signed() * 0.12
      : rollBase + (i / ports) * TAU + rng.signed() * 0.55;
    // Free gas flares 23-49 degrees off the bore; ported gas leaves nearly square to it.
    const pitch = ported ? rng.range(1.25, 1.55) : rng.range(0.4, 0.85);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const rc = Math.cos(roll) * sp;
    const rs = Math.sin(roll) * sp;
    LOBE.x = d.x * cp + BORE.tx * rc + BORE.bx * rs;
    LOBE.y = d.y * cp + BORE.ty * rc + BORE.by * rs;
    LOBE.z = d.z * cp + BORE.tz * rc + BORE.bz * rs;
    const choke =
      i === weak ? rng.range(0.4, 0.62) : i === big ? rng.range(1.1, 1.35) : rng.range(0.78, 1.0);
    const push = rng.range(0.6, 2.2) * choke;
    s = resetSpawn();
    s.tile = P.FLASH_LOBE;
    s.size0 = (LOBE_SIZE + LOBE_SIZE_SPAN * rng.float()) * flameScale * choke;
    s.size1 = (LOBE_END + LOBE_END_SPAN * Math.pow(rng.float(), 1.5)) * flameScale * choke;
    // The sprite's root is at its -X edge, so slide the centre out along the
    // petal direction to sit that root exactly on the crown.
    const off = 0.34 * s.size1;
    setSpawnPosition(s, p.x + LOBE.x * off, p.y + LOBE.y * off, p.z + LOBE.z * off);
    setSpawnVelocity(s, LOBE.x * push, LOBE.y * push, LOBE.z * push);
    s.sizeCurve = LOBE_CURVE;
    s.life = 0.04 + rng.float() * 0.02;
    s.drag = 12;
    s.rot = screenAngle(fx, view, LOBE.x, LOBE.y, LOBE.z) + rng.signed() * 0.1;
    s.spin = rng.signed() * 1.6; // a lazy curl, not a spinning pinwheel
    // Deep orange and an order of magnitude under the core: the core owns the
    // white, the gas around it stays fire-coloured. Only a strong channel
    // *ratio* survives the tone curve as amber rather than as more white.
    setSpawnColorRamp(s, gr, gg, gb, tr, tg, tb);
    const lobeAmp = view ? VIEW_LOBE_AMP + rng.float() * VIEW_LOBE_AMP_SPAN : 8 + rng.float() * 6;
    s.i0 = lobeAmp * flameGain * choke;
    s.i1 = (view ? 0.6 : 1.6) * flameGain * choke;
    s.alphaCurve = 0.75;
    s.soft = 0.15;
    s.seed = rng.float();
    emitFlame(fx, s, view);
  }

  // forward gas jet: velocity-aligned, so it stretches down the bore
  s = resetSpawn();
  setSpawnPosition(s, p.x + d.x * 0.04, p.y + d.y * 0.04, p.z + d.z * 0.04);
  setSpawnVelocity(s, d.x * JET_SPEED, d.y * JET_SPEED, d.z * JET_SPEED);
  s.tile = P.STREAK;
  s.size0 = jet * flameScale;
  s.size1 = 0.018 * flameScale * prof.jet;
  // Short: a long velocity-aligned streak off the crown reads as a hard spike.
  s.stretch = JET_STRETCH * prof.jet;
  s.life = 0.044;
  s.drag = 14;
  setSpawnColorRamp(s, JET_R, JET_G, JET_B, 1, 0.4, 0.1);
  s.i0 = (view ? VIEW_JET_AMP : 9) * flameGain;
  s.i1 = 0;
  s.alphaCurve = 0.6;
  s.soft = 0.12;
  s.seed = rng.float();
  emitFlame(fx, s, view);

  // Forward-constrained powder cools from ~2600 K to 1200 K; velocity controls
  // streak length so fast grains streak and slower ones remain specks.
  // Next to the camera they read as a spray across the view, so first person has none.
  const nSpark = view ? 0 : Math.round(prof.sparks * fx.pScale);
  blackbody(C, 2600 * temp);
  blackbody(C2, 1200);
  for (let i = 0; i < nSpark; i++) {
    cone(V, rng, d.x, d.y, d.z, 0.55, 1.4);
    towardHemi(V, d.x, d.y, d.z, 0.25);
    // Hard +-55 deg cone about the BORE: burning powder leaves the crown with the
    // gas, so a grain heading sideways past the shooter's face is a bug.
    clampCone(V, d.x, d.y, d.z, COS55);
    const sp = rng.range(2.5, 8.5);
    s = resetSpawn();
    setSpawnPosition(s, p.x + d.x * 0.012, p.y + d.y * 0.012, p.z + d.z * 0.012);
    setSpawnVelocity(s, V.x * sp, V.y * sp, V.z * sp);
    s.tile = P.STREAK;
    s.size0 = rng.range(0.005, 0.011);
    s.size1 = s.size0 * 0.4;
    // Length ∝ velocity (the shader multiplies by |view velocity|), with a
    // slightly super-linear coefficient so a fast grain reads as a streak and a
    // slow one as an ember rather than everything being the same capsule.
    s.stretch = 0.16 + sp * 0.045;
    s.life = rng.range(0.1, 0.4);
    s.drag = 3.2;
    s.gravity = -11;
    setSpawnColorRamp(s, C.r, C.g, C.b, C2.r, C2.g, C2.b);
    s.i0 = rng.range(5, 11) * emberGain;
    s.i1 = 0.15;
    s.flags = 1;
    s.alphaCurve = 0.5;
    s.soft = 0.05;
    s.seed = rng.float();
    fx.emitAdd(s);
  }

  // Delay the small crown-smoke puff so fire reads before smoke, not as one beige cloud.
  const nPuff = Math.max(2, Math.round(3 * fx.pScale));
  for (let i = 0; i < nPuff; i++) {
    cone(V, rng, d.x, d.y, d.z, 0.7, 0.9);
    towardHemi(V, d.x, d.y, d.z, 0.1);
    const sp = rng.range(0.6, 1.9);
    const px = p.x + d.x * 0.018 + V.x * 0.008;
    const py = p.y + d.y * 0.018 + V.y * 0.008;
    const pz = p.z + d.z * 0.018 + V.z * 0.008;
    const vx = V.x * sp;
    const vy = V.y * sp + 0.12;
    const vz = V.z * sp;
    const size0 = (0.018 + 0.016 * rng.float()) * sc;
    const size1 = (0.075 + 0.07 * rng.float()) * sc * (0.7 + prof.smoke * 0.5);
    const tile = i % 2 ? P.SMOKE_B : P.WISP;
    const rot = rng.float() * TAU;
    const spin = rng.signed() * 2.2;
    const seed = rng.float();
    const delay = 0.012 + rng.float() * 0.022;

    s = resetSpawn();
    setSpawnPosition(s, px, py, pz);
    setSpawnVelocity(s, vx, vy, vz);
    s.tile = tile;
    s.size0 = size0 * 0.9 * look.size;
    s.size1 = size1 * 0.75 * look.size;
    s.sizeCurve = 0.5;
    s.life = 0.05 + rng.float() * 0.03;
    s.drag = 7;
    s.rot = rot;
    s.spin = spin;
    setSpawnColorRamp(s, 1, 0.5, 0.17, 1, 0.26, 0.05);
    s.i0 = (0.5 + rng.float() * 0.7) * flameGain;
    s.i1 = 0;
    s.alphaCurve = 1.1;
    s.soft = 0.2;
    s.seed = seed;
    emitFlame(fx, s, view);

    s = resetSpawn();
    setSpawnPosition(s, px, py, pz);
    setSpawnVelocity(s, vx, vy, vz);
    s.tile = tile;
    s.size0 = size0;
    s.size1 = size1;
    s.sizeCurve = 0.5;
    s.life = rng.range(0.3, 0.55) * (0.7 + prof.smoke * 0.5);
    s.delay = delay;
    s.drag = 7;
    s.gravity = 0.5;
    s.rot = rot;
    s.spin = spin;
    // warm, lit by its own flash while it is still hot -> plain grey as it cools
    setSpawnColorRamp(s, 0.62, 0.57, 0.52, 0.44, 0.44, 0.44);
    s.alpha = rng.range(0.26, 0.44) * (0.7 + prof.smoke * 0.4) * emberGain;
    s.alphaCurve = 1.35;
    s.soft = 0.22;
    s.turb = 0.05;
    s.turbFreq = 2.4;
    s.seed = seed;
    emitLit(s);
  }

  // barrel smoke: rolls off the crown and lingers
  const nSmoke = Math.round((2 + prof.smoke * 3) * fx.pScale * (0.4 + 0.6 * Math.min(1, gain)));
  for (let i = 0; i < nSmoke; i++) {
    cone(V, rng, d.x, d.y, d.z, 1.0, 0.7);
    const sp = rng.range(0.4, 2.2) * prof.smoke;
    s = resetSpawn();
    s.x = p.x + d.x * rng.range(0.0, 0.09);
    s.y = p.y + d.y * rng.range(0.0, 0.09);
    s.z = p.z + d.z * rng.range(0.0, 0.09);
    setSpawnVelocity(s, V.x * sp, V.y * sp + 0.28, V.z * sp);
    s.tile = i % 2 ? P.WISP : P.SMOKE_A;
    s.size0 = rng.range(0.03, 0.055) * prof.smoke;
    s.size1 = rng.range(0.16, 0.32) * prof.smoke;
    s.sizeCurve = 0.55;
    s.life = rng.range(0.5, 1.15) * (0.6 + prof.smoke * 0.6);
    s.delay = rng.range(0, 0.05);
    s.drag = 2.6;
    s.gravity = 0.36;
    s.rot = rng.float() * TAU;
    s.spin = rng.signed() * 1.6;
    setSpawnColorRamp(s, 0.5, 0.49, 0.47, 0.42, 0.41, 0.4);
    s.alpha = rng.range(0.1, 0.2) * (0.6 + prof.smoke * 0.5) * emberGain;
    s.alphaCurve = 1.8;
    s.soft = 0.25;
    s.turb = 0.06;
    s.turbFreq = 1.6;
    s.seed = rng.float();
    emitLit(s);
  }

  // World spill belongs to ctx.scene, separate from the first-person weapon light.
  // Both copies of the player pulse have the same photopic intensity and duty
  // factor. Distant third-person effects retain their separate authored recipe.
  const peakCd = view ? classCd / coreY : prof.light * 0.375;
  const peak = (peakCd * lightGain) / SCENE_LUX;
  const lp = o.lightPos ?? p;
  fx.lights.flash(
    lp.x + d.x * 0.1,
    lp.y + d.y * 0.1,
    lp.z + d.z * 0.1,
    cr,
    cg,
    cb,
    peak,
    look.lightLife,
    look.lightDecay,
    5 * sc * look.reach,
    2
  );

  // The weapon lives in viewScene and needs its own light; world spill cannot reach it.
  if (view) {
    fx.viewFlash(p.x + d.x * 0.03, p.y + d.y * 0.03, p.z + d.z * 0.03, cr, cg, cb, peak);
  }

  // hot gas refraction
  // Refraction is depth-tested in the world, even when the flash is in view space.
  V.x = p.x + d.x * 0.1;
  V.y = p.y + d.y * 0.1;
  V.z = p.z + d.z * 0.1;
  const gas = view ? fx._fromView(V) : V;
  fx.haze(gas.x, gas.y, gas.z, 0.1 * sc, 3.0, 0.1, 0.7 * sc, P.SMOKE_B);

  return prof;
}
