#!/usr/bin/env bun
/**
 * Offline studio synth & master bake for the supply market soundtrack.
 * Renders the 32-bar deterministic stereo composition (plus 1-bar wrap-around pre/post-roll
 * for zero-click Opus MDCT looping) and encodes `public/audio/market-music.opus` via ffmpeg.
 *
 * Usage: bun tools/export-market-music.ts
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Rng } from '../src/core/rng.ts';
import { MUSIC_SR, renderMarketTrack } from './market-music/score.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_OPUS = join(ROOT, 'public', 'audio', 'market-music.opus');
const CACHE_DIR = join(ROOT, '.cache', 'assets');
const TMP_WAV = join(CACHE_DIR, 'market-music-master.wav');
const SEED = 0x51a7c0de;
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';

/** Encode stereo IEEE 32-bit float WAV so ffmpeg receives full studio dynamic precision. */
function encodeFloat32Wav(left: Float32Array, right: Float32Array, sr: number): Uint8Array {
  const frames = left.length;
  const channels = 2;
  const bytesPerSample = 4;
  const dataBytes = frames * channels * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const put = (off: number, s: string): void => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  put(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  put(8, 'WAVE');
  put(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 3, true); // IEEE float
  view.setUint16(22, channels, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, 32, true);
  put(36, 'data');
  view.setUint32(40, dataBytes, true);

  let off = 44;
  for (let i = 0; i < frames; i++) {
    view.setFloat32(off, left[i], true);
    view.setFloat32(off + 4, right[i], true);
    off += 8;
  }
  return new Uint8Array(buf);
}

const t0 = performance.now();
const { loopLeft, loopRight, encodedLeft, encodedRight, loopSamples } = renderMarketTrack(
  new Rng(SEED)
);
const synthMs = performance.now() - t0;

let peak = 0;
let sumSq = 0;
let sumLR = 0;
let sumLL = 0;
let sumRR = 0;
for (let i = 0; i < loopSamples; i++) {
  const l = loopLeft[i];
  const r = loopRight[i];
  const a = Math.max(Math.abs(l), Math.abs(r));
  if (a > peak) peak = a;
  sumSq += 0.5 * (l * l + r * r);
  sumLR += l * r;
  sumLL += l * l;
  sumRR += r * r;
}
const rms = Math.sqrt(sumSq / loopSamples);
const corr = sumLR / Math.max(1e-12, Math.sqrt(sumLL * sumRR));
const seamDiff = Math.max(
  Math.abs(loopLeft[loopSamples - 1] - loopLeft[0]),
  Math.abs(loopRight[loopSamples - 1] - loopRight[0])
);

mkdirSync(CACHE_DIR, { recursive: true });
mkdirSync(dirname(OUT_OPUS), { recursive: true });
writeFileSync(TMP_WAV, encodeFloat32Wav(encodedLeft, encodedRight, MUSIC_SR));

const enc = spawnSync(
  FFMPEG,
  [
    '-y',
    '-v',
    'error',
    '-i',
    TMP_WAV,
    '-c:a',
    'libopus',
    '-b:a',
    '160k',
    '-vbr',
    'on',
    '-compression_level',
    '10',
    '-application',
    'audio',
    OUT_OPUS,
  ],
  { stdio: 'inherit' }
);
rmSync(TMP_WAV, { force: true });
if (enc.status !== 0) {
  console.error('[music] ffmpeg opus encode failed');
  process.exit(1);
}

const sizeKiB = (statSync(OUT_OPUS).size / 1024).toFixed(1);
console.log(
  `[music] baked ${OUT_OPUS} (${sizeKiB} KiB) in ${(synthMs / 1000).toFixed(2)}s | ` +
    `RMS ${(20 * Math.log10(Math.max(rms, 1e-9))).toFixed(2)} dBFS | ` +
    `Peak ${(20 * Math.log10(Math.max(peak, 1e-9))).toFixed(2)} dBFS | ` +
    `Stereo corr ${corr.toFixed(3)} | Seam diff ${seamDiff.toFixed(5)}`
);
