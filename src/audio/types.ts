/** Required recorded firearm banks. */
export type SampleKind =
  | 'mcx'
  | 'mpx'
  | 'rifle'
  | 'ak'
  | 'lmg'
  | 'pistol'
  | 'shotgun'
  | 'sniper'
  | 'ak-distant'
  | 'rifle-distant'
  | 'pistol-distant'
  | 'lmg-distant'
  | 'sniper-distant'
  | 'shotgun-distant'
  | 'mcx-distant'
  | 'mpx-distant'
  | `${'rifle' | 'mcx' | 'mpx' | 'lmg' | 'sniper' | 'pistol' | 'shotgun'}-suppressed${'' | '-distant'}`;

export interface WeaponProfile {
  sample: SampleKind;
  /** Authored distant perspective of the same recorded donor as the close bank. */
  distantSample: SampleKind;
}

/** `when` is absolute context time; `level` is a linear gain, 1 by default. */
export interface CueOptions {
  when: number;
  level?: number | undefined;
}

export interface ShotOptions {
  when: number;
  distance: number;
  firstPerson?: boolean | undefined;
  level?: number | undefined;
}

export interface AudioVoice {
  node: GainNode;
  end: number;
  send: number;
}
