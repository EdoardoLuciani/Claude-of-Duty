/** What the HUD tells the player about soldiers: a dot for whoever is in view or just fired, a
 * compass ping for whoever runs nearby, and a hint once the last ones stay out of contact. */
import * as THREE from 'three';

import type { AiSystem } from '../ai/index.ts';
import { Soldier } from '../ai/soldier.ts';
import type { EngineContext } from '../core/context.ts';

/** Metres each works over, and seconds a dot lasts after it. */
const SEEN = { range: 30, lasts: 2 };
const FIRED = { range: 45, lasts: 3 };
const FADE = 0.8;
const HEARD = { range: 24, speed: 4, every: 0.45 };
/** The hint comes with this few soldiers left, after this many quiet seconds, then repeats. */
const HINT = { soldiers: 2, quiet: 30, every: 15 };

interface Dot {
  hudX: number;
  hudZ: number;
  hudFade: number;
  until: number;
}
/** Clockwise degrees from north (−Z). */
const bearing = (dx: number, dz: number): number => (Math.atan2(dx, -dz) * 180) / Math.PI;
const _at = new THREE.Vector3();
const _view = new THREE.Matrix4();
const _frustum = new THREE.Frustum();

export class Contacts {
  readonly dots = new Map<Soldier, Dot>();
  private heardAt = -Infinity;
  private hintAt = -1;

  constructor(
    private readonly ctx: EngineContext,
    private readonly ai: AiSystem
  ) {
    if (ctx.config.deterministic) return;
    ctx.events.on('weapon:fire', ({ actor }): void => {
      if (actor instanceof Soldier && this.away(actor) < FIRED.range) this.mark(actor, FIRED.lasts);
    });
  }

  reset(): void {
    this.dots.clear();
    this.hintAt = -1;
  }

  private away({ position }: Soldier): number {
    return position.distanceTo(this.ctx.get('player').position);
  }
  /** A dot stays where the soldier was when it appeared. */
  private mark(soldier: Soldier, lasts: number): void {
    const { x, z } = soldier.position,
      dot = this.dots.getOrInsertComputed(soldier, () => ({
        hudX: x,
        hudZ: z,
        hudFade: 1,
        until: 0,
      }));
    dot.until = Math.max(dot.until, this.ctx.time.elapsed + lasts);
  }

  update(): void {
    const { ctx, ai, dots } = this,
      { camera, events, time } = ctx,
      now = time.elapsed,
      from = ctx.get('player').position;
    _frustum.setFromProjectionMatrix(
      _view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      camera.coordinateSystem
    );
    let nearest: Soldier | null = null,
      runner: Soldier | null = null;
    for (const soldier of ai.agents) {
      const away = this.away(soldier);
      if (!nearest || away < this.away(nearest)) nearest = soldier;
      if (away < SEEN.range && this.inView(soldier)) this.mark(soldier, SEEN.lasts);
      else if (soldier.speed > HEARD.speed && away < HEARD.range && !dots.has(soldier))
        if (!runner || away < this.away(runner)) runner = soldier;
    }
    for (const [soldier, dot] of dots) {
      dot.hudFade = Math.min(1, (dot.until - now) / FADE);
      if (!soldier.alive || dot.hudFade <= 0) dots.delete(soldier);
    }
    if (runner && now - this.heardAt >= HEARD.every) {
      this.heardAt = now;
      const { x, z } = runner.position;
      events.emit('hud:heard', { bearing: bearing(x - from.x, z - from.z) });
    }

    if (!nearest || ai.agents.length > HINT.soldiers || dots.size || this.hintAt < 0)
      this.hintAt = now + HINT.quiet;
    if (!nearest || now < this.hintAt) return;
    this.hintAt = now + HINT.every;
    const { x, z } = nearest.position;
    events.emit('hud:search', {
      // To the closest 45°.
      bearing: ((Math.round(bearing(x - from.x, z - from.z) / 45) + 8) % 8) * 45,
      building: ctx.get('world').nearestBuilding(x, z),
      remaining: ai.agents.length,
    });
  }

  private inView(soldier: Soldier): boolean {
    const { phys, dust } = this.ai,
      eye = this.ctx.camera.position;
    return [0, 1].some((sample): boolean => {
      soldier.target(sample, _at);
      return (
        _frustum.containsPoint(_at) &&
        !dust.hides(eye, _at, this.ctx.time.elapsed) &&
        phys.lineOfSight(eye, _at)
      );
    });
  }
}
