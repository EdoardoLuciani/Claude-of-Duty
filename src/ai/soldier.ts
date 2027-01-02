/** A soldier. The network holds the controls and sees only what is listed in `look`; the game and
 * training (tools/train.ts) run this same code. Difficulty is REACTION, RIFLE.spread and
 * RIFLE.damage; retrain after changing anything here. */
import * as THREE from 'three';

import type { AiCalloutKind } from '../core/events.ts';
import { clamp, wrapAngle } from '../core/math.ts';
import type { EventBus } from '../core/registry.ts';
import type { Rng } from '../core/rng.ts';
import type { Collider, PhysicsSystem } from '../physics/index.ts';
import { type Motion, Puppet } from '../soldiers/puppet.ts';
import { BASE_ATTACHMENTS, buildDef } from '../weapons/attachment-rules.ts';
import { BODY, type Grid } from './grid.ts';
import { CONTROLS, type Net } from './net.ts';

const SIGHT = 80;
/** Metres the enemy's steps carry, run or not. */
export const STEPS = { run: 24, walk: 11 } as const;
/** Cosine of how far off their gaze a soldier sees. */
const CONE = 0.5;
/** Seconds from seeing someone to shooting, and more for each metre. */
export const REACTION = { least: 0.3, perMetre: 0.0075 } as const;
/** Seconds their aim trails whoever they follow. */
const TRAIL = 0.1;
/** Metres a sound from the edge of earshot is misplaced by; closer ones by less. */
const MISHEARD = 8;
export const RIFLE = {
  damage: 17,
  /** Rounds a second, rounds in a magazine, and seconds to change it. */
  rate: 10.5,
  magazine: 30,
  reload: 2.35,
  /** Aim error of a steady rifle, 1-sigma radians. */
  spread: 0.004,
  /** What a shot adds, and each metre a second of moving; it fades over `settle` seconds. */
  kick: 0.006,
  sway: 0.0145,
  settle: 0.4,
} as const;
const DRAG = buildDef('rifle', BASE_ATTACHMENTS).dragK;
const RUN = 4.4;
const SNEAK = 2.2;
/** How fast they change pace, m/s², and turn, rad/s. */
const TRACTION = 16;
const TURN = 6;
/** Seconds between decisions. */
const THINK = 0.2;
/** Radians each choice of the second control turns. */
const TURNS = [0, 0.4, -0.4, 1.2, -1.2];
const EYES = { stand: 1.6, crouch: 1.22 };
const THROW_SPEED = 24;
/** How far off a soldier can tell that nobody hides somewhere, and for how many seconds it counts. */
const SEARCH = 25;
const STALE = 45;
const RAYS = 16;
const RAY = 20;
export const INPUTS: number = RAYS * 2 + 33;

const HITBOXES: [part: string, from: string, to: string, radius: number, damage: number][] = [
  ['head', 'Head', 'HeadTop', 0.098, 4],
  ['torso', 'Spine1', 'Neck', 0.185, 1],
  ['torso', 'Hips', 'Spine1', 0.175, 0.9],
  ['arm', 'UpperArmR', 'HandR', 0.072, 0.65],
  ['arm', 'UpperArmL', 'HandL', 0.072, 0.65],
  ['leg', 'UpLegR', 'FootR', 0.105, 0.7],
  ['leg', 'UpLegL', 'FootL', 0.105, 0.7],
];
const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _dir = new THREE.Vector3();

/** Anyone soldiers fight. */
export interface Foe {
  readonly alive: boolean;
  readonly position: THREE.Vector3;
  /** A point of the body to look and shoot at, chest first, then higher. */
  target(sample: number, out: THREE.Vector3): THREE.Vector3;
}
/** A grenade in the air or on the ground. */
interface Danger {
  body: { position: THREE.Vector3 };
  fuse: number;
}
/** Everything a soldier touches. */
export interface Field {
  phys: PhysicsSystem;
  events: EventBus;
  grid: Grid;
  grenades: readonly Danger[];
  /** Whether smoke or dust hides two points from each other. */
  hidden(from: THREE.Vector3, to: THREE.Vector3): boolean;
  toss(soldier: Soldier, from: THREE.Vector3, velocity: THREE.Vector3): void;
}

/** What soldiers share: where the enemy was last seen or heard, and where nobody has looked. */
export class Squad {
  members: Soldier[] = [];
  readonly last = new THREE.Vector3();
  /** Seconds since `last`, or Infinity when nothing is known. */
  age = Infinity;
  /** Seconds since any of them noticed the enemy. */
  calm = Infinity;
  /** Steps from everywhere to `last`, or to the nearest ground not visited lately. */
  readonly steps: Int32Array;
  /** When each block was last looked at. */
  private readonly seen: Float64Array;
  private clock = 0;
  private wait = 0;

  constructor(
    readonly field: Field,
    readonly foes: readonly Foe[]
  ) {
    this.steps = new Int32Array(field.grid.size);
    this.seen = new Float64Array(field.grid.blocks).fill(-Infinity);
  }

  learn(at: THREE.Vector3): void {
    this.last.copy(at);
    this.age = 0;
  }
  /** A noise that carries `loudness` metres; whoever is closest places it best. */
  hear(at: THREE.Vector3, loudness: number, rng: Rng): void {
    let away = Infinity;
    for (const { alive, position } of this.members)
      if (alive) away = Math.min(away, position.distanceTo(at));
    // What is heard adds nothing to what was just seen.
    if (away > loudness || this.age < 1) return;
    const off = (MISHEARD * away) / loudness;
    this.learn(_a.set(at.x + rng.gauss() * off, at.y, at.z + rng.gauss() * off));
  }

  update(dt: number): void {
    this.clock += dt;
    this.age += dt;
    this.calm += dt;
    if ((this.wait -= dt) > 0) return;
    this.wait = 1;
    const { grid } = this.field,
      { seen, clock } = this,
      cells: number[] = [];
    for (const soldier of this.members) {
      const { alive, position } = soldier;
      if (!alive) continue;
      const cell = grid.cell(position);
      if (cell >= 0) {
        cells.push(cell);
        seen[grid.block[cell]] = clock;
      }
      for (const [b, middle] of grid.middle.entries())
        if (clock - seen[b] > 2 && soldier.views(grid.point(middle, _b).add(UP), SEARCH))
          seen[b] = clock;
      // Nobody there any more.
      if (this.age > 1 && position.distanceTo(this.last) < 2.5) this.age = Infinity;
    }
    const goal = this.age < Infinity ? grid.cell(this.last, 12) : -1;
    grid.spread(
      goal < 0 ? grid.middle.filter((_, b): boolean => clock - seen[b] > STALE) : [goal],
      cells,
      this.steps
    );
  }
}

let ids = 0;
export class Soldier implements Foe {
  readonly id: number = ++ids;
  readonly puppet: Puppet;
  readonly controller: ReturnType<PhysicsSystem['createCharacter']>;
  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();
  health = 100;
  alive = true;
  crouch = false;
  speed = 0;
  /** What the network chose for each control. */
  readonly picks = new Uint8Array(CONTROLS.length);
  readonly inputs = new Float32Array(INPUTS);
  /** Someone is in view, for how long, and long enough to shoot at. */
  seeing: Foe | null = null;
  looked = 0;
  ready = false;
  readonly aim = new THREE.Vector3();
  rounds: number = RIFLE.magazine;
  reloading = 0;
  grenades = 1;
  /** How far off the rifle is, beyond a steady one. */
  shake = 0;
  hurtAge = Infinity;
  /** Aim error and damage of this one's rifle, against a soldier's. Training varies its opponent;
   * one without any power passes through the player. */
  skill = 1;
  power = 1;
  /** Decides in place of the network, for posed shots. */
  script: ((soldier: Soldier) => void) | null = null;
  private yawGoal: number;
  private cooldown = 0;
  private winding = 0;
  private sinceThink: number;
  private readonly boxes: Collider[];

  constructor(
    readonly squad: Squad,
    readonly net: Net,
    readonly rng: Rng,
    motion: Motion,
    at: THREE.Vector3,
    public yaw: number,
    readonly scale = 1
  ) {
    const { phys } = squad.field;
    this.puppet = new Puppet(motion);
    this.puppet.root.scale.setScalar(scale);
    this.position.copy(at);
    this.yawGoal = yaw;
    this.sinceThink = rng.float() * THINK;
    this.controller = phys.createCharacter({ ...BODY, position: at });
    this.boxes = HITBOXES.map(([part, , , radius, damageScale]): Collider =>
      phys.addCollider({
        layer: phys.LAYER.ACTOR,
        surface: 'flesh',
        owner: this,
        part,
        radius: radius * scale,
        damageScale,
      })
    );
    squad.members.push(this);
    this.show(0);
  }

  get throwing(): boolean {
    return this.winding > 0;
  }
  eye(out: THREE.Vector3): THREE.Vector3 {
    return out
      .copy(this.position)
      .setY(this.position.y + (this.crouch ? EYES.crouch : EYES.stand) * this.scale);
  }
  target(sample: number, out: THREE.Vector3): THREE.Vector3 {
    return this.puppet.joint(['Spine2', 'Head', 'Neck'][sample], out);
  }

  update(dt: number): void {
    if (!this.alive || dt <= 0) return;
    this.hurtAge += dt;
    this.watch(dt);
    if ((this.sinceThink += dt) >= THINK) {
      this.sinceThink %= THINK;
      if (this.script) this.script(this);
      else this.think();
    }
    this.move(dt);
    this.shoot(dt);
    this.show(dt);
    // Under the map nobody could finish the wave.
    if (this.position.y < -5) this.die(this.position, UP, 0);
  }

  /** Whether a point within `range` metres is in front of them, with nothing in between. */
  views(at: THREE.Vector3, range: number): boolean {
    const { phys, hidden } = this.squad.field,
      eye = this.eye(_a),
      away = at.distanceTo(eye),
      facing = Math.sin(this.yaw) * (at.x - eye.x) + Math.cos(this.yaw) * (at.z - eye.z);
    return (
      away < range &&
      facing > CONE * away &&
      !hidden(eye, at) &&
      phys.lineOfSight(eye, at, phys.MASK.SIGHT)
    );
  }

  private watch(dt: number): void {
    const before = this.seeing;
    this.seeing = null;
    let nearest = SIGHT;
    for (const foe of this.squad.foes)
      for (let sample = 0; foe.alive && sample < 3; sample++) {
        const at = foe.target(sample, _b);
        if (!this.views(at, nearest)) continue;
        nearest = at.distanceTo(this.eye(_a));
        this.seeing = foe;
        this.squad.learn(at);
        if (before === foe) this.aim.lerp(at, 1 - Math.exp(-dt / TRAIL));
        else this.aim.copy(at);
        break;
      }
    const enough = REACTION.least + nearest * REACTION.perMetre;
    // A glimpse wears off as slowly as it built up.
    this.looked = this.seeing ? Math.min(enough, this.looked + dt) : Math.max(0, this.looked - dt);
    this.ready = !!this.seeing && this.looked >= enough;
    if (!this.ready) return;
    if (this.squad.calm > 10) this.bark('spot');
    this.squad.calm = 0;
  }
  private bark(kind: AiCalloutKind): void {
    this.squad.field.events.emit('ai:bark', { kind, position: this.position, voice: this.id });
  }

  private think(): void {
    this.look();
    const { net, picks } = this;
    net.run(this.inputs, this.grenades > 0 && this.squad.age < 10 && !this.reloading);
    net.draw(this.rng, picks);
    this.crouch = picks[2] === 1;
    this.yawGoal = wrapAngle(this.yaw + TURNS[picks[1]]);
    if (picks[4] && this.grenades && !this.throwing) {
      this.grenades--;
      this.winding = this.puppet.release;
      this.puppet.play('throw');
      this.bark('grenade');
    }
  }

  /** Everything the network knows, in a soldier's own directions: ahead, left and up. */
  look(): void {
    const { inputs, position, squad, yaw } = this,
      { field } = squad,
      { phys, grid } = field,
      sin = Math.sin(yaw),
      cos = Math.cos(yaw);
    let n = 0;
    const put = (...values: number[]): void => {
        for (const v of values) inputs[n++] = v;
      },
      /** A direction, and how far that is, nearby distances counting most. */
      toward = (at: THREE.Vector3): void => {
        const dx = at.x - position.x,
          dz = at.z - position.z,
          away = Math.hypot(dx, dz) || 1e-6;
        put((dx * sin + dz * cos) / away, (dx * cos - dz * sin) / away);
        put(Math.min(1.5, Math.sqrt(away / 40)), clamp((at.y - position.y) / 6, -1.5, 1.5));
      };
    for (const height of [0.6, 1.5])
      for (let i = 0; i < RAYS; i++) {
        const way = yaw + (i / RAYS) * Math.PI * 2,
          { x, y, z } = position;
        const hit = phys.raycastCoords(
          x,
          y + height,
          z,
          Math.sin(way),
          0,
          Math.cos(way),
          RAY,
          phys.MASK.SIGHT
        );
        put(hit.hit ? Math.sqrt(hit.distance / RAY) : 1);
      }
    put(this.health / 100, this.rounds / RIFLE.magazine, +(this.reloading > 0), this.grenades);
    put(+this.crouch, Math.min(1, this.shake / 0.064), Math.exp(-this.hurtAge));
    put((this.velocity.x * sin + this.velocity.z * cos) / RUN);
    put((this.velocity.x * cos - this.velocity.z * sin) / RUN);
    put(+!!this.seeing, +this.ready);
    // The enemy, and whether the place they were last at is in view.
    if (squad.age < Infinity) {
      toward(squad.last);
      put(Math.exp(-squad.age / 4), +phys.lineOfSight(this.eye(_a), squad.last, phys.MASK.SIGHT));
    } else put(0, 0, 0, 0, 0, 0);
    // The way to walk there, or to somewhere nobody has looked.
    const cell = grid.cell(position);
    if (cell >= 0 && squad.steps[cell] > 0) {
      toward(grid.point(grid.ahead(cell, squad.steps), _a));
      inputs[n - 2] = Math.min(1.5, Math.sqrt(squad.steps[cell] / 100));
    } else put(0, 0, 0, 0);
    // The closest teammate, and how many are left.
    let mate: Soldier | null = null,
      mates = 0,
      least = Infinity;
    for (const m of squad.members) {
      if (m === this || !m.alive) continue;
      mates++;
      const away = m.position.distanceTo(position);
      if (away < least) [mate, least] = [m, away];
    }
    if (mate) {
      toward(mate.position);
      put(+!!mate.seeing);
    } else put(0, 0, 0, 0, 0);
    put(mates / 5, squad.foes.filter((f): boolean => f.alive).length / 5);
    // The closest grenade in view.
    let danger: Danger | null = null;
    least = 15;
    for (const g of field.grenades) {
      const away = g.body.position.distanceTo(position);
      if (away < least && phys.lineOfSight(this.eye(_a), g.body.position, phys.MASK.SIGHT))
        [danger, least] = [g, away];
    }
    if (danger) {
      toward(danger.body.position);
      put(danger.fuse / 3.5);
    } else put(0, 0, 0, 0, 0);
    if (n !== INPUTS) throw new Error(`[ai] ${n} inputs, not ${INPUTS}`);
  }

  private move(dt: number): void {
    const { controller, velocity, position, seeing, aim, picks } = this;
    const face = seeing ? Math.atan2(aim.x - position.x, aim.z - position.z) : this.yawGoal;
    this.yaw = wrapAngle(this.yaw + clamp(wrapAngle(face - this.yaw), -TURN * dt, TURN * dt));
    const way = this.yaw + ((picks[0] - 1) * Math.PI) / 4,
      pace = picks[0] ? (this.crouch ? SNEAK : RUN) : 0;
    _dir.set(Math.sin(way) * pace - velocity.x, 0, Math.cos(way) * pace - velocity.z);
    velocity.add(_dir.clampLength(0, TRACTION * dt));
    velocity.y = controller.grounded ? 0 : velocity.y + this.squad.field.phys.gravity * dt;
    Object.assign(controller.velocity, { x: velocity.x, y: velocity.y, z: velocity.z });
    const { x, z } = position;
    _dir.copy(velocity).multiplyScalar(dt);
    for (const others of [this.squad.members, this.squad.foes])
      for (const other of others) {
        if (other === this || !other.alive) continue;
        _b.subVectors(position, other.position);
        const overlap = 2 * BODY.radius - Math.hypot(_b.x, _b.z);
        // Half a push each, and only from somebody on the same floor.
        if (overlap > 0 && Math.abs(_b.y) < BODY.height)
          _dir.add(_b.setY(0).setLength(overlap / 2));
      }
    // Pressed down a little, so they follow stairs.
    controller.move(_dir.x, _dir.y - dt, _dir.z);
    position.copy(controller.position);
    velocity.x = (position.x - x) / dt;
    velocity.z = (position.z - z) / dt;
    this.speed = Math.hypot(velocity.x, velocity.z);
  }

  private shoot(dt: number): void {
    this.shake = Math.max(this.speed * RIFLE.sway, this.shake * Math.exp(-dt / RIFLE.settle));
    this.cooldown = Math.max(-dt, this.cooldown - dt);
    if (this.throwing && (this.winding -= dt) <= 0) this.toss();
    if (this.reloading > 0) {
      this.reloading -= dt;
      if (this.reloading <= 0) [this.reloading, this.rounds] = [0, RIFLE.magazine];
      return;
    }
    const { events } = this.squad.field,
      { position } = this;
    if (!this.rounds) {
      this.reloading = RIFLE.reload;
      this.puppet.play('reload', RIFLE.reload);
      events.emit('weapon:reload', { weapon: 'ai_rifle', phase: 'start', actor: this, position });
      this.bark('reload');
      return;
    }
    const off = wrapAngle(Math.atan2(this.aim.x - position.x, this.aim.z - position.z) - this.yaw);
    if (!this.picks[3] || !this.ready || this.throwing || Math.abs(off) > 0.17) return;
    while (this.cooldown <= 0 && this.rounds && this.fire()) this.cooldown += 1 / RIFLE.rate;
  }

  /** One round from the eye, so whoever is in view can be hit. Never through a teammate. */
  private fire(): boolean {
    const { phys, events } = this.squad.field,
      origin = this.eye(new THREE.Vector3()),
      spread = (RIFLE.spread + this.shake) * this.skill,
      dir = _dir.subVectors(this.aim, origin).normalize();
    dir.x += this.rng.gauss() * spread;
    dir.y += this.rng.gauss() * spread;
    dir.z += this.rng.gauss() * spread;
    const shot = phys.fireBullet({
      origin,
      dir: dir.normalize(),
      shooter: this,
      weapon: 'ai_rifle',
      damage: RIFLE.damage * this.power,
      penetration: 0.9,
      maxDist: 200,
      dragK: DRAG,
      speed: 800,
      mask: this.power ? phys.MASK.BULLET : phys.MASK.BULLET & ~phys.LAYER.PLAYER,
    });
    if (shot.impacts.some(({ actor }): boolean => this.squad.members.some((m) => m === actor)))
      return false;
    this.rounds--;
    this.shake += RIFLE.kick;
    this.puppet.play('fire');
    events.emit('weapon:fire', {
      actor: this,
      weapon: 'ai_rifle',
      origin: this.puppet.point('muzzle', _b),
      dir,
    });
    const velocity = new THREE.Vector3(dir.z, 0.55, -dir.x)
      .multiplyScalar(2.1)
      .addScaledVector(dir, -0.6);
    events.emit('weapon:shell', { position: this.puppet.point('ejection', _b), velocity });
    phys.publishBullet(shot);
    this.record(shot, origin);
    return true;
  }
  private record(shot: ReturnType<PhysicsSystem['fireBullet']>, from: THREE.Vector3): void {
    const { events } = this.squad.field,
      { aim, speed, rounds, shake } = this,
      way = new THREE.Vector3().subVectors(aim, from).normalize(),
      hit = shot.impacts.find((i): boolean => !i.exit && !!i.actor) ?? shot.impacts.at(0);
    events.emit('shot:fired', {
      shot: shot.shot,
      shooter: this,
      weapon: 'ai_rifle',
      from,
      aim: way,
      bore: way,
      targetAt: aim,
      targetVisible: true,
      speed,
      stance: this.crouch ? 'crouch' : 'stand',
      rounds,
      spread: { steady: RIFLE.spread, shake },
    });
    events.emit('shot:resolved', {
      shooter: this,
      weapon: 'ai_rifle',
      from,
      to: hit?.point ?? shot.end,
      result: hit ? 'impact' : 'range',
      target: hit?.actor ?? null,
      part: hit?.part ?? null,
      damage: hit?.amount ?? 0,
      shot: shot.shot,
      stopReason: shot.stopReason,
    });
  }

  /** At 45 degrees, just hard enough to come down on the last known place. */
  private toss(): void {
    const { field, last } = this.squad,
      from = this.puppet.joint('HandL', new THREE.Vector3()),
      way = new THREE.Vector3(last.x - from.x, 0, last.z - from.z),
      away = way.length(),
      // `last` is a chest: aim for the feet.
      climb = Math.min(away * 0.9, last.y - 1.2 - from.y),
      speed = Math.sqrt((-field.phys.gravity * away * away) / (away - climb));
    this.winding = 0;
    way.setY(away).normalize().multiplyScalar(Math.min(THROW_SPEED, speed));
    field.toss(this, from, way);
  }

  private show(dt: number): void {
    const { puppet, position, yaw, velocity, aim } = this,
      sin = Math.sin(yaw),
      cos = Math.cos(yaw),
      known = this.seeing ? aim : this.squad.age < 10 ? this.squad.last : null,
      eye = this.eye(_a);
    puppet.root.position.copy(position);
    puppet.root.rotation.y = yaw;
    puppet.pose(dt, {
      ahead: velocity.x * sin + velocity.z * cos,
      left: velocity.x * cos - velocity.z * sin,
      crouch: this.crouch,
      pitch: known ? Math.atan2(known.y - eye.y, Math.hypot(known.x - eye.x, known.z - eye.z)) : 0,
      aiming: !!known || this.speed < 1,
    });
    if (puppet.footfall && this.controller.grounded)
      this.squad.field.events.emit('ai:footstep', {
        actor: this,
        position,
        surface: this.controller.groundSurfaceName,
        gait: this.crouch ? 'crouch' : 'run',
      });
    for (const [i, [, from, to]] of HITBOXES.entries()) {
      const a = puppet.joint(from, _a),
        b = puppet.joint(to, _b);
      this.boxes[i].setSegment(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }

  hurt(amount: number, at: THREE.Vector3, dir: THREE.Vector3): void {
    if (!this.alive) return;
    this.health -= amount;
    this.hurtAge = 0;
    if (this.health <= 0) this.die(at, dir, amount);
    else this.puppet.play('hit');
  }

  die(at: THREE.Vector3, dir: THREE.Vector3, amount: number): void {
    this.alive = false;
    this.leave();
    const impulse = _b
      .copy(dir)
      .normalize()
      .multiplyScalar(Math.min(3, 1 + amount * 0.02));
    this.squad.field.events.emit('actor:death', { actor: this, point: at, impulse });
  }
  /** Out of the collision world. */
  leave(): void {
    for (const box of this.boxes) this.squad.field.phys.removeCollider(box);
    this.boxes.length = 0;
  }
}

/** What a blast does to soldiers, through the events that credit a kill. */
export function blast(
  soldiers: readonly Soldier[],
  { phys, events }: Field,
  e: {
    position: THREE.Vector3;
    radius: number;
    damage: number;
    source?: unknown;
    kind: 'grenade' | 'bomb';
    shot: number;
  }
): void {
  for (const target of soldiers) {
    const near = 1 - target.position.distanceTo(e.position) / e.radius;
    if (!target.alive || near <= 0) continue;
    const point = target.eye(new THREE.Vector3()),
      amount = e.damage * near * near * phys.explosionExposure(e.position, target.position, point);
    if (amount <= 0) continue;
    const incident = new THREE.Vector3().subVectors(target.position, e.position).normalize();
    events.emit('damage:dealt', {
      target,
      amount,
      part: 'torso',
      point,
      incident,
      source: e.source,
      weapon: e.kind,
      shot: e.shot,
    });
  }
}
