/** Narrow untrusted object metadata without asserting its field types. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The player system is the player's actor in every event payload. */
export function isPlayerActor(actor: unknown): boolean {
  return isRecord(actor) && actor.isPlayer === true;
}

/** Message of a thrown value, which need not be an Error (e.g. a GPU or loader error). */
export function errorMessage(error: unknown): string {
  return String((isRecord(error) ? error.message : undefined) ?? error);
}

/** Key validation for the engine's closed, authored lookup tables. */
export function hasOwn<T extends object>(object: T, key: PropertyKey): key is keyof T {
  return Object.hasOwn(object, key);
}

/** Validate the only method needed when releasing decoded image resources. */
export function isClosable(value: unknown): value is { close(): void } {
  return isRecord(value) && typeof value.close === 'function';
}

/** Canvas requires a native image instance, not a structurally similar object. */
export function isImageBitmap(value: unknown): value is ImageBitmap {
  return typeof ImageBitmap !== 'undefined' && value instanceof ImageBitmap;
}
