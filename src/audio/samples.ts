import type { AiCalloutKind, ReloadPhase } from '../core/events.ts';
import { hasOwn } from '../core/guards.ts';
import { clamp } from '../core/math.ts';
import type { Rng } from '../core/rng.ts';
import { CALLOUT_MIX, CALLOUT_URLS, type CalloutBank, calloutBank } from './callouts.ts';
import { COMBAT_URLS, type CombatKind } from './combat.ts';
import { biquad, gain, mixLayers, series, sweep } from './dsp.ts';
import {
  ENVIRONMENT_GAIN,
  ENVIRONMENT_URLS,
  environmentBank,
  type EnvironmentKind,
} from './environment.ts';
import {
  EXPLOSION_MIX,
  EXPLOSION_URLS,
  type ExplosionBank,
  explosionBlend,
  type ExplosionKind,
} from './explosions.ts';
import { FOLEY_URLS } from './foley-urls.ts';
import { HEAL_OVERLAP, HEAL_STROKES, type HealCue, type HealStroke } from './healing.ts';
import { type DamageSoundOptions, HIT_MIX, HIT_URLS } from './hits.ts';
import { FALL_BANK, FOLEY_MIX, type FoleyOptions, IMPACT_BANK, STEP_BANK } from './physical.ts';
import { RADIO_MIX, RADIO_PARTS, RADIO_URLS } from './radio.ts';
import { REACTION_MIX, REACTION_URLS, reactionBank, type ReactionKind } from './reactions.ts';
import { recordingUrl, recordingUrls } from './recordings.ts';
import { RELOAD_MIX, RELOAD_URLS, type ReloadKind, reloadKind } from './reloads.ts';
import type { AudioVoice, CueOptions, SampleKind, ShotOptions, WeaponProfile } from './types.ts';
import { REPORT_DISTANT_MATCH, reportDistantMix } from './weapons.ts';

/*
 * Legacy firearm bank: PRIVATE local-only review Opus delivery copies, served from public/.
 * Float WAV masters remain offline authoring inputs, not runtime imports.
 * Operator authorized local commits; commercial derivatives are NOT cleared
 * for public Git distribution or upload.
 * See the private recovery recipe/provenance. Newly cleared contact/reload
 * recordings have separate provenance under samples/hits/ and samples/reloads/;
 * see the audio asset contract in ARCHITECTURE.md. The replacement AK reports
 * have separate owner-requested public provenance in samples/ak-provenance.json.
 * The MCX/MPX reports and all suppressed reports are cleared edited
 * derivatives documented in samples/weapon-reports-provenance.json.
 */
const URLS = {
  mpx: recordingUrls('mpx', 3),
  'rifle-distant': recordingUrls('rifle-distant', 2),
  'pistol-distant': recordingUrls('pistol-distant', 2),
  'lmg-distant': recordingUrls('lmg-distant', 2),
  'sniper-distant': recordingUrls('sniper-distant', 2),
  'shotgun-distant': recordingUrls('shotgun-distant', 2),
  mcx: recordingUrls('mcx', 3),
  'mcx-distant': recordingUrls('mcx-distant', 2),
  'mpx-distant': recordingUrls('mpx-distant', 2),
  'rifle-suppressed': recordingUrls('rifle-suppressed', 3),
  'rifle-suppressed-distant': recordingUrls('rifle-suppressed-distant', 2),
  'mcx-suppressed': recordingUrls('mcx-suppressed', 3),
  'mcx-suppressed-distant': recordingUrls('mcx-suppressed-distant', 2),
  'mpx-suppressed': recordingUrls('mpx-suppressed', 3),
  'mpx-suppressed-distant': recordingUrls('mpx-suppressed-distant', 2),
  'lmg-suppressed': recordingUrls('lmg-suppressed', 3),
  'lmg-suppressed-distant': recordingUrls('lmg-suppressed-distant', 2),
  'sniper-suppressed': recordingUrls('sniper-suppressed', 3),
  'sniper-suppressed-distant': recordingUrls('sniper-suppressed-distant', 2),
  'pistol-suppressed': recordingUrls('pistol-suppressed', 3),
  'pistol-suppressed-distant': recordingUrls('pistol-suppressed-distant', 2),
  'shotgun-suppressed': recordingUrls('shotgun-suppressed', 3),
  'shotgun-suppressed-distant': recordingUrls('shotgun-suppressed-distant', 2),
  rifle: recordingUrls('rifle', 3),
  sniper: recordingUrls('sniper', 3),
  ak: recordingUrls('ak', 3),
  'ak-distant': recordingUrls('ak-distant', 2),
  lmg: recordingUrls('lmg', 3),
  pistol: recordingUrls('pistol', 3),
  shotgun: recordingUrls('shotgun', 3),
} satisfies Record<SampleKind, readonly string[]>;

const HEARTBEAT_URL = recordingUrl('heartbeat');

const CONTACT_URLS = {
  ...HIT_URLS,
  ...FOLEY_URLS,
  ...COMBAT_URLS,
  ...REACTION_URLS,
  ...ENVIRONMENT_URLS,
  ...RADIO_URLS,
  ...EXPLOSION_URLS,
};
type ContactKind = keyof typeof CONTACT_URLS | CalloutBank;

/** Every session recording, decoded before play starts. One failed load rejects the bank. */
export class WeaponSampleBank {
  actx: BaseAudioContext;
  buffers: Partial<Record<SampleKind, AudioBuffer[]>> = {};
  heartbeatBuffer: AudioBuffer | null = null;
  hitBuffers: Partial<Record<ContactKind, AudioBuffer[]>> = {};
  reloadBuffers: Partial<Record<ReloadKind, AudioBuffer[]>> = {};
  /** Last contact take played, or next report to play, per loaded bank. */
  private readonly _takes = new Map<AudioBuffer[], number>();

  constructor(actx: BaseAudioContext) {
    this.actx = actx;
  }

  async load(enemyCallouts = true): Promise<void> {
    const jobs = [
      ...this._loadBank(URLS, this.buffers),
      this._loadBuffer(HEARTBEAT_URL).then((buffer): void => {
        this.heartbeatBuffer = buffer;
      }),
      ...this._loadBank(CONTACT_URLS, this.hitBuffers),
      ...this._loadBank(RELOAD_URLS, this.reloadBuffers),
    ];
    if (enemyCallouts) jobs.push(...this._loadBank(CALLOUT_URLS, this.hitBuffers));
    // Finish all decodes before start() tears down a failed bank.
    for (const result of await Promise.allSettled(jobs))
      if (result.status === 'rejected') throw result.reason;
  }

  async _loadBuffer(url: string): Promise<AudioBuffer> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`[audio] failed to load ${url}: HTTP ${response.status}`);
    return this.actx.decodeAudioData(await response.arrayBuffer());
  }

  private async _loadInto(buffers: AudioBuffer[], index: number, url: string): Promise<void> {
    buffers[index] = await this._loadBuffer(url);
  }

  private _loadBank<K extends string>(
    urls: Record<K, readonly string[]>,
    buffers: Partial<Record<NoInfer<K>, AudioBuffer[]>>
  ): Promise<void>[] {
    const jobs: Promise<void>[] = [];
    for (const kind of Object.keys(urls).filter((key): key is K => hasOwn(urls, key))) {
      const takes = (buffers[kind] = new Array<AudioBuffer>(urls[kind].length));
      urls[kind].forEach((url, index): number => jobs.push(this._loadInto(takes, index, url)));
    }
    return jobs;
  }

  /** One RNG draw per cue; a one-take bank necessarily repeats its only take. */
  private _nextTake(takes: AudioBuffer[] | undefined, rng: Rng): AudioBuffer {
    if (!takes) throw new Error('[audio] recordings are not loaded');
    const previous = this._takes.get(takes);
    const index =
      previous === undefined
        ? rng.u32() % takes.length
        : (previous + 1 + (rng.u32() % Math.max(1, takes.length - 1))) % takes.length;
    this._takes.set(takes, index);
    return takes[index];
  }

  /** Reports rotate in authored order, from the first take. */
  private _nextReport(kind: SampleKind): AudioBuffer {
    const takes = this.buffers[kind];
    if (!takes) throw new Error('[audio] recordings are not loaded');
    const index = this._takes.get(takes) ?? 0;
    this._takes.set(takes, (index + 1) % takes.length);
    return takes[index];
  }

  /** Finite cues share scheduling, but callers retain take/RNG policy. */
  private _playRecording(
    buffer: AudioBuffer,
    level: number,
    when: number,
    send: number,
    rate = 1
  ): AudioVoice & { source: AudioBufferSourceNode } {
    const source = this.actx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const node = gain(this.actx, level);
    source.connect(node);
    source.start(when);
    return { node, source, end: when + buffer.duration / rate + 0.02, send };
  }

  /** Recorded handling only: unsupported cues and missing assets never synthesize. */
  reload(weapon: string, phase: ReloadPhase | undefined, rng: Rng, o: CueOptions): AudioVoice {
    const kind = reloadKind(weapon, phase);
    if (!kind) throw new Error(`[audio] no recorded reload cue for ${weapon}/${phase}`);
    const buffer = this._nextTake(this.reloadBuffers[kind], rng);
    // Preserve authored attack timing and action duration; vary takes, not pitch.
    const level = (o.level ?? 1) * rng.range(0.97, 1.03);
    return this._playRecording(buffer, level, o.when, RELOAD_MIX.send);
  }

  /** Stable recorded identity; no pitch shifting and no immediate repeated take. */
  reaction(kind: ReactionKind, voice: number, rng: Rng, o: CueOptions): AudioVoice {
    const buffer = this._nextTake(this.hitBuffers[reactionBank(voice, kind)], rng);
    return this._playRecording(buffer, o.level ?? 1, o.when, REACTION_MIX.send);
  }

  /** Local speech, natural rate and stable identity; the caller may stop its source early. */
  callout(
    kind: AiCalloutKind,
    voice: number,
    rng: Rng,
    o: CueOptions
  ): AudioVoice & { source: AudioBufferSourceNode } {
    const buffer = this._nextTake(this.hitBuffers[calloutBank(voice, kind)], rng);
    return this._playRecording(buffer, o.level ?? 1, o.when, CALLOUT_MIX.send);
  }

  /** One required recorded double thump per player heartbeat. */
  heartbeat(o: CueOptions): AudioVoice {
    return this._playRecording(this.heartbeatBuffer!, o.level ?? 1, o.when, 0);
  }

  /** Required finite background event; use recorded takes, not pitch-shifted pseudo-variants. */
  environment(kind: EnvironmentKind, rng: Rng, o: CueOptions): AudioVoice {
    const buffer = this._nextTake(this.hitBuffers[environmentBank(kind)], rng);
    return this._playRecording(buffer, ENVIRONMENT_GAIN[kind] * (o.level ?? 1), o.when, 0.65);
  }

  /** Play only the recorded components requested by the cue. */
  radio(kind: keyof typeof RADIO_PARTS, rng: Rng, o: CueOptions): AudioVoice {
    const parts = RADIO_PARTS[kind].map((key): AudioVoice => {
      const click = key === 'radio-click';
      return this._playRecording(
        this._nextTake(this.hitBuffers[key], rng),
        (click ? RADIO_MIX.click : RADIO_MIX.static) * (o.level ?? 1),
        o.when + (click ? 0 : RADIO_MIX.staticDelay),
        0
      );
    });
    return mixLayers(this.actx, 1, 0, parts);
  }

  /** No hot-path fetch/decode, and no immediate repeat within a contact family. */
  hit(kind: ContactKind, rng: Rng, o: CueOptions): AudioVoice {
    const buffer = this._nextTake(this.hitBuffers[kind], rng);
    const rate = rng.range(HIT_MIX.rateMin, HIT_MIX.rateMax);
    const level = (o.level ?? 1) * rng.range(HIT_MIX.gainMin, HIT_MIX.gainMax);
    return this._playRecording(buffer, level, o.when, HIT_MIX.send, rate);
  }

  /** One incoming event owns one voice, with only the intended physical layers. */
  damage(rng: Rng, o: DamageSoundOptions): AudioVoice {
    const when = o.when;
    const mixed = o.amount > 0 && o.armourAbsorbed > 0;
    // Severity belongs to the event total: splitting one hit across plates and
    // health must not attenuate both components twice and bury mixed hits.
    const severity = clamp((o.amount + o.armourAbsorbed) / 25, 0.45, 1.15);
    const layers: AudioVoice[] = [];
    if (o.armourAbsorbed > 0) {
      const level = mixed ? HIT_MIX.mixedArmour : 1;
      layers.push(
        o.plateBreak
          ? this.hit('break', rng, { when, level: level * HIT_MIX.plateBreak })
          : this.hit('armour', rng, { when, level })
      );
    }
    if (o.amount > 0) {
      const level = mixed ? HIT_MIX.mixedHealth : 1;
      layers.push(this.hit('flesh', rng, { when, level }));
    }
    return mixLayers(this.actx, HIT_MIX.player * (o.level ?? 1) * severity, 0, layers);
  }

  impact(rng: Rng, o: FoleyOptions): AudioVoice {
    const surface = o.surface ?? 'concrete';
    return this.hit(IMPACT_BANK[surface] ?? IMPACT_BANK.concrete, rng, {
      when: o.when,
      level: (o.level ?? 1) * (FOLEY_MIX.impactLevel[surface] ?? 1),
    });
  }

  /** A single emitter owns boot + optional gear layers, on the same clock. */
  step(rng: Rng, o: FoleyOptions): AudioVoice {
    const when = o.when;
    const gait = o.gait ?? 'walk';
    const pair = STEP_BANK[o.surface ?? 'concrete'] ?? STEP_BANK.concrete;
    const level = (o.level ?? 1) * FOLEY_MIX.gait[gait];
    const kind = gait === 'run' || gait === 'land' ? pair.run : pair.walk;
    const boot = this.hit(kind, rng, { when, level: FOLEY_MIX.stepLevel[kind] ?? 1 });
    const gear = this.hit('gear', rng, {
      when,
      level: (o.gear ?? FOLEY_MIX.gear[gait]) * FOLEY_MIX.gearLevel,
    });
    return mixLayers(this.actx, level, FOLEY_MIX.stepSend, [boot, gear]);
  }

  fall(rng: Rng, o: FoleyOptions): AudioVoice {
    const voice = this.hit(FALL_BANK[o.surface ?? 'concrete'] ?? FALL_BANK.concrete, rng, {
      when: o.when,
      level: (o.level ?? 1) * FOLEY_MIX.fall,
    });
    voice.send = FOLEY_MIX.fallSend;
    return voice;
  }

  /** Bought supplies going into a pouch: one bag-and-latch take, varied by the gear takes. */
  supply(rng: Rng, o: FoleyOptions): AudioVoice {
    const bag = this.hit('supply', rng, { when: o.when });
    const gear = this.hit('gear', rng, { when: o.when, level: FOLEY_MIX.supplyGear });
    return mixLayers(this.actx, o.level ?? 1, 0, [bag, gear]);
  }

  cloth(rng: Rng, o: FoleyOptions): AudioVoice {
    const voice = this.hit('cloth', rng, { when: o.when, level: (o.level ?? 1) * FOLEY_MIX.cloth });
    const soft = biquad(this.actx, 'lowpass', FOLEY_MIX.clothCutoff, 0.7);
    const node = gain(this.actx, 1);
    series(voice.node, soft, node);
    return { node, end: voice.end, send: FOLEY_MIX.clothSend };
  }

  /** Bandaging: clothing takes run together under one swell per movement. */
  heal(kind: HealCue, rng: Rng, o: CueOptions): AudioVoice {
    const strokes: readonly HealStroke[] = HEAL_STROKES[kind];
    const voices = strokes.map((stroke): AudioVoice => {
      const { take = 'cloth', only, at = 0, rise, hold = 0, fall, level, band } = stroke;
      const takes = this.hitBuffers[take];
      const when = o.when + at;
      const end = when + rise + hold + fall;
      const tone = biquad(this.actx, 'highpass', band[0], 0.7);
      const node = gain(this.actx, 0);
      series(tone, biquad(this.actx, 'lowpass', band[1], 0.7), node);
      node.gain.setValueAtTime(0, when);
      node.gain.linearRampToValueAtTime(level, when + rise);
      node.gain.setValueAtTime(level, end - fall);
      node.gain.linearRampToValueAtTime(0, end);
      // Recordings are shorter than some strokes: run one into the next underneath.
      const jitter = rng.range(0.96, 1.04);
      const from = stroke.rate * jitter;
      const to = (stroke.rateTo ?? stroke.rate) * jitter;
      let start = when;
      do {
        const buffer = only === undefined ? this._nextTake(takes, rng) : takes![only];
        const voice = this._playRecording(buffer, start === when ? 1 : 0, start, 0, from);
        sweep(voice.source.playbackRate, when, from, to, end - when);
        voice.source.stop(end);
        voice.node.connect(tone);
        const next = start + buffer.duration / Math.max(from, to) - HEAL_OVERLAP;
        const fade = voice.node.gain;
        if (start !== when) {
          fade.setValueAtTime(0, start);
          fade.linearRampToValueAtTime(1, start + HEAL_OVERLAP / 2);
        }
        fade.setValueAtTime(1, next + HEAL_OVERLAP / 2);
        fade.linearRampToValueAtTime(0, next + HEAL_OVERLAP);
        start = next;
        // The last recording holds until its fade, so the stroke may end inside that.
      } while (start < end - HEAL_OVERLAP / 2);
      return { node, end: end + 0.02, send: 0 };
    });
    return mixLayers(this.actx, o.level ?? 1, 0, voices);
  }

  /** Complete recorded reports at every range; no pitch/level jitter or repair layers. */
  shot(profile: WeaponProfile, o: ShotOptions): AudioVoice {
    const mix = reportDistantMix(o.distance, profile);
    const actx = this.actx;
    const src = actx.createBufferSource();
    const buffer = this._nextReport(mix === 1 ? profile.distantSample : profile.sample);
    src.buffer = buffer;
    const out = gain(actx, o.level ?? 1);
    let duration = buffer.duration;
    // Head-locked reports retain stereo. Only positional emitters downmix.
    if (!o.firstPerson) {
      out.channelCount = 1;
      out.channelCountMode = 'explicit';
    }
    if (mix > 0 && mix < 1) {
      const farKind = profile.distantSample;
      const far = actx.createBufferSource();
      const farBuffer = this._nextReport(farKind);
      far.buffer = farBuffer;
      const closeWeight = Math.cos((mix * Math.PI) / 2);
      const farWeight = Math.sin((mix * Math.PI) / 2) * (REPORT_DISTANT_MATCH[farKind] ?? 1);
      const total = closeWeight + farWeight;
      series(src, gain(actx, closeWeight / total), out);
      series(far, gain(actx, farWeight / total), out);
      far.start(o.when);
      duration = Math.max(duration, farBuffer.duration);
    } else {
      src.connect(out);
    }
    src.start(o.when);
    return { node: out, end: o.when + duration + 0.04, send: 0 };
  }

  /** One required recorded physical cue, with source timing/identity left intact. */
  combat(kind: CombatKind, rng: Rng, o: CueOptions & { send: number }): AudioVoice {
    const buffer = this._nextTake(this.hitBuffers[kind], rng);
    return this._playRecording(buffer, o.level ?? 1, o.when, o.send);
  }

  /** Required recorded blast at every distance, with no synthetic reinforcement. */
  explosion(kind: ExplosionKind, rng: Rng, o: CueOptions & { distance: number }): AudioVoice {
    const { from, to, mix } = explosionBlend(o.distance);
    const layers: AudioVoice[] = [];
    // Linear complementary weights avoid a level boost during a perspective blend.
    const playLayer = (bank: ExplosionBank, weight: number): void => {
      if (weight === 0) return;
      const buffer = this._nextTake(this.hitBuffers[bank], rng);
      layers.push(this._playRecording(buffer, weight, o.when, 0));
    };
    playLayer(`${kind}-${from}`, 1 - mix);
    playLayer(`${kind}-${to}`, mix);
    return mixLayers(this.actx, o.level ?? 1, EXPLOSION_MIX.send, layers);
  }
}
