import { isAttachmentConfig, SLOTS } from '../weapons/attachment-rules.ts';
import { isWeaponId } from '../weapons/defs.ts';
import type { WeaponSystem } from '../weapons/index.ts';

type Slot = (typeof SLOTS)[number];

/** URL parameter that selects one slot's attachment, e.g. `attachmentOptic`. */
export function attachmentParam(slot: Slot): string {
  return `attachment${slot[0].toUpperCase()}${slot.slice(1)}`;
}

type SlotValue = string | boolean | null;

/** Unvalidated per-slot build; a missing value or `none` keeps the base slot. */
export function requestedAttachments(
  value: (slot: Slot) => SlotValue | undefined
): Partial<Record<Slot, SlotValue>> {
  const config: Partial<Record<Slot, SlotValue>> = {};
  for (const slot of SLOTS) {
    const id = value(slot);
    config[slot] = id === undefined || id === 'none' ? null : id;
  }
  return config;
}

export function describeAttachments(config: Partial<Record<Slot, SlotValue>>): string {
  return SLOTS.map((slot): string => `${slot}=${String(config[slot] ?? 'none')}`).join(', ');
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
