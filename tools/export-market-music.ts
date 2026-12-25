#!/usr/bin/env bun
/**
 * Offline studio synth & master bake for the supply market soundtrack.
 * Renders the 32-bar deterministic stereo composition (plus Opus MDCT wrap-around
 * pre/post-roll) and pipes raw f32le PCM directly to ffmpeg to produce an atomic,
 * bit-exact `public/audio/market-music.opus`.
 *
 * Usage: bun tools/export-market-music.ts [--force]   Env: FFMPEG tool path.
 */

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MARKET_MUSIC } from '../src/audio/music.ts';
import { Rng } from '../src/core/rng.ts';
import { hashFiles, sourceClosure } from './lib/source-hash.ts';
import { renderMarketTrack } from './market-music/score.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_OPUS = join(ROOT, 'public', MARKET_MUSIC.url);
const STAMP = join(ROOT, '.cache', 'assets', 'market-music.hash');
const SEED = 0x51a7c0de;
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';

function sourceHash(): string {
  return hashFiles(ROOT, sourceClosure(ROOT, ['tools/export-market-music.ts']));
}

function main(): void {
  const force = process.argv.includes('--force');
  const hash = sourceHash();
  if (
    !force &&
    existsSync(STAMP) &&
    readFileSync(STAMP, 'utf8').trim() === hash &&
    existsSync(OUT_OPUS)
  ) {
    console.log(`[music] up to date (${hash})`);
    return;
  }

  const t0 = performance.now();
  const { loopLeft, loopRight, interleavedPcm } = renderMarketTrack(new Rng(SEED));
  const synthMs = performance.now() - t0;

  const loopSamples = loopLeft.length;
  let peak = 0;
  let sumSq = 0;
  let sumLR = 0;
  let sumLL = 0;
  let sumRR = 0;
  let sumL = 0;
  let sumR = 0;
  for (let i = 0; i < loopSamples; i++) {
    const l = loopLeft[i];
    const r = loopRight[i];
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
    sumSq += 0.5 * (l * l + r * r);
    sumLR += l * r;
    sumLL += l * l;
    sumRR += r * r;
    sumL += l;
    sumR += r;
  }
  if (!Number.isFinite(peak) || peak <= 0 || peak > 1) {
    throw new Error(`[music] invalid master peak: ${peak}`);
  }
  const rms = Math.sqrt(sumSq / loopSamples);
  const corr = sumLR / Math.max(1e-12, Math.sqrt(sumLL * sumRR));
  const dc = Math.max(Math.abs(sumL / loopSamples), Math.abs(sumR / loopSamples));
  const seamDiff = Math.max(
    Math.abs(loopLeft[loopSamples - 1] - loopLeft[0]),
    Math.abs(loopRight[loopSamples - 1] - loopRight[0])
  );

  mkdirSync(dirname(OUT_OPUS), { recursive: true });
  const tmpOpus = `${OUT_OPUS}.${process.pid}.tmp.opus`;
  try {
    const pcmBytes = new Uint8Array(
      interleavedPcm.buffer,
      interleavedPcm.byteOffset,
      interleavedPcm.byteLength
    );
    const enc = spawnSync(
      FFMPEG,
      [
        '-y',
        '-v',
        'error',
        '-f',
        'f32le',
        '-ar',
        String(MARKET_MUSIC.sampleRate),
        '-ac',
        '2',
        '-i',
        'pipe:0',
        '-c:a',
        'libopus',
        '-b:a',
        '112k',
        '-vbr',
        'on',
        '-compression_level',
        '10',
        '-application',
        'audio',
        '-map_metadata',
        '-1',
        '-fflags',
        '+bitexact',
        tmpOpus,
      ],
      { input: pcmBytes, stdio: ['pipe', 'inherit', 'inherit'] }
    );
    if (enc.error || enc.status !== 0) {
      throw new Error(
        `[music] ffmpeg opus encode failed: ${enc.error?.message ?? enc.signal ?? `exit ${enc.status}`}`
      );
    }
    renameSync(tmpOpus, OUT_OPUS);
  } finally {
    rmSync(tmpOpus, { force: true });
  }

  mkdirSync(dirname(STAMP), { recursive: true });
  writeFileSync(STAMP, hash + '\n');

  const sizeKiB = (statSync(OUT_OPUS).size / 1024).toFixed(1);
  console.log(
    `[music] baked ${OUT_OPUS} (${sizeKiB} KiB) in ${(synthMs / 1000).toFixed(2)}s | ` +
      `RMS ${(20 * Math.log10(Math.max(rms, 1e-9))).toFixed(2)} dBFS | ` +
      `Peak ${(20 * Math.log10(Math.max(peak, 1e-9))).toFixed(2)} dBFS | ` +
      `DC ${dc.toExponential(1)} | Stereo corr ${corr.toFixed(3)} | Seam diff ${seamDiff.toFixed(5)}`
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
