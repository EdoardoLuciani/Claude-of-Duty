/**
 * Learned squad decisions, behind `?squads=learned`. The network was trained offline
 * (tools/squad-lab); this file must describe situations and options exactly as
 * tools/squad-lab/src/sim.rs does. It only gives orders: routes, aim, fire and climbing stay
 * with the soldier's own components. All learned soldiers fight as one and share what
 * they have seen and heard; nobody knows the player's real position.
 */
import * as THREE from 'three';

import type { LiveGrenade } from '../core/grenades.ts';
import type { Rng } from '../core/rng.ts';
import { EVIDENCE, STATE } from './agent-state.ts';
import type { Agent } from './agent.ts';
import {
  CONTEXT,
  HIDDEN,
  NOWHERE,
  OPTION,
  type SquadMap,
  SquadRoutes,
  type Stance,
} from './squad-map.ts';
import { COMBAT, LEARNED_FIRE, TACTICS } from './tuning.ts';

const STAY = 0,
  CONTINUE = 1,
  RUN = 2,
  COVERED = 3,
  QUIET = 4,
  GRENADE = 5;
type Order = 0 | 1 | 2 | 3 | 4 | 5;
const MOVES = [RUN, COVERED, QUIET] as const;

/** Indices into LEARNED_FIRE. */
const HOLD = 0,
  AIMED = 1,
  BURST = 2,
  SPRAY = 3;

const TRACK = 0.5;
const SUPPORT = 32;
/** How strongly a covered route avoids places the enemy may see. */
const CAUTION = 14;
const BLAST = 7;
/** Weight of "somewhere else entirely" against a clue, spread over the map whatever its size. */
const ELSEWHERE = 16;
/** Fights were trained up to this long; the squad's sense of time stops there. */
const LONG_FIGHT = 120;
/** Without any sign of the player for this long, the squad goes back to its patrol. */
const GIVE_UP = 60;
/** Seconds before a soldier who comes under fire thinks again. */
const REACTION = 0.2;
/** Seconds a stationary soldier's gun is blocked by a corner before stepping out, and how far. */
const BLOCKED = 0.25;
const STEPS = [0.45, -0.45, 0.9, -0.9] as const;
const SPEED = 4.4;
/** Slower while shooting on the move. */
const FIRING_SPEED = TACTICS.suppressedMoveSpeed;
/** Metres of doubt in each kind of evidence. */
const DOUBT: Record<string, number> = {
  [EVIDENCE.GUNFIRE]: 3,
  [EVIDENCE.SOUND]: 2.5,
  [EVIDENCE.FIRE]: 9,
  [EVIDENCE.CRACK]: 14,
};

interface Option {
  order: Order;
  dest: number;
  stance: Stance;
  fire: number;
  path: number[];
}

/** One soldier's current orders. */
class Mind {
  order: Order = STAY;
  stance: Stance = 0;
  fire = BURST;
  /** Places still ahead; the last is the destination. */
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
  /** Whether the squad's orders have replaced the soldier's own tactics. */
  led = false;

  constructor(agent: Agent, now: number) {
    this.health = agent.health;
    this.decideAt = now + agent.rng.float();
    this.care = agent.rng.range(-1, 1);
    this.haste = agent.rng.range(-1, 1);
  }
  get dest(): number {
    return this.path.at(-1) ?? this.at;
  }
}

/** A weighted sample of likely places. */
class Likely {
  readonly place = new Uint32Array(SUPPORT);
  readonly weight = new Float32Array(SUPPORT);
  readonly watched = new Uint8Array(SUPPORT);
  count = 0;

  draw(belief: Float32Array, rng: Pick<Rng, 'float'>): void {
    this.count = 0;
    const step = 1 / SUPPORT;
    let next = rng.float() * step,
      sum = 0;
    for (let p = 0; p < belief.length && this.count < SUPPORT; p++) {
      sum += belief[p];
      let w = 0;
      while (next < sum) {
        w += step;
        next += step;
      }
      if (w === 0) continue;
      this.place[this.count] = p;
      this.weight[this.count++] = w;
    }
  }
}

const seeing = (a: Agent): number => (a.targetVisible && a.hasTarget ? 1 : 0);

function turn(from: number, to: number): number {
  const d = (to - from + Math.PI) % (Math.PI * 2);
  return (d < 0 ? d + Math.PI * 2 : d) - Math.PI;
}

/** The trained network: scores options for a situation. */
class Policy {
  private readonly layers: Float32Array[] = [];
  private readonly c1 = new Float32Array(HIDDEN);
  private readonly c2 = new Float32Array(HIDDEN);
  private readonly h1 = new Float32Array(HIDDEN);
  private readonly h2 = new Float32Array(HIDDEN);
  private readonly out = new Float32Array(1);

  constructor(weights: Float32Array) {
    let at = 0;
    for (const [inputs, outputs] of [
      [CONTEXT, HIDDEN],
      [HIDDEN, HIDDEN],
      [OPTION, HIDDEN],
      [HIDDEN, HIDDEN],
      [HIDDEN, 1],
    ]) {
      const size = (inputs + 1) * outputs;
      this.layers.push(weights.subarray(at, at + size));
      at += size;
    }
  }

  private apply(
    layer: number,
    x: Float32Array,
    from: number,
    inputs: number,
    out: Float32Array
  ): void {
    const w = this.layers[layer],
      size = out.length;
    out.set(w.subarray(inputs * size));
    for (let i = 0; i < inputs; i++) {
      const v = x[from + i];
      if (v === 0) continue;
      for (let o = 0, k = i * size; o < size; o++, k++) out[o] += v * w[k];
    }
  }

  score(context: Float32Array, options: Float32Array, count: number, scores: Float32Array): void {
    const { c1, c2, h1, h2, out } = this;
    this.apply(0, context, 0, CONTEXT, c1);
    for (let i = 0; i < HIDDEN; i++) c1[i] = Math.max(0, c1[i]);
    this.apply(1, c1, 0, HIDDEN, c2);
    for (let k = 0; k < count; k++) {
      this.apply(2, options, k * OPTION, OPTION, h1);
      for (let i = 0; i < HIDDEN; i++) h1[i] = Math.max(0, h1[i] + c2[i]);
      this.apply(3, h1, 0, HIDDEN, h2);
      for (let i = 0; i < HIDDEN; i++) h2[i] = Math.max(0, h2[i]);
      this.apply(4, h2, 0, HIDDEN, out);
      scores[k] = out[0];
    }
  }
}

const MAX_OPTIONS = 32;

export class SquadBrain {
  engaged = false;
  private clock = 0;
  private started = 0;
  private quiet = 0;
  private trackIn = 0;
  private contactAge = 20;
  private size = 0;
  private belief: Float32Array;
  private spare: Float32Array;
  private readonly now = new Likely();
  private readonly soon = new Likely();
  private readonly risk: [Float32Array, Float32Array];
  private readonly center = new THREE.Vector3();
  private spread = 0;
  /** Best evidence since the last update. */
  private readonly clue = new THREE.Vector3();
  private doubt = Infinity;
  private spotted = false;
  private readonly deaths: { place: number; t: number }[] = [];
  private readonly minds = new Map<Agent, Mind>();
  private readonly routes: SquadRoutes;
  private readonly policy: Policy;
  private readonly context = new Float32Array(CONTEXT);
  private readonly inputs = new Float32Array(OPTION * MAX_OPTIONS);
  private readonly scores = new Float32Array(MAX_OPTIONS);

  constructor(
    private readonly members: readonly Agent[],
    private readonly rng: Rng,
    private readonly map: SquadMap
  ) {
    this.belief = new Float32Array(map.n).fill(1 / map.n);
    this.spare = new Float32Array(map.n);
    this.risk = [new Float32Array(map.n), new Float32Array(map.n)];
    this.routes = new SquadRoutes(map);
    this.policy = new Policy(map.weights);
  }

  /** Once per frame, before the soldiers think. */
  update(dt: number): void {
    if (dt <= 0) return;
    this.clock += dt;
    this.quiet += dt;
    let alive = 0;
    for (const m of this.members) {
      let mind = this.minds.get(m);
      if (!m.alive) {
        if (mind && !m.silentDeath) this.deaths.push({ place: mind.at, t: this.clock });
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
      if (m.targetVisible && m.hasTarget) {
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
      if (this.size > 0) this.release();
      return;
    }
    this.notice(this.members[0].ai._grenades);
    this.notice(this.tossed());
    if (this.spotted || this.doubt < Infinity) {
      this.quiet = 0;
      if (!this.engaged) {
        this.engaged = true;
        this.started = this.clock;
        this.trackIn = 0;
        this.contactAge = 20;
        this.belief.fill(1 / this.map.n);
      }
    } else if (this.engaged && this.quiet > GIVE_UP) this.release();
    this.trackIn -= dt;
    if (this.engaged && this.trackIn <= 0) {
      this.trackIn = TRACK;
      this.track();
      this.refresh();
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

  /** Nothing left to fight: everyone returns to the normal patrol. */
  private release(): void {
    this.engaged = false;
    this.minds.clear();
    this.deaths.length = this.size = 0;
    for (const m of this.members) {
      if (!m.alive || m.climb.live) continue;
      m.travel.stop();
      m.setState(m.patrol.points ? STATE.PATROL : STATE.IDLE);
    }
  }

  /** Move the belief on: the player may have walked, and is not where we can see they are not. */
  private track(): void {
    const { map } = this,
      { pos, n } = map;
    if (this.spotted) {
      this.clue.y -= 1;
      const place = map.locate(this.clue, this.members[0].phys);
      this.belief.fill(0);
      this.belief[place === NOWHERE ? map.nearest(this.clue) : place] = 1;
      this.contactAge = 0;
    } else {
      this.belief = this.diffuse(this.belief, 0.6);
      const { belief } = this;
      for (const m of this.members) {
        if (!m.alive || m.climb.live) continue;
        const at = map.locate(m.position, m.phys);
        if (at === NOWHERE) continue;
        const fx = Math.sin(m.yaw),
          fz = Math.cos(m.yaw),
          eye: Stance = m.crouch ? 1 : 0;
        const x = pos[at * 3],
          z = pos[at * 3 + 2];
        for (let p = 0; p < n; p++) {
          if (belief[p] < 1e-7) continue;
          const seen = map.seen(eye, 0, at, p);
          if (seen === 0) continue;
          const dx = pos[p * 3] - x,
            dz = pos[p * 3 + 2] - z;
          if (dx * fx + dz * fz >= 0.62 * Math.hypot(dx, dz)) belief[p] *= 1 - 0.75 * seen;
        }
      }
      if (this.doubt < Infinity) {
        const { x, y, z } = this.clue,
          wide = 2 * this.doubt ** 2,
          elsewhere = ELSEWHERE / n;
        for (let p = 0; p < n; p++) {
          const d =
            (pos[p * 3] - x) ** 2 + (pos[p * 3 + 2] - z) ** 2 + 3 * (pos[p * 3 + 1] + 1 - y) ** 2;
          belief[p] *= Math.exp(-d / wide) + elsewhere;
        }
      }
      let sum = 0;
      for (let p = 0; p < n; p++) sum += belief[p];
      if (sum < 1e-9) belief.fill(1 / n);
      else for (let p = 0; p < n; p++) belief[p] /= sum;
      this.contactAge += TRACK;
    }
    this.spotted = false;
    this.doubt = Infinity;
  }

  /** One step of a random walk; returns the result and keeps the input as scratch. */
  private diffuse(from: Float32Array, share: number): Float32Array {
    const { map } = this,
      out = this.spare;
    for (let p = 0; p < map.n; p++) out[p] = from[p] * (1 - share);
    for (let p = 0; p < map.n; p++) {
      if (from[p] <= 1e-6) continue;
      const start = map.first[p],
        end = map.first[p + 1];
      const each = (from[p] * share) / (end - start);
      for (let e = start; e < end; e++) {
        const cross = Math.min(1, TRACK / map.time[e]);
        out[map.to[e]] += each * cross;
        out[p] += each * (1 - cross);
      }
    }
    this.spare = from;
    return out;
  }

  /** Rebuild what planning reads: likely places and the danger they cast. */
  private refresh(): void {
    const { map, now, rng } = this;
    now.draw(this.belief, rng);
    const kept = this.belief.slice();
    let ahead = this.belief;
    for (let i = 0; i < 4; i++) ahead = this.diffuse(ahead, 0.7);
    this.soon.draw(ahead, rng);
    this.belief = kept;
    this.center.set(0, 0, 0);
    for (const body of [0, 1] as const) {
      const risk = this.risk[body].fill(0);
      for (let k = 0; k < now.count; k++)
        for (let p = 0; p < map.n; p++)
          risk[p] += now.weight[k] * map.threat(0, body, now.place[k], p);
    }
    let total = 0;
    for (let k = 0; k < now.count; k++) {
      total += now.weight[k];
      this.center.addScaledVector(_v.fromArray(map.pos, now.place[k] * 3), now.weight[k]);
    }
    this.center.divideScalar(total || 1);
    this.spread = 0;
    for (let k = 0; k < now.count; k++)
      this.spread +=
        (now.weight[k] / (total || 1)) *
        _v.fromArray(map.pos, now.place[k] * 3).distanceTo(this.center);
  }

  /** Runs in place of the soldier's own tactics while the squad is engaged. */
  drive(agent: Agent, dt: number): void {
    const mind = this.minds.get(agent);
    if (!mind) return;
    if (!mind.led) {
      mind.led = true;
      agent.peek.end();
      agent.reposition.active = false;
      agent.reposition.plan = null;
      agent.combat.engaging = false;
      agent.releaseCover();
      agent.travel.stop();
      agent.setState(STATE.COMBAT);
    }
    if (this.now.count && this.clock >= mind.decideAt) {
      mind.at = this.map.locate(agent.position, agent.phys);
      if (mind.at !== NOWHERE) this.decide(agent, mind);
      mind.decideAt = this.clock + 1;
    }
    this.walk(agent, mind);
    const moving = agent.travel.hasMoveTarget || agent.travel.pathPending;
    const style = LEARNED_FIRE[mind.fire];
    if (style) agent.rifle.style = style;
    // Only a spray goes on into the place where the player was just seen.
    const fire =
      !!style &&
      agent.hasTarget &&
      (mind.fire === SPRAY ? agent.canFireAtLastKnown() : agent.targetVisible) &&
      !agent.animator.reloading;
    agent.crouch = moving ? mind.order === QUIET : mind.stance === 1;
    agent.desiredSpeed = moving ? (fire && !agent.crouch ? FIRING_SPEED : SPEED) : 0;
    agent.wantFire = fire;
    agent.aimWeight = fire ? 1 : moving ? 0.35 : 0.55;
    agent.combatAction = 'learned';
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
      const end = _v.fromArray(this.map.pos, mind.path[mind.leg - 1] * 3);
      mind.path.splice(0, end.distanceTo(agent.position) < 2 ? mind.leg : mind.path.length);
      mind.leg = 0;
      if (!mind.path.length) return;
    }
    const { map } = this;
    mind.leg = mind.path.length;
    if (mind.order !== RUN) {
      const start = map.locate(agent.position, agent.phys);
      let at = start,
        time = 0;
      for (let i = 0; i < mind.path.length && start !== NOWHERE; i++) {
        time += this.step(at, mind.path[i]);
        at = mind.path[i];
        if (time > map.travel(start, at) * 1.15 + 0.4) {
          mind.leg = Math.max(1, i);
          break;
        }
      }
    }
    const goal = _v.fromArray(map.pos, mind.path[mind.leg - 1] * 3);
    if (!travel.goTo(goal) && !travel.pathPending) mind.path.length = mind.leg = 0;
  }

  /** Seconds between neighbouring places. */
  private step(p: number, q: number): number {
    const { map } = this;
    for (let e = map.first[p]; e < map.first[p + 1]; e++) if (map.to[e] === q) return map.time[e];
    return map.travel(p, q);
  }
  private climbs(p: number, q: number): boolean {
    const { map } = this;
    for (let e = map.first[p]; e < map.first[p + 1]; e++)
      if (map.to[e] === q) return map.ladder[e] === 1;
    return false;
  }

  /**
   * Where a soldier without the player in view should look: at its own covering fire or the
   * player's, along a direct route, or towards the likeliest place in view.
   */
  gaze(agent: Agent): number {
    const { map, now } = this,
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
    // Nothing in view: face the neighbour closest to the likeliest place.
    let likely = 0;
    for (let k = 1; k < now.count; k++) if (now.weight[k] > now.weight[likely]) likely = k;
    let nearest = Infinity;
    for (let e = map.first[mind.at]; e < map.first[mind.at + 1]; e++) {
      const t = map.time[e] + map.travel(map.to[e], now.place[likely]);
      if (t < nearest) {
        nearest = t;
        yaw = this.bearing(mind.at, map.to[e]);
      }
    }
    return yaw;
  }

  private bearing(p: number, q: number): number {
    const { pos } = this.map;
    return Math.atan2(pos[q * 3] - pos[p * 3], pos[q * 3 + 2] - pos[p * 3 + 2]);
  }

  private decide(agent: Agent, mind: Mind): void {
    const { rng } = agent;
    const options = this.gather(agent, mind);
    this.describe(agent, mind, options);
    this.policy.score(this.context, this.inputs, options.length, this.scores);
    let top = -Infinity,
      sum = 0;
    for (let i = 0; i < options.length; i++) top = Math.max(top, this.scores[i]);
    for (let i = 0; i < options.length; i++) sum += Math.exp(this.scores[i] - top);
    let draw = rng.float() * sum,
      pick = options.length - 1;
    for (let i = 0; i < options.length; i++) {
      draw -= Math.exp(this.scores[i] - top);
      if (draw < 0) {
        pick = i;
        break;
      }
    }
    const { order, stance, fire, path, dest } = options[pick];
    mind.fire = fire;
    if (order === CONTINUE) return;
    if (order === GRENADE) {
      const target = _v.fromArray(this.map.pos, dest * 3).clone();
      if (!agent.grenade.unsafe(target)) agent.grenade.launch(target);
      return;
    }
    mind.order = order;
    mind.stance = stance;
    mind.path = path;
    mind.leg = 0;
    if (!path.length) agent.travel.stop();
  }

  /** The options a soldier weighs: a random handful, never a named tactic. */
  private gather(agent: Agent, mind: Mind): Option[] {
    const { map, now, routes } = this,
      { rng } = agent,
      origin = mind.at;
    const wanted: Option[] = [];
    // How to shoot is part of every option.
    const anyFire = (): number => rng.int(0, LEARNED_FIRE.length - 1);
    for (const stance of [0, 1] as const)
      for (let fire = 0; fire < LEARNED_FIRE.length; fire++)
        wanted.push({ order: STAY, dest: origin, stance, fire, path: [] });
    if (mind.path.length) {
      const on = mind.path.indexOf(origin);
      for (const fire of [mind.fire, anyFire()])
        wanted.push({
          order: CONTINUE,
          dest: mind.dest,
          stance: mind.stance,
          fire,
          path: on >= 0 ? mind.path.slice(on + 1) : [],
        });
    }
    const anywhere = (): number => {
      for (let i = 0; i < 60; i++) {
        const p = rng.int(0, map.n - 1);
        if (map.travel(origin, p) < 12) return p;
      }
      return origin;
    };
    const near = map.near[origin];
    for (let i = 0; i < 15; i++) {
      let dest: number;
      if (i % 5 < 2 && near.length) dest = near[rng.int(0, near.length - 1)];
      else if (i % 5 < 4) dest = anywhere();
      else {
        // Somewhere the player might be, or next to it.
        dest = now.place[rng.int(0, now.count - 1)];
        const beside = map.near[dest];
        if (i % 2 && beside.length) dest = beside[rng.int(0, beside.length - 1)];
      }
      const order = MOVES[rng.int(0, MOVES.length - 1)];
      const stance = rng.int(0, 1) ? 1 : 0;
      if (dest !== origin && map.travel(origin, dest) < 25)
        wanted.push({ order, dest, stance, fire: anyFire(), path: [] });
    }
    const goals = (orders: (o: Order) => boolean): number[] =>
      wanted.filter((w): boolean => orders(w.order) && !w.path.length).map((w): number => w.dest);
    const direct = goals((o): boolean => o === RUN || o === CONTINUE);
    if (direct.length) routes.solve(origin, null, 0, direct);
    for (const w of wanted)
      if ((w.order === RUN || w.order === CONTINUE) && !w.path.length)
        routes.path(origin, w.dest, w.path);
    const covered = goals((o): boolean => o === COVERED || o === QUIET);
    if (covered.length) routes.solve(origin, this.risk[0], CAUTION, covered);
    for (const w of wanted)
      if (w.order === COVERED || w.order === QUIET) routes.path(origin, w.dest, w.path);
    const options = wanted.filter(
      (w): boolean => w.order === STAY || (w.path.length > 0 && w.path.length <= 70)
    );
    // As trained, nobody throws at a guess.
    const { throwing, reloading } = agent.animator;
    if (agent.grenade.held && !throwing && !reloading && this.contactAge < 3)
      for (let i = 0; i < 3; i++) {
        const dest = now.place[rng.int(0, now.count - 1)];
        const d = map.distance(origin, dest);
        if (d <= 7 || d >= 27) continue;
        let open = map.seen(0, 0, origin, dest) > 0;
        for (let e = map.first[dest]; e < map.first[dest + 1] && !open; e++)
          open = map.seen(0, 0, origin, map.to[e]) > 0;
        if (open)
          options.push({
            order: GRENADE,
            dest,
            stance: 0,
            fire: mind.fire,
            path: [],
          });
      }
    return options;
  }

  /** Fill `context` and `inputs`. Order and scale are the network's contract. */
  private describe(agent: Agent, mind: Mind, options: readonly Option[]): void {
    const { map, now, soon, risk, center } = this,
      origin = mind.at;
    const mates: { agent: Agent; dest: number; at: number; stance: Stance }[] = [];
    for (const m of this.members) {
      if (m === agent || !m.alive) continue;
      const at = map.locate(m.position, m.phys);
      if (at === NOWHERE) continue;
      const other = this.minds.get(m);
      mates.push({
        agent: m,
        at,
        dest: other && other.dest !== NOWHERE ? other.dest : at,
        stance: other?.stance ?? 0,
      });
    }
    for (const likely of [now, soon])
      for (let k = 0; k < likely.count; k++)
        likely.watched[k] = mates.some(
          (m): boolean => map.threat(m.stance, 0, m.dest, likely.place[k]) > 0.05
        )
          ? 1
          : 0;
    const heat = (p: number): number => {
      let sum = 0;
      for (const d of this.deaths)
        if (d.place !== NOWHERE && map.distance(d.place, p) < 4)
          sum += Math.exp(-(this.clock - d.t) / 30);
      return sum;
    };
    const grenades = [...agent.ai._grenades, ...this.tossed()].map(
      (g): { at: number; left: number } => ({
        at: map.locate(g.body.position, agent.phys),
        left: Math.max(0, g.fuse),
      })
    );
    const blast = (p: number): number => {
      let sum = 0;
      for (const g of grenades)
        if (g.at !== NOWHERE && map.distance(g.at, p) < BLAST && map.seen(1, 0, g.at, p) > 0)
          sum += 1 - 0.15 * g.left;
      return sum;
    };
    const around = (p: number): number =>
      Math.atan2(map.pos[p * 3] - center.x, map.pos[p * 3 + 2] - center.z);
    let mass = 0;
    for (let k = 0; k < now.count; k++) mass += now.weight[k];
    mass = 1 / Math.max(1, mass);
    const here = map.pos[origin * 3 + 1];

    options.forEach(({ order, dest, stance, fire, path }, i): void => {
      let seconds = 0,
        danger = 0,
        climbs = 0,
        past = 0;
      const quiet = order === QUIET || (order === CONTINUE && mind.order === QUIET);
      let at = origin;
      for (const p of path) {
        const ladder = this.climbs(at, p);
        const time = this.step(at, p) * (quiet && !ladder ? 2 : 1);
        seconds += time;
        danger += time * risk[quiet ? 1 : 0][p];
        climbs += ladder ? 1 : 0;
        past = Math.max(past, heat(p));
        at = p;
      }
      let view = 0,
        fresh = 0,
        check = 0,
        distance = 0,
        later = 0;
      for (let k = 0; k < now.count; k++) {
        const p = now.place[k],
          w = now.weight[k],
          t = w * map.threat(stance, 0, dest, p);
        view += t;
        if (!now.watched[k]) fresh += t;
        distance += w * Math.min(20, map.travel(dest, p));
        if (
          order === GRENADE
            ? map.distance(p, dest) < 4.5 && map.seen(1, 0, dest, p) > 0
            : map.travel(dest, p) < 0.9
        )
          check += w;
      }
      for (let k = 0; k < soon.count; k++)
        if (!soon.watched[k]) later += soon.weight[k] * map.threat(stance, 0, dest, soon.place[k]);
      let close = 9,
        angle = Math.PI,
        crowd = 0,
        friendly = 0;
      for (const m of mates) {
        close = Math.min(close, map.travel(m.dest, dest));
        const apart = Math.abs(turn(around(m.dest), around(dest)));
        angle = Math.min(angle, apart);
        if (apart < Math.PI / 4) crowd++;
        if (map.distance(m.at, dest) < 8) friendly++;
      }
      const y = map.pos[dest * 3 + 1];
      this.inputs.set(
        [
          order === STAY ? 1 : 0,
          order === CONTINUE ? 1 : 0,
          order === RUN ? 1 : 0,
          order === COVERED ? 1 : 0,
          order === QUIET ? 1 : 0,
          order === GRENADE ? 1 : 0,
          stance,
          seconds / 10,
          Math.min(3, danger / 2),
          climbs,
          past,
          Math.min(2, risk[0][dest]) * 2,
          Math.min(2, risk[stance][dest]) * 2,
          view * 2,
          view * mass * 2,
          fresh * mass * 2,
          later * mass * 2,
          check * mass,
          (distance * mass) / 10,
          (y - here) / 5,
          (y - center.y) / 5,
          _v.fromArray(map.pos, dest * 3).distanceTo(center) / 25,
          close / 9,
          angle / Math.PI,
          friendly / 3,
          heat(dest),
          blast(dest),
          map.open[dest] * 4,
          map.inside[dest],
          crowd / 3,
          fire === HOLD ? 1 : 0,
          fire === AIMED ? 1 : 0,
          fire === SPRAY ? 1 : 0,
        ],
        i * OPTION
      );
    });

    const moving = agent.travel.hasMoveTarget;
    let seers = 0,
      nearest = 12;
    for (const m of mates) {
      seers += seeing(m.agent);
      nearest = Math.min(nearest, map.travel(m.at, origin));
    }
    this.context.set([
      agent.health / 100,
      agent.grenade.held ? 0.5 : 0,
      0, // bandages: only the player has them
      agent.crouch ? 1 : 0,
      moving ? 1 : 0,
      0, // on a ladder nobody decides
      seeing(agent),
      seeing(agent) / 3,
      Math.min(COMBAT.suppressMax, agent.suppression),
      Math.exp(-mind.hurtAge / 3),
      Math.min(2, risk[0][origin]) * 2,
      Math.min(2, risk[1][origin]) * 2,
      Math.exp(-this.contactAge / 4),
      Math.min(1.5, this.contactAge / 30),
      this.spread / 15,
      (center.y - here) / 5,
      _v.fromArray(map.pos, origin * 3).distanceTo(center) / 30,
      here / 7,
      map.inside[origin],
      mates.length / 3,
      this.size / 4,
      seers / 3,
      nearest / 12,
      (this.size - 1 - mates.length) / 3,
      0.25, // one player, alive
      Math.min(1, (this.clock - this.started) / LONG_FIGHT),
      blast(origin),
      agent.rifle.ammo / COMBAT.magSize,
      agent.animator.reloading ? 1 : 0,
      mind.care,
      mind.haste,
    ]);
  }
}
const _v = new THREE.Vector3();
const _sectors = new Float32Array(12);
