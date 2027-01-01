import type { Vector3 } from 'three';

import type { ExplosionKind } from '../audio/explosions.ts';
import type { SurfaceName } from '../physics/surfaces.ts';
import type { PlayerState } from '../player/index.ts';
import type { PlayerStance } from '../player/tuning.ts';
import type { AttachmentConfig, MuzzleGas } from '../weapons/attachment-rules.ts';
import type { AmmoPack, WeaponClass, WeaponId } from '../weapons/defs.ts';

/** Gameplay and AI identities are closed; compact descriptors must identify a weapon. */
type EventWeaponId = WeaponId | 'ai_rifle';
interface EventWeaponDescriptor {
  id: EventWeaponId;
  class?: WeaponClass;
  audio?: string;
  muzzleGas?: MuzzleGas;
  reportRange?: number;
  crackRange?: number;
  crackLead?: number;
}
export type EventWeapon = EventWeaponId | EventWeaponDescriptor | null;
/** Mechanical beats also cover post-shot manual actions; end is hand settle only. */
export type ReloadPhase =
  'start' | 'magout' | 'magin' | 'end' | 'shellin' | 'pump' | 'charge' | 'boltopen' | 'boltclose';

/** Footstep cadence; land is the touchdown after a drop. */
export type Gait = 'walk' | 'run' | 'crouch' | 'land';

/** Spoken tactical intents currently backed by local recordings; grenade means our throw. */
export type AiCalloutKind = 'spot' | 'reload' | 'grenade';

export interface EngineError {
  system: string;
  method: string;
  message: string;
}
/** Who and what hurt an actor. `shot` is the round's, throw's or strike's own id, so an effect can
 * be traced to the `shot:fired`, `grenade:throw` or `radio:strike` behind it. */
export interface DamageCause {
  source?: unknown;
  weapon?: EventWeapon | ExplosionKind;
  shot?: number;
}
/** Actor handles are intentionally opaque: receivers own identity/health checks. */
interface DamageDealtEvent extends DamageCause {
  target: unknown;
  amount: number;
  headshot?: boolean;
  killed?: boolean;
  point?: Vector3;
  part?: string | null;
  incident?: Vector3;
  from?: Vector3;
}
export interface BulletSegmentEvent {
  from: Vector3;
  to: Vector3;
  shooter: unknown;
  shot: number;
  weapon: EventWeapon;
  speed: number;
}
interface BulletImpactEvent {
  point: Vector3;
  normal: Vector3;
  surface: SurfaceName;
  incident: Vector3;
  damage: number;
  exit: boolean;
  shooter?: unknown;
  shot?: number;
  actor?: unknown;
  part?: unknown;
}
export interface EngineEventMap {
  'weapon:fire': {
    actor: unknown;
    weapon: EventWeapon;
    origin: Vector3;
    dir: Vector3;
  };
  'weapon:reload': {
    weapon: EventWeapon;
    phase: ReloadPhase;
    actor?: unknown;
    /** Where an enemy reloads; the player's own reload is in their hands. */
    position?: Vector3;
  };
  'weapon:shell': {
    position: Vector3;
    velocity: Vector3;
    actor?: unknown;
    weapon?: EventWeapon;
    caseLen?: number;
    caseRadius?: number;
    spin?: number;
  };
  'bullet:impact': BulletImpactEvent;
  'bullet:segment': BulletSegmentEvent;
  /** Telemetry: the state a trigger pull was decided in, once however many pellets it sends.
   * A soldier's round lands at once, so what it did is published just before this. */
  'shot:fired': {
    shot: number;
    shooter: unknown;
    weapon: EventWeapon;
    from: Vector3;
    /** Toward the point aimed at, then where the gun really pointed, before spread. */
    aim: Vector3;
    bore: Vector3;
    /** Known for AI shooters only. */
    targetAt: Vector3 | null;
    targetVisible: boolean | null;
    speed: number;
    stance: PlayerStance;
    /** Left in the gun afterwards. */
    rounds: number;
    /** What widened the shot, in radians by cause; the sum is the spread used. */
    spread: Readonly<Record<string, number>>;
  };
  'shot:resolved': {
    shooter: unknown;
    weapon: EventWeapon;
    from: Vector3;
    to: Vector3;
    result: string;
    target: unknown;
    part: unknown;
    damage: number;
    pellet?: number;
    shot: number;
    stopReason: string;
  };
  'damage:dealt': DamageDealtEvent;
  'damage:taken': DamageCause & {
    amount: number;
    from: Vector3;
    health: number;
    direction: number;
    armourAbsorbed: number;
    armour: number;
    plateBreak: boolean;
  };
  'actor:spawn': { actor: unknown; variant: string; squad: number; position: Vector3 };
  'actor:death': { actor: unknown; point: Vector3; impulse: Vector3 };
  'wave:start': { wave: number; enemies: number; squads: number; perSquad: number };
  'wave:complete': { wave: number; nextWave: number; delay: number };
  'score:change': { score: number; delta: number; reason: string; kills: number };
  'market:open': { wave: number };
  'market:close': Record<string, never>;
  /** `credits` is what remains; `config` is a gun's build. */
  'market:purchase': {
    item: string;
    cost: number;
    credits: number;
    config: AttachmentConfig | null;
  };
  'player:land': { velocity: number; surface: SurfaceName; position: Vector3 };
  'player:footstep': {
    position: Vector3;
    surface: SurfaceName;
    running: boolean;
    stance: PlayerStance;
  };
  'ai:footstep': {
    position: Vector3;
    surface: SurfaceName;
    gait: Gait;
  };
  /** position is the actor's retained position; voice is its immutable, sequential ID. */
  'ai:bark': { kind: AiCalloutKind; position: Vector3; voice: number };
  'player:state': {
    stance: PlayerStance;
    sprinting: boolean;
    sliding: boolean;
    ads: boolean;
    state: PlayerState;
    grounded: boolean;
    mantling: boolean;
  };
  'player:jump': { position: Vector3 };
  'player:mantle': { kind: string; height: number };
  'player:death': DamageCause & { position: Vector3; from: Vector3 | null; amount: number };
  'player:respawn': { position: Vector3 };
  'player:heal': {
    phase: 'start' | 'cancel' | 'complete';
    amount: number;
    health: number;
    bandages: number;
    reason: string;
  };
  'player:health': { fraction: number };
  'player:heartbeat': { strength: number };
  'ammo:pickup': {
    amount: number;
    pack: AmmoPack;
    replacedSpare: boolean;
    weapon: EventWeapon;
    position: Vector3;
  };
  'intel:available': { count: number };
  'intel:noise': { position: Vector3; loudness: number };
  'intel:operation': { active: boolean; position: Vector3 };
  'intel:spark': { position: Vector3 };
  'intel:secured': {
    id: string;
    position: Vector3;
    credits: number;
  };
  'hud:heard': { bearing: number };
  /** `building` is the minimap code of the one nearest the survivor. */
  'hud:search': { bearing: number; building: string; remaining: number };
  'game:restart': { source?: string };
  'radio:strike': { position: Vector3; source: unknown; shot: number };
  'grenade:throw': { source: unknown; shot: number; position: Vector3; velocity: Vector3 };
  explosion: {
    /** Recorded ordnance identity. */
    kind: ExplosionKind;
    /** Of the throw or strike that caused it. */
    shot: number;
    position: Vector3;
    radius: number;
    damage: number;
    source?: unknown;
  };
  'engine:error': EngineError;
  'ui:pause': { paused: boolean };
}
export type EngineEventName = keyof EngineEventMap;
