import { DataUtils, Mesh, MeshPhysicalNodeMaterial, PlaneGeometry, Vector3 } from 'three/webgpu';

import type { Engine } from '../core/engine.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';

export interface LuxSample {
  position: [number, number, number];
  normal?: [number, number, number];
  reflectance?: number;
}

/** Measure one uncluttered patch with the real world lighting, not the display pipeline. */
export async function measureLux(
  engine: Engine,
  { position, normal = [0, 1, 0], reflectance = 0.18 }: LuxSample
): Promise<number> {
  const pump = window.__PUMP__;
  if (!pump || !window.__LOCKSTEP__) throw Error('lux meter requires a lockstep capture');
  const n = new Vector3(...normal).normalize();
  if (!n.lengthSq() || !(reflectance > 0 && reflectance <= 1)) throw Error('invalid card');
  const render = engine.ctx.get('render');
  await render._meterTask;
  const camera = engine.camera;
  const previousPosition = camera.position.clone(),
    previousRotation = camera.quaternion.clone();
  const exposure = render._exposure;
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
    render._exposure = 1;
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
    if (
      !(depth instanceof Uint16Array) ||
      Math.abs(DataUtils.fromHalfFloat(depth[0]) - 0.5) > 0.002
    )
      throw Error('lux card occluded or camera not at probe pose');
    const rt = render.hdrRt;
    const pixels = await render.renderer.readRenderTargetPixelsAsync(
      rt,
      (rt.width >> 1) - 4,
      (rt.height >> 1) - 4,
      9,
      9
    );
    if (!(pixels instanceof Uint16Array) || pixels.length !== 9 * 9 * 4)
      throw Error('expected RGBA16F world beauty');
    const ys: number[] = [];
    for (let i = 0; i < pixels.length; i += 4) {
      ys.push(
        0.2126 * DataUtils.fromHalfFloat(pixels[i]) +
          0.7152 * DataUtils.fromHalfFloat(pixels[i + 1]) +
          0.0722 * DataUtils.fromHalfFloat(pixels[i + 2])
      );
    }
    ys.sort((a, b): number => a - b);
    return (Math.PI * ys[40] * SCENE_LUX) / reflectance;
  } finally {
    card.removeFromParent();
    card.geometry.dispose();
    material.dispose();
    camera.position.copy(previousPosition);
    camera.quaternion.copy(previousRotation);
    camera.updateMatrixWorld();
    render._exposure = exposure;
    if (render._graph) render._graph.exposure.value = exposure;
    render._meterReady = meterReady;
    render._meterElapsed = meterElapsed;
  }
}
