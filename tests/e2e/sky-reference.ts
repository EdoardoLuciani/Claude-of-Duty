// Native WebGPU + independent cooked-collision path-tracing gate. PORT may point
// at a second revision; the measured lighting texture and beam always come from it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

import { Matrix4, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { readTransfer } from '../../src/core/sky-transfer.ts';
import { makeHitRecord } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { SCENE_LUX } from '../../src/sky/atmosphere.ts';
import {
  collectBrowserErrors,
  ensureDevServer,
  launchChromium,
  stopDevServer,
} from '../../tools/lib/browser-harness.ts';
import { readWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { waitForGame } from '../../tools/lib/native-render.ts';
import { hashFiles, sourceClosure } from '../../tools/lib/source-hash.ts';
import { physicsFor } from '../../tools/lib/world-collision.ts';
import { type IncidentLight, reference, type SurfaceProbe } from '../lib/diffuse-reference.ts';

type CapturedLight = Omit<IncidentLight, 'pixels'> & { pixels: string; values: number[] };
type Ray = [string, number, number, number, number, number, number];
const HOURS = [12, 16.5, 19.2];
const courtyard: Ray[] = [
  ['deep floor', -15.4, 1.6, 32.3, 0, -1, 0],
  ['ceiling', -14.35, 1.6, 31.35, 0, 1, 0],
  ['joist side', -13.03, 3.15, 15.42, 0, 0, 1],
  ['floor at clutter', -12.965, 0.4, 31.845, 0, -1, 0],
  ['window pier', -8, 1.65, 32.55, 1, 0, 0],
  ['balcony underside', -16.2, 1.65, 23.55, 0, 1, 0],
  ['shaded street wall', -5, 1.6, 31.68, -1, 0, 0],
  // Strips narrower than the probe lattice, and an arch, once lit from the room behind them.
  ['arch', 0.86, 1.721, -40.004, -0.206, 0.739, -0.642],
  ['wall by a downpipe', 0.245, 1.723, -45.046, -0.314, -0.232, -0.921],
  ['window surround', -36.244, 1.75, 22.233, 0.118, -0.311, -0.943],
  ['plinth', -7.069, 1.727, 22.583, -0.088, -0.504, -0.859],
  // Alleys little wider than the lattice, once lit by what faces the opposite wall.
  ['half-metre gap', -8.962, 1.724, -49.891, 0.1, -0.613, -0.784],
  ['high alley wall', 21.883, 1.726, -44.23, -0.277, 0.562, 0.779],
  ['low alley wall', 1.985, 1.705, -50.044, -0.334, 0.089, -0.938],
];
// Where the weapon and a soldier stand in the `skylight*` shots, and things in the air: a position
// and a normal.
const receivers: Ray[] = [
  ['weapon in a room', -12.252, 1.65, 30.493, 0, 1, 0],
  ['knees in a room', -9.456, 0.656, 30.515, 0, 1, 0],
  ['head in a room', -9.414, 1.697, 30.499, 0, 1, 0],
  ['head in the street', -0.081, 1.585, 17.207, 0, 1, 0],
  ['weapon in a doorway', -6.027, 1.65, 28.416, 0, 1, 0],
  ['knees in a doorway', -8.821, 0.656, 28.334, 1, 0, 0],
  ['head in a doorway', -8.867, 1.698, 28.349, 1, 0, 0],
  // Above the highest probes over open ground, where a grenade or a jump from a roof goes.
  ['side in open air', 0, 6, 17, 1, 0, 0],
  ['underside in open air', 0, 6, 17, 0, -1, 0],
];
const training: Ray[] = [['canopy underside', 1, 2, 9, 0, 1, 0]];
const { port, server } = await ensureDevServer();
const browser = await launchChromium(),
  errors: string[] = [],
  rows: {
    probe: string;
    hour: number;
    reference: number;
    runtime: number;
    ci95: number;
    paths: number;
  }[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  collectBrowserErrors(page, errors);
  for (const [map, rays, points] of [
    ['courtyard', courtyard, receivers],
    ['training-grounds', training, []],
  ] as const) {
    const dir = new URL(
      '../../public/models/world/' + (map === 'courtyard' ? '' : 'training/'),
      import.meta.url
    );
    const meta = readWorldManifest(new URL('level.json', dir));
    const collision = gunzipSync(await Bun.file(new URL(meta.assets.collision, dir)).bytes());
    const w = physicsFor(
      (await new GLTFLoader().parseAsync(new Uint8Array(collision).buffer, '')).scene
    ).staticWorld;
    const transform = new Matrix4().fromArray(meta.transform);
    const probes = [...rays, ...points].map(([name, x, y, z, dx, dy, dz], i): SurfaceProbe => {
      const p = new Vector3(x, y, z).applyMatrix4(transform),
        n = new Vector3(dx, dy, dz).transformDirection(transform);
      if (i >= rays.length) return { position: p.toArray(), normal: n.toArray() };
      const h = makeHitRecord();
      assert(w.raycast(p.x, p.y, p.z, n.x, n.y, n.z, 6, MASK.SIGHT, h), `${name} hits no surface`);
      return { position: [h.px, h.py, h.pz], normal: [h.nx, h.ny, h.nz] };
    });
    await page.goto(`http://127.0.0.1:${port}/?capture=1&map=${map}`);
    await waitForGame(page);
    const lights: IncidentLight[] = [],
      measured: number[][] = [];
    for (const hour of HOURS) {
      const data = await page.evaluate(
        async ({ hour, probes }): Promise<CapturedLight> => {
          const e = window.__ENGINE__!,
            sky = e.ctx.get('sky'),
            rt = sky.envEquirect;
          sky.setTimeOfDay(hour);
          await window.__PUMP__!(1);
          const values: number[] = [];
          for (const p of probes) {
            const [r, g, b] = await window.__MEASURE_FIELD__!(p);
            values.push(0.2126 * r + 0.7152 * g + 0.0722 * b);
          }
          const bits = await e.ctx
            .get('render')
            .renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
          const halves = new Float16Array(bits.buffer, bits.byteOffset, bits.byteLength / 2),
            pixels = new Float32Array(rt.width * rt.height);
          for (let i = 0; i < pixels.length; i++)
            pixels[i] =
              0.2126 * halves[4 * i] + 0.7152 * halves[4 * i + 1] + 0.0722 * halves[4 * i + 2];
          const { position, color: c, intensity } = sky.sunLight;
          return {
            width: rt.width,
            height: rt.height,
            pixels: new Uint8Array(pixels.buffer).toBase64(),
            sun: position.clone().normalize().toArray(),
            beam: intensity * (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b),
            values,
          };
        },
        { hour, probes }
      );
      lights.push({
        ...data,
        pixels: new Float32Array(Uint8Array.fromBase64(data.pixels).buffer).map(
          (v): number => v * SCENE_LUX
        ),
        beam: data.beam * SCENE_LUX,
      });
      measured.push(data.values);
    }
    // Check knots across the day, the seam between packed words and both ends, without
    // changing the live sky or beam between the two sides of a knot.
    const { hours } = readTransfer(
      gunzipSync(await Bun.file(new URL(meta.assets.sky, dir)).bytes())
    );
    const mid = hours.length >> 1;
    const knots = [hours[1], ...hours.subarray(mid - 1, mid + 3), hours.at(-2)!];
    const jump = await page.evaluate(
      async ({ knots, probes }): Promise<number> => {
        const sky = window.__ENGINE__!.ctx.get('sky');
        let worst = 0;
        for (const h of knots)
          for (const p of probes) {
            // The sides are closer than a sun step, so only a new sky resolves each of them.
            sky.hour = h - 1e-6;
            sky.envRevision++;
            const a = await window.__MEASURE_FIELD__!(p);
            sky.hour = h + 1e-6;
            sky.envRevision++;
            const b = await window.__MEASURE_FIELD__!(p);
            for (let k = 0; k < 3; k++)
              worst = Math.max(worst, Math.abs(a[k] - b[k]) / Math.max(1, a[k], b[k]));
          }
        return worst;
      },
      { knots, probes }
    );
    assert(jump < 0.001, `solar knot jump: ${jump}`);
    // Seeking outside the day must drop bounce even with a nonzero beam; it
    // cannot reuse the last daylight interval. Keep direct sky radiance fixed.
    const nightLeak = await page.evaluate(async (probe): Promise<number> => {
      const sky = window.__ENGINE__!.ctx.get('sky'),
        key = sky.sunLight,
        beam = key.intensity,
        hour = sky.hour;
      try {
        sky.hour = 0;
        key.intensity = 1;
        const a = await window.__MEASURE_FIELD__!(probe);
        key.intensity = 0;
        const b = await window.__MEASURE_FIELD__!(probe);
        return Math.max(...a.slice(0, 3).map((v, k): number => Math.abs(v - b[k])));
      } finally {
        key.intensity = beam;
        sky.hour = hour;
      }
    }, probes[0]);
    assert.equal(nightLeak, 0, 'no unit-beam bounce outside the baked day');
    console.log(map, 'max knot jump', jump);
    // Memoize expensive reference paths, never the renderer under test. Changes to
    // the transport, collision, albedos, probe, sky pixels or beam spend new paths.
    const digest = createHash('sha256')
      .update(collision)
      .update(hashFiles('.', sourceClosure('.', ['tests/lib/diffuse-reference.ts'])));
    for (const l of lights)
      digest
        .update(new Uint8Array(l.pixels.buffer))
        .update(JSON.stringify([l.sun, l.beam, l.width, l.height]));
    for (const [i, p] of probes.entries()) {
      const file = Bun.file(
        `.cache/diffuse-reference/${digest.copy().update(JSON.stringify(p)).digest('hex')}.json`
      );
      let ref: ReturnType<typeof reference>;
      if (await file.exists()) {
        // oxlint-disable-next-line typescript/no-unsafe-assignment -- content-addressed first-party numeric result
        ref = await file.json();
      } else {
        ref = reference(w, p, lights);
        await Bun.write(file, JSON.stringify(ref));
      }
      for (const [j, hour] of HOURS.entries()) {
        const row = {
          probe: [...rays, ...points][i][0],
          hour,
          reference: ref.lux[j],
          runtime: measured[j][i],
          ci95: ref.ci95[j],
          paths: ref.paths,
        };
        rows.push(row);
        console.log(JSON.stringify(row));
      }
    }
  }
  assert.deepEqual(errors, []);
  let stops = 0;
  for (const { probe, hour, reference, runtime, ci95 } of rows) {
    // One-metre probes blur the falloff beside an opening, so allow a stop at any one place,
    // both ways, but hold the average well below it.
    assert(
      runtime >= 0.5 * reference - ci95 && runtime <= 2 * reference + ci95,
      `${probe} @ ${hour}: ${runtime} vs ${reference} lux`
    );
    stops += Math.abs(Math.log2(runtime / reference));
  }
  console.log('Mean error (stops)', stops / rows.length);
  assert(stops / rows.length <= 0.3, `${stops / rows.length} stops mean error`);
} finally {
  await browser.close();
  stopDevServer(server);
}
