/** What tells soldiers where the enemy is. The game and training (tools/squad-lab) share it. */
import { COMBAT } from './tuning.ts';

export const EVIDENCE = {
  VISUAL: 'visual',
  SOUND: 'sound',
  BLAST: 'blast', // where something blew up: a place to look at, not where the enemy is
  GUNFIRE: 'gunfire',
  FIRE: 'fire',
  CRACK: 'crack', // a point on a round's path, not a contact: the weakest evidence
} as const;

export type EvidenceKind = (typeof EVIDENCE)[keyof typeof EVIDENCE];

/** Metres of doubt in where each kind puts the enemy; the others say nothing about it. */
export const DOUBT: Partial<Record<EvidenceKind, number>> = {
  [EVIDENCE.GUNFIRE]: 3,
  [EVIDENCE.SOUND]: 2.5,
  [EVIDENCE.FIRE]: 9,
  [EVIDENCE.CRACK]: 14,
};

/** Seconds a soldier keeps looking towards their latest contact. */
export const CONTACT_AGE = 4;
/** Seconds a sighting outranks everything else. */
const VISUAL_LOCK = 2;

/** One soldier's latest contact. */
export interface Contact {
  lastKnownKind: EvidenceKind | null;
  lastKnownAge: number;
  /** Chest height in the game, and the floor in training. */
  readonly lastKnown: { x: number; y: number; z: number };
}

/** Record a contact at x, y, z unless what is already known is better. Returns whether it was. */
export function note(
  contact: Contact,
  kind: EvidenceKind,
  age: number,
  x: number,
  y: number,
  z: number
): boolean {
  if (!replaces(contact, kind, age)) return false;
  contact.lastKnownKind = kind;
  contact.lastKnownAge = age;
  contact.lastKnown.x = x;
  contact.lastKnown.y = y;
  contact.lastKnown.z = z;
  return true;
}

function replaces(
  { lastKnownKind, lastKnownAge }: Contact,
  kind: EvidenceKind,
  age: number
): boolean {
  const { CRACK, GUNFIRE, SOUND, BLAST, VISUAL } = EVIDENCE;
  // A crack never blocks better evidence, such as the direction of the hit that follows it.
  const located = lastKnownKind !== CRACK,
    recent = lastKnownAge < COMBAT.gunfireLock;
  if (kind === CRACK && located && recent) return false;
  if (lastKnownKind === GUNFIRE && (kind === SOUND || kind === BLAST) && recent) return false;
  if (located && age > lastKnownAge) return false;
  return !(lastKnownKind === VISUAL && lastKnownAge < VISUAL_LOCK && kind !== VISUAL);
}
