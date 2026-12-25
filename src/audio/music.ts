/** Looping market soundtrack player. Loads the offline-baked Opus master
 *  (`public/audio/market-music.opus`, authored in `tools/market-music/`) and
 *  loops its 32-bar inner span cleanly past the Opus MDCT wrap-around pre-roll. */

import { gain } from './dsp.ts';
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
  totalSec: LEAD_SEC + LOOP_SEC + LEAD_SEC,
} as const;

export type TentRadioMixer = Pick<Mixer, 'bus'>;

interface ActiveVoice {
  src: AudioBufferSourceNode;
  gain: GainNode;
}

export class TentRadio {
  actx: BaseAudioContext;
  mixer: TentRadioMixer;
  _warm: Promise<AudioBuffer | null> | null = null;
  _src: AudioBufferSourceNode | null = null;
  _gain: GainNode | null = null;
  playing: boolean = false;
  private _request: number = 0;
  private _disposed: boolean = false;
  private _abort: AbortController | null = null;
  private _fading: Set<ActiveVoice> = new Set();

  constructor(actx: BaseAudioContext, mixer: TentRadioMixer) {
    this.actx = actx;
    this.mixer = mixer;
  }

  private _closed(): boolean {
    return this._disposed || this.actx.state === 'closed';
  }

  /** Fetch and decode the market soundtrack; retries on subsequent calls if a prior load failed. */
  warm(): Promise<AudioBuffer | null> {
    if (this._closed()) return Promise.resolve(null);
    if (this._warm) return this._warm;
    const abort = new AbortController();
    this._abort = abort;
    const job = (async (): Promise<AudioBuffer | null> => {
      try {
        const response = await fetch(MARKET_MUSIC.url, { signal: abort.signal });
        if (!response.ok || this._closed()) return null;
        const data = await response.arrayBuffer();
        if (this._closed()) return null;
        const buf = await this.actx.decodeAudioData(data);
        return this._closed() ? null : buf;
      } catch {
        return null;
      } finally {
        if (this._abort === abort) this._abort = null;
      }
    })();
    const tracked = job.then((buf): AudioBuffer | null => {
      // Allow a later open to retry after transient network/decode failure.
      if (!buf && this._warm === tracked) this._warm = null;
      return buf;
    });
    this._warm = tracked;
    return tracked;
  }

  async start(): Promise<void> {
    if (this.playing || this._closed()) return;
    const request = ++this._request;
    const buf = await this.warm();
    if (request !== this._request || this._closed() || !buf) return;
    this.playing = true;
    const actx = this.actx;
    const t = actx.currentTime;
    const g = gain(actx, 0);
    const src = actx.createBufferSource();
    src.buffer = buf;
    const loopable = buf.duration >= MARKET_MUSIC.loopEndSec;
    const loopStart = loopable ? MARKET_MUSIC.loopStartSec : 0;
    const loopEnd = loopable ? MARKET_MUSIC.loopEndSec : buf.duration;
    src.loop = true;
    src.loopStart = loopStart;
    src.loopEnd = loopEnd;
    src.connect(g);
    g.connect(this.mixer.bus('music'));
    src.start(t, loopStart);
    g.gain.setTargetAtTime(1, t, 0.25);
    this._src = src;
    this._gain = g;
  }

  stop(): void {
    this._request++;
    if (!this.playing) return;
    this.playing = false;
    const src = this._src;
    const g = this._gain;
    this._src = this._gain = null;
    if (!src || !g) return;
    if (this.actx.state === 'closed') {
      src.disconnect();
      g.disconnect();
      return;
    }
    const t = this.actx.currentTime;
    // Anchor current gain before cancelling so the fade-out never clicks.
    const cur = g.gain.value;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(cur, t);
    g.gain.setTargetAtTime(0, t, 0.22);
    const voice: ActiveVoice = { src, gain: g };
    this._fading.add(voice);
    src.onended = (): void => {
      this._fading.delete(voice);
      src.disconnect();
      g.disconnect();
    };
    src.stop(t + 1.1);
  }

  dispose(): void {
    this._disposed = true;
    this._request++;
    this.playing = false;
    this._abort?.abort();
    this._abort = null;
    this._warm = null;
    const teardown = (src: AudioBufferSourceNode, g: GainNode): void => {
      src.onended = null;
      if (this.actx.state !== 'closed') {
        try {
          src.stop();
        } catch {
          /* already stopped */
        }
      }
      src.disconnect();
      g.disconnect();
    };
    if (this._src && this._gain) teardown(this._src, this._gain);
    this._src = this._gain = null;
    for (const voice of this._fading) teardown(voice.src, voice.gain);
    this._fading.clear();
  }
}
