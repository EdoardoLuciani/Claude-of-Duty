import * as AI from '../../ai/tuning.ts';
import type { EngineContext, SystemId } from '../../core/context.ts';
import type { EngineEventMap, EngineEventName } from '../../core/events.ts';
import * as INTEL from '../../intel/tuning.ts';
import * as PLAYER from '../../player/tuning.ts';
import * as WEAPONS from '../../weapons/defs.ts';
import { n3, numberField } from '../diagnostic-values.ts';
import { probeMap } from '../map-probe.ts';
import { packTgz } from './archive.ts';
import { hashAssets } from './assets.ts';
import {
  TELEMETRY_EVENTS,
  TELEMETRY_FORMAT,
  type TelemetryMark,
  type TelemetryMeta,
  type TelemetryRun,
  type TelemetryStamp,
  type TelemetrySummary,
} from './format.ts';
import { MarkPad } from './marks.ts';
import { recordPayload } from './payload.ts';
import { samplePlayer, SoldierSampler } from './samples.ts';

const PLAYER_HZ = 10;
const ENEMY_HZ = 5;
/** Play, in seconds, that may be lost without asking or saving. */
const UNSAVED_GRACE = 5;
/** How long the status line reports a mark or an export, in seconds. */
const NOTICE = 3;

/** A run while it is being recorded: the format types its events by their type, which a generic
 * recorder cannot, and its summary waits for the export. */
interface Recording extends Omit<TelemetryRun, 'events' | 'summary'> {
  events: (TelemetryStamp & { type: EngineEventName; data: Record<string, unknown> })[];
  /** Engine clocks when it began. */
  elapsed: number;
  raw: number;
  /** Ended by a restart. */
  over: boolean;
}

declare global {
  interface Window {
    __TELEMETRY__?: TelemetrySystem;
  }
}

function summarize({ events, elapsed, over }: Recording, now: number): TelemetrySummary {
  let wave = 0,
    kills = 0,
    end: TelemetrySummary['end'] = over ? 'restart' : 'playing';
  for (const { type, data } of events) {
    if (type === 'wave:start') wave = numberField(data, 'wave') ?? wave;
    else if (type === 'damage:dealt' && data.killed && data.source === 'player') kills++;
    else if (type === 'player:death') end = 'death';
    else if (type === 'engine:error') end = 'error';
  }
  const last = over ? events.at(-1)?.t : n3(now - elapsed);
  return { duration: last ?? null, wave, kills, end };
}

/**
 * Opt-in local gameplay recorder, loaded only for `?telemetry=1` and started after
 * shader warm-up, so ordinary play pays no cost. F7 marks a moment with a note and a
 * screenshot; F8 saves every run so far and keeps recording. See format.ts for the files and
 * tools/telemetry.ts for the report. `window.__TELEMETRY__` is this system.
 */
export class TelemetrySystem {
  static readonly id = 'telemetry';
  static readonly deps: SystemId[] = ['ui', 'audio'];

  /** One per run, in the order played; the last is being recorded. Empty until start(). */
  readonly runs: Recording[] = [];
  private ctx!: EngineContext;
  private pad!: MarkPad;
  private readonly soldiers = new SoldierSampler();
  private assets: Promise<Record<string, string>> = Promise.resolve({});
  private nextPlayer = 0;
  private nextEnemy = 0;
  /** Engine time at which the status line changes again. */
  private nextStatus = 0;
  /** Player samples since the last export. */
  private unsaved = 0;

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    if (e.code === 'F7') this.mark();
    else if (e.code === 'F8') void this.download();
    else if (!this.pad.handleKey(e.code)) return;
    e.preventDefault();
  };
  private readonly onBeforeUnload = (e: BeforeUnloadEvent): void => {
    if (!this.worthSaving) return;
    e.preventDefault();
    e.returnValue = '';
  };

  init(ctx: EngineContext): void {
    this.ctx = ctx;
    this.pad = new MarkPad(ctx);
    for (const type of TELEMETRY_EVENTS) ctx.events.on(type, (e): void => this.record(type, e));
    // Every other system has reset by now: this one starts last.
    ctx.events.on('game:restart', (): void => {
      const run = this.runs.at(-1);
      if (!run) return;
      run.over = true;
      this.beginRun();
    });
    addEventListener('keydown', this.onKey, true);
    addEventListener('beforeunload', this.onBeforeUnload);
    window.__TELEMETRY__ = this;
  }

  start(): void {
    this.assets = hashAssets();
    this.beginRun();
  }

  private get worthSaving(): boolean {
    return this.unsaved >= UNSAVED_GRACE * PLAYER_HZ;
  }

  private beginRun(): void {
    const { time, config } = this.ctx;
    const meta: TelemetryMeta = {
      format: TELEMETRY_FORMAT,
      run: this.runs.length + 1,
      startedAt: new Date().toISOString(),
      revision: import.meta.BUILD_REVISION ?? 'unknown',
      path: location.pathname + location.search,
      mode: config.mode,
      quality: config.quality,
      viewport: [innerWidth, innerHeight],
      userAgent: navigator.userAgent,
      playerHz: PLAYER_HZ,
      enemyHz: ENEMY_HZ,
      assets: {},
      tuning: { ai: AI, player: PLAYER, intel: INTEL, weapons: WEAPONS },
    };
    this.runs.push({
      meta,
      playerSamples: [],
      enemySamples: [],
      events: [],
      marks: [],
      elapsed: time.elapsed,
      raw: time.raw,
      over: false,
    });
    this.soldiers.reset();
    this.nextPlayer = this.nextEnemy = 0;
  }

  private stamp({ elapsed, raw }: Recording): TelemetryStamp {
    const { time } = this.ctx;
    return { t: n3(time.elapsed - elapsed), raw: n3(time.raw - raw), frame: time.frame };
  }

  private record<Type extends EngineEventName>(type: Type, payload: EngineEventMap[Type]): void {
    const run = this.runs.at(-1);
    run?.events.push({ ...this.stamp(run), type, data: recordPayload(payload) });
  }

  /** Runs after every other system, so a sample is the state that is about to be drawn. */
  lateUpdate(dt: number): void {
    const run = this.runs.at(-1);
    if (!run || dt <= 0) return;
    const raw = this.ctx.time.raw - run.raw;
    if (raw >= this.nextPlayer) {
      run.playerSamples.push(samplePlayer(this.ctx, this.stamp(run)));
      this.unsaved++;
      this.nextPlayer = (Math.floor(raw * PLAYER_HZ) + 1) / PLAYER_HZ;
    }
    if (raw >= this.nextEnemy) {
      run.enemySamples.push(this.soldiers.sample(this.ctx, this.stamp(run)));
      this.nextEnemy = (Math.floor(raw * ENEMY_HZ) + 1) / ENEMY_HZ;
    }
    if (this.ctx.time.raw >= this.nextStatus)
      this.status(`● REC RUN ${run.meta.run} · ${raw.toFixed(0)}s · F7 MARK · F8 EXPORT`, 1);
  }

  /** Also after a crash, when the scene still draws: a mark then still gets its picture. */
  afterRender(): void {
    this.pad.capture();
  }

  private status(text: string, seconds: number): void {
    this.pad.badge.textContent = text;
    this.nextStatus = this.ctx.time.raw + seconds;
  }

  /** Record where the player is and what they see, then ask for a note. */
  mark(): void {
    const run = this.runs.at(-1);
    if (!run) return;
    const mark: TelemetryMark = {
      ...this.stamp(run),
      note: '',
      screenshot: null,
      ...probeMap(this.ctx),
    };
    run.marks.push(mark);
    this.pad.add(mark);
    this.status(`MARK ${run.marks.length} SAVED · F8 EXPORT`, NOTICE);
  }

  /** Save every run so far, and the mark screenshots, as one archive. Recording goes on. */
  async download(): Promise<void> {
    if (!this.runs.length) return;
    this.pad.closeNote();
    this.pad.capture();
    this.unsaved = 0;
    const now = this.ctx.time.elapsed;
    const runs = this.runs.map((run): { run: Recording; summary: TelemetrySummary } => ({
      run,
      summary: summarize(run, now),
    }));
    const assets = await this.assets;
    const shots = await this.pad.screenshots(
      this.runs.flatMap(({ marks }): TelemetryMark[] => marks)
    );
    const files = runs.map(({ run, summary }): { name: string; data: Blob } => {
      const { meta, playerSamples, enemySamples, events, marks } = run;
      const file = {
        meta: { ...meta, assets },
        summary,
        playerSamples,
        enemySamples,
        events,
        marks,
      };
      return { name: `run-${meta.run}.json`, data: new Blob([JSON.stringify(file)]) };
    });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await packTgz([...files, ...shots]));
    link.download = `cod-telemetry-${this.runs[0].meta.startedAt.replace(/[:.]/g, '-')}.tgz`;
    link.click();
    setTimeout((): void => URL.revokeObjectURL(link.href), 1000);
    this.status(`EXPORTED ${link.download}`, NOTICE);
  }

  /** Leaving for the Start menu would lose the runs, so it saves them. */
  dispose(): void {
    if (this.worthSaving) void this.download();
    removeEventListener('keydown', this.onKey, true);
    removeEventListener('beforeunload', this.onBeforeUnload);
    this.pad.dispose();
    if (window.__TELEMETRY__ === this) delete window.__TELEMETRY__;
  }
}
