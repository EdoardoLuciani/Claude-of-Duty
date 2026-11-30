import { isAttachmentConfig, SLOTS, type AttachmentConfig } from '../weapons/attachment-rules.ts';
import { isWeaponId } from '../weapons/defs.ts';
import type { WeaponSystem } from '../weapons/index.ts';

/** URL parameter that selects one slot's attachment, e.g. `attachmentOptic`. */
export function attachmentParam(slot: keyof AttachmentConfig): string {
  return `attachment${slot[0].toUpperCase()}${slot.slice(1)}`;
}

/** Unvalidated per-slot build; a missing value or `none` keeps the base slot. */
export function requestedAttachments(
  value: (slot: keyof AttachmentConfig) => unknown
): Record<string, unknown> {
  return Object.fromEntries(
    SLOTS.map((slot): [string, unknown] => {
      const id = value(slot);
      return [slot, id === undefined || id === null || id === 'none' ? null : id];
    })
  );
}

export function describeAttachments(config: Record<string, unknown>): string {
  return SLOTS.map((slot): string => {
    const id = config[slot];
    return `${slot}=${typeof id === 'string' ? id : id === null ? 'none' : JSON.stringify(id)}`;
  }).join(', ');
}

/** Apply opt-in URL overrides after assets load and before material warmup. */
export function applyDebugAttachments(params: URLSearchParams, weapons: WeaponSystem): void {
  if (!SLOTS.some((slot): boolean => params.has(attachmentParam(slot)))) return;
  const id = params.get('attachmentWeapon') ?? 'rifle';
  const config = requestedAttachments((slot): string | null => params.get(attachmentParam(slot)));
  if (!isWeaponId(id) || !isAttachmentConfig(config, id) || !weapons.setAttachments(id, config))
    console.warn(
      `[weapons] invalid/unavailable attachment configuration: ${describeAttachments(config)}`
    );
}
