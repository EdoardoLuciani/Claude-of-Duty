// Native WebGPU + independent cooked-collision path-tracing gate. PORT may point
// at a second revision; the measured lighting texture and beam always come from it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

import { Matrix4, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { readTransfer } from '../../src/core/sky-transfer-format.ts';
import { makeHitRecord } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { SCENE_LUX } from '../../src/sky/atmosphere.ts';
import {
  collectBrowserErrors,
  ensureDevServer,
  launchChromium,
  stopDevServer,
} from '../../tools/lib/browser-harness.ts';
import { parseWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { waitForGame } from '../../tools/lib/native-render.ts';
import { hashFiles, sourceClosure } from '../../tools/lib/source-hash.ts';
import { type IncidentLight, reference, type SurfaceProbe } from '../lib/diffuse-reference.ts';
import {
  interiorLighting,
  viewFrozenHour,
  viewStrafeLighting,
  viewWallLighting,
} from '../lib/interior-lighting.ts';
import { physicsFor } from '../lib/nav240/fixtures.ts';

type CapturedLight = Omit<IncidentLight, 'pixels'> & { pixels: string; values: number[] };
type Ray = [string, number, number, number, number, number, number];
type DynamicLight = { probe: string; p: SurfaceProbe; lux: number };
const HOURS = [12, 16.5, 19.2];
const courtyard: Ray[] = [
  ['deep floor', -15.4, 1.6, 32.3, 0, -1, 0],
  ['ceiling', -14.35, 1.6, 31.35, 0, 1, 0],
  ['joist side', -13.03, 3.15, 15.42, 0, 0, 1],
  ['floor at clutter', -12.965, 0.4, 31.845, 0, -1, 0],
  ['window pier', -8, 1.65, 32.55, 1, 0, 0],
  ['balcony underside', -16.2, 1.65, 23.55, 0, 1, 0],
  ['shaded street wall', -5, 1.6, 31.68, -1, 0, 0],
];
const training: Ray[] = [['canopy underside', 1, 2, 9, 0, 1, 0]];
const port = Number(process.env.PORT ?? 5173),
  server = await ensureDevServer({ port });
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
  for (const [map, rays] of [
    ['courtyard', courtyard],
    ['training-grounds', training],
  ] as const) {
    const dir = new URL(
      '../../public/models/world/' + (map === 'courtyard' ? '' : 'training/'),
      import.meta.url
    );
    const meta = parseWorldManifest(await Bun.file(new URL('level.json', dir)).json());
    const collision = gunzipSync(await Bun.file(new URL(meta.assets.collision, dir)).bytes());
    const w = physicsFor(
      (await new GLTFLoader().parseAsync(new Uint8Array(collision).buffer, '')).scene
    ).staticWorld;
    const transform = new Matrix4().fromArray(meta.transform);
    const probes = rays.map(([, x, y, z, dx, dy, dz]): SurfaceProbe => {
      const p = new Vector3(x, y, z).applyMatrix4(transform),
        n = new Vector3(dx, dy, dz).transformDirection(transform),
        h = makeHitRecord();
      assert(
        w.raycast(p.x, p.y, p.z, n.x, n.y, n.z, 4, MASK.SIGHT, h),
        'probe must hit its intended surface'
      );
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
    // Check every knot lane, the tile seam and the linear ends, without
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
            sky.hour = h - 1e-6;
            const a = await window.__MEASURE_FIELD__!(p);
            sky.hour = h + 1e-6;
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
    const scans = await page.evaluate(
      async (map): Promise<{ min: number; max: number; step: number }[]> => {
        const hero = map === 'courtyard';
        window.__APPLY_SHOT__!(hero ? 'hero' : 'rangeReveal');
        await window.__PUMP__!(3);
        const image = new Image();
        image.src =
          'data:image/png;base64,' + (await window.__CAPTURE_INDIRECT__!(hero ? 40000 : 75000));
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(image, 0, 0);
        const lines = hero
          ? [[64, 570, 51, 1]]
          : [
              [845, 245, 1, 160],
              [908, 427, 1, 70],
              [713, 380, 1, 36],
            ];
        return lines.map(([x, y, w, h]): { min: number; max: number; step: number } => {
          const data = ctx.getImageData(
            Math.round((x * image.width) / 1280),
            Math.round((y * image.height) / 720),
            Math.max(1, Math.round((w * image.width) / 1280)),
            Math.max(1, Math.round((h * image.height) / 720))
          ).data;
          let min = 255,
            max = 0,
            step = 0;
          for (let i = 0; i < data.length; i += 4) {
            min = Math.min(min, data[i]);
            max = Math.max(max, data[i]);
            if (i) step = Math.max(step, Math.abs(data[i] - data[i - 4]));
          }
          return { min, max, step };
        });
      },
      map
    );
    console.log(map, 'indirect scans', scans);
    for (const { min, max, step } of scans)
      assert(
        min > 0 && max < 255 && (map === 'courtyard' ? step <= 4 : max - min < 8),
        'indirect face scan: ' + JSON.stringify(scans)
      );
    if (map === 'courtyard') {
      const samples = await page.evaluate(interiorLighting, SCENE_LUX);
      console.log('W5: air (lux), beauty (cd/m²), moving plaster RMS and depth (m)', samples);
      const { inside, outside, plaster, joist, floor, rms, wallDepth } = samples;
      assert(
        inside > 1 && outside > 10000 && inside < 0.02 * outside,
        'air must not interpolate through the wall'
      );
      assert(
        floor > 1000 && plaster > 0 && joist > 0 && Math.max(plaster, joist) < 0.04 * floor,
        'only the window should admit direct sun'
      );
      assert(rms < 1, `shimmer on shaded plaster: ${rms} display levels RMS`);
      assert(wallDepth < 6, `pier must stay opaque at sill height: saw depth ${wallDepth} m`);
    }
    const dynamic =
      map === 'courtyard'
        ? await page.evaluate(async (): Promise<DynamicLight[]> => {
            const e = window.__ENGINE__!,
              near = e.camera.position.clone(),
              far = near.clone();
            const result: DynamicLight[] = [];
            for (const [shot, taps] of [
              [
                'skylightRoom',
                [
                  [0, 'up'],
                  [1, 'up'],
                  [2, 'up'],
                  [3, 'up'],
                ],
              ],
              [
                'skylightStreet',
                [
                  [1, 'up'],
                  [3, 'up'],
                ],
              ],
              [
                'skylightDoor',
                [
                  [0, 'up'],
                  [1, 'up'],
                  [2, 'side'],
                  [3, 'side'],
                ],
              ],
            ] as const) {
              window.__APPLY_SHOT__!(shot);
              await window.__PUMP__!(3);
              const actor = e.ctx.get('ai').agents[0];
              const vm = e.ctx.get('weapons').viewmodel;
              vm.armR.forePivot.getWorldPosition(near);
              vm.skyProbePosition(far);
              const positions = [
                near.toArray(),
                far.toArray(),
                actor.animator
                  .bonePos('LegR', near)
                  .lerp(actor.animator.bonePos('LegL', far), 0.5)
                  .toArray(),
                actor.animator.bonePos('Head', near).toArray(),
              ];
              const facing = near.set(0, 0, 1).applyQuaternion(e.camera.quaternion);
              facing.y = 0;
              facing.normalize();
              for (const [i, label] of taps) {
                const p: SurfaceProbe = {
                  position: positions[i],
                  normal: label === 'up' ? [0, 1, 0] : facing.toArray(),
                };
                const [r, g, b] = await window.__MEASURE_FIELD__!({
                  ...p,
                  receiver: i < 2 ? 'view' : actor.id,
                });
                const lux = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                result.push({
                  probe: `${shot}:${['arm', 'muzzle', 'knees', 'head'][i]}:${label}`,
                  p,
                  lux,
                });
              }
            }
            return result;
          })
        : [];
    if (map === 'courtyard') {
      const wall = await page.evaluate(viewWallLighting);
      const { exposed, clipped, firstInside, outdoorView } = wall;
      console.log('W5 foreground across solid pier (green lux)', wall);
      assert(
        exposed > 10000 &&
          outdoorView > 10000 &&
          clipped > 1 &&
          clipped < 0.02 * exposed &&
          firstInside > 0 &&
          firstInside < 0.02 * outdoorView,
        `View probe crossed solid pier: ${JSON.stringify(wall)}`
      );
      const { strafe, sprint } = await page.evaluate(viewStrafeLighting, SCENE_LUX);
      console.log('Foreground continuous strafe/sprint (nits & stops)', { strafe, sprint });
      assert(
        strafe.start > 1.5 * strafe.settled && strafe.settled > 1,
        `W2 strafe must span distinct light levels: ${JSON.stringify(strafe)}`
      );
      assert(
        strafe.maxStep < 0.3,
        `W2 continuous strafe jumped too abruptly: ${strafe.maxStep} stops`
      );
      assert(
        sprint.start > 8 * sprint.settled && sprint.settled > 5,
        `W5 doorway sprint must transition from street to interior: ${JSON.stringify(sprint)}`
      );
      assert(
        sprint.firstStep < 0.12 && sprint.maxStep < 0.35,
        `W5 doorway sprint popped or fell back to baked air: ${JSON.stringify(sprint)}`
      );
      const hour = await page.evaluate(viewFrozenHour, { day: 12, night: 23 });
      console.log('Foreground hour change while gameplay is suspended (green lux)', hour);
      assert(
        hour.day > 10 * hour.settled && Math.abs(Math.log2(hour.frozen / hour.settled)) < 0.1,
        `View probe kept the old hour while time was frozen: ${JSON.stringify(hour)}`
      );
    }
    // Memoize expensive reference paths, never the renderer under test. Changes to
    // the transport, collision, albedos, probe, sky pixels or beam spend new paths.
    const digest = createHash('sha256')
      .update(collision)
      .update(hashFiles('.', sourceClosure('.', ['tests/lib/diffuse-reference.ts'])));
    for (const l of lights)
      digest
        .update(new Uint8Array(l.pixels.buffer))
        .update(JSON.stringify([l.sun, l.beam, l.width, l.height]));
    const compare = async (
      p: SurfaceProbe,
      dynamic: boolean
    ): Promise<ReturnType<typeof reference>> => {
      const key = digest.copy();
      if (dynamic) key.update('dynamic');
      const file = Bun.file(
        '.cache/diffuse-reference/' + key.update(JSON.stringify(p)).digest('hex') + '.json'
      );
      let ref: ReturnType<typeof reference>;
      if (await file.exists()) {
        // oxlint-disable-next-line typescript/no-unsafe-assignment -- content-addressed first-party numeric result
        ref = await file.json();
      } else {
        ref = reference(w, p, dynamic ? [lights[1]] : lights);
        await Bun.write(file, JSON.stringify(ref));
      }
      return ref;
    };
    let dynamicStops = 0;
    for (const { probe, p, lux } of dynamic) {
      const {
        lux: [expected],
        ci95: [ci],
        paths,
      } = await compare(p, true);
      const row = { dynamic: probe, reference: expected, runtime: lux, ci95: ci, paths };
      console.log(JSON.stringify(row));
      // The shared probe can differ at each point on the same receiver.
      // Guard against any large local miss as well as aggregate drift.
      const ratio = 2.3;
      assert(lux >= expected / ratio - ci && lux <= ratio * expected + ci, JSON.stringify(row));
      dynamicStops += Math.abs(Math.log2(lux / expected));
    }
    if (dynamic.length) {
      const mean = dynamicStops / dynamic.length;
      console.log('Mean dynamic receiver error (stops)', mean);
      assert(mean <= 0.55, `dynamic receivers: ${mean} stops mean error`);
    }
    for (const [i, p] of probes.entries()) {
      const ref = await compare(p, false);
      for (const [j, hour] of HOURS.entries()) {
        const row = {
          probe: rays[i][0],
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
  for (const r of rows) {
    // Uncharted surfaces interpolate just upper/lower air lobes, not a
    // directional surface receiver. Require the right energy within one stop,
    // both ways: blacking out the fallback is not a fix for daylight leakage.
    if (r.probe === 'joist side') {
      assert(
        r.runtime >= 0.5 * r.reference - r.ci95 && r.runtime <= 2 * r.reference + r.ci95,
        `${r.probe} @ ${r.hour}: air ${r.runtime} vs ${r.reference} lux`
      );
      continue;
    }
    // The pier is the small-aperture holdout: correlated continuation paths
    // once passed the general tolerance while losing the afternoon bounce.
    const relative = r.probe === 'window pier' ? 0.08 : 0.15;
    assert(
      Math.abs(r.runtime - r.reference) <= Math.max(2, relative * r.reference) + r.ci95,
      `${r.probe} @ ${r.hour}: ${r.runtime} vs ${r.reference} lux`
    );
  }
} finally {
  await browser.close();
  stopDevServer(server);
}
