import type { EngineEventMap, EventWeapon } from '../core/events.ts';
import { isPlayerActor } from '../core/guards.ts';
import { luminance, TAU } from '../core/math.ts';
import type { Rng } from '../core/rng.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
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
import { basis, blackbody, C, cone, towardHemi, V } from './util.ts';

/** Muzzle flash layers a small incandescent core, asymmetric tongues, gas jet and smoke.
 * FLASH_LOBE is a one-sided tongue rooted at -X, never a radial star. Independently roll
 * lobes about the bore and pitch them 23-49 degrees; keep surrounding gas dimmer than the core.
 * Flame and light last one pulse, so each shows on a single frame; smoke lingers on its own.
 */

interface MuzzleProfile {
  scale: number;
  lobes: number;
  jet: number;
  /** Peak luminous intensity, before any flash hider or brake. */
  candela: number;
  /** Whether the class's guns wear a flash hider; any muzzle attachment replaces it. */
  hider?: true;
  smoke: number;
  temp: number;
}
/** Bore-axis frame + the lobe direction, reused every shot (never allocate). */
const BORE = { tx: 0, ty: 0, tz: 0, bx: 0, by: 0, bz: 0 };
const LOBE = { x: 0, y: 0, z: 0 };

/** FLASH_LOBE runs root(-X) to tip(+X) in texture space. As a screen-space billboard,
 * it needs the view-space angle of its world direction, including roll about the bore.
 */
export function screenAngle(fx: FxSystem, dx: number, dy: number, dz: number): number {
  const cam = fx.ctx.camera;
  cam.updateMatrixWorld();
  const m = cam.matrixWorldInverse.elements;
  const vx = m[0] * dx + m[4] * dy + m[8] * dz;
  const vy = m[1] * dx + m[5] * dy + m[9] * dz;
  return Math.atan2(vy, vx);
}

/** Per-class signature; unknown weapons use rifle. Only the rifle's candela is measured, with a
 * large uncertainty: about 200 klx from a bare 11-inch 5.56 barrel (Pemčák et al., §2.3), taken as
 * a point source at a nominal quarter metre. The other classes are judged from it.
 */
const MUZZLE_PROFILES = {
  rifle: { scale: 1.0, lobes: 3, jet: 1.0, candela: 12_500, hider: true, smoke: 1.0, temp: 1.0 },
  carbine: {
    scale: 0.92,
    lobes: 3,
    jet: 0.9,
    candela: 10_900,
    hider: true,
    smoke: 0.9,
    temp: 1.02,
  },
  smg: { scale: 0.78, lobes: 3, jet: 0.75, candela: 8_400, smoke: 0.7, temp: 1.05 },
  pistol: { scale: 0.66, lobes: 2, jet: 0.6, candela: 6_250, smoke: 0.55, temp: 1.06 },
  shotgun: { scale: 1.5, lobes: 4, jet: 1.35, candela: 20_600, smoke: 1.8, temp: 0.92 },
  sniper: { scale: 1.35, lobes: 3, jet: 1.6, candela: 18_100, smoke: 1.4, temp: 0.95 },
  lmg: { scale: 1.15, lobes: 4, jet: 1.1, candela: 14_700, hider: true, smoke: 1.2, temp: 0.98 },
  suppressed: { scale: 0.34, lobes: 2, jet: 0.4, candela: 600, smoke: 1.6, temp: 1.1 },
} satisfies Record<string, MuzzleProfile>;

// The measured rifle pulse in Pemčák et al. (2024), Fig. 6, is nearly gone by 6 ms.
// https://doi.org/10.3849/aimt.01843
export const FLASH_TIME = 0.005;
export const FLASH_DECAY = 2 / FLASH_TIME;

// Judged, not measured: the share of the whole flame (spill and sprites alike) a flash hider
// leaves. Real ones hide more, but a shot must still read.
const FLASH_HIDER = 0.25;
// Judged sprite-only share: the flame is mostly seen end-on, along the bore.
const END_ON = 0.29;
// Judged: a brake vents the flame through its side ports, so it is brighter than a bare muzzle
// and the forward jet keeps only what the ports do not take. The M4-72's ports sit ~11 degrees
// above horizontal on each side (`elevation`, radians) with a closed bottom.
const PORTED = { flash: 1.5, jet: 0.55, elevation: 0.19 };
// Photosensitive safety, not physics: dark-adapted, a real flash floods the whole frame, and
// automatic fire repeats it far above 3 Hz. Beyond this camera gain flashes stop getting brighter
// on screen; open daylight sits far below it, dim interiors only just reach it. Every class dims
// alike, so suppressors and pistols stay dimmer.
const FLASH_GAIN_LIMIT = 60;
// Model the narrow spike inside the visible window, not five milliseconds at peak.
// The decay time and emitting area are VFX approximations, not measured flame properties.
const FLASH_EFOLD = 0.00045;
// Flame layers: sprite sizes in metres and amplitudes, before the candela budget scales them.
const HEART_SIZE = 0.027,
  HEART_AMP = 38;
const CROWN_SIZE = 0.066,
  CROWN_AMP = 17;
const LOBE_SIZE = 0.067,
  LOBE_SIZE_SPAN = 0.047,
  LOBE_AMP = 3,
  LOBE_AMP_SPAN = 2.5,
  LOBE_CHOKE_MEAN = 0.9;
const JET_SIZE = 0.028,
  JET_STRETCH = 0.28,
  JET_SPEED = 7,
  JET_R = 1,
  JET_G = 0.8,
  JET_B = 0.5,
  JET_AMP = 3.5;
// Mean alpha times linear atlas luminance for FLASH_CORE (~0.055), FLASH_LOBE (~0.19),
// and STREAK (~0.068) so all flame layers conserve the total candela budget.
const CORE_COVERAGE = 0.055;
const LOBE_COVERAGE = 0.19;
const STREAK_COVERAGE = 0.068;
const LOBE_MEAN_SIZE = (LOBE_SIZE + LOBE_SIZE_SPAN / 2) * LOBE_CHOKE_MEAN;
const LOBE_MEAN_AMP = (LOBE_AMP + LOBE_AMP_SPAN / 2) * LOBE_CHOKE_MEAN;
const JET_Y = luminance(JET_R, JET_G, JET_B);

function profileFor(weapon: EventWeapon): MuzzleProfile {
  if (!weapon || typeof weapon === 'string') return MUZZLE_PROFILES.rifle;
  if (weapon.muzzleGas === 'trapped') return MUZZLE_PROFILES.suppressed;
  return MUZZLE_PROFILES[weapon.class ?? 'rifle'];
}

/** A flame sprite of one size and colour, alight for a single pulse. */
function flame(
  rng: Rng,
  tile: number,
  size: number,
  intensity: number,
  r: number,
  g: number,
  b: number
): typeof SP {
  const s = resetSpawn(rng.float());
  s.tile = tile;
  s.size0 = s.size1 = size;
  s.i0 = intensity;
  setSpawnColorRamp(s, r, g, b, r, g, b);
  s.life = FLASH_TIME;
  s.flags = PARTICLE_FLAG_BORN_VISIBLE;
  s.alphaCurve = 1.5; // any frame sampling the end of the pulse sees only a faint tail
  s.soft = 0.15;
  return s;
}

/** Player and enemy guns share one recipe. The player's is drawn in the first-person scene, over
 * the gun, with its own light there; the view camera shares the gameplay camera's pose, so both
 * scenes use the same coordinates.
 */
export function muzzleFlash(fx: FxSystem, shot: EngineEventMap['weapon:fire']): void {
  const rng = fx.rng;
  const view = isPlayerActor(shot.actor);
  const emitFlame = view ? fx.emitViewAdd : fx.emitAdd;
  const emitLit = view ? fx.emitViewLit : fx.emitLit;
  const prof = profileFor(shot.weapon);
  const { origin: p, dir: d } = shot;
  // Approximate averaging a brief pulse over the frame. At low FPS, the
  // displayed frame persists longer, so show less glare rather than more.
  const shutter = fx.ctx.time.dt;
  const ported = typeof shot.weapon !== 'string' && shot.weapon?.muzzleGas === 'ported';
  const device = ported ? PORTED.flash : prof.hider ? FLASH_HIDER : 1;
  const candela = prof.candela * device;
  const pulse =
    shutter > 0
      ? (-Math.expm1(-Math.min(shutter, FLASH_TIME) / FLASH_EFOLD) * FLASH_EFOLD) / shutter
      : 1;
  // The gain limit holds a brake to the same displayed level as a bare muzzle.
  // The last factor varies the radiance from shot to shot.
  const exposure =
    Math.min(1, FLASH_GAIN_LIMIT / (fx.render.cameraGain * Math.max(1, device))) *
    pulse *
    (0.86 + rng.float() * 0.28);
  // Size jitter, independent of the radiance above.
  const sc = prof.scale * (0.88 + rng.float() * 0.24);
  const temp = prof.temp * (0.96 + rng.float() * 0.09);
  // Blackbody colours: 3800-4400 K at the heart, cooler gas around it.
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
  // (heart, crown, lobes, jet); flameGain scales the amplitudes to the gun's candela.
  const crownY = luminance(gr, gg, gb);
  const jet = JET_SIZE * prof.jet * (ported ? PORTED.jet : 1);
  const unitCd =
    sc ** 2 *
    (CORE_COVERAGE * (HEART_AMP * coreY * HEART_SIZE ** 2 + CROWN_AMP * crownY * CROWN_SIZE ** 2) +
      ports * LOBE_COVERAGE * LOBE_MEAN_AMP * crownY * LOBE_MEAN_SIZE ** 2 +
      STREAK_COVERAGE * JET_AMP * JET_Y * jet ** 2 * (1 + JET_STRETCH * prof.jet * JET_SPEED));
  const flameGain = (exposure * END_ON * candela) / (unitCd * ADDITIVE_LUMINANCE_UNIT);

  // Keep the hottest part centred on the barrel crown.
  let s = flame(rng, P.FLASH_CORE, CROWN_SIZE * sc, CROWN_AMP * flameGain, gr, gg, gb);
  setSpawnPosition(s, p.x, p.y, p.z);
  s.rot = rng.float() * TAU; // per-shot roll: the churn never repeats
  emitFlame(s);
  // Smaller, brighter heart inside the surrounding gas.
  s = flame(rng, P.FLASH_CORE, HEART_SIZE * sc, HEART_AMP * flameGain, cr, cg, cb);
  setSpawnPosition(s, p.x, p.y, p.z);
  s.rot = rng.float() * TAU;
  emitFlame(s);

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
    const size = (LOBE_SIZE + LOBE_SIZE_SPAN * rng.float()) * sc * choke;
    // Deep orange and an order of magnitude under the core: the core owns the
    // white, the gas around it stays fire-coloured. Only a strong channel
    // *ratio* survives the tone curve as amber rather than as more white.
    const amp = (LOBE_AMP + rng.float() * LOBE_AMP_SPAN) * choke;
    s = flame(rng, P.FLASH_LOBE, size, amp * flameGain, gr, gg, gb);
    // The sprite's root is at its -X edge, so slide the centre out along the
    // petal direction to sit that root on the crown.
    const off = 0.57 * size;
    setSpawnPosition(s, p.x + LOBE.x * off, p.y + LOBE.y * off, p.z + LOBE.z * off);
    s.rot = screenAngle(fx, LOBE.x, LOBE.y, LOBE.z) + rng.signed() * 0.1;
    emitFlame(s);
  }

  // Forward gas jet: aligned to its velocity, so it stretches down the bore.
  s = flame(rng, P.STREAK, jet * sc, JET_AMP * flameGain, JET_R, JET_G, JET_B);
  setSpawnPosition(s, p.x + d.x * 0.04, p.y + d.y * 0.04, p.z + d.z * 0.04);
  setSpawnVelocity(s, d.x * JET_SPEED, d.y * JET_SPEED, d.z * JET_SPEED);
  s.stretch = JET_STRETCH * prof.jet;
  emitFlame(s);

  // Delay the small crown-smoke puff so fire reads before smoke, not as one beige cloud.
  const nPuff = Math.max(2, Math.round(3 * fx.pScale));
  for (let i = 0; i < nPuff; i++) {
    cone(V, rng, d.x, d.y, d.z, 0.7, 0.9);
    towardHemi(V, d.x, d.y, d.z, 0.1);
    const sp = rng.range(0.6, 1.9);
    const px = p.x + d.x * 0.018 + V.x * 0.008;
    const py = p.y + d.y * 0.018 + V.y * 0.008;
    const pz = p.z + d.z * 0.018 + V.z * 0.008;
    const size0 = (0.018 + 0.016 * rng.float()) * sc;
    const size1 = (0.075 + 0.07 * rng.float()) * sc * (0.7 + prof.smoke * 0.5);
    const tile = i % 2 ? P.SMOKE_B : P.WISP;
    const rot = rng.float() * TAU;

    // The flame lights the puff from within.
    const glow = 0.43 * size0 + 0.12 * size1;
    s = flame(rng, tile, glow, (0.5 + rng.float() * 0.7) * flameGain, 1, 0.5, 0.17);
    setSpawnPosition(s, px, py, pz);
    s.rot = rot;
    emitFlame(s);

    s = resetSpawn(rng.float());
    setSpawnPosition(s, px, py, pz);
    setSpawnVelocity(s, V.x * sp, V.y * sp + 0.12, V.z * sp);
    s.tile = tile;
    s.size0 = size0;
    s.size1 = size1;
    s.sizeCurve = 0.5;
    s.life = rng.range(0.3, 0.55) * (0.7 + prof.smoke * 0.5);
    s.delay = 0.012 + rng.float() * 0.022;
    s.drag = 7;
    s.gravity = 0.5;
    s.rot = rot;
    s.spin = rng.signed() * 2.2;
    // warm, lit by its own flash while it is still hot -> plain grey as it cools
    setSpawnColorRamp(s, 0.62, 0.57, 0.52, 0.44, 0.44, 0.44);
    s.alpha = rng.range(0.26, 0.44) * (0.7 + prof.smoke * 0.4);
    s.alphaCurve = 1.35;
    s.soft = 0.22;
    s.turb = 0.05;
    s.turbFreq = 2.4;
    emitLit(s);
  }

  // barrel smoke: rolls off the crown and lingers
  const nSmoke = Math.round((2 + prof.smoke * 3) * fx.pScale);
  for (let i = 0; i < nSmoke; i++) {
    cone(V, rng, d.x, d.y, d.z, 1.0, 0.7);
    const sp = rng.range(0.4, 2.2) * prof.smoke;
    s = resetSpawn(rng.float());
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
    s.alpha = rng.range(0.1, 0.2) * (0.6 + prof.smoke * 0.5);
    s.alphaCurve = 1.8;
    s.soft = 0.25;
    s.turb = 0.06;
    s.turbFreq = 1.6;
    emitLit(s);
  }

  const peak = ((candela / coreY) * exposure) / SCENE_LUX;
  fx.lights.flash(
    p.x + d.x * 0.1,
    p.y + d.y * 0.1,
    p.z + d.z * 0.1,
    cr,
    cg,
    cb,
    peak,
    FLASH_TIME,
    FLASH_DECAY,
    3.5 * sc,
    2
  );

  // The weapon lives in viewScene and needs its own light; world spill cannot reach it.
  if (view) {
    fx.viewFlash(p.x + d.x * 0.03, p.y + d.y * 0.03, p.z + d.z * 0.03, cr, cg, cb, peak);
  }

  // hot gas refraction
  fx.haze(
    p.x + d.x * 0.1,
    p.y + d.y * 0.1,
    p.z + d.z * 0.1,
    0.1 * sc,
    3.0,
    0.1,
    0.7 * sc,
    P.SMOKE_B
  );
}
