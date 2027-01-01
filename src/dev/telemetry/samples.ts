import type { ActionId } from '../../core/bindings.ts';
import { DEFAULT_BINDINGS } from '../../core/bindings.ts';
import type { EngineContext } from '../../core/context.ts';
import { hasOwn } from '../../core/guards.ts';
import { n3, vec } from '../diagnostic-values.ts';
import type { EnemySample, PlayerSample, TelemetryStamp } from './format.ts';

const ACTIONS = Object.keys(DEFAULT_BINDINGS).filter((name): name is ActionId =>
  hasOwn(DEFAULT_BINDINGS, name)
);
const move = { x: 0, y: 0 };
const hud = { score: 0, wave: 0, enemiesRemaining: 0, waveIncoming: false, nextWaveIn: 0 };

export function samplePlayer(ctx: EngineContext, stamp: TelemetryStamp): PlayerSample {
  const { input, camera, time } = ctx;
  const p = ctx.get('player');
  const w = ctx.get('weapons');
  const game = ctx.get('game');
  const market = ctx.get('market');
  const { health: hp, healCtrl } = p;
  const { mode, mag, reserve } = w.state;
  input.moveVector(move);
  game.fillHud(hud);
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
    move: [n3(move.x), n3(move.y)],
    look: [n3(input.look.x), n3(input.look.y)],
    wave: hud.wave,
    remaining: hud.enemiesRemaining,
    incoming: hud.waveIncoming,
    score: hud.score,
    kills: game.kills,
    marketOpen: market.open,
    credits: market.credits,
    dt: n3(time.dt),
    scale: n3(time.scale),
  };
}

/** Samples every living soldier, repeating its AI internals only when they change. */
export class SoldierSampler {
  private readonly details = new Map<number, string>();

  reset(): void {
    this.details.clear();
  }

  sample(ctx: EngineContext, stamp: TelemetryStamp): EnemySample {
    const ai = ctx.get('ai');
    const shown = new Set(ai.getHudActors());
    const enemies: EnemySample['enemies'] = [];
    for (const a of ai.agents) {
      if (!a.alive) continue;
      const { travel, recovery } = a;
      const internals = {
        role: a.role,
        combatAction: a.combatAction,
        contactKind: a.lastKnownKind,
        peeking: a.peek.active || null,
        coverFailure: a.combat.coverFailure,
        elevation: a.squad?.elevated === a ? a.squad.elevationStatus : null,
        search: a.search.outcome,
        vault: a.vault.outcome,
        pathOutcome: travel.pathOutcome,
        pathObjective: travel.pathObjective,
        pathReason: travel.completion.reason,
        recovery: recovery.outcome,
        recoveryAttempts: recovery.attempts || null,
        relocations: recovery.relocations || null,
        rollback: recovery.lastRollback,
      };
      const detail = JSON.stringify(internals);
      const changed = this.details.get(a.id) !== detail;
      if (changed) this.details.set(a.id, detail);
      enemies.push({
        id: a.id,
        variant: a.variantName,
        squad: a.squad?.id ?? null,
        position: vec(a.position),
        velocity: vec(a.velocity),
        yaw: n3(a.yaw),
        speed: n3(a.speed),
        stance: a.crouch ? 'crouch' : 'stand',
        health: n3(a.health),
        suppression: n3(a.suppression),
        rounds: a.rifle.ammo,
        reloading: a.animator.reloading,
        state: a.state,
        hasTarget: a.hasTarget,
        targetVisible: a.targetVisible,
        lastKnown: vec(a.lastKnown),
        lastKnownAge: n3(a.lastKnownAge),
        fireBlock: a.rifle.fireBlock,
        cover: a.cover ? vec(a.coverPos) : null,
        moveTarget: travel.hasMoveTarget ? vec(travel.moveTarget) : null,
        onMinimap: shown.has(a),
        ...(changed && {
          detail: Object.fromEntries(
            Object.entries(internals).filter(([, value]): boolean => value != null)
          ),
        }),
      });
    }
    return {
      ...stamp,
      enemies,
      squads: ai.squads.map((s): EnemySample['squads'][number] => ({
        id: s.id,
        alive: s.alive,
        intent: s.intent,
        why: s.why,
        contactAge: n3(s.contactAge),
        planted: s.planted,
        wrapper: s.wrapper?.id ?? null,
        flanker: s.flanker?.id ?? null,
      })),
    };
  }
}
