export const STATE = {
  IDLE: 'idle',
  PATROL: 'patrol',
  ALERT: 'alert',
  COMBAT: 'combat',
  SUPPRESSED: 'suppressed',
  FLANK: 'flank',
  RETREAT: 'retreat',
  DEAD: 'dead',
} as const;

export type AiState = (typeof STATE)[keyof typeof STATE];

/** What told a soldier where the enemy is. */
export const EVIDENCE = {
  VISUAL: 'visual',
  SOUND: 'sound',
  GUNFIRE: 'gunfire',
  FIRE: 'fire',
  REPORT: 'report',
  CRACK: 'crack', // a point on a round's path, not a contact: the weakest evidence
} as const;

export type EvidenceKind = (typeof EVIDENCE)[keyof typeof EVIDENCE];
