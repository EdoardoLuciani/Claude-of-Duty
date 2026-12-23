import { SLOTS } from '../../src/weapons/attachment-rules.ts';

/** Unvalidated build from `--<slot>=<id>` options; a missing value or `none` is empty. */
export function requestedAttachments(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    SLOTS.map((slot): [string, unknown] => [
      slot,
      args[slot] === 'none' ? null : (args[slot] ?? null),
    ])
  );
}
