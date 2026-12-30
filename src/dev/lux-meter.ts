import { vec3 } from 'three/tsl';
import { DataUtils, Mesh, MeshPhysicalNodeMaterial, PlaneGeometry, Vector3 } from 'three/webgpu';

import type { Engine } from '../core/engine.ts';
import { luminance } from '../core/math.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { BakePass, floatTarget } from '../sky/bake.ts';

export interface LuxSample {
  position: [number, number, number];
  normal?: [number, number, number];
  reflectance?: number;
  /** Omit for static world transfer, or select the view pass / an actor ID. */
  receiver?: 'view' | number;
}

/** Read the receiver shader's incident irradiance before material, AO, direct lights or exposure.
 * A negative ambient sentinel distinguishes locations outside the field from a lit sample. */
export async function measureField(
  engine: Engine,
  { position, normal = [0, 1, 0], receiver }: LuxSample
): Promise<number[]> {
  const render = engine.ctx.get('render'),
    field = render.indirect.transfer;
  if (!field) throw Error('world transfer unavailable');
  const sky = engine.ctx.get('sky');
  field.update(render.renderer, sky);
  const p = vec3(...position),
    n = vec3(...normal).normalize(),
    ambient = vec3(-1);
  let sample;
  if (receiver === undefined) sample = field.sample(p, n, ambient);
  else {
    const subject =
      receiver === 'view'
        ? receiver
        : engine.ctx.get('ai').agents.find((a): boolean => a.id === receiver)?.mesh;
    if (!subject) throw Error('character receiver unavailable');
    await field.local._settle();
    field.update(render.renderer, sky);
    sample = field.local.sample(p, n, ambient, subject);
  }
  const pass = new BakePass('Probe sky transfer', sample),
    target = floatTarget(1, 1);
  try {
    pass.render(render.renderer, target);
    const p = await render.renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
    return [p[0], p[1], p[2]].map((c): number => c * SCENE_LUX);
  } finally {
    pass.material.dispose();
    target.dispose();
  }
}

/** Measure one uncluttered patch with the real world lighting, not the display pipeline. */
export async function measureLux(
  engine: Engine,
  pump: (frames: number) => Promise<number>,
  { position, normal = [0, 1, 0], reflectance = 0.18 }: LuxSample
): Promise<number> {
  const n = new Vector3(...normal).normalize();
  const render = engine.ctx.get('render');
  await render._meterTask;
  const camera = engine.camera;
  const previousPosition = camera.position.clone(),
    previousRotation = camera.quaternion.clone();
  const meterReady = render._meterReady,
    meterElapsed = render._meterElapsed;
  const material = new MeshPhysicalNodeMaterial({
    metalness: 0,
    roughness: 1,
    specularIntensity: 0,
  });
  material.color.setRGB(reflectance, reflectance, reflectance);
  const card = new Mesh(new PlaneGeometry(0.48, 0.48), material);
  card.position.fromArray(position);
  card.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), n);
  card.receiveShadow = true;
  try {
    render._meterReady = false;
    render._meterElapsed = -Infinity;
    engine.scene.add(card);
    camera.position.copy(card.position).addScaledVector(n, 0.5);
    camera.quaternion.copy(card.quaternion);
    await pump(6); // settle all shadow cascades at the probe pose
    const graph = render._graph;
    if (!graph) throw Error('world graph unavailable');
    const prepass = graph.prePass.renderTarget;
    const depth = await render.renderer.readRenderTargetPixelsAsync(
      prepass,
      prepass.width >> 1,
      prepass.height >> 1,
      1,
      1
    );
    // Positive view metres: do not report another surface as the card.
    if (Math.abs(DataUtils.fromHalfFloat(depth[0]) - 0.5) > 0.002)
      throw Error('lux card occluded or camera not at probe pose');
    const rt = render.hdrRt;
    const pixels = await render.renderer.readRenderTargetPixelsAsync(
      rt,
      (rt.width >> 1) - 4,
      (rt.height >> 1) - 4,
      9,
      9
    );
    const ys: number[] = [];
    for (let i = 0; i < pixels.length; i += 4) {
      ys.push(
        luminance(
          DataUtils.fromHalfFloat(pixels[i]),
          DataUtils.fromHalfFloat(pixels[i + 1]),
          DataUtils.fromHalfFloat(pixels[i + 2])
        )
      );
    }
    ys.sort((a, b): number => a - b);
    return (Math.PI * ys[40] * SCENE_LUX) / (reflectance * graph.preGain.value);
  } finally {
    card.removeFromParent();
    card.geometry.dispose();
    material.dispose();
    camera.position.copy(previousPosition);
    camera.quaternion.copy(previousRotation);
    camera.updateMatrixWorld();
    render._meterReady = meterReady;
    render._meterElapsed = meterElapsed;
  }
}
