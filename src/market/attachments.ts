import type { AttachmentConfig } from '../weapons/attachment-rules.ts';

type AttachmentId = NonNullable<AttachmentConfig[keyof AttachmentConfig]>;

/** Prices belong to the market; verified fits and assets belong to weapons.
 * Keyed by id so every attachment must have a price; declaration order is the shop order. */
export const ATTACHMENT_OFFERS = {
  railway: { id: 'railway', slot: 'optic', label: 'Railway', cost: 250 },
  exps3: { id: 'exps3', slot: 'optic', label: 'EXPS3', cost: 350 },
  acog: { id: 'acog', slot: 'optic', label: 'ACOG', cost: 400 },
  scope: { id: 'scope', slot: 'optic', label: 'Scope', cost: 500 },
  suppressor: { id: 'suppressor', slot: 'muzzle', label: 'Suppressor', cost: 350 },
  m4_72: { id: 'm4_72', slot: 'muzzle', label: 'M4-72 Brake', cost: 300 },
  laser: { id: 'laser', slot: 'rail', label: 'TOR Mini', cost: 200 },
  tlr_rm1: { id: 'tlr_rm1', slot: 'rail', label: 'TLR RM 1 Combo', cost: 400 },
  dd_vertical: { id: 'dd_vertical', slot: 'foregrip', label: 'DD Vertical', cost: 250 },
  afg2: { id: 'afg2', slot: 'foregrip', label: 'AFG-2', cost: 200 },
} as const satisfies {
  [K in AttachmentId]: { id: K; slot: keyof AttachmentConfig; label: string; cost: number };
};
export const ATTACHMENT_CATALOG = Object.values(ATTACHMENT_OFFERS);
