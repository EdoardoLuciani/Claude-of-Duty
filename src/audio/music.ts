/** Looping market soundtrack player. Loads the offline-baked Opus master
 *  (`public/audio/market-music.opus`, authored in `tools/market-music/`) and
 *  loops its 32-bar inner span cleanly past the 1-bar Opus MDCT wrap-around pre-roll. */

import { gain } from './dsp.ts';
import type { Mixer } from './mixer.ts';

const MARKET_MUSIC_URL = 'audio/market-music.opus';
// 93.75 BPM (bar = 2.56 s): 1-bar wrap-around pre-roll + 32-bar seamless loop.
const LOOP_START_SEC = 2.56;
const LOOP_END_SEC = 2.56 + 81.92;

async function loadBed(actx: BaseAudioContext): Promise<AudioBuffer | null> {
  const response = await fetch(MARKET_MUSIC_URL);
  if (!response.ok) return null;
  return actx.decodeAudioData(await response.arrayBuffer());
}

export type TentRadioMixer = Pick<Mixer, 'bus'>;

export class TentRadio {
  actx: BaseAudioContext;
  mixer: TentRadioMixer;
  _buf: AudioBuffer | null = null;
  _warm: Promise<AudioBuffer | null> | null = null;
  _src: AudioBufferSourceNode | null = null;
  _gain: GainNode | null = null;
  playing: boolean = false;
  private _request: number = 0;

  constructor(actx: BaseAudioContext, mixer: TentRadioMixer) {
    this.actx = actx;
    this.mixer = mixer;
  }

  /** Fetch and decode the market soundtrack; first `start()` awaits this. */
  warm(): Promise<AudioBuffer | null> {
    if (this._warm) return this._warm;
    this._warm = loadBed(this.actx)
      .then((buf): AudioBuffer | null => {
        this._buf = buf;
        return buf;
      })
      .catch((): null => {
        this._buf = null;
        return null;
      });
    return this._warm;
  }

  async start(): Promise<void> {
    if (this.playing) return;
    const request = this._request;
    if (!this._buf) await this.warm();
    if (request !== this._request) return;
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- warm() and other callers race across the await
    if (!this._buf || this.playing) return;
    this.playing = true;
    const actx = this.actx;
    const t = actx.currentTime;
    const g = gain(actx, 0);
    const src = actx.createBufferSource();
    src.buffer = this._buf;
    const loopable = this._buf.duration >= LOOP_END_SEC - 0.05;
    const loopStart = loopable ? LOOP_START_SEC : 0;
    const loopEnd = loopable ? Math.min(LOOP_END_SEC, this._buf.duration) : this._buf.duration;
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
    const t = this.actx.currentTime;
    const g = this._gain;
    if (g) {
      g.gain.cancelScheduledValues(t);
      g.gain.setTargetAtTime(0, t, 0.22);
    }
    const src = this._src;
    this._src = this._gain = null;
    const later = t + 1.1;
    src?.stop(later);
    setTimeout((): void => {
      src?.disconnect();
      g?.disconnect();
    }, 1200);
  }

  dispose(): void {
    this.stop();
    this._buf = null;
    this._warm = null;
  }
}
