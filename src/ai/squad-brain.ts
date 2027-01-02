/**
 * What soldiers do, decided by a trained network. This file gives the orders and follows them
 * through: what soldiers believe (squad-belief.ts), the options they weigh (squad-options.ts) and
 * the network (squad-policy.ts) are shared with their training in tools/squad-lab. Routes, aim,
 * fire and climbing stay with the soldier's own components. All soldiers fight as one and share
 * what they have seen and heard; nobody knows the player's real position.
 */
import * as THREE from 'three';

import type { LiveGrenade } from '../core/grenades.ts';
import type { Rng } from '../core/rng.ts';
import type { Agent } from './agent.ts';
import { CONTACT_AGE, DOUBT } from './evidence.ts';
import { seeing } from './sight.ts';
import type { SquadAssets } from './squad-assets.ts';
import { Belief, type Eye, NO_CONTACT, Outlook, TRACK } from './squad-belief.ts';
import { NOWHERE, type SquadMap, type Stance } from './squad-map.ts';
import { Mind, stride, THINK } from './squad-mind.ts';
import {
  BLAST,
  type Fighter,
  GRENADE,
  LONG_FIGHT,
  type Mate,
  Options,
  type Order,
  RUN,
  STAY,
  type Team,
} from './squad-options.ts';
import { Policy, splitLayers } from './squad-policy.ts';
import { COMBAT } from './tuning.ts';

/** What telemetry calls each order. */
const ORDER_NAMES = ['stay', 'continue', 'run', 'covered', 'quiet', 'grenade'] as const;

/** Seconds a stationary soldier's gun is blocked by a corner before stepping out, and how far. */
const BLOCKED = 0.25;
const STEPS = [0.45, -0.45, 0.9, -0.9] as const;
/** One soldier's current orders, and how far following them has got. */
class SoldierMind extends Mind {
  /** How many of the places ahead the current walk covers. */
  leg = 0;
  at = NOWHERE;
  health: number;
  /** Seconds the gun has been blocked with the player in view. */
  blocked = 0;
  readonly noticed = new WeakSet<LiveGrenade>();

  constructor({ health, rng }: Agent, now: number) {
    super(now + rng.float() * THINK, rng.range(-1, 1), rng.range(-1, 1));
    this.health = health;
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
      let mind = this.minds.get(m);
      if (!m.alive) {
        if (mind && !m.silentDeath && mind.at !== NOWHERE)
          this.deaths.push({ place: mind.at, t: this.clock });
        this.minds.delete(m);
        continue;
      }
      alive++;
      if (!mind) {
        this.minds.set(m, (mind = new SoldierMind(m, this.clock)));
        this.size++;
      }
      mind.hurtAge += dt;
      if (m.health < mind.health) mind.alarm(true, this.clock);
      else if (m.shotAt) mind.alarm(false, this.clock);
      mind.health = m.health;
      // Spotting the player is a reason to think again: stop and shoot, or get out of sight.
      if (m.spotted) mind.hurry(this.clock);
      if (seeing(m)) {
        this.sighting.copy(m.lastKnown);
        this.sighted = true;
      } else if (m.informed && m.lastKnownKind) {
        const { x, y, z } = m.lastKnown,
          doubt = DOUBT[m.lastKnownKind];
        if (doubt) this.belief.note(x, y - 1, z, doubt);
      }
      m.shotAt = m.spotted = m.informed = false;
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
    this.notice(this.members[0].ai._grenades);
    this.notice(this.tossed());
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

  /** A grenade landing beside a soldier makes them think again at once. */
  private notice(live: readonly LiveGrenade[]): void {
    const { map } = this;
    for (const g of live) {
      let at: number | undefined;
      for (const [m, mind] of this.minds) {
        if (mind.at === NOWHERE || mind.noticed.has(g)) continue;
        if (m.position.distanceTo(g.body.position) >= BLAST) continue;
        at ??= map.locate(g.body.position, m.phys);
        if (at === NOWHERE) break;
        if (map.seen(1, 0, at, mind.at) === 0) continue;
        mind.noticed.add(g);
        mind.hurry(this.clock);
      }
    }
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
    const eyes: Eye[] = [];
    for (const m of this.members) {
      if (!m.alive || m.climb.live) continue;
      const place = map.locate(m.position, m.phys);
      if (place !== NOWHERE) eyes.push({ place, yaw: m.yaw, posture: m.crouch ? 1 : 0 });
    }
    outlook.contactAge = belief.update(eyes) ? 0 : outlook.contactAge + TRACK;
  }

  /** Give a soldier's orders and follow them through. */
  drive(agent: Agent, dt: number): void {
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
    if (mind.style) agent.rifle.style = mind.style;
    const fire = mind.fires(agent) && !agent.animator.reloading;
    agent.crouch = mind.posture(moving) === 1;
    agent.desiredSpeed = moving ? stride(fire, agent.crouch) : 0;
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

  /** Eyes see past the corner but the gun does not: rise, step sideways or move over until it does. */
  private clearGun(agent: Agent, mind: SoldierMind): void {
    const { map } = this,
      { position, lastKnown, phys, travel } = agent,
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
      if (!ground || _v.distanceTo(position) >= 1.2) continue;
      if (travel.goTo(_v) || travel.pathPending) return;
    }
    for (let e = map.first[mind.at]; e < map.first[mind.at + 1]; e++) {
      const place = map.to[e] * 3;
      if (map.ladder[e]) continue;
      if (!phys.lineOfSight(_v.fromArray(map.pos, place).sub(position).add(muzzle), lastKnown))
        continue;
      if (travel.goTo(_v.fromArray(map.pos, place)) || travel.pathPending) return;
    }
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

  /** Where a soldier without the player in view should look. */
  gaze(agent: Agent): number {
    const mind = this.minds.get(agent);
    if (!mind || mind.at === NOWHERE) return agent.targetYaw;
    const { position, lastKnown } = agent,
      { steer } = agent.locomotion,
      contact =
        agent.lastKnownAge < CONTACT_AGE
          ? Math.atan2(lastKnown.x - position.x, lastKnown.z - position.z)
          : null,
      heading = agent.speed > 0.2 && steer.lengthSq() > 0 ? Math.atan2(steer.x, steer.z) : null,
      eye: Stance = agent.crouch ? 1 : 0;
    return mind.gaze(agent, this.outlook, mind.at, eye, agent.targetYaw, contact, heading);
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
    const moves = mind.obey(
      options,
      mind.at,
      order,
      dest,
      options.stance[pick],
      options.fire[pick]
    );
    if (order === GRENADE) {
      const target = _v.fromArray(map.pos, dest * 3).clone();
      if (!agent.grenade.unsafe(target)) agent.grenade.launch(target);
    }
    if (!moves) return;
    mind.leg = 0;
    if (order === STAY) agent.travel.hold();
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
