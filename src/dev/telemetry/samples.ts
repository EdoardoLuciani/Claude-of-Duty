import type { ActionId } from '../../core/bindings.ts';
import { DEFAULT_BINDINGS } from '../../core/bindings.ts';
import type { EngineContext } from '../../core/context.ts';
import { hasOwn } from '../../core/guards.ts';
import { n3, vec } from '../diagnostic-values.ts';
import type { EnemySample, PlayerSample, TelemetryStamp } from './format.ts';

const ACTIONS = Object.keys(DEFAULT_BINDINGS).filter((name): name is ActionId =>
  hasOwn(DEFAULT_BINDINGS, name)
);
const hud = { wave: 0, enemiesRemaining: 0, waveIncoming: false, nextWaveIn: 0 };

export function samplePlayer(ctx: EngineContext, stamp: TelemetryStamp): PlayerSample {
  const { input, camera } = ctx;
  const p = ctx.get('player');
  const w = ctx.get('weapons');
  const { health: hp, healCtrl } = p;
  const { mode, mag, reserve } = w.state;
  ctx.get('ai').fillHud(hud);
  return {
    ...stamp,
    position: vec(p.feetPosition),
    eye: vec(camera.position),
    velocity: vec(p.velocity),
    yaw: n3(p.yaw),
    pitch: n3(camera.rotation.x),
    fov: n3(camera.fov),
    state: p.state,
    stance: p.stance,
    grounded: p.grounded,
    sprinting: p.sprinting,
    sliding: p.sliding,
    mantling: p.mantling,
    health: n3(hp.value),
    armour: n3(hp.armour),
    suppression: n3(hp.suppression),
    dead: hp.dead,
    bandages: p.bandages,
    healing: healCtrl.active,
    healProgress: n3(healCtrl.progress),
    weapon: w.activeId,
    mode,
    ammo: mag,
    reserve,
    reloading: w.reloading,
    ads: w.adsProgress > 0.5,
    grenades: w.grenade.count,
    actions: ACTIONS.filter((name): boolean => input.action(name)),
    wave: hud.wave,
    remaining: hud.enemiesRemaining,
    incoming: hud.waveIncoming,
    kills: ctx.get('game').kills,
    credits: ctx.get('market').credits,
  };
}

/** Every living soldier, and what the network chose for it. */
export function sampleEnemies(ctx: EngineContext, stamp: TelemetryStamp): EnemySample {
  const { dots } = ctx.get('game').contacts;
  return {
    ...stamp,
    enemies: ctx.get('ai').agents.map((a): EnemySample['enemies'][number] => {
      const [move, turn, , fire, grenade] = a.picks;
      return {
        id: a.id,
        position: vec(a.position),
        velocity: vec(a.velocity),
        yaw: n3(a.yaw),
        speed: n3(a.speed),
        stance: a.crouch ? 'crouch' : 'stand',
        health: n3(a.health),
        rounds: a.rounds,
        reloading: a.reloading > 0,
        inView: !!a.seeing,
        noticed: a.ready,
        shake: n3(a.shake),
        lastKnown: a.squad.age < Infinity ? vec(a.squad.last) : null,
        choices: { move, turn, fire: !!fire, throw: !!grenade },
        onMinimap: dots.has(a),
      };
    }),
  };
}
