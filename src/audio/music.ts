/** Looping market soundtrack player. Loads the offline-baked Opus master
 *  (`public/audio/market-music.opus`, authored in `tools/market-music/`) and
 *  loops its 32-bar inner span cleanly past the Opus MDCT wrap-around pre-roll. */

import { gain, holdParam } from './dsp.ts';
import type { Mixer } from './mixer.ts';

/** Single source of truth for the market soundtrack asset and Opus loop geometry.
 *  93.75 BPM (beat = 0.64 s, bar = 2.56 s): every boundary aligns to exact 20 ms Opus frames. */
const BEAT_SEC = 0.64;
const BAR_SEC = BEAT_SEC * 4;
const BARS = 32;
const LOOP_SEC = BAR_SEC * BARS;
// 16 Opus 20 ms frames (0.32 s) pre/post-roll (>45x Opus initial_padding) for click-free MDCT loops.
const LEAD_SEC = 0.32;

export const MARKET_MUSIC = {
  url: 'audio/market-music.opus',
  sampleRate: 48000,
  beatSec: BEAT_SEC,
  barSec: BAR_SEC,
  bars: BARS,
  loopSec: LOOP_SEC,
  leadInSec: LEAD_SEC,
  leadOutSec: LEAD_SEC,
  loopStartSec: LEAD_SEC,
  loopEndSec: LEAD_SEC + LOOP_SEC,
} as const;

export class TentRadio {
  actx: BaseAudioContext;
  mixer: Mixer;
  _warm: Promise<AudioBuffer | null> | null = null;
  _voice: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private _request: number = 0;
  private readonly _abort = new AbortController();

  constructor(actx: BaseAudioContext, mixer: Mixer) {
    this.actx = actx;
    this.mixer = mixer;
  }

  private async _load(): Promise<AudioBuffer | null> {
    try {
      const response = await fetch(MARKET_MUSIC.url, { signal: this._abort.signal });
      if (!response.ok) return null;
      return await this.actx.decodeAudioData(await response.arrayBuffer());
    } catch {
      return null;
    }
  }

  /** Fetch and decode the market soundtrack; a later open retries a failed load. */
  warm(): Promise<AudioBuffer | null> {
    this._warm ??= this._load().then((buf): AudioBuffer | null => {
      if (!buf) this._warm = null;
      return buf;
    });
    return this._warm;
  }

  async start(): Promise<void> {
    if (this._voice) return;
    const request = ++this._request;
    const buf = await this.warm();
    if (request !== this._request || !buf) return;
    const actx = this.actx;
    const t = actx.currentTime;
    const g = gain(actx, 0);
    const src = actx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = MARKET_MUSIC.loopStartSec;
    src.loopEnd = MARKET_MUSIC.loopEndSec;
    src.connect(g);
    g.connect(this.mixer.bus('music'));
    src.start(t, MARKET_MUSIC.loopStartSec);
    g.gain.setTargetAtTime(1, t, 0.25);
    this._voice = { src, gain: g };
  }

  stop(): void {
    this._request++;
    if (!this._voice) return;
    const { src, gain: g } = this._voice;
    this._voice = null;
    const t = this.actx.currentTime;
    holdParam(g.gain, t);
    g.gain.setTargetAtTime(0, t, 0.14);
    src.onended = (): void => {
      src.disconnect();
      g.disconnect();
    };
    src.stop(t + 0.8);
  }

  /** The context is closing: drop a pending load. */
  dispose(): void {
    this._request++;
    this._abort.abort();
  }
}
