import { Vector3 } from 'three';

import { isPlayerActor } from '../../core/guards.ts';
import { n3, numberField, stringField, vec } from '../diagnostic-values.ts';

function entityId(entity: unknown): string | null {
  if (isPlayerActor(entity)) return 'player';
  const id = numberField(entity, 'id');
  return id === null ? stringField(entity, 'name') : `ai:${id}`;
}

/** Runtime twin of the format's EntityField. */
const ENTITY_FIELDS: ReadonlySet<string> = new Set(['actor', 'shooter', 'target', 'source']);

function recordField(key: string, value: unknown): unknown {
  if (value == null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return n3(value);
  if (value instanceof Vector3) return vec(value);
  if (key === 'weapon') return stringField(value, 'id');
  if (key === 'spread') return { ...value }; // Radians: too small to round.
  if (ENTITY_FIELDS.has(key)) return entityId(value);
  // Plain data only: following a game object would copy half the engine.
  return Object.getPrototypeOf(value) === Object.prototype ? recordPayload(value) : undefined;
}

/** Copy an event's pooled payload: entities and weapons become ids, and vectors rounded triples. */
export function recordPayload(payload: object): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    const recorded = recordField(key, value);
    if (recorded !== undefined) data[key] = recorded;
  }
  return data;
}
