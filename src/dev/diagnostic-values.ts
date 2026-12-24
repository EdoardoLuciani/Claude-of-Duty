import type { Vector3Like } from 'three';

// Optional browser/renderer extensions and loaded metadata enter diagnostics as
// unknown. Keep absent measurements absent rather than manufacturing counters.
export function field(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined;
  return Reflect.get(value, key);
}

export function numberField(value: unknown, key: string): number | null {
  const result = field(value, key);
  return typeof result === 'number' && Number.isFinite(result) ? result : null;
}

export function stringField(value: unknown, key: string): string | null {
  const result = field(value, key);
  return typeof result === 'string' ? result : null;
}

export function heapMb(): number | null {
  const bytes = numberField(field(performance, 'memory'), 'usedJSHeapSize');
  return bytes === null ? null : Math.round(bytes / 2 ** 20);
}

/** Round to three decimals; anything but a finite number is null. */
export function n3(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round(value * 1000) / 1000
    : null;
}

export type RecordedVector = [number | null, number | null, number | null];
export function vec(v: Vector3Like): RecordedVector {
  return [n3(v.x), n3(v.y), n3(v.z)];
}

export function entries(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
