import * as THREE from 'three';

import type { EngineContext } from '../core/context.ts';
import { DEG, luminance } from '../core/math.ts';
import { MASK } from '../physics/surfaces.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { sampleMountedEmitter } from './viewmodel.ts';

const FLASHLIGHT = Object.freeze({
  color: 0xfff7ec,
  peakCd: 4250,
  lumens: 500,
  range: 130,
  angle: 40 * DEG,
  spill: 0.06,
  /** Nothing closer than this to the emitter blocks or catches the beam. */
  near: 0.05,
});

// Armytek Partner A2 photometry (Partner manual, specifications): 500 OTF lm,
// 4,250 cd, 20° hotspot / 80° spill. Fitted with a
// continuous angular profile.
const coneCos = Math.cos(FLASHLIGHT.angle);
const solidAngle = 2 * Math.PI * (1 - coneCos);
// Integral of x^n over this cone is solidAngle / (n+1), x linear in cos(theta).
const corePower =
  (1 - FLASHLIGHT.spill) /
    (FLASHLIGHT.lumens / (FLASHLIGHT.peakCd * solidAngle) - FLASHLIGHT.spill / 3) -
  1;
/** Across the cone, x from 0 at the rim to 1 on axis: x^power over a spill of x^2. */
export const FLASHLIGHT_BEAM = [corePower, FLASHLIGHT.spill];

/** The TLR beam. The renderer recognises it as the one lamp that casts shadows. */
export class WeaponFlashlight {
  readonly light = new THREE.SpotLight(
    FLASHLIGHT.color,
    0,
    FLASHLIGHT.range,
    FLASHLIGHT.angle,
    1,
    2
  );

  constructor(private readonly ctx: EngineContext) {
    const light = this.light;
    const { r, g, b } = light.color;
    light.color.multiplyScalar(1 / luminance(r, g, b));
    light.name = 'weapon-flashlight';
    light.castShadow = true;
    light.shadow.camera.near = FLASHLIGHT.near;
    light.shadow.camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
    ctx.scene.add(light, light.target);
  }

  /** Stop emission without touching the installed module's switch. */
  suppress(): void {
    this.light.intensity = 0;
  }

  /** Sample the live emitter after the final viewmodel pose; there is no camera fallback. */
  update(emitter: THREE.Object3D): void {
    const light = this.light;
    const direction = light.target.position;
    // Hold the switch state if the first-person model briefly crosses a wall.
    // Don't project from its far side, or from behind a surface that touches it.
    const blocked =
      !sampleMountedEmitter(this.ctx, emitter, light.position, direction) ||
      this.ctx.get('physics').raycastAny(light.position, direction, FLASHLIGHT.near, MASK.WORLD);
    direction.add(light.position);
    light.intensity = blocked ? 0 : FLASHLIGHT.peakCd / SCENE_LUX;
  }
}
