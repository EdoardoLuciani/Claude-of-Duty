/** What told a soldier where the enemy is. */
export const EVIDENCE = {
  VISUAL: 'visual',
  SOUND: 'sound',
  BLAST: 'blast', // where something blew up: a place to look at, not where the enemy is
  GUNFIRE: 'gunfire',
  FIRE: 'fire',
  CRACK: 'crack', // a point on a round's path, not a contact: the weakest evidence
} as const;

export type EvidenceKind = (typeof EVIDENCE)[keyof typeof EVIDENCE];
