import { Vector3 } from 'three';

import type { ActionId } from '../core/bindings.ts';
import { DEFAULT_BINDINGS } from '../core/bindings.ts';
import type { EngineContext, SystemId } from '../core/context.ts';
import type { EngineEventName } from '../core/events.ts';
import { hasOwn, isPlayerActor } from '../core/guards.ts';
import { packTgz } from './archive.ts';
import { entries, field, heapMb, n3, numberField, stringField, vec } from './diagnostic-values.ts';
import { probeMap } from './map-probe.ts';
import { trackNodeBuilders } from './native-builds.ts';
import { rendererCounters } from './render-info.ts';

const SCHEMA = 6;
const PLAYER_HZ = 10;
const ENEMY_HZ = 5;
const ACTIONS = Object.keys(DEFAULT_BINDINGS).filter((name): name is ActionId =>
  hasOwn(DEFAULT_BINDINGS, name)
);
const EVENTS = [
  'weapon:fire',
  'weapon:reload',
  'shot:resolved',
  'bullet:impact',
  'damage:dealt',
  'damage:taken',
  'actor:death',
  'ai:bark',
  'wave:start',
  'wave:complete',
  'score:change',
  'market:open',
  'market:close',
  'ammo:pickup',
  'player:state',
  'player:jump',
  'player:mantle',
  'player:land',
  'player:footstep',
  'player:death',
  'player:respawn',
  'player:heal',
  'hud:heard',
  'hud:search',
  'radio:strike',
  'explosion',
  'game:restart',
  'engine:error',
] as const satisfies readonly EngineEventName[];

/*
 * `ctx.time.raw` is clamped to 100 ms per frame (src/core/engine.ts), so a four-second
 * hang and a 120 ms stutter advance it equally. Frame gaps, hitches and long tasks are
 * therefore measured on the wall clock.
 */
const HITCH_MS = 50;
const HITCH_EMA = 3;
const MAX_RECORDS = 400;

/** One exported JSON row. Rows are written, never read back, so their fields stay untyped. */
type Row = Record<string, unknown>;
interface TelemetryEvent extends Row {
  type: string;
}
interface TelemetryMark extends Row {
  label: string;
  note: string;
  screenshot: string | null;
}
interface HitchRecord extends Row {
  wallMs: number;
}
interface LongTaskRecord extends Row {
  ms: number;
  blockingMs: number;
}
interface TelemetryMeta extends Row {
  startedAt: string;
  provenance: { revision: string; world: 'unknown' | Record<string, string | undefined> };
}
interface RenderSnapshot {
  nodeBuilders: number | null;
  geometries: number;
  textures: number;
  heapMb: number | null;
}

declare global {
  interface Window {
    __TELEMETRY__?: TelemetrySystem;
  }
}

/** Keep only the worst records so a long session stays bounded. Returns whether one was lost. */
function pushWorst<K extends string, T extends Record<K, number>>(
  list: T[],
  record: T,
  key: K
): boolean {
  if (list.length < MAX_RECORDS) {
    list.push(record);
    return false;
  }
  let least = 0;
  for (let i = 1; i < list.length; i++) if (list[i][key] < list[least][key]) least = i;
  if (record[key] > list[least][key]) list[least] = record;
  return true;
}

const delta = (
  before: number | null | undefined,
  after: number | null | undefined
): number | null => (before == null || after == null ? null : after - before);

const shortUrl = (url: unknown): string | null =>
  typeof url === 'string' && url
    ? url.replace(/^[a-z]+:\/\/[^/]+/i, '').replace(/[?#].*$/, '')
    : null;

function entityId(entity: unknown): string | null {
  if (isPlayerActor(entity)) return 'player';
  const id = numberField(entity, 'id');
  return id === null ? stringField(entity, 'name') : `ai:${id}`;
}

const ENTITY_FIELDS: ReadonlySet<string> = new Set(['actor', 'shooter', 'target', 'source']);
/** Entities and weapons become ids and vectors rounded triples; other objects are dropped. */
function eventField(key: string, value: unknown): unknown {
  if (value == null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return n3(value);
  if (value instanceof Vector3) return vec(value);
  if (key === 'weapon') return stringField(value, 'id');
  return ENTITY_FIELDS.has(key) ? entityId(value) : undefined;
}

const PANEL_STYLE = {
  position: 'fixed',
  left: '50%',
  zIndex: '100000',
  transform: 'translateX(-50%)',
  padding: '6px 9px',
  color: '#d7f7ff',
  background: 'rgba(2,8,12,.85)',
  border: '1px solid rgba(90,210,255,.55)',
  borderRadius: '3px',
  font: '600 10px/1.2 ui-monospace,monospace',
  letterSpacing: '.08em',
};

/**
 * Opt-in local gameplay recorder, loaded only for `?telemetry=1` and started after
 * shader warm-up, so ordinary play pays no cost. `window.__TELEMETRY__` is this system.
 */
export class TelemetrySystem {
  static readonly id = 'telemetry';
  static readonly deps: SystemId[] = ['ui', 'audio'];

  declare ctx: EngineContext;
  recording: boolean = false;
  exported: boolean = false;
  meta: TelemetryMeta | null = null;
  playerSamples: Row[] = [];
  enemySamples: Row[] = [];
  events: TelemetryEvent[] = [];
  markers: TelemetryMark[] = [];
  hitches: HitchRecord[] = [];
  longTasks: LongTaskRecord[] = [];
  _hitchDropped: number = 0;
  _taskDropped: number = 0;
  _maxAlive: number = 0;
  _enemyState: Map<number, string> = new Map();
  _contacts: Map<number, string> = new Map();
  _move: { x: number; y: number } = { x: 0, y: 0 };

  _startElapsed: number = 0;
  _startRaw: number = 0;
  _startWall: number = 0;
  _stopElapsed: number | null = null;
  _stopRaw: number | null = null;
  _nextPlayerRaw: number = 0;
  _nextEnemyRaw: number = 0;
  _lastBadgeAt: number = -Infinity;

  _lastFrameWall: number | null = null;
  _resumedAt: number = -Infinity;
  _frameEma: number = 16.7;
  /** Frame gaps since the last player sample. */
  _frames: { count: number; sum: number; max: number } = { count: 0, sum: 0, max: 0 };
  _prevInfo: RenderSnapshot | null = null;
  _nativeBuilds: ReturnType<typeof trackNodeBuilders> | null = null;
  _observer: PerformanceObserver | null = null;
  _observing: string | null = null;
  _provenanceReady: Promise<void> | null = null;

  /** Marks waiting for the next rendered frame, then their screenshots. */
  _grabQueue: TelemetryMark[] = [];
  _shots: Map<TelemetryMark, Promise<Blob | null>> = new Map();
  _offscreen: HTMLCanvasElement | null = null;
  declare badge: HTMLDivElement;
  declare _note: HTMLDivElement;
  declare _noteInput: HTMLInputElement;
  _noteMark: TelemetryMark | null = null;
  _restoreInput: { frozen: boolean; enabled: boolean; control: boolean } | null = null;
  _off: Array<() => void> = [];

  init(ctx: EngineContext): void {
    this.ctx = ctx;
    for (const type of EVENTS)
      this._off.push(ctx.events.on(type, (e): void => this._recordEvent(type, e)));
    this._wrapRender();
    this._buildUi();

    const onKey = (e: KeyboardEvent): void => this._onKey(e);
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (this.exported || (!this.events.length && !this.playerSamples.length)) return;
      e.preventDefault();
      e.returnValue = '';
    };
    // A hidden tab stops rAF entirely, which looks exactly like an enormous freeze.
    const onVisibility = (): void => {
      if (!document.hidden) this._resumedAt = performance.now();
    };
    addEventListener('visibilitychange', onVisibility);
    addEventListener('keydown', onKey, true);
    addEventListener('beforeunload', onBeforeUnload);
    this._off.push((): void => {
      removeEventListener('visibilitychange', onVisibility);
      removeEventListener('keydown', onKey, true);
      removeEventListener('beforeunload', onBeforeUnload);
    });
    window.__TELEMETRY__ = this;
  }

  _onKey(e: KeyboardEvent): void {
    if (e.repeat) return;
    if (this._noteMark && (e.code === 'Escape' || e.code === 'Enter')) {
      e.preventDefault();
      if (e.code === 'Enter') this._closeNote();
    } else if (e.code === 'F7') {
      e.preventDefault();
      this.mark();
    } else if (e.code === 'F8') {
      e.preventDefault();
      void this.download();
    }
  }

  _wrapRender(): void {
    const render = this.ctx.get('render');
    const draw = render.render.bind(render);
    render.render = (ctx): void => {
      const probing = this.recording && !ctx.engine.error;
      if (probing) this._probeFrame(performance.now());
      draw(ctx);
      // The scene still draws after a crash or stop, so pending marks still get their picture.
      for (const mark of this._grabQueue.splice(0)) this._grab(mark);
      if (probing) this._afterRender(ctx.engine.gameplaySuspended);
    };
  }

  /** Samples run after the draw: Three has reset its per-frame counters before then. */
  _afterRender(suspended: boolean): void {
    if (suspended) {
      this._resetFrames();
      return;
    }
    const raw = this.ctx.time.raw - this._startRaw;
    if (raw >= this._nextPlayerRaw) {
      this._samplePlayer();
      this._nextPlayerRaw = (Math.floor(raw * PLAYER_HZ) + 1) / PLAYER_HZ;
    }
    if (raw >= this._nextEnemyRaw) {
      this._sampleEnemies();
      this._nextEnemyRaw = (Math.floor(raw * ENEMY_HZ) + 1) / ENEMY_HZ;
    }
    this._updateBadge();
  }

  start(): { recording: boolean; startedAt: string } {
    const { time, config } = this.ctx;
    this._nativeBuilds?.dispose();
    this._nativeBuilds = trackNodeBuilders(this.ctx.get('render').renderer);
    this._closeNote();
    this.playerSamples = [];
    this.enemySamples = [];
    this.events = [];
    this.markers = [];
    this.hitches = [];
    this.longTasks = [];
    this._grabQueue = [];
    this._shots.clear();
    this._enemyState.clear();
    this._contacts.clear();
    this._maxAlive = 0;
    this._hitchDropped = 0;
    this._taskDropped = 0;
    this._startElapsed = time.elapsed;
    this._startRaw = time.raw;
    this._startWall = performance.now();
    this._stopElapsed = null;
    this._stopRaw = null;
    this._nextPlayerRaw = 0;
    this._nextEnemyRaw = 0;
    this._lastFrameWall = null;
    this._frameEma = 16.7;
    this._resetFrames();
    this._prevInfo = null;
    this._observe();
    const startedAt = new Date().toISOString();
    this.meta = {
      schema: SCHEMA,
      startedAt,
      quality: config.quality,
      deterministic: config.deterministic,
      viewport: [innerWidth, innerHeight],
      userAgent: navigator.userAgent,
      playerHz: PLAYER_HZ,
      enemyHz: ENEMY_HZ,
      observers: this._observing,
      path: location.pathname + location.search,
      transform: this.ctx.get('world')._xform.elements,
      provenance: { revision: import.meta.BUILD_REVISION ?? 'unknown', world: 'unknown' },
    };
    this._fillWorldProvenance();
    this.recording = true;
    this.exported = false;
    this._push('session:start', { quality: config.quality });
    this._updateBadge(true);
    return { recording: true, startedAt };
  }

  stop(): Row {
    if (this.recording) {
      this._push('session:stop', {});
      this._stopElapsed = this.ctx.time.elapsed;
      this._stopRaw = this.ctx.time.raw;
      this.recording = false;
      this._nativeBuilds?.dispose();
      this._observer?.disconnect();
      this._updateBadge(true);
    }
    return this.summary();
  }

  /** Record where the player is and what they see, then ask for a note. */
  mark(label = 'manual'): TelemetryMark | null {
    if (!this.recording) return null;
    const mark: TelemetryMark = {
      ...this._stamp(),
      wall: this._wall(performance.now()),
      label: label.slice(0, 80),
      note: '',
      screenshot: null,
      player: vec(this.ctx.get('player').feetPosition),
      ...probeMap(this.ctx),
    };
    this.markers.push(mark);
    this._grabQueue.push(mark);
    this._openNote(mark);
    this.badge.textContent = `MARK ${this.markers.length} SAVED · F8 EXPORT`;
    return mark;
  }

  _resetFrames(): void {
    this._frames.count = this._frames.sum = this._frames.max = 0;
  }

  /**
   * Time the gap between render calls, even while gameplay is suspended. The gap covers
   * the previous frame's render plus this frame's update.
   */
  _probeFrame(now: number): void {
    const last = this._lastFrameWall;
    this._lastFrameWall = now;
    const before = this._prevInfo;
    const after = (this._prevInfo = this._renderSnapshot());
    if (last === null) return;
    const ms = now - last;
    const hidden = last < this._resumedAt;
    if (!hidden) {
      this._frames.count++;
      this._frames.sum += ms;
      this._frames.max = Math.max(this._frames.max, ms);
    }
    // Slow machines must adapt without letting a single freeze dominate the baseline.
    const threshold = Math.max(HITCH_MS, this._frameEma * HITCH_EMA);
    this._frameEma = this._frameEma * 0.9 + Math.min(ms, threshold) * 0.1;
    if (ms < threshold) return;
    const hitch = {
      ...this._stamp(),
      wall: this._wall(now),
      wallMs: n3(ms) ?? 0,
      gameDtMs: n3(this.ctx.time.dt * 1000),
      suspended: hidden,
      // Activity inside the gap, not GPU compilation timings or proof of an upload.
      render: {
        dNodeBuilders: delta(before?.nodeBuilders, after.nodeBuilders),
        dGeometries: delta(before?.geometries, after.geometries),
        dTextures: delta(before?.textures, after.textures),
      },
      heapMb: after.heapMb,
      dHeapMb: delta(before?.heapMb, after.heapMb),
    };
    if (pushWorst(this.hitches, hitch, 'wallMs')) this._hitchDropped++;
    this._updateBadge(true);
  }

  _renderSnapshot(): RenderSnapshot {
    const memory = this.ctx.get('render').renderer.info.memory;
    return {
      nodeBuilders: this._nativeBuilds?.count ?? null,
      geometries: memory.geometries,
      textures: memory.textures,
      heapMb: heapMb(),
    };
  }

  /** Who held the main thread. `longtask` is the fallback without `long-animation-frame`;
   *  both report the same stalls, so only one is ever active. */
  _observe(): void {
    this._observer?.disconnect();
    this._observer = null;
    const types = PerformanceObserver.supportedEntryTypes;
    this._observing =
      ['long-animation-frame', 'longtask'].find((type): boolean => types.includes(type)) ?? null;
    if (!this._observing) return; // Frame gaps still record the stalls.
    this._observer = new PerformanceObserver((list): void => {
      for (const entry of list.getEntries()) this._recordTask(entry);
    });
    this._observer.observe({ type: this._observing });
  }

  _recordTask(entry: PerformanceEntry): void {
    // The loading frame is reported after recording starts, but is not part of it.
    if (!this.recording || entry.startTime < this._startWall) return;
    const ms = n3(entry.duration) ?? 0;
    const task = {
      kind: entry.entryType,
      wall: this._wall(entry.startTime),
      ms,
      // Long tasks report no blocking share: the whole task blocked.
      blockingMs: n3(numberField(entry, 'blockingDuration')) ?? ms,
      // The browser freezes this list, so sort a copy.
      scripts: entries(field(entry, 'scripts'))
        .toSorted(
          (a, b): number => (numberField(b, 'duration') ?? 0) - (numberField(a, 'duration') ?? 0)
        )
        .slice(0, 6)
        .map((script): Row => ({
          ms: n3(field(script, 'duration')),
          fn: stringField(script, 'sourceFunctionName') || null,
          url: shortUrl(field(script, 'sourceURL')),
          type: stringField(script, 'invokerType'),
          forcedMs: n3(field(script, 'forcedStyleAndLayoutDuration')),
        })),
    };
    if (pushWorst(this.longTasks, task, 'ms')) this._taskDropped++;
  }

  /** Wall-clock seconds since recording started; hitches, tasks and marks share it. */
  _wall(at: number): number | null {
    return n3((at - this._startWall) / 1000);
  }

  _time(): number | null {
    return n3((this._stopElapsed ?? this.ctx.time.elapsed) - this._startElapsed);
  }

  _rawTime(): number | null {
    return n3((this._stopRaw ?? this.ctx.time.raw) - this._startRaw);
  }

  _stamp(): Row {
    return { t: this._time(), raw: this._rawTime(), frame: this.ctx.time.frame };
  }

  /** Identify the world this session loaded, not whatever is deployed at export time. */
  _fillWorldProvenance(): void {
    const session = this.meta;
    this._provenanceReady = this.ctx.get('models').worldPrefetch.then(({ meta }): void => {
      if (session) session.provenance.world = { sourceHash: meta.sourceHash, ...meta.assets };
    });
  }

  _push(type: string, data: Row): void {
    if (this.recording) this.events.push({ ...this._stamp(), type, ...data });
  }

  _recordEvent(type: EngineEventName, payload: object): void {
    if (!this.recording) return;
    const data: Row = {};
    for (const [key, value] of Object.entries(payload)) {
      const recorded = eventField(key, value);
      if (recorded !== undefined) data[key] = recorded;
    }
    this._push(type, data);
  }

  _samplePlayer(): void {
    const ctx = this.ctx;
    const p = ctx.get('player');
    const w = ctx.get('weapons');
    const ai = ctx.get('ai');
    const game = ctx.get('game');
    const market = ctx.get('market');
    const hp = p.health;
    const ws = w.state;
    const input = ctx.input;
    const actions = [];
    for (const name of ACTIONS) if (input.action(name)) actions.push(name);
    input.moveVector(this._move);
    const wave = ai.getWaveState();
    const { count, sum, max } = this._frames;

    this.playerSamples.push({
      ...this._stamp(),
      // Wall time per frame since the last sample; the game clock hides long frames.
      frameMs: count ? n3(sum / count) : null,
      frameMsMax: count ? n3(max) : null,
      position: vec(p.feetPosition),
      eye: vec(ctx.camera.position),
      velocity: vec(p.velocity),
      yaw: n3(p.yaw),
      pitch: n3(ctx.camera.rotation.x),
      fov: n3(ctx.camera.fov),
      state: p.state ?? null,
      stance: p.stance,
      grounded: p.grounded,
      sprinting: p.sprinting,
      sliding: p.sliding,
      mantling: p.mantling,
      health: n3(hp.value),
      armour: n3(hp.armour),
      suppression: n3(hp.suppression),
      dead: hp.dead,
      bandages: p.bandages,
      healing: p.healCtrl.active,
      healProgress: n3(p.healCtrl.progress),
      weapon: w.activeId,
      mode: ws?.mode ?? null,
      ammo: ws?.mag ?? null,
      reserve: ws?.reserve ?? null,
      reloading: w.reloading,
      ads: w.adsProgress > 0.5,
      grenades: w.grenade.count,
      actions,
      move: [n3(this._move.x), n3(this._move.y)],
      look: [n3(input.look.x), n3(input.look.y)],
      wave: wave.number,
      remaining: wave.remaining,
      incoming: wave.incoming,
      score: game.score,
      kills: game.kills,
      marketOpen: market.open,
      credits: market.credits,
      contacts: this._contacts.size,
      dt: n3(ctx.time.dt),
      scale: n3(ctx.time.scale),
      ...rendererCounters(ctx.get('render').renderer),
    });
    this._resetFrames();
  }

  _sampleEnemies(): void {
    const ctx = this.ctx;
    const ai = ctx.get('ai');
    const agents = ai.agents;
    const contacts = new Map<number, string>();
    for (const a of ai.getHudActors()) {
      const source = a.lastFired > a.lastSeen ? 'fire' : 'los';
      contacts.set(a.id, source);
      const previousSource = this._contacts.get(a.id);
      if (previousSource === source) continue;
      if (previousSource) {
        this._push('hud:contact', { actor: `ai:${a.id}`, active: false, source: previousSource });
      }
      this._push('hud:contact', {
        actor: `ai:${a.id}`,
        active: true,
        source,
        position: [n3(a.hudX), n3(a.position.y), n3(a.hudZ)],
      });
    }
    for (const [id, source] of this._contacts) {
      if (!contacts.has(id))
        this._push('hud:contact', { actor: `ai:${id}`, active: false, source });
    }
    this._contacts = contacts;

    const rows = [];
    const grid = ai.grid;
    for (const a of agents) {
      if (!a.alive) continue;
      const previous = this._enemyState.get(a.id);
      if (previous !== a.state) {
        this._push('ai:state', { actor: `ai:${a.id}`, from: previous ?? null, to: a.state });
        this._enemyState.set(a.id, a.state);
      }
      const contact = contacts.has(a.id);
      let navFloor = null,
        navSurface = null,
        navComponent = null;
      if (grid) {
        const surface = grid.inspect(a.position);
        if (surface.success && surface.nearestRef) {
          navFloor = n3(surface.nearestPoint.y);
          navSurface = surface.nearestRef;
          navComponent = grid.components.get(navSurface) ?? null;
        }
      }
      rows.push({
        id: a.id,
        variant: a.variantName,
        position: vec(a.position),
        velocity: vec(a.velocity),
        yaw: n3(a.yaw),
        speed: n3(a.speed),
        health: n3(a.health),
        state: a.state,
        stateTime: n3(a.stateTime),
        squad: a.squad?.id ?? null,
        role: a.role,
        crouch: a.crouch,
        peeking: a.peek.active,
        wantFire: a.wantFire,
        suppression: n3(a.suppression),
        hasTarget: a.hasTarget,
        targetVisible: a.targetVisible,
        lastKnown: vec(a.lastKnown),
        lastKnownAge: n3(a.lastKnownAge),
        visualAge: n3(a.visualAge),
        combatAction: a.combatAction ?? null,
        contactKind: a.lastKnownKind ?? null,
        targetSample: a.targetSample,
        observationSearch: a.search.observing,
        coverFailure: a.combat.coverFailure ?? null,
        elevatedRole: a.squad?.elevated === a,
        elevationStatus: a.squad?.elevationStatus ?? null,
        lastSeenAge: n3(ctx.time.elapsed - a.lastSeen),
        lastFiredAge: n3(ctx.time.elapsed - a.lastFired),
        cover: a.cover ? vec(a.cover) : null,
        coverPosition: a.cover ? vec(a.coverPos) : null,
        moveTarget: a.travel.hasMoveTarget ? vec(a.travel.moveTarget) : null,
        pathLength: a.travel.pathLen,
        pathIndex: a.travel.pathIndex,
        pathRequest: a.travel.pathOutcome ? vec(a.travel.pendingDest) : null,
        waypoint: a.travel.hasMoveTarget ? vec(a.travel.path[a.travel.pathIndex]) : null,
        path: a.travel.hasMoveTarget
          ? a.travel.path.slice(a.travel.pathIndex, a.travel.pathLen).map(vec)
          : null,
        vault: a.vault.outcome ?? null,
        vaultT: n3(a.vault.t),
        recovery: a.recovery.outcome ?? null,
        recoveryAttempts: a.recovery.attempts,
        relocations: a.recovery.relocations,
        rollback: a.recovery.lastRollback ?? null,
        searchTravelUntil: n3(a.search.travelUntil),
        searchUntil: n3(a.search.until),
        pathPending: a.travel.pathPending,
        stuckTime: n3(a.recovery.stuckTimer),
        fireBlock: a.rifle.fireBlock ?? null,
        pathOutcome: a.travel.pathOutcome ?? null,
        pathObjective: a.travel.pathObjective ?? null,
        pathReqFloor: n3(a.travel.pathReqFloor),
        pathResFloor: n3(a.travel.pathResFloor),
        navFloor,
        navSurface,
        navComponent,
        pathReason: a.travel.pathReason ?? null,
        pathStartSurface: a.travel.pathStartSurface || null,
        pathGoalSurface: a.travel.pathGoalSurface || null,
        search: a.search.outcome ?? null,
        lodIrrelevant: a.lodIrrelevant,
        hudContact: contact,
        hudPosition: contact ? [n3(a.hudX), n3(a.hudZ)] : null,
        hudFade: contact ? n3(a.hudFade) : null,
      });
    }
    const alive = rows.length;
    this._maxAlive = Math.max(this._maxAlive, alive);

    const squads = [];
    for (const s of ai.squads) {
      squads.push({
        id: s.id,
        alive: s.alive,
        intent: s.intent,
        why: s.why,
        contactAge: n3(s.contactAge),
        planted: s.planted,
        wrapper: s.wrapper?.id ?? null,
        flanker: s.flanker?.id ?? null,
      });
    }
    this.enemySamples.push({ ...this._stamp(), alive, enemies: rows, squads });
  }

  summary(): Row {
    const counts: Record<string, number> = {};
    for (const { type } of this.events) counts[type] = (counts[type] ?? 0) + 1;
    return {
      duration: this._time(),
      rawDuration: this._rawTime(),
      playerSamples: this.playerSamples.length,
      enemySamples: this.enemySamples.length,
      events: this.events.length,
      markers: this.markers.length,
      maxAlive: this._maxAlive,
      counts,
      hitches: this.hitches.length,
      hitchDropped: this._hitchDropped,
      worstHitchMs: this.hitches.reduce((worst, h): number => Math.max(worst, h.wallMs), 0),
      longTasks: this.longTasks.length,
      longTaskDropped: this._taskDropped,
      longTaskMs: n3(this.longTasks.reduce((sum, task): number => sum + task.blockingMs, 0)),
    };
  }

  snapshot(): Row {
    return {
      schema: SCHEMA,
      meta: this.meta,
      summary: this.summary(),
      playerSamples: this.playerSamples,
      enemySamples: this.enemySamples,
      events: this.events,
      markers: this.markers,
      hitches: this.hitches,
      longTasks: this.longTasks,
    };
  }

  /** Stop, then save `telemetry.json` and the mark screenshots as one archive. */
  async download(): Promise<{ filename: string; bytes: number; summary: Row } | null> {
    if (!this.meta) return null;
    this._closeNote();
    this.stop();
    for (const mark of this._grabQueue.splice(0)) this._grab(mark);
    await this._provenanceReady;
    const shots = [];
    for (const [i, mark] of this.markers.entries()) {
      const data = await this._shots.get(mark);
      if (!data) continue;
      mark.screenshot = `marks/${String(i + 1).padStart(3, '0')}.jpg`;
      shots.push({ name: mark.screenshot, data });
    }
    const json = new Blob([JSON.stringify(this.snapshot())]);
    const archive = await packTgz([{ name: 'telemetry.json', data: json }, ...shots]);
    const filename = `cod-telemetry-${this.meta.startedAt.replace(/[:.]/g, '-')}.tgz`;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(archive);
    link.download = filename;
    link.click();
    setTimeout((): void => URL.revokeObjectURL(link.href), 1000);
    this.exported = true;
    this.badge.textContent = `EXPORTED ${filename}`;
    return { filename, bytes: archive.size, summary: this.summary() };
  }

  /** Copy the canvas at half size right after a draw, while its contents are valid. */
  _grab(mark: TelemetryMark): void {
    const { canvas } = this.ctx;
    const copy = (this._offscreen ??= document.createElement('canvas'));
    copy.width = canvas.width >> 1;
    copy.height = canvas.height >> 1;
    copy.getContext('2d')?.drawImage(canvas, 0, 0, copy.width, copy.height);
    const { promise, resolve } = Promise.withResolvers<Blob | null>();
    copy.toBlob(resolve, 'image/jpeg', 0.7);
    this._shots.set(mark, promise);
  }

  _buildUi(): void {
    this.badge = document.createElement('div');
    this.badge.textContent = 'TELEMETRY ARMED';
    Object.assign(this.badge.style, PANEL_STYLE, {
      bottom: '8px',
      pointerEvents: 'none',
      userSelect: 'none',
    });
    this._noteInput = document.createElement('input');
    this._noteInput.maxLength = 160;
    this._noteInput.autocomplete = 'off';
    this._noteInput.spellcheck = false;
    this._noteInput.placeholder = 'note · enter save';
    Object.assign(this._noteInput.style, {
      width: '320px',
      border: '0',
      outline: 'none',
      background: 'transparent',
      color: 'inherit',
      font: 'inherit',
    });
    this._note = document.createElement('div');
    Object.assign(this._note.style, PANEL_STYLE, { bottom: '36px', display: 'none' });
    this._note.append(this._noteInput);
    document.body.append(this.badge, this._note);
  }

  _openNote(mark: TelemetryMark): void {
    this._closeNote();
    this._noteMark = mark;
    const { input } = this.ctx;
    const player = this.ctx.get('player');
    this._restoreInput = {
      frozen: input.frozen,
      enabled: input.enabled,
      control: player.controlEnabled,
    };
    input.frozen = true;
    input.enabled = false;
    player.setControlEnabled(false);
    this._noteInput.value = '';
    this._note.style.display = '';
    queueMicrotask((): void => this._noteInput.focus());
  }

  _closeNote(): void {
    if (!this._noteMark || !this._restoreInput) return;
    this._noteMark.note = this._noteInput.value.trim();
    this._noteMark = null;
    this._note.style.display = 'none';
    const { input } = this.ctx;
    const player = this.ctx.get('player');
    input.frozen = this._restoreInput.frozen;
    // The shop, pause menu or Start may have handed control back meanwhile; keep it.
    input.enabled ||= this._restoreInput.enabled;
    player.setControlEnabled(player.controlEnabled || this._restoreInput.control);
    this._updateBadge(true);
  }

  _updateBadge(force = false): void {
    const raw = this._rawTime() ?? 0;
    if (!force && raw - this._lastBadgeAt < 1) return;
    this._lastBadgeAt = raw;
    const hitches = this.hitches.length;
    this.badge.textContent = this.recording
      ? `● REC ${raw.toFixed(0)}s${hitches ? ` · ${hitches} HITCH${hitches === 1 ? '' : 'ES'}` : ''} · F7 MARK · F8 EXPORT`
      : `TELEMETRY ${this.exported ? 'EXPORTED' : 'STOPPED · F8 EXPORT'}`;
  }

  // Engine teardown disposes every system, even one whose init never ran or failed.
  /* oxlint-disable typescript/no-unnecessary-condition */
  dispose(): void {
    this._nativeBuilds?.dispose();
    this._observer?.disconnect();
    for (const off of this._off.splice(0)) off();
    this.badge?.remove();
    this._note?.remove();
    if (window.__TELEMETRY__ === this) delete window.__TELEMETRY__;
  }
  /* oxlint-enable typescript/no-unnecessary-condition */
}
