import * as THREE from 'three';
import type NodeBuilder from 'three/src/nodes/core/NodeBuilder.js';
import { SpotLightNode, type Node } from 'three/webgpu';

import type { EngineSystems } from '../core/context.ts';
import { DEG } from '../core/math.ts';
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
  shadowMapSize: 1024,
  shadowNear: 0.025,
  shadowBias: -0.0002,
  shadowNormalBias: 0.008,
});

// Armytek Partner A2 photometry (Partner manual, specifications): 500 OTF lm,
// 4,250 cd, 20° hotspot / 80° spill. Fit a continuous angular profile, not a
// projected cookie: the shadow camera's UV/depth bounds must not change the beam.
const coneCos = Math.cos(FLASHLIGHT.angle);
const solidAngle = 2 * Math.PI * (1 - coneCos);
// Integral of x^n over this cone is solidAngle / (n+1), x linear in cos(theta).
const corePower =
  (1 - FLASHLIGHT.spill) /
    (FLASHLIGHT.lumens / (FLASHLIGHT.peakCd * solidAngle) - FLASHLIGHT.spill / 3) -
  1;
class BeamNode extends SpotLightNode {
  getSpotAttenuation(_builder: NodeBuilder, cosine: Node<'float'>): Node<'float'> {
    const x = cosine
      .sub(coneCos)
      .div(1 - coneCos)
      .clamp(0, 1);
    return x
      .pow(corePower)
      .mul(1 - FLASHLIGHT.spill)
      .add(x.mul(x).mul(FLASHLIGHT.spill));
  }
}
class MountedSpot extends THREE.SpotLight {}
MountedSpot.registerNode(BeamNode);

/** The TLR beam: one permanent spot/shadow slot. Toggling changes intensity, never count. */
export class WeaponFlashlight {
  readonly light = new MountedSpot(FLASHLIGHT.color, 0, FLASHLIGHT.range, FLASHLIGHT.angle, 1, 2);

  constructor(scene: THREE.Scene, shadowMapSize: number) {
    const light = this.light;
    light.color.multiplyScalar(
      1 / (0.2126 * light.color.r + 0.7152 * light.color.g + 0.0722 * light.color.b)
    );
    light.name = 'weapon-flashlight';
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
    // Hold the switch state if the first-person model briefly crosses a wall.
    // Don't project from its far side, or past a surface inside the shadow near plane.
    const blocked =
      !sampleMountedEmitter(camera, viewCamera, emitter, physics, light.position, direction) ||
      physics.raycastAny(light.position, direction, FLASHLIGHT.shadowNear, MASK.WORLD);
    direction.add(light.position);
    light.intensity = blocked ? 0 : FLASHLIGHT.peakCd / SCENE_LUX;
    light.shadow.needsUpdate = !blocked;
  }

  dispose(): void {
    this.light.removeFromParent();
    this.light.target.removeFromParent();
    this.light.dispose();
  }
}
