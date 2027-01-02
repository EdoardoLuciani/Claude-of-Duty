/**
 * What soldiers do, decided by a trained network. This file gives the orders and follows them
 * through; the rules themselves are shared with training (tools/squad-lab). Routes, aim and climbing
 * stay with the soldier's own components. Soldiers share what they have seen and heard; nobody knows
 * the player's real position.
 */
import * as THREE from 'three';

import type { LiveGrenade } from '../core/grenades.ts';
import type { Rng } from '../core/rng.ts';
import type { Agent } from './agent.ts';
import type { SquadAssets } from './squad-assets.ts';
import { Belief, type Eye, NO_CONTACT, Outlook } from './squad-belief.ts';
import { NOWHERE, type SquadMap, TRACK } from './squad-map.ts';
import { Mind, pace, THINK } from './squad-mind.ts';
import {
  DIRECT,
  type Fighter,
  GRENADE,
  LONG_FIGHT,
  type Mate,
  Options,
  STAY,
  type Team,
} from './squad-options.ts';
import { Policy, splitLayers } from './squad-policy.ts';
import { RIFLE } from './tuning.ts';

/** What telemetry calls each order. */
const ORDER_NAMES = ['stay', 'continue', 'direct', 'covered', 'grenade'] as const;

/** One soldier's current orders, and how far following them has got. */
class SoldierMind extends Mind {
  /** How many of the places ahead the current walk covers. */
  leg = 0;
  at = NOWHERE;

  constructor(
    public decideAt: number,
    yaw: number
  ) {
    super();
    this.look = yaw;
  }
  get dest(): number {
    return this.path[0] ?? this.at;
  }
}

export class SquadBrain {
  private clock = 0;
  /** When the first of the current soldiers appeared. */
  private started = 0;
  private trackIn = 0;
  private size = 0;
  private readonly belief: Belief;
  private readonly outlook: Outlook;
  /** Where the player was last in view, if that was since the last update. */
  private readonly sighting = new THREE.Vector3();
  private sighted = false;
  private readonly deaths: { place: number; t: number }[] = [];
  private readonly minds = new Map<Agent, SoldierMind>();
  private readonly options: Options;
  private readonly policy: Policy;
  private readonly map: SquadMap;

  constructor(
    private readonly members: readonly Agent[],
    private readonly rng: Rng,
    { map, weights }: SquadAssets
  ) {
    this.map = map;
    this.belief = new Belief(map);
    this.outlook = new Outlook(map);
    this.options = new Options(map);
    this.policy = new Policy(splitLayers(Float64Array.from(weights)));
  }

  /** Once per frame, before the soldiers think. */
  update(dt: number): void {
    if (dt <= 0) return;
    this.clock += dt;
    let alive = 0;
    for (const m of this.members) {
      if (m.staged) continue;
      const mind = this.minds.get(m);
      if (!m.alive) {
        if (mind && !m.silentDeath && mind.at !== NOWHERE)
          this.deaths.push({ place: mind.at, t: this.clock });
        this.minds.delete(m);
        continue;
      }
      alive++;
      if (!mind) {
        this.minds.set(m, new SoldierMind(this.clock + this.rng.float() * THINK, m.yaw));
        this.size++;
      }
      if (!m.hasTarget) continue;
      this.sighting.copy(m.lastKnown);
      this.sighted = true;
    }
    if (alive === 0) {
      // The next wave knows nothing of what this one saw.
      this.belief.forget();
      this.sighted = false;
      this.outlook.contactAge = NO_CONTACT;
      this.started = this.clock;
      this.trackIn = this.deaths.length = this.size = 0;
      return;
    }
    this.trackIn -= dt;
    if (this.trackIn <= 0) {
      this.trackIn = TRACK;
      this.track();
      this.outlook.refresh(this.belief.chance, this.rng);
    }
  }

  /** The player's live grenades. */
  private tossed(): readonly LiveGrenade[] {
    return this.members[0].ctx.get('weapons').grenade.live;
  }

  /** Seconds since anyone had the player in view. */
  get contactAge(): number {
    return this.outlook.contactAge;
  }
  /** The player makes a noise that carries `loudness` metres, at chest height; whoever is closest
   * hears it best. */
  hear(source: THREE.Vector3, loudness: number): void {
    let away = loudness;
    for (const m of this.members)
      if (m.alive && !m.staged) away = Math.min(away, m.position.distanceTo(source));
    if (away < loudness) this.giveAway(source, away / loudness);
  }
  /** The player is given away as clearly as by a noise that `faint`, a hit as by the faintest. */
  giveAway({ x, y, z }: THREE.Vector3, faint = 1): void {
    this.belief.hear(x, y - 1, z, faint, this.rng);
  }

  /** Move the belief on. */
  private track(): void {
    const { map, belief, outlook, sighting } = this;
    if (this.sighted) {
      sighting.y -= 1;
      const place = map.locate(sighting, this.members[0].phys);
      belief.sight(place === NOWHERE ? map.nearest(sighting) : place);
      this.sighted = false;
    }
    outlook.contactAge = belief.update(this.eyes()) ? 0 : outlook.contactAge + TRACK;
  }
  /** Whoever keeps watch, located only when the belief asks. */
  private *eyes(): Generator<Eye> {
    for (const m of this.members) {
      if (!m.alive || m.climb.live) continue;
      const place = this.map.locate(m.position, m.phys);
      if (place !== NOWHERE) yield { place, yaw: m.yaw, posture: m.crouch ? 1 : 0 };
    }
  }

  /** Give a soldier's orders and follow them through. */
  drive(agent: Agent): void {
    const mind = this.minds.get(agent);
    if (!mind) return;
    if (this.clock >= mind.decideAt) {
      const at = this.map.locate(agent.position, agent.phys);
      mind.at = at === NOWHERE ? this.map.nearest(agent.position) : at;
      this.decide(agent, mind);
      mind.decideAt = this.clock + THINK;
    }
    this.walk(agent, mind);
    const moving = agent.travel.hasMoveTarget || agent.travel.pathPending;
    agent.crouch = mind.stance === 1;
    agent.desiredSpeed = moving ? pace(mind.stance) : 0;
    agent.wantFire = mind.shoot && agent.hasTarget && !agent.animator.reloading;
    agent.aimWeight = agent.wantFire ? 1 : moving ? 0.35 : 0.55;
    agent.combatAction = ORDER_NAMES[mind.order];
  }

  /** Follow the ordered route, in stretches the navigator would walk the same way. */
  private walk(agent: Agent, mind: SoldierMind): void {
    const { travel } = agent;
    if (!mind.path.length) return;
    if (mind.leg) {
      if (travel.hasMoveTarget || travel.pathPending) return;
      // The previous stretch ended: arrived, or gave up on it.
      const left = mind.path.length - mind.leg,
        end = _v.fromArray(this.map.pos, mind.path[left] * 3);
      mind.path.length = end.distanceTo(agent.position) < 2 ? left : 0;
      mind.leg = 0;
      if (!mind.path.length) return;
    }
    const { map } = this;
    mind.leg = mind.path.length;
    if (mind.order !== DIRECT) {
      const start = map.locate(agent.position, agent.phys);
      let at = start,
        time = 0;
      for (let i = mind.path.length - 1; i >= 0 && start !== NOWHERE; i--) {
        time += this.seconds(at, mind.path[i]);
        at = mind.path[i];
        if (time > map.travel(start, at) * 1.15 + 0.4) {
          mind.leg = Math.max(1, mind.path.length - 1 - i);
          break;
        }
      }
    }
    const goal = _v.fromArray(map.pos, mind.path[mind.path.length - mind.leg] * 3);
    if (!travel.goTo(goal) && !travel.pathPending) mind.path.length = mind.leg = 0;
  }

  /** Seconds from p to q, neighbours unless the soldier strayed from the route. */
  private seconds(p: number, q: number): number {
    const { map } = this;
    for (let e = map.first[p]; e < map.first[p + 1]; e++) if (map.to[e] === q) return map.time[e];
    return map.travel(p, q);
  }

  /** Which way a soldier without the player in view looks. */
  gaze(agent: Agent): number {
    return this.minds.get(agent)?.look ?? agent.targetYaw;
  }

  private decide(agent: Agent, mind: SoldierMind): void {
    const { map, options, policy } = this,
      { rng } = agent,
      team = this.team(agent);
    const on = mind.path.indexOf(mind.at),
      ahead: number[] = [];
    if (on >= 0) ahead.push(...mind.path.slice(0, on));
    else map.route(mind.at, mind.dest, ahead);
    const { throwing, reloading } = agent.animator;
    const me: Fighter = {
      place: mind.at,
      order: mind.order,
      stance: mind.stance,
      yaw: agent.yaw,
      path: ahead,
      health: agent.health / 100,
      grenades: agent.grenade.held ? 1 : 0,
      canThrow: agent.grenade.held && !throwing && !reloading,
      bandages: 0, // only the player has them
      moving: agent.travel.hasMoveTarget,
      seeing: agent.hasTarget ? 1 : 0,
      sway: agent.rifle.sway,
      hurtAge: agent.hurtAge,
      ammo: agent.rifle.ammo / RIFLE.magazine,
      reloading,
      strikes: 0,
      aim: 0,
    };
    options.gather(me, team.outlook, rng);
    options.describe(me, team);
    policy.weigh(options.context, options.inputs, options.count);
    const pick = policy.draw(options.count, rng),
      moves = mind.obey(options, mind.at, pick);
    if (options.order[pick] === GRENADE)
      agent.grenade.launch(_v.fromArray(map.pos, options.dest[pick] * 3));
    if (!moves) return;
    mind.leg = 0;
    if (mind.order === STAY) agent.travel.hold();
  }

  /** What `agent` knows of the fight. */
  private team(agent: Agent): Team {
    const { map, outlook } = this;
    const mates: Mate[] = [];
    for (const m of this.members) {
      if (m === agent || !m.alive) continue;
      const place = map.locate(m.position, m.phys);
      if (place === NOWHERE) continue;
      const mind = this.minds.get(m);
      mates.push({
        place,
        dest: mind && mind.dest !== NOWHERE ? mind.dest : place,
        stance: mind?.stance ?? 0,
        seeing: m.hasTarget,
      });
    }
    const grenades = [...agent.ai._grenades, ...this.tossed()]
      .map(({ body, fuse }): { place: number; left: number } => ({
        place: map.locate(body.position, agent.phys),
        left: Math.max(0, fuse),
      }))
      .filter(({ place }): boolean => place !== NOWHERE);
    return {
      outlook,
      mates,
      size: this.size,
      foes: 1,
      grenades,
      deaths: this.deaths,
      clock: this.clock,
      elapsed: Math.min(1, (this.clock - this.started) / LONG_FIGHT),
    };
  }
}
const _v = new THREE.Vector3();
