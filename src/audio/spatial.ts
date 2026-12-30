/** Reusable spatial chains: occlusion LP -> air LP -> distance gain -> HRTF bus.
 * Reverb branches after distance gain but before panning; native distance rolloff is disabled.
 * Idle emitters detach their panner/bus edge. Propagation uses scheduled start time + distance/343.
 */

import { Vector3, type Vector3Like } from 'three';

import type { EngineContext } from '../core/context.ts';
import { clamp } from '../core/math.ts';
import { airCutoff, biquad, gain, holdParam } from './dsp.ts';
import type { BusName, Mixer } from './mixer.ts';
interface EmitterOptions extends Vector3Like {
  when?: number | undefined;
  dist?: number | undefined;
  occlusion?: number | undefined;
  atten?: number | undefined;
  priority: number;
  bus: BusName;
  tracked?: boolean;
  gain?: number;
  send: number;
}

const MAX_EMITTERS = 40;

/** Reference distance for the attenuation curve, in metres. */
const REF = 2.0;

class Emitter {
  actx: BaseAudioContext;
  input!: GainNode;
  occLP!: BiquadFilterNode;
  occHS!: BiquadFilterNode;
  airLP!: BiquadFilterNode;
  distGain!: GainNode;
  sendGain!: GainNode;
  panner!: PannerNode;
  userGain!: number;
  free: boolean = true;
  endTime: number = 0;
  priority: number = 0;
  attached: AudioNode | null = null;
  tracked: boolean = false;
  pos: Vector3 = new Vector3();

  constructor(actx: BaseAudioContext) {
    this.actx = actx;
    this.input = gain(actx, 1);
    this.occLP = biquad(actx, 'lowpass', 20000, 0.4);
    this.occHS = biquad(actx, 'highshelf', 2200, 0.7);
    this.airLP = biquad(actx, 'lowpass', 20000, 0.5);
    this.distGain = gain(actx, 1);
    this.sendGain = gain(actx, 0);

    const p = actx.createPanner();
    p.panningModel = 'HRTF';
    p.rolloffFactor = 0; // attenuation handled by distGain
    this.panner = p;

    this.input.connect(this.occLP);
    this.occLP.connect(this.occHS);
    this.occHS.connect(this.airLP);
    this.airLP.connect(this.distGain);
    this.distGain.connect(this.panner);
    this.distGain.connect(this.sendGain);
  }

  _setPos(x: number, y: number, z: number, when: number): void {
    const p = this.panner;
    p.positionX.setValueAtTime(x, when);
    p.positionY.setValueAtTime(y, when);
    p.positionZ.setValueAtTime(z, when);
    this.pos.set(x, y, z);
  }

  /** Smoothly move a long-lived emitter (ambience beds, voices, loops). */
  moveTo(x: number, y: number, z: number, smooth = 0.06): void {
    const p = this.panner;
    const t = this.actx.currentTime;
    p.positionX.setTargetAtTime(x, t, smooth);
    p.positionY.setTargetAtTime(y, t, smooth);
    p.positionZ.setTargetAtTime(z, t, smooth);
    this.pos.set(x, y, z);
  }

  detach(): void {
    // Disconnecting a source does not remove automation on these pooled nodes.
    // Hold NOW, not at the replacement's delayed arrival, so no old event/target
    // can change the next voice's position, filters, distance gain or wet send.
    const t = this.actx.currentTime;
    holdParam(this.panner.positionX, t);
    holdParam(this.panner.positionY, t);
    holdParam(this.panner.positionZ, t);
    holdParam(this.airLP.frequency, t);
    holdParam(this.occLP.frequency, t);
    holdParam(this.occHS.gain, t);
    holdParam(this.distGain.gain, t);
    holdParam(this.sendGain.gain, t);
    this.panner.disconnect();
    this.sendGain.disconnect();
    this.attached?.disconnect();
    this.attached = null;
    this.tracked = false;
    this.free = true;
  }
}

export class SpatialField {
  actx: BaseAudioContext;
  mixer: Mixer;
  ctx: EngineContext;
  emitters: Emitter[] = [];
  // Preallocated scratch — update() must never allocate.
  listenerPos: Vector3 = new Vector3(0, 1.6, 0);
  _occOrigin: Vector3 = new Vector3();
  _occDir: Vector3 = new Vector3();
  _trackCursor: number = 0;

  constructor(actx: BaseAudioContext, mixer: Mixer, ctx: EngineContext) {
    this.actx = actx;
    this.mixer = mixer;
    this.ctx = ctx;
    for (let i = 0; i < MAX_EMITTERS; i++) this.emitters.push(new Emitter(actx));
  }

  /** Feed the AudioListener from the render camera. Called once per frame. */
  setListener(
    px: number,
    py: number,
    pz: number,
    fx: number,
    fy: number,
    fz: number,
    ux: number,
    uy: number,
    uz: number
  ): void {
    // Firefox still has no AudioParam listener position; it uses setPosition().
    const l = this.actx.listener as Omit<AudioListener, 'positionX'> &
      Partial<Pick<AudioListener, 'positionX'>>;
    const t = this.actx.currentTime;
    this.listenerPos.set(px, py, pz);
    if (l.positionX) {
      // setTargetAtTime rather than a hard set: the doppler-free smoothing kills
      // the zipper noise you otherwise get from a 60 Hz position update.
      l.positionX.setTargetAtTime(px, t, 0.02);
      l.positionY.setTargetAtTime(py, t, 0.02);
      l.positionZ.setTargetAtTime(pz, t, 0.02);
      l.forwardX.setTargetAtTime(fx, t, 0.02);
      l.forwardY.setTargetAtTime(fy, t, 0.02);
      l.forwardZ.setTargetAtTime(fz, t, 0.02);
      l.upX.setTargetAtTime(ux, t, 0.05);
      l.upY.setTargetAtTime(uy, t, 0.05);
      l.upZ.setTargetAtTime(uz, t, 0.05);
    } else {
      l.setPosition(px, py, pz);
      l.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  distanceTo(x: number, y: number, z: number): number {
    const l = this.listenerPos;
    return Math.hypot(x - l.x, y - l.y, z - l.z);
  }

  /**
   * Attenuation curve. Deliberately gentler than 1/r beyond ~40 m: real
   * gunfire at 150 m is still clearly audible, and pure inverse-distance makes
   * a level feel dead. Below 40 m it is very close to physical.
   */
  attenuation(dist: number): number {
    const near = REF / (REF + 0.85 * Math.max(0, dist - REF));
    const far = 0.055 * Math.pow(60 / Math.max(dist, 60), 0.55);
    return Math.max(near, dist > 45 ? far : 0);
  }

  /**
   * Occlusion test: how much geometry is between the listener and a point.
   * Returns 0 (clear) .. 1 (thick wall). Two rays — ear height and a raised
   * one — so a low crate does not fully mute a source behind it.
   */
  occlusionAt(x: number, y: number, z: number): number {
    const phys = this.ctx.get('physics');
    const l = this.listenerPos;
    const dx = x - l.x,
      dy = y - l.y,
      dz = z - l.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 0.8) return 0;
    const mask = phys.MASK.SIGHT;
    let blocked = 0;
    const o = this._occOrigin,
      dir = this._occDir;
    for (let i = 0; i < 2; i++) {
      const lift = i === 0 ? 0 : 0.55;
      o.set(l.x, l.y + lift, l.z);
      dir.set(x - o.x, y + lift * 0.5 - o.y, z - o.z);
      const len = dir.length();
      const hit = phys.raycast(o, dir, len - 0.25, mask);
      if (hit.hit) {
        // A thin partition muffles less than a bunker wall: use how far past the
        // first hit the ray continued as a crude thickness proxy.
        blocked += hit.distance < len * 0.9 ? 1 : 0.5;
      }
    }
    return blocked / 2;
  }

  /**
   * Grab an emitter. Returns null when the budget is full and the new sound is
   * less important than everything already playing. hold() then sets its end time.
   */
  acquire(opts: EmitterOptions): Emitter | null {
    const now = this.actx.currentTime;
    let em = null;
    for (const e of this.emitters) {
      if (e.free) {
        em = e;
        break;
      }
    }
    if (!em) {
      // Steal the least important voice that is closest to finishing.
      let worst = null,
        worstScore = Infinity;
      for (const e of this.emitters) {
        if (e.tracked) continue; // never steal a bed/loop
        const score = e.priority * 4 + Math.max(0, e.endTime - now);
        if (score < worstScore) {
          worstScore = score;
          worst = e;
        }
      }
      if (!worst || worst.priority > opts.priority + 0.25) return null;
      worst.detach();
      em = worst;
    }

    const t = opts.when ?? now;
    const dist = opts.dist ?? this.distanceTo(opts.x, opts.y, opts.z);
    const occ =
      opts.occlusion !== undefined ? opts.occlusion : this.occlusionAt(opts.x, opts.y, opts.z);
    const atten = (opts.atten ?? this.attenuation(dist)) * (1 - 0.62 * occ);

    em.free = false;
    em.priority = opts.priority;
    em.tracked = !!opts.tracked;
    em.userGain = opts.gain ?? 1;
    em._setPos(opts.x, opts.y, opts.z, t);

    // Air absorption + occlusion filtering.
    em.airLP.frequency.setValueAtTime(airCutoff(dist), t);
    const occCut = 20000 * Math.pow(0.021, occ); // 1.0 -> ~420 Hz
    em.occLP.frequency.setValueAtTime(clamp(occCut, 300, 20000), t);
    em.occHS.gain.setValueAtTime(-26 * occ, t);
    em.distGain.gain.setValueAtTime(clamp(atten * em.userGain, 0, 4), t);

    // Farther and more occluded => proportionally wetter.
    const send = opts.send * (0.5 + Math.min(dist, 90) * 0.022) * (1 + occ * 0.7);
    em.sendGain.gain.setValueAtTime(clamp(send, 0, 3), t);

    em.panner.connect(this.mixer.bus(opts.bus));
    if (send > 0) em.sendGain.connect(this.mixer.sendBus(opts.bus));
    return em;
  }

  /** Update an in-flight tracked emitter's occlusion/distance (beds, voices). */
  refresh(em: Emitter): void {
    if (em.free) return;
    const t = this.actx.currentTime;
    const p = em.pos;
    const dist = this.distanceTo(p.x, p.y, p.z);
    const occ = this.occlusionAt(p.x, p.y, p.z);
    const atten = this.attenuation(dist) * (1 - 0.62 * occ);
    em.airLP.frequency.setTargetAtTime(airCutoff(dist), t, 0.12);
    em.occLP.frequency.setTargetAtTime(clamp(20000 * Math.pow(0.021, occ), 300, 20000), t, 0.12);
    em.occHS.gain.setTargetAtTime(-26 * occ, t, 0.12);
    em.distGain.gain.setTargetAtTime(clamp(atten * em.userGain, 0, 4), t, 0.1);
  }

  /** Hand a voice's top node to an emitter and set its teardown time. */
  hold(em: Emitter, node: AudioNode, endTime: number): void {
    node.connect(em.input);
    em.attached = node;
    em.endTime = endTime;
  }

  update(): void {
    const now = this.actx.currentTime;
    for (const e of this.emitters) if (!e.free && !e.tracked && now > e.endTime) e.detach();

    // Re-evaluate one tracked emitter per frame: 40 emitters at 60 fps is a
    // 1.5 Hz refresh worst case, which is plenty for beds and walking NPCs and
    // costs at most two raycasts a frame.
    for (let n = 0; n < this.emitters.length; n++) {
      this._trackCursor = (this._trackCursor + 1) % this.emitters.length;
      const e = this.emitters[this._trackCursor];
      if (!e.free && e.tracked) {
        this.refresh(e);
        break;
      }
    }
  }
}
