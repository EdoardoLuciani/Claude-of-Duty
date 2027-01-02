import { texture3D, uniform, wgslFn } from 'three/tsl';
import { Vector3 } from 'three/webgpu';

import type { Engine } from '../core/engine.ts';
import { VOLUME_LIGHT } from '../render/sky-transfer.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { BakePass, floatTarget } from '../sky/bake.ts';

/** A position and a unit normal. */
export interface FieldProbe {
  position: [number, number, number];
  normal: [number, number, number];
}

/** Irradiance of the probe volume in lux, before materials, lamps and exposure. Negative outside
 * the volume, which tells it apart from a lit reading. */
export async function measureField(
  engine: Engine,
  { position, normal }: FieldProbe
): Promise<number[]> {
  const { renderer, transfer } = engine.ctx.get('render');
  if (!transfer) throw Error('world transfer unavailable');
  transfer.update(renderer, engine.ctx.get('sky'));
  const light = texture3D(transfer.light);
  const reading = wgslFn(VOLUME_LIGHT)({
    light,
    s: light,
    reach: texture3D(transfer.reach),
    p: uniform(new Vector3(...position).applyMatrix4(transfer.inverse)),
    n: uniform(new Vector3(...normal).transformDirection(transfer.inverse)),
    ambient: uniform(new Vector3(-1, -1, -1)),
  }).toVec4();
  const pass = new BakePass('field', reading);
  pass.material.outputNode = reading; // the usual output would clamp the negative
  const target = floatTarget(1, 1);
  pass.render(renderer, target);
  const pixel = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
  pass.material.dispose();
  target.dispose();
  return Array.from(pixel.subarray(0, 3), (x): number => x * SCENE_LUX);
}
