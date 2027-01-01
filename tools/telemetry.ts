#!/usr/bin/env bun
/**
 * Report on a telemetry archive (`?telemetry=1`, then F8), or set several side by side.
 * Usage: bun tools/telemetry.ts ~/Downloads/cod-telemetry-<time>.tgz [<other>.tgz ...]
 * For other questions, read the runs with readTelemetry(); src/dev/telemetry/format.ts lists the fields.
 */
import { basename } from 'node:path';
import { parseArgs } from 'node:util';

import { MathUtils, Vector3 } from 'three';

import { STATE } from '../src/ai/agent-state.ts';
import type { RecordedVector } from '../src/dev/diagnostic-values.ts';
import type { TelemetryEvent, TelemetryRun } from '../src/dev/telemetry/format.ts';
import { readTelemetry } from './lib/telemetry-archive.ts';

type EventOf<Type extends TelemetryEvent['type']> = Extract<TelemetryEvent, { type: Type }>;
type Row = [label: string, value: string];

/** Upper edges of the range bands shots are counted in, in metres. */
const BANDS = [10, 20, 30, 50, Infinity];
/** Soldier states that come before a fight, in which nothing blocks a shot it would not take. */
const UNAWARE: ReadonlySet<string> = new Set([STATE.IDLE, STATE.PATROL, STATE.ALERT]);
/** Hits this long before a death count towards it, in seconds. */
const LAST_HITS = 5;

function eventsOf<Type extends TelemetryEvent['type']>(
  { events }: TelemetryRun,
  type: Type
): EventOf<Type>[] {
  return events.filter((event): event is EventOf<Type> => event.type === type);
}

const vector = (v: RecordedVector): Vector3 => new Vector3(...v.map(Number));
const degreesBetween = (a: Vector3, b: Vector3): number => MathUtils.radToDeg(a.angleTo(b));
const share = (part: number, whole: number): string =>
  whole ? `${Math.round((100 * part) / whole)}%` : '–';
function median(values: number[]): string {
  const sorted = values.toSorted((a, b): number => a - b);
  return sorted.length ? sorted[sorted.length >> 1].toFixed(1) : '–';
}
const time = (seconds: number | null): string => {
  const whole = Math.round(seconds ?? 0);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/** How a run went: how long it lasted, how far it got and what ended it. */
function runRows(runs: TelemetryRun[]): Row[] {
  return runs.map((run): Row => {
    const last = run.events.at(-1);
    const death = eventsOf(run, 'player:death').at(0);
    // The game runs on behind the game-over screen.
    const duration = death?.t ?? Math.max(last?.t ?? 0, run.playerSamples.at(-1)?.t ?? 0);
    const wave = eventsOf(run, 'wave:start').at(-1)?.data.wave ?? 0;
    const kills = eventsOf(run, 'damage:dealt').filter(
      ({ data }): boolean => !!data.killed && data.source === 'player'
    ).length;
    const end = eventsOf(run, 'engine:error').length
      ? 'error'
      : death
        ? 'death'
        : last?.type === 'game:restart'
          ? 'restart'
          : 'still playing';
    return [`run ${run.meta.run}`, `${time(duration)}, wave ${wave}, ${kills} kills, ${end}`];
  });
}

/** Each soldier round by range: how many hit, and by how many degrees the aim trailed the player,
 * the gun missed the aim, and spread moved the round off the gun. */
function soldierShotRows(runs: TelemetryRun[]): Row[] {
  const bands = BANDS.map((edge) => ({
    edge,
    shots: 0,
    seen: 0,
    hits: 0,
    trail: [] as number[],
    gun: [] as number[],
    spread: [] as number[],
  }));
  for (const run of runs) {
    const resolved = new Map(
      eventsOf(run, 'shot:resolved').map((e): [number, typeof e.data] => [e.data.shot, e.data])
    );
    for (const { data } of eventsOf(run, 'shot:fired')) {
      const end = resolved.get(data.shot);
      if (!data.targetAt || !end) continue;
      const [aim, bore] = [vector(data.aim), vector(data.bore)];
      const sight = vector(data.targetAt).sub(vector(data.from));
      const band = bands.find(({ edge }): boolean => sight.length() < edge)!;
      band.shots++;
      if (data.targetVisible) band.seen++;
      if (end.target === 'player') band.hits++;
      band.trail.push(degreesBetween(sight, aim));
      band.gun.push(degreesBetween(aim, bore));
      band.spread.push(degreesBetween(bore, vector(end.to).sub(vector(end.from))));
    }
  }
  return bands.map(({ edge, shots, seen, hits, trail, gun, spread }): Row => [
    edge === Infinity ? 'further' : `under ${edge} m`,
    shots
      ? `${share(hits, shots)} of ${shots} hit, ${share(seen, shots)} in view, off by ` +
        `${median(trail)}° aim ${median(gun)}° gun ${median(spread)}° spread`
      : '–',
  ]);
}

function playerShotRows(runs: TelemetryRun[]): Row[] {
  const guns = new Map<string, { shots: Set<string>; hits: Set<string> }>();
  for (const run of runs)
    for (const { data } of eventsOf(run, 'shot:resolved')) {
      if (data.shooter !== 'player') continue;
      const gun = guns.getOrInsertComputed(String(data.weapon), () => ({
        shots: new Set<string>(),
        hits: new Set<string>(),
      }));
      const id = `${run.meta.run}:${data.shot}`; // Shared by a shell's pellets.
      gun.shots.add(id);
      if (data.target) gun.hits.add(id);
    }
  return [...guns].map(([gun, { shots, hits }]): Row => [
    gun,
    `${share(hits.size, shots.size)} of ${shots.size} hit`,
  ]);
}

/** While a soldier sees the player: the share of that time each reason keeps it from firing. */
function sightRows(runs: TelemetryRun[]): Row[] {
  const reasons = new Map<string, number>();
  let samples = 0;
  for (const { enemySamples } of runs)
    for (const { enemies } of enemySamples)
      for (const { targetVisible, fireBlock, reloading, state } of enemies) {
        if (!targetVisible) continue;
        const ready = UNAWARE.has(state) ? 'not engaged yet' : 'free to fire';
        const reason = fireBlock ?? (reloading ? 'reload' : ready);
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
        samples++;
      }
  const seconds = samples / runs[0].meta.enemyHz;
  return [
    ['seconds', seconds.toFixed(0)],
    ...[...reasons]
      .sort(([, a], [, b]): number => b - a)
      .map(([reason, count]): Row => [reason, share(count, samples)]),
  ];
}

function supplyRows(runs: TelemetryRun[]): Row[] {
  const bought = new Map<string, number>();
  for (const run of runs)
    for (const { data } of eventsOf(run, 'market:purchase'))
      bought.set(data.item, (bought.get(data.item) ?? 0) + 1);
  return [...bought].map(([item, count]): Row => [item, `${count}×`]);
}

/** Throws and strikes, each followed by its id to the damage it did. */
function explosiveRows(runs: TelemetryRun[]): Row[] {
  return runs.flatMap((run): Row[] => {
    const dealt = [...eventsOf(run, 'damage:dealt'), ...eventsOf(run, 'damage:taken')];
    return eventsOf(run, 'explosion').map(({ t, data }): Row => {
      const hurt = dealt
        .filter((e): boolean => e.data.shot === data.shot)
        .map((e): string => {
          const victim = e.type === 'damage:dealt' ? e.data.target : 'player';
          const killed = e.type === 'damage:dealt' && e.data.killed ? ' (killed)' : '';
          return `${victim} ${Math.round(e.data.amount)}${killed}`;
        });
      return [
        `run ${run.meta.run} ${time(t)}`,
        `${data.kind} by ${data.source ?? 'nobody'}: ${hurt.join(', ') || 'hurt nobody'}`,
      ];
    });
  });
}

function deathRows(runs: TelemetryRun[]): Row[] {
  return runs.flatMap((run): Row[] =>
    eventsOf(run, 'player:death').map(({ t, data }): Row => {
      const now = Number(t);
      const hits = eventsOf(run, 'damage:taken').filter(
        (e): boolean => Number(e.t) >= now - LAST_HITS && Number(e.t) <= now
      );
      const from = new Set(hits.map((e): string => e.data.source ?? 'a fall'));
      // Not the frame of the death itself, which has already put the gun away.
      const sample = run.playerSamples.findLast((s): boolean => Number(s.t) < now);
      const doing = [
        sample?.stance,
        sample?.sprinting && 'sprinting',
        sample?.reloading && 'reloading',
        sample?.healing && 'healing',
        sample?.ads && 'aiming',
      ].filter(Boolean);
      const range = data.from
        ? ` from ${vector(data.from).distanceTo(vector(data.position)).toFixed(0)} m`
        : '';
      return [
        `run ${run.meta.run} ${time(t)}`,
        `wave ${sample?.wave ?? '?'}, ${data.source ?? 'a fall'}` +
          `${data.weapon ? ` with ${data.weapon}` : ''}${range}; ` +
          `${hits.length} hits in ${LAST_HITS} s from ${from.size}; ${doing.join(', ')}`,
      ];
    })
  );
}

/** Flatten to dotted paths, so that two builds can be compared value by value. */
function flatten(value: unknown, path = '', out = new Map<string, string>()): Map<string, string> {
  if (value && typeof value === 'object')
    for (const [key, child] of Object.entries(value))
      flatten(child, path ? `${path}.${key}` : key, out);
  else out.set(path, String(value));
  return out;
}

/** What differs between the setups of several archives. */
function setupRows(archives: TelemetryRun[][]): [string, ...string[]][] {
  const setups = archives.map(([{ meta }]): Map<string, string> => {
    const { revision, path, mode, quality, tuning } = meta;
    return flatten({ revision, path, mode, quality, tuning });
  });
  const keys = new Set(setups.flatMap((setup): string[] => [...setup.keys()]));
  return [...keys]
    .map((key): [string, ...string[]] => [key, ...setups.map((s): string => s.get(key) ?? '–')])
    .filter(([, ...values]): boolean => new Set(values).size > 1);
}

function printTable(title: string, rows: [string, ...string[]][]): void {
  console.log(`\n${title}`);
  if (!rows.length) console.log('  none');
  const widths = rows[0]?.map((_, i): number => Math.max(...rows.map((row) => row[i].length)));
  for (const row of rows)
    console.log(`  ${row.map((cell, i): string => cell.padEnd(widths[i])).join('  ')}`.trimEnd());
}

/** One column per archive, matching rows by their label. */
function compare(columns: Row[][]): [string, ...string[]][] {
  const labels = new Set(columns.flatMap((rows): string[] => rows.map(([label]) => label)));
  return [...labels].map((label): [string, ...string[]] => [
    label,
    ...columns.map((rows): string => rows.find(([name]) => name === label)?.[1] ?? '–'),
  ]);
}

const { positionals } = parseArgs({ allowPositionals: true });
if (!positionals.length)
  throw new Error('Usage: bun tools/telemetry.ts <archive.tgz> [<other>.tgz ...]');
const archives = await Promise.all(positionals.map(readTelemetry));

for (const [i, [{ meta }]] of archives.entries())
  console.log(`${basename(positionals[i])}\n  ${meta.revision} ${meta.mode} ${meta.path}`);
if (archives.length > 1) printTable('Setup differences', setupRows(archives));
for (const [title, rows] of [
  ['Runs', runRows],
  ['Soldier shots', soldierShotRows],
  ['Player shots', playerShotRows],
  ['Soldiers with the player in view', sightRows],
  ['Purchases', supplyRows],
] as const)
  printTable(title, compare(archives.map(rows)));
for (const [i, runs] of archives.entries()) {
  const name = archives.length > 1 ? ` in ${basename(positionals[i])}` : '';
  printTable(`Explosions${name}`, explosiveRows(runs));
  printTable(`Deaths${name}`, deathRows(runs));
}
