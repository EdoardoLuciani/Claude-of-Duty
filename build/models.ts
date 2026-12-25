#!/usr/bin/env bun
/** Shared gltfpack cook for generated runtime models. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
export const GLTFPACK_VERSION = 'gltfpack 1.3';
const CORES = availableParallelism();
/** Asset steps that run at once, and each one's share of the CPUs. */
export const JOBS = Math.max(1, Math.min(4, Math.floor(CORES / 4)));
export const THREADS = String(Math.max(1, Math.floor(CORES / JOBS)));
// Preserve named mechanics and authored timing. Float positions/UVs avoid
// dequantization wrapper nodes and texture-transform clones in the runtime.
export const GLTFPACK_FLAGS = [
  '-kn',
  '-ke',
  '-ac',
  '-af',
  '0',
  '-vpf',
  '-vp',
  '14',
  '-vtf',
  '-vt',
  '16',
  '-vn',
  '8',
  '-ar',
  '16',
  '-at',
  '24',
  '-as',
  '24',
  '-cc',
  '-tu',
  '-tq',
  '8',
];
// Opt assets in here after validating their adapters and visual/animation fidelity.
// Simplification is model-specific, never a blanket default for all models.
// `directory` holds native Blender products; `output` is repo-relative under public/.
// `authored` holds the committed calibration and manifest that weapon code imports.
const attachment = (
  directory: string,
  source: string,
  runtime: string,
  flags: string[] = []
): { directory: string; source: string; output: string; flags: string[] } => ({
  directory: `.cache/blender/attachments/${directory}`,
  source,
  output: `public/models/attachments/${runtime}.runtime.glb`,
  flags,
});
// ETC1S leaves visible blocks in the normals; the lowest UASTC quality does not.
const BAKED = ['-tc', 'color,attrib', '-tq', 'color,attrib', '10', '-tq', 'normal', '1'];
// These props' relief survives half the resolution of their print and wear.
const BAKED_PROP = [...BAKED, '-ts', 'normal', '0.5'];
// Guns fill the screen when aimed. ETC1S blocks show in their occlusion too, and a precise
// half-size map is both smoother and smaller.
const BAKED_GUN = '-tc color -tq color 10 -tq normal 1 -tq attrib 1 -ts attrib 0.5'.split(' ');
const soldier = (
  name: string
): { directory: string; source: string; output: string; flags: string[] } => ({
  directory: `.cache/blender/soldiers/${name}`,
  source: `${name}.glb`,
  output: `public/models/soldiers/${name}.glb`,
  flags: BAKED,
});
export const MODEL_COOKS = {
  // tools/build-assets.ts cooks this in its arms step, before the pooled weapon builds.
  arms: {
    directory: '.cache/blender/player/arms',
    source: 'arms.glb',
    output: 'public/models/player/arms.glb',
    // Only the normal and relief maps need UASTC's precision.
    flags: ['-tc', 'color,attrib'],
  },
  vanguard: soldier('vanguard'),
  irregular: soldier('irregular'),
  breacher: soldier('breacher'),
  intel_case: {
    directory: '.cache/blender/props/intel-case',
    source: 'intel-case.glb',
    output: 'public/models/props/intel-case.runtime.glb',
    flags: BAKED_PROP,
  },
  ammo_pickup: {
    directory: '.cache/blender/props/ammo-pickup',
    source: 'ammo-pickup.glb',
    output: 'public/models/props/ammo-pickup.runtime.glb',
    flags: BAKED_PROP,
  },
  world_props: {
    directory: '.cache/blender/props/world-props',
    source: 'world-props.glb',
    output: 'public/models/props/world-props.runtime.glb',
    // ETC1S tints the grey concrete and metal; the relief and packed maps survive it.
    flags: ['-tc', 'normal,attrib', '-tq', 'color', '1'],
  },
  world_surfaces: {
    directory: '.cache/blender/world-surfaces',
    source: 'world-surfaces.glb',
    output: 'public/models/props/world-surfaces.runtime.glb',
    // The relief maps pack unrelated channels, which only UASTC keeps apart.
    flags: ['-km', '-tc', 'color', '-tq', 'color', '2', '-tq', 'attrib', '1'],
  },
  field_radio: {
    directory: '.cache/blender/props/field-radio',
    source: 'field-radio.glb',
    output: 'public/models/player/field-radio.runtime.glb',
    // Keep the LCD's UVs even though its image is only bound at runtime.
    flags: ['-kv', ...BAKED_PROP],
  },
  suppressor12g: attachment('12g-suppressor', 'suppressor12g.glb', 'suppressor12g'),
  suppressor9mm: attachment('compact-9mm', 'suppressor9mm.glb', 'suppressor9mm'),
  suppressor338: attachment('suppressor-338', 'suppressor338.glb', 'suppressor338'),
  srd762ti: attachment('sig-srd762ti', 'suppressor.glb', 'srd762ti'),
  m4_72: attachment('m4-72', 'm4-72.glb', 'm4_72', ['-si', '0.28', '-se', '0.007', '-sp']),
  acog: attachment('trijicon-acog', 'acog.glb', 'acog'),
  scope: attachment('schmidt-bender-pm-ii', 'scope.glb', 'scope'),
  railway: attachment('c-more-railway', 'railway.glb', 'railway', [
    '-si',
    '0.43',
    '-se',
    '0.0012',
    '-sp',
    '-slb',
    '-vc',
    '16',
  ]),
  m67: {
    directory: '.cache/blender/weapons/m67',
    source: 'm67.glb',
    output: 'public/models/weapons/m67.runtime.glb',
    flags: BAKED,
  },
  agm114r: {
    directory: '.cache/blender/weapons/agm114r',
    source: 'agm114r.glb',
    output: 'public/models/weapons/agm114r.runtime.glb',
    flags: ['-tc', 'color,attrib'],
  },
  m590: {
    directory: '.cache/blender/weapons/m590',
    authored: 'src/weapons/authored/m590',
    source: 'm590.glb',
    output: 'public/models/weapons/m590.runtime.glb',
    flags: BAKED_GUN,
  },
  m4: {
    directory: '.cache/blender/weapons/m4a1-block-ii',
    authored: 'src/weapons/authored/m4a1-block-ii',
    source: 'm4a1-block-ii.glb',
    output: 'public/models/weapons/m4a1-block-ii.runtime.glb',
    // The front sight's paint stands 10 µm off its post, which 14 bits round away.
    flags: [...BAKED_GUN, '-vp', '16'],
  },
  mcx: {
    directory: '.cache/blender/weapons/mcx-virtus',
    authored: 'src/weapons/authored/mcx-virtus',
    source: 'mcx-virtus.glb',
    output: 'public/models/weapons/mcx-virtus.runtime.glb',
    flags: BAKED_GUN,
  },
  evolys: {
    directory: '.cache/blender/weapons/fn-evolys-762',
    authored: 'src/weapons/authored/fn-evolys-762',
    source: 'fn-evolys-762.glb',
    output: 'public/models/weapons/fn-evolys-762.runtime.glb',
    flags: BAKED_GUN,
  },
  ax338: {
    directory: '.cache/blender/weapons/ax338',
    authored: 'src/weapons/authored/ax338',
    source: 'ax338.glb',
    output: 'public/models/weapons/ax338.runtime.glb',
    flags: BAKED_GUN,
  },
  mpx: {
    directory: '.cache/blender/weapons/sig-mpx',
    authored: 'src/weapons/authored/sig-mpx',
    source: 'mpx.glb',
    output: 'public/models/weapons/mpx.runtime.glb',
    flags: BAKED_GUN,
  },
  // Preserve the small aperture, screw slots and pressure-pad silhouettes.
  tor_mini: attachment('steiner-tor-mini', 'tor-mini.glb', 'laser'),
  tlr_rm1: attachment('tlr-rm1', 'tlr-rm1-optimized.glb', 'tlr_rm1'),
  dd_vertical: attachment('dd_vertical', 'dd_vertical.glb', 'dd_vertical', ['-vc', '16']),
  afg2: attachment('afg2', 'afg2.glb', 'afg2', ['-vc', '16']),
  // The P320 error limit clips the rounded optical opening on this smaller asset.
  exps3: attachment('eotech-exps3-0', 'exps3-0.glb', 'exps3', [
    '-si',
    '0.50',
    '-se',
    '0.0002',
    '-sp',
  ]),
  p320: {
    directory: '.cache/blender/weapons/p320-full-size',
    authored: 'src/weapons/authored/p320-full-size',
    source: 'p320-full-size.glb',
    output: 'public/models/weapons/p320-full-size.runtime.glb',
    flags: ['-si', '0.50', '-se', '0.001', '-sp'],
  },
};

export type ModelId = keyof typeof MODEL_COOKS;

export function isModelId(value: string): value is ModelId {
  return Object.hasOwn(MODEL_COOKS, value);
}

export function authoredDirectory(id: ModelId): string | undefined {
  const model = MODEL_COOKS[id];
  return 'authored' in model ? model.authored : undefined;
}

function cookModel(id: ModelId, input: string, output: string): void {
  const encoder = process.env.GLTFPACK ?? 'gltfpack';
  assert.notEqual(input, output, 'never overwrite the native authoring export');
  assert.equal(extname(output), '.glb', 'runtime output must be a self-contained GLB');
  const version = execFileSync(encoder, ['-v'], { encoding: 'utf8' }).trim();
  assert.equal(
    version,
    GLTFPACK_VERSION,
    'use the pinned native gltfpack build with BasisU support'
  );
  const scratch = mkdtempSync(join(tmpdir(), 'model-cook-'));
  try {
    const cooked = join(scratch, basename(output));
    // Scheduling is machine-local, not part of the output-affecting cache flags.
    execFileSync(
      encoder,
      ['-i', input, '-o', cooked, ...GLTFPACK_FLAGS, '-tj', THREADS, ...MODEL_COOKS[id].flags],
      { stdio: 'inherit' }
    );
    mkdirSync(dirname(output), { recursive: true });
    copyFileSync(cooked, output);
    console.log(`Cooked ${input} -> ${output} (${statSync(output).size} bytes)`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [id, directory] = process.argv.slice(2);
  assert(process.argv.length <= 4, 'usage: bun build/models.ts [model-id [asset-directory]]');
  const ids = id ? [id] : Object.keys(MODEL_COOKS);
  for (const name of ids) {
    assert(
      isModelId(name),
      `unknown model ${name}; available: ${Object.keys(MODEL_COOKS).join(', ')}`
    );
    const model = MODEL_COOKS[name];
    const dir = resolve(directory ?? join(ROOT, model.directory));
    cookModel(
      name,
      join(dir, model.source),
      directory ? join(dir, basename(model.output)) : join(ROOT, model.output)
    );
    // Canonical cooks publish the fresh native manifest that weapon code imports.
    const authored = authoredDirectory(name);
    if (!directory && authored)
      copyFileSync(join(dir, 'manifest.json'), join(ROOT, authored, 'manifest.json'));
  }
}
