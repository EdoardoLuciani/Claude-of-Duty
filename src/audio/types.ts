type Report = 'mcx' | 'mpx' | 'rifle' | 'lmg' | 'pistol' | 'shotgun' | 'sniper';
/** Required recorded firearm banks. */
export type SampleKind = `${'ak' | Report | `${Report}-suppressed`}${'' | '-distant'}`;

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
