import * as THREE from 'three';

import type { EngineSystems } from '../core/context.ts';
import { DEG, smoothstep } from '../core/math.ts';
import { MASK } from '../physics/surfaces.ts';
import { lensBehindWorld } from './laser.ts';
import { viewRayToWorld } from './viewmodel.ts';

export const FLASHLIGHT = Object.freeze({
  color: 0xfff7ec,
  intensity: 144,
  range: 30,
  angle: 46 * DEG,
  penumbra: 0.58,
  decay: 1.45,
  profileSize: 128,
  hotspotWidth: 0.3,
  spill: 0.5,
  spillFadeStart: 0.32,
  shadowMapSize: 1024,
  shadowNear: 0.025,
  shadowBias: -0.0002,
  shadowNormalBias: 0.008,
});

/** Linear intensity profile projected by the one spotlight: soft central hotspot and wide spill. */
function makeProfile(): THREE.DataTexture {
  const { profileSize: size, hotspotWidth, spill, spillFadeStart } = FLASHLIGHT;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const radius = Math.hypot((2 * x + 1) / size - 1, (2 * y + 1) / size - 1);
      const hotspot = Math.exp(-0.5 * (radius / hotspotWidth) ** 2);
      const edge = 1 - smoothstep(spillFadeStart, 1, radius);
      const value = Math.round(255 * ((1 - spill) * hotspot + spill) * edge);
      const i = 4 * (y * size + x);
      pixels[i] = pixels[i + 1] = pixels[i + 2] = value;
      pixels[i + 3] = 255;
    }
  }
  const profile = new THREE.DataTexture(pixels, size, size);
  profile.name = 'mounted-flashlight-profile';
  profile.minFilter = profile.magFilter = THREE.LinearFilter;
  profile.needsUpdate = true;
  return profile;
}

/** The TLR beam: one permanent spot/shadow slot. Toggling changes intensity, never count. */
export class WeaponFlashlight {
  readonly light = new THREE.SpotLight(
    FLASHLIGHT.color,
    0,
    FLASHLIGHT.range,
    FLASHLIGHT.angle,
    FLASHLIGHT.penumbra,
    FLASHLIGHT.decay
  );
  private readonly toLens = new THREE.Vector3();

  constructor(scene: THREE.Scene, shadowMapSize: number) {
    const light = this.light;
    light.name = 'weapon-flashlight';
    light.map = makeProfile();
    // A valid direction for shadow prewarm before any held weapon can emit.
    light.target.position.z = -1;
    light.castShadow = true;
    light.shadow.mapSize.setScalar(Math.min(FLASHLIGHT.shadowMapSize, shadowMapSize));
    light.shadow.camera.near = FLASHLIGHT.shadowNear;
    light.shadow.bias = FLASHLIGHT.shadowBias;
    light.shadow.normalBias = FLASHLIGHT.shadowNormalBias;
    light.shadow.autoUpdate = false;
    scene.add(light, light.target);
  }

  get emitting(): boolean {
    return this.light.intensity > 0;
  }

  /** Stop emission without touching the installed module's switch. */
  suppress(): void {
    this.light.intensity = 0;
    this.light.shadow.needsUpdate = false;
  }

  /** Sample the live emitter after the final viewmodel pose; there is no camera fallback. */
  update(
    camera: THREE.PerspectiveCamera,
    viewCamera: THREE.PerspectiveCamera,
    emitter: THREE.Object3D,
    physics: EngineSystems['physics']
  ): void {
    const light = this.light;
    const direction = light.target.position;
    emitter.updateWorldMatrix(true, false);
    light.position.setFromMatrixPosition(emitter.matrixWorld);
    direction.set(0, 0, -1).transformDirection(emitter.matrixWorld);
    viewRayToWorld(camera, viewCamera, direction, light.position);
    // Hold the switch state if the first-person model briefly crosses a wall.
    // Don't project from its far side, or past a surface inside the shadow near plane.
    const blocked =
      lensBehindWorld(physics, camera, light.position, this.toLens) ||
      physics.raycastAny(light.position, direction, FLASHLIGHT.shadowNear, MASK.WORLD);
    direction.add(light.position);
    light.intensity = blocked ? 0 : FLASHLIGHT.intensity;
    light.shadow.needsUpdate = !blocked;
  }

  dispose(): void {
    this.light.removeFromParent();
    this.light.target.removeFromParent();
    this.light.map?.dispose();
    this.light.dispose();
  }
}
