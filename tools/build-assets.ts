#!/usr/bin/env bun
/**
 * Build every generated runtime asset, skipping steps whose inputs are unchanged.
 * Blender is needed only when a Blender step is stale, and gltfpack also for a stale world.
 * OW_SKIP_ASSETS=1 (`bun run build:ci`) skips Blender/model assets, but builds the world, which
 * runs Blender only for a changed prop recipe, and what soldiers know of it.
 *
 * One bounded pool runs player arms, then the independent standalone builds (attachments, props,
 * soldiers, surfaces, FX textures), then the weapons, which load player-arms.blend and so wait
 * for the arms. World generation runs alongside and keeps its own cache. The soldiers' view of
 * the map comes last, from the finished world.
 *
 * Input hashes live in .cache/assets/, outside node_modules so `bun ci` keeps them.
 * Usage: bun tools/build-assets.ts [--force]   Env: BLENDER, GLTFPACK tool paths.
 */
import { spawn, type StdioOptions } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  authoredDirectory,
  GLTFPACK_FLAGS,
  GLTFPACK_VERSION,
  isModelId,
  JOBS,
  MODEL_COOKS,
  type ModelId,
  THREADS,
} from '../build/models.ts';
import { blenderInputFiles, hashAssetInputs } from './lib/asset-inputs.ts';
import { BLENDER, BLENDER_VERSION } from './lib/blender.ts';
import { sourceClosure } from './lib/source-hash.ts';
import { worldSourceHash } from './worldgen/source-hash.ts';

interface AssetStep {
  id: string;
  inputs: string[];
  outputs: string[];
  salt?: string[];
  commands: Array<[string, ...string[]]>;
  /** A step that must finish first; queue it earlier. */
  after?: AssetStep;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, '.cache', 'assets');
// Bump when step definitions change in a way that must rebuild existing outputs.
const RECIPE = 'assets-v1';
const FORCE = process.argv.includes('--force');

const blender = (script: string, ...args: string[]): [string, ...string[]] => [
  BLENDER,
  '-b',
  '-t',
  THREADS,
  '--python-exit-code',
  '1',
  '--python',
  script,
  ...args,
];
const bun = (...args: string[]): [string, ...string[]] => [process.execPath, ...args];

/** Output-affecting settings of one MODEL_COOKS entry, so one profile edit rebuilds one model. */
const cookSalt = (id: ModelId): string[] => [
  JSON.stringify(MODEL_COOKS[id]),
  ...GLTFPACK_FLAGS,
  GLTFPACK_VERSION,
];

const ARMS: AssetStep = {
  id: 'arms',
  inputs: ['tools/blender/player_arms'],
  salt: cookSalt('arms'),
  outputs: [
    '.cache/blender/player/arms/player-arms.blend',
    `${MODEL_COOKS.arms.directory}/${MODEL_COOKS.arms.source}`,
    MODEL_COOKS.arms.output,
    'public/models/player/bandage.glb',
  ],
  commands: [
    blender('tools/blender/player_arms/build.py'),
    blender('tools/blender/player_arms/bandage.py'),
    bun('build/models.ts', 'arms'),
  ],
};

/** The FX atlases, painted in Bun. */
const PROC: AssetStep = {
  id: 'proc',
  inputs: sourceClosure(ROOT, ['tools/export-proc-textures.ts']),
  outputs: ['public/models/proc'],
  commands: [bun('tools/export-proc-textures.ts')],
};

/** The soldiers' trained network. */
const BRAIN: AssetStep = {
  id: 'squad-brain',
  inputs: [...sourceClosure(ROOT, ['tools/export-squad-brain.ts']), 'tools/squad-lab/brains.bin'],
  outputs: ['public/models/squads/brain.bin'],
  commands: [bun('tools/export-squad-brain.ts')],
};

/** What soldiers know of the map: the finished world's sightlines and routes. */
const SQUADS: AssetStep = {
  id: 'squads',
  inputs: sourceClosure(ROOT, ['tools/export-squad-arena.ts']),
  salt: [worldSourceHash(ROOT)],
  outputs: ['public/models/squads/squads.bin.gz'],
  commands: [bun('tools/export-squad-arena.ts')],
};

/** A Blender build: `tools` starts with the build script or its directory, plus
 * any data it reads; imported `tools/blender` modules are found by `inputFiles`. `args`
 * follow `--` on the Blender command line. */
interface BlenderBuild {
  tools: string[];
  args?: readonly string[];
  /** Script that writes the runtime calibration the build reads into the model's directory. */
  reference?: string;
  /** False when the build script saves no editable .blend. */
  blend?: false;
}
const soldier = (name: string): BlenderBuild => ({
  tools: ['tools/blender/soldiers', 'src/ai/rig.ts'],
  args: ['--', name],
  reference: 'tools/blender/soldiers/reference.ts',
  blend: false,
});
/** Builds that differ from `blenderBuild`'s defaults. */
const SPECIAL_BUILDS: Partial<Record<ModelId, BlenderBuild>> = {
  vanguard: soldier('vanguard'),
  irregular: soldier('irregular'),
  breacher: soldier('breacher'),
  intel_case: { tools: ['tools/blender/intel_case'] },
  ammo_pickup: { tools: ['tools/blender/ammo_pickup'] },
  world_props: { tools: ['tools/blender/world_props'], blend: false },
  world_surfaces: { tools: ['tools/blender/world_surfaces'], blend: false },
  m67: { tools: ['tools/blender/m67'] },
  agm114r: { tools: ['tools/blender/agm114r'] },
  field_radio: { tools: ['tools/blender/field_radio/build.py'] },
};

/** Entries with an authored directory are weapons; the rest default to attachments. */
function blenderBuild(id: ModelId): BlenderBuild {
  const authored = authoredDirectory(id);
  if (authored)
    return {
      // Weapons also depend on the hand calibration helper and its committed calibration.
      tools: [
        `tools/blender/${id}`,
        'tools/blender/hand-reference.ts',
        `${authored}/hand-reference.json`,
      ],
    };
  return SPECIAL_BUILDS[id] ?? { tools: [`tools/blender/attachments/${id}.py`] };
}

/** One Blender build plus its gltfpack cook for a MODEL_COOKS entry. */
function cookStep(id: ModelId, salt: string[]): AssetStep {
  const { directory, source, output } = MODEL_COOKS[id];
  const { tools, args = [], reference, blend } = blenderBuild(id);
  return {
    id,
    inputs: tools,
    salt: [...salt, ...cookSalt(id), ...args],
    outputs: [
      `${directory}/${source}`,
      output,
      // The editable .blend is used by authoring and attachment-fit checks.
      ...(blend === false ? [] : [`${directory}/${source.replace(/\.glb$/, '.blend')}`]),
    ],
    commands: [
      ...(reference ? [bun(reference, directory)] : []),
      blender(tools[0].endsWith('.py') ? tools[0] : `${tools[0]}/build.py`, ...args),
      bun('build/models.ts', id),
    ],
  };
}

function inputHash(step: AssetStep): string {
  const scripts = step.commands
    .filter((command): boolean => command.includes('--python'))
    .map((command): string => command[command.indexOf('--python') + 1]);
  return hashAssetInputs(
    ROOT,
    [RECIPE, BLENDER_VERSION, step.id, ...(step.salt ?? [])],
    blenderInputFiles(ROOT, step.inputs, scripts)
  );
}

const run = ([command, ...args]: [string, ...string[]], stdio: StdioOptions): Promise<number> =>
  new Promise((done): void => {
    const child = spawn(command, args, { cwd: ROOT, stdio });
    child.on('error', ({ message }): void => {
      console.error(`[assets] ${message}`);
      done(1);
    });
    child.on('exit', (code): void => done(code ?? 1));
  });

let failed = false;
async function build(step: AssetStep): Promise<void> {
  const hash = inputHash(step);
  const stamp = join(CACHE, `${step.id}.sha256`);
  // What this build produced, itself last: CI carries these files between a PR's runs.
  const built = join(CACHE, `${step.id}.built`);
  if (
    !FORCE &&
    existsSync(stamp) &&
    readFileSync(stamp, 'utf8') === hash &&
    step.outputs.every((file): boolean => existsSync(join(ROOT, file)))
  ) {
    console.log(`[assets] ${step.id}: up to date`);
    return;
  }
  rmSync(stamp, { force: true });
  rmSync(built, { force: true });
  const log = join(CACHE, `${step.id}.log`);
  console.log(`[assets] ${step.id}: building (log: ${relative(ROOT, log)})`);
  const start = performance.now();
  const fd = openSync(log, 'w');
  let code = 0;
  try {
    for (const command of step.commands) {
      const python = command.indexOf('--python');
      const label =
        python >= 0
          ? `Blender ${command[python + 1]}`
          : command[1] === 'build/models.ts'
            ? 'gltfpack cook'
            : (command[1] ?? command[0]);
      const prefix = `[assets] ${step.id}: ${label}`;
      const started = `${prefix}: starting`;
      console.log(started);
      writeSync(fd, `${started}\n`);
      const commandStart = performance.now();
      code = await run(command, ['ignore', fd, fd]);
      const elapsed = ((performance.now() - commandStart) / 1000).toFixed(2);
      const finished = `${prefix}: ${code ? `FAILED (exit ${code})` : 'finished'} in ${elapsed}s`;
      console.log(finished);
      writeSync(fd, `${finished}\n`);
      if (code) break;
    }
  } finally {
    closeSync(fd);
  }
  if (code) {
    failed = true;
    const tail = readFileSync(log, 'utf8').trimEnd().split('\n').slice(-30).join('\n');
    console.error(`[assets] ${step.id}: FAILED (exit ${code})\n${tail}`);
    return;
  }
  writeFileSync(stamp, hash);
  const produced = [...step.outputs, relative(ROOT, stamp), relative(ROOT, built)];
  writeFileSync(built, `${produced.join('\n')}\n`);
  console.log(`[assets] ${step.id}: built in ${((performance.now() - start) / 1000).toFixed(0)}s`);
}

/** Build steps in order on JOBS workers; stops starting new steps after a failure. */
async function pool(steps: AssetStep[]): Promise<void> {
  const queue = [...steps];
  const started = new Map<AssetStep, Promise<void>>();
  await Promise.all(
    Array.from({ length: JOBS }, async (): Promise<void> => {
      for (let step = queue.shift(); step; step = queue.shift()) {
        if (step.after) await started.get(step.after);
        if (failed) break;
        const work = build(step);
        started.set(step, work);
        await work;
      }
    })
  );
}

// The Bun world build is independent of Blender assets; run it alongside.
mkdirSync(CACHE, { recursive: true });
const world = run(bun('tools/export-world.ts', ...(FORCE ? ['--force'] : [])), 'inherit');
if (!process.env.OW_SKIP_ASSETS) {
  // Weapons load the arms blend, so they wait for it and hash its inputs.
  const armsHash = inputHash(ARMS);
  const cooks = Object.keys(MODEL_COOKS)
    .filter(isModelId)
    .filter((id): boolean => id !== 'arms');
  const standalone = cooks
    .filter((id): boolean => !authoredDirectory(id))
    .map((id): AssetStep => cookStep(id, []));
  const weapons = cooks
    .filter((id): boolean => !!authoredDirectory(id))
    .map((id): AssetStep => ({ ...cookStep(id, [armsHash]), after: ARMS }));
  await pool([ARMS, ...standalone, PROC, ...weapons]);
}
const worldCode = await world;
if (!failed && worldCode === 0) await pool([BRAIN, SQUADS]);
process.exit(failed ? 1 : worldCode);
