/**
 * How soldiers fight, decided by a trained network. This file gives the orders and follows them
 * through: what soldiers believe (squad-belief.ts), the options they weigh (squad-options.ts) and
 * the network (squad-policy.ts) are shared with their training in tools/squad-lab. Routes, aim,
 * fire and climbing stay with the soldier's own components. All soldiers fight as one and share
 * what they have seen and heard; nobody knows the player's real position.
 */
import * as THREE from 'three';

import type { LiveGrenade } from '../core/grenades.ts';
import type { Rng } from '../core/rng.ts';
import { EVIDENCE, STATE } from './agent-state.ts';
import type { Agent } from './agent.ts';
import { Belief, Outlook, TRACK } from './squad-belief.ts';
import { NOWHERE, type SquadMap, type Stance } from './squad-map.ts';
import {
  BLAST,
  BURST,
  CONTINUE,
  type Fighter,
  GRENADE,
  type Mate,
  Options,
  type Order,
  QUIET,
  RUN,
  SPRAY,
  STAY,
  type Team,
} from './squad-options.ts';
import { Policy, splitLayers } from './squad-policy.ts';
import { COMBAT, FIRE_STYLES } from './tuning.ts';

/** What telemetry calls each order. */
const ORDER_NAMES = ['stay', 'continue', 'run', 'covered', 'quiet', 'grenade'] as const;

/** Fights were trained up to this long; the squad's sense of time stops there. */
const LONG_FIGHT = 120;
/** Seconds before a soldier who comes under fire thinks again. */
const REACTION = 0.2;
/** Seconds a stationary soldier's gun is blocked by a corner before stepping out, and how far. */
const BLOCKED = 0.25;
const STEPS = [0.45, -0.45, 0.9, -0.9] as const;
const SPEED = 4.4;
/** Metres of doubt in each kind of evidence. */
const DOUBT: Record<string, number> = {
  [EVIDENCE.GUNFIRE]: 3,
  [EVIDENCE.SOUND]: 2.5,
  [EVIDENCE.FIRE]: 9,
  [EVIDENCE.CRACK]: 14,
};

/** One soldier's current orders. */
class Mind {
  order: Order = STAY;
  stance: Stance = 0;
  fire = BURST;
  /** Places still ahead, the next one last. */
  path: number[] = [];
  /** How many of them the current walk covers. */
  leg = 0;
  at = NOWHERE;
  decideAt: number;
  hurtAge = 99;
  health: number;
  /** Seconds since the player was last in view. */
  unseen = Infinity;
  /** Seconds the gun has been blocked with the player in view. */
  blocked = 0;
  readonly noticed = new WeakSet<LiveGrenade>();
  /** Age of the last evidence taken into account. */
  evidenceAge = Infinity;
  /** Temperament, -1 to 1: how much losses matter, and how much time does. */
  readonly care: number;
  readonly haste: number;

  constructor(agent: Agent, now: number) {
    this.health = agent.health;
    this.decideAt = now + agent.rng.float();
    this.care = agent.rng.range(-1, 1);
    this.haste = agent.rng.range(-1, 1);
  }
  get dest(): number {
    return this.path[0] ?? this.at;
  }
}

const seeing = (a: Agent): boolean => a.targetVisible && a.hasTarget;

export class SquadBrain {
  engaged = false;
  private clock = 0;
  private started = 0;
  private trackIn = 0;
  private size = 0;
  private readonly belief: Belief;
  private readonly outlook: Outlook;
  /** Best evidence since the last update. */
  private readonly clue = new THREE.Vector3();
  private doubt = Infinity;
  private spotted = false;
  private readonly deaths: { place: number; t: number }[] = [];
  private readonly minds = new Map<Agent, Mind>();
  private readonly options: Options;
  private readonly policy: Policy;

  constructor(
    private readonly members: readonly Agent[],
    private readonly rng: Rng,
    private readonly map: SquadMap
  ) {
    this.belief = new Belief(map);
    this.outlook = new Outlook(map);
    this.options = new Options(map);
    this.policy = new Policy(splitLayers(Float64Array.from(map.weights)));
  }

  /** Once per frame, before the soldiers think. */
  update(dt: number): void {
    if (dt <= 0) return;
    this.clock += dt;
    let alive = 0;
    for (const m of this.members) {
      if (m.staged) continue;
      let mind = this.minds.get(m);
      if (!m.alive) {
        if (mind && !m.silentDeath && mind.at !== NOWHERE)
          this.deaths.push({ place: mind.at, t: this.clock });
        this.minds.delete(m);
        continue;
      }
      alive++;
      if (!mind) {
        this.minds.set(m, (mind = new Mind(m, this.clock)));
        this.size++;
      }
      const calm = mind.hurtAge > 1.5;
      mind.hurtAge = m.health < mind.health ? 0 : mind.hurtAge + dt;
      if (m.shotAt) mind.hurtAge = Math.min(mind.hurtAge, 1);
      if (calm && mind.hurtAge <= 1) mind.decideAt = Math.min(mind.decideAt, this.clock + REACTION);
      mind.health = m.health;
      m.shotAt = false;
      const fresh = m.lastKnownAge < mind.evidenceAge + dt / 2;
      mind.evidenceAge = m.lastKnownAge;
      mind.unseen += dt;
      if (seeing(m)) {
        // Spotting the player is a reason to think again: stop and shoot, or get out of sight.
        if (mind.unseen > COMBAT.resight)
          mind.decideAt = Math.min(mind.decideAt, this.clock + REACTION);
        mind.unseen = 0;
        this.clue.copy(m.lastKnown);
        this.spotted = true;
      } else if (fresh && !this.spotted && m.lastKnownKind) {
        const doubt = DOUBT[m.lastKnownKind] ?? Infinity;
        if (doubt < this.doubt) {
          this.doubt = doubt;
          this.clue.copy(m.lastKnown);
        }
      }
    }
    if (alive === 0) {
      // A sighting from the last half second is left for the next wave to start from.
      this.engaged = false;
      this.deaths.length = this.size = 0;
      return;
    }
    this.notice(this.members[0].ai._grenades);
    this.notice(this.tossed());
    if (!this.engaged && (this.spotted || this.doubt < Infinity)) {
      this.engaged = true;
      this.started = this.clock;
      this.trackIn = 0;
      this.outlook.contactAge = 20;
      this.belief.forget();
    }
    this.trackIn -= dt;
    if (this.engaged && this.trackIn <= 0) {
      this.trackIn = TRACK;
      this.track();
      this.outlook.refresh(this.belief.chance, this.rng);
    }
  }

  /** The player's live grenades. */
  private tossed(): readonly LiveGrenade[] {
    return this.members[0].ctx.get('weapons').grenade.live;
  }

  /** A grenade landing beside a soldier makes them think again at once. */
  private notice(live: readonly LiveGrenade[]): void {
    const { map } = this;
    for (const g of live)
      for (const [m, mind] of this.minds) {
        if (mind.at === NOWHERE || mind.noticed.has(g)) continue;
        if (m.position.distanceTo(g.body.position) >= BLAST) continue;
        const at = map.locate(g.body.position, m.phys);
        if (at === NOWHERE || map.seen(1, 0, at, mind.at) === 0) continue;
        mind.noticed.add(g);
        mind.decideAt = Math.min(mind.decideAt, this.clock + REACTION);
      }
  }

  /** Move the belief on: the player may have walked, and is not where we can see they are not. */
  private track(): void {
    const { map, belief, outlook, clue } = this;
    if (this.spotted) {
      clue.y -= 1;
      const place = map.locate(clue, this.members[0].phys);
      belief.spot(place === NOWHERE ? map.nearest(clue) : place);
      outlook.contactAge = 0;
    } else {
      belief.move();
      for (const m of this.members) {
        if (!m.alive || m.climb.live) continue;
        const at = map.locate(m.position, m.phys);
        if (at !== NOWHERE) belief.rule(at, m.yaw, m.crouch ? 1 : 0);
      }
      if (this.doubt < Infinity) belief.hear(clue.x, clue.y - 1, clue.z, this.doubt);
      belief.settle();
      outlook.contactAge += TRACK;
    }
    this.spotted = false;
    this.doubt = Infinity;
  }

  /** Runs in place of the soldier's patrol while the squad is engaged. */
  drive(agent: Agent, dt: number): void {
    const mind = this.minds.get(agent);
    if (!mind) return;
    if (agent.state !== STATE.COMBAT) {
      agent.travel.stop();
      agent.setState(STATE.COMBAT);
    }
    if (this.outlook.now.count && this.clock >= mind.decideAt) {
      mind.at = this.map.locate(agent.position, agent.phys);
      if (mind.at !== NOWHERE) this.decide(agent, mind);
      mind.decideAt = this.clock + 1;
    }
    this.walk(agent, mind);
    const moving = agent.travel.hasMoveTarget || agent.travel.pathPending;
    const style = FIRE_STYLES[mind.fire];
    if (style) agent.rifle.style = style;
    // Only a spray goes on into the place where the player was just seen.
    const fire =
      !!style &&
      agent.hasTarget &&
      (mind.fire === SPRAY ? agent.canFireAtLastKnown() : agent.targetVisible) &&
      !agent.animator.reloading;
    agent.crouch = moving ? mind.order === QUIET : mind.stance === 1;
    agent.desiredSpeed = moving ? (fire && !agent.crouch ? COMBAT.firingSpeed : SPEED) : 0;
    agent.wantFire = fire;
    agent.aimWeight = fire ? 1 : moving ? 0.35 : 0.55;
    agent.combatAction = ORDER_NAMES[mind.order];
    const stuck = fire && !moving && agent.targetVisible && agent.rifle.muzzleBlocked;
    mind.blocked = stuck ? mind.blocked + dt : 0;
    if (mind.blocked > BLOCKED) {
      mind.blocked = 0;
      this.clearGun(agent, mind);
    }
  }

  /** Eyes see past the corner but the gun does not: rise, or step sideways until it does. */
  private clearGun(agent: Agent, mind: Mind): void {
    const { position, lastKnown, phys } = agent,
      muzzle = agent.animator.muzzlePlanned;
    if (agent.crouch && phys.lineOfSight(_v.copy(muzzle).setY(muzzle.y + 0.35), lastKnown)) {
      mind.stance = 0;
      return;
    }
    const dx = lastKnown.x - position.x,
      dz = lastKnown.z - position.z,
      away = Math.hypot(dx, dz) || 1;
    for (const step of STEPS) {
      const x = (-dz / away) * step,
        z = (dx / away) * step;
      if (!phys.lineOfSight(_v.set(muzzle.x + x, muzzle.y, muzzle.z + z), lastKnown)) continue;
      const ground = agent.ai.grid.sampleGround(position.x + x, position.z + z, position.y, _v);
      if (ground && _v.distanceTo(position) < 1.2 && agent.travel.goTo(_v)) return;
    }
  }

  /** Follow the ordered route, in stretches the navigator would walk the same way. */
  private walk(agent: Agent, mind: Mind): void {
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
    if (mind.order !== RUN) {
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

  /**
   * Where a soldier without the player in view should look: at its own covering fire or the
   * player's, along a direct route, or towards the likeliest place in view.
   */
  gaze(agent: Agent): number {
    const { map } = this,
      { now } = this.outlook,
      mind = this.minds.get(agent);
    if (!mind || mind.at === NOWHERE || !now.count) return agent.targetYaw;
    const covering = mind.fire === SPRAY && agent.hasTarget && agent.canFireAtLastKnown();
    if (covering || (mind.hurtAge < 1.5 && agent.lastKnownAge < 4)) {
      const { x, z } = agent.lastKnown;
      return Math.atan2(x - agent.position.x, z - agent.position.z);
    }
    const { steer } = agent.locomotion;
    if (agent.speed > 0.2 && mind.order === RUN && steer.lengthSq() > 0)
      return Math.atan2(steer.x, steer.z);
    const eye: Stance = mind.stance;
    let best = 0,
      yaw = agent.targetYaw;
    _sectors.fill(0);
    for (let k = 0; k < now.count; k++) {
      const seen = map.seen(eye, 0, mind.at, now.place[k]);
      if (seen === 0) continue;
      const b = this.bearing(mind.at, now.place[k]);
      const s = Math.floor(((b + Math.PI * 2) / (Math.PI * 2)) * 12) % 12;
      _sectors[s] += now.weight[k] * seen;
      if (_sectors[s] > best) {
        best = _sectors[s];
        yaw = b;
      }
    }
    if (best > 0.01) return yaw;
    // Nothing in view: face the way they would come.
    return this.bearing(mind.at, map.to[map.step(mind.at, now.best)]);
  }

  private bearing(p: number, q: number): number {
    const { pos } = this.map;
    return Math.atan2(pos[q * 3] - pos[p * 3], pos[q * 3 + 2] - pos[p * 3 + 2]);
  }

  private decide(agent: Agent, mind: Mind): void {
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
      fire: mind.fire,
      path: ahead,
      health: agent.health / 100,
      grenades: agent.grenade.held ? 1 : 0,
      canThrow: agent.grenade.held && !throwing && !reloading,
      bandages: 0, // only the player has them
      crouched: agent.crouch,
      moving: agent.travel.hasMoveTarget,
      climbing: false, // on a ladder nobody decides
      seeing: seeing(agent) ? 1 : 0,
      suppression: Math.min(COMBAT.suppressMax, agent.suppression),
      hurtAge: mind.hurtAge,
      ammo: agent.rifle.ammo / COMBAT.magSize,
      reloading,
      care: mind.care,
      haste: mind.haste,
    };
    options.gather(me, team, rng);
    options.describe(me, team);
    policy.weigh(options.context, options.inputs, options.count);
    const pick = policy.draw(options.count, rng),
      dest = options.dest[pick],
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only orders are stored there
      order = options.order[pick] as Order;
    mind.fire = options.fire[pick];
    if (order === CONTINUE) return;
    if (order === GRENADE) {
      const target = _v.fromArray(map.pos, dest * 3).clone();
      if (!agent.grenade.unsafe(target)) agent.grenade.launch(target);
      return;
    }
    mind.order = order;
    mind.stance = options.stance[pick] ? 1 : 0;
    mind.path = [];
    mind.leg = 0;
    if (order === STAY) agent.travel.stop();
    else options.way(mind.at, order, dest, mind.path);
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
        seeing: seeing(m),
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
const _sectors = new Float32Array(12);
