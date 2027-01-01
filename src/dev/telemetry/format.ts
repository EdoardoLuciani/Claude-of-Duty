/** What a telemetry archive holds: one `run-<n>.json` per run, and a picture per mark. Raise
 * TELEMETRY_FORMAT when a change would mislead a reader of older files. */
import type { Vector3 } from 'three';

import type { RuntimeConfig } from '../../core/config.ts';
import type { EngineEventMap, EngineEventName } from '../../core/events.ts';
import type { RecordedVector } from '../diagnostic-values.ts';

export const TELEMETRY_FORMAT = 1;

/** Every event worth a row. A kill is the `damage:dealt` with `killed` set. */
export const TELEMETRY_EVENTS = [
  'weapon:reload',
  'shot:fired',
  'shot:resolved',
  'grenade:throw',
  'radio:strike',
  'explosion',
  'damage:dealt',
  'damage:taken',
  'actor:spawn',
  'ai:bark',
  'wave:start',
  'wave:complete',
  'score:change',
  'market:open',
  'market:close',
  'market:purchase',
  'ammo:pickup',
  'intel:secured',
  'player:state',
  'player:jump',
  'player:mantle',
  'player:land',
  'player:footstep',
  'player:death',
  'player:respawn',
  'player:heal',
  'hud:heard',
  'hud:search',
  'game:restart',
  'engine:error',
] as const satisfies readonly EngineEventName[];

/** Seconds since the run began: `t` stops with the game, `raw` does not. */
export interface TelemetryStamp {
  t: number | null;
  raw: number | null;
  frame: number;
}

/** `player`, `ai:<id>`, or null for nobody. */
type RecordedEntity = string | null;
/** Payload fields that hold an actor. */
export const ENTITY_FIELDS = ['actor', 'shooter', 'target', 'source'] as const;
type RecordedField<Key, Value> = Key extends (typeof ENTITY_FIELDS)[number]
  ? RecordedEntity
  : Key extends 'weapon'
    ? string | null
    : Value extends Vector3
      ? RecordedVector
      : Value;
/** Follows the game's own payloads, so renaming a field there breaks its readers at compile time. */
export type TelemetryEvent = {
  [Type in (typeof TELEMETRY_EVENTS)[number]]: TelemetryStamp & {
    type: Type;
    data: {
      [Key in keyof EngineEventMap[Type]]: RecordedField<Key, EngineEventMap[Type][Key]>;
    };
  };
}[(typeof TELEMETRY_EVENTS)[number]];

export interface PlayerSample extends TelemetryStamp {
  position: RecordedVector;
  eye: RecordedVector;
  velocity: RecordedVector;
  yaw: number | null;
  pitch: number | null;
  fov: number | null;
  state: string;
  stance: string;
  grounded: boolean;
  sprinting: boolean;
  sliding: boolean;
  mantling: boolean;
  health: number | null;
  armour: number | null;
  suppression: number | null;
  dead: boolean;
  bandages: number;
  healing: boolean;
  healProgress: number | null;
  weapon: string | null;
  mode: string;
  ammo: number;
  reserve: number;
  reloading: boolean;
  ads: boolean;
  grenades: number;
  actions: string[];
  move: [number | null, number | null];
  look: [number | null, number | null];
  wave: number;
  remaining: number;
  incoming: boolean;
  score: number;
  kills: number;
  marketOpen: boolean;
  credits: number;
  dt: number | null;
  scale: number | null;
}

/** What any soldier has, whatever decides for it. */
interface SoldierSample {
  id: number;
  variant: string;
  squad: number | null;
  position: RecordedVector;
  velocity: RecordedVector;
  yaw: number | null;
  speed: number | null;
  stance: 'stand' | 'crouch';
  health: number | null;
  suppression: number | null;
  rounds: number;
  reloading: boolean;
  state: string;
  hasTarget: boolean;
  targetVisible: boolean;
  lastKnown: RecordedVector;
  lastKnownAge: number | null;
  /** Why it is not firing, or null. */
  fireBlock: string | null;
  cover: RecordedVector | null;
  moveTarget: RecordedVector | null;
  /** Shown to the player on the minimap. */
  onMinimap: boolean;
  /** Internals of the scripted AI, without nulls and only in the sample where they changed. */
  detail?: Record<string, unknown>;
}

interface SquadSample {
  id: number;
  alive: number;
  intent: string;
  why: string;
  contactAge: number | null;
  planted: boolean;
  wrapper: number | null;
  flanker: number | null;
}

export interface EnemySample extends TelemetryStamp {
  enemies: SoldierSample[];
  squads: SquadSample[];
}

/** An F7 mark, with the map around it; see map-probe.ts. */
export interface TelemetryMark extends Record<string, unknown>, TelemetryStamp {
  note: string;
  screenshot: string | null;
}

export interface TelemetryMeta {
  format: number;
  /** From 1, in the order played since the page loaded. */
  run: number;
  startedAt: string;
  /** Commit, and a hash of the uncommitted changes when there were any. */
  revision: string;
  path: string;
  mode: RuntimeConfig['mode'];
  quality: string;
  viewport: [number, number];
  userAgent: string;
  playerHz: number;
  enemyHz: number;
  /** Content hash of every model and sound loaded, by path. */
  assets: Record<string, string>;
  /** The tuning constants in effect, by subsystem. */
  tuning: Record<string, unknown>;
}

export interface TelemetrySummary {
  duration: number | null;
  /** The last wave that started. */
  wave: number;
  kills: number;
  /** `playing` when exported before the run was over. */
  end: 'death' | 'restart' | 'error' | 'playing';
}

export interface TelemetryRun {
  meta: TelemetryMeta;
  summary: TelemetrySummary;
  playerSamples: PlayerSample[];
  enemySamples: EnemySample[];
  events: TelemetryEvent[];
  marks: TelemetryMark[];
}
