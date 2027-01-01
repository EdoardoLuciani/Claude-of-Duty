import { Vector3 } from 'three';

import { isPlayerActor } from '../../core/guards.ts';
import { numberField, stringField, vec } from '../diagnostic-values.ts';
import { ENTITY_FIELDS } from './format.ts';

function entityId(entity: unknown): string | null {
  if (isPlayerActor(entity)) return 'player';
  const id = numberField(entity, 'id');
  return id === null ? stringField(entity, 'name') : `ai:${id}`;
}

const entityFields: ReadonlySet<string> = new Set(ENTITY_FIELDS);

function recordField(key: string, value: unknown): unknown {
  if (value == null || typeof value === 'string' || typeof value === 'boolean') return value;
  // Six digits, not decimals: spread is a few thousandths of a radian.
  if (typeof value === 'number')
    return Number.isFinite(value) ? Number(value.toPrecision(6)) : null;
  if (value instanceof Vector3) return vec(value);
  if (key === 'weapon') return stringField(value, 'id');
  if (entityFields.has(key)) return entityId(value);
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
