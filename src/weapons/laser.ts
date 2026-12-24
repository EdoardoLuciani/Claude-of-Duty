import * as THREE from 'three';
import { attribute, float, max, smoothstep, uniform, uv } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';

import type { EngineSystems } from '../core/context.ts';
import { MASK } from '../physics/surfaces.ts';
import { autoDimmer } from '../render/pre-gain.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { sampleMountedEmitter } from './viewmodel.ts';

/** cd/m² per unit of the vertex colors, for the milliwatt weapon module. */
const MODULE_LUMINANCE = 50;
/** Brightest vertex color: the green of the surface spot. */
const SPOT_PEAK = 12;
/** Output and thickness relative to the weapon module. */
interface LaserBeam {
  power: number;
  width: number;
}
const MODULE: LaserBeam = { power: 1, width: 1 };
/** The radio's target designator: its beam and spot read in full sun. */
export const DESIGNATOR: LaserBeam = { power: 400, width: 3 };

/** One retained world draw for the beam and surface spot; no lights or decals.
 * Only transforms/attributes change when mounted: the shader is warmed at boot. */
export class WeaponLaser {
  readonly geometry = new THREE.BufferGeometry();
  readonly material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    blending: THREE.AdditiveBlending,
  });
  readonly mesh = new THREE.Mesh(this.geometry, this.material);
  private readonly power = uniform(1);
  private readonly positions = new THREE.BufferAttribute(new Float32Array(24), 3).setUsage(
    THREE.DynamicDrawUsage
  );
  private readonly origin = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly end = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly vertical = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.geometry.setAttribute('position', this.positions);
    this.geometry.setAttribute(
      'uv',
      new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1], 2)
    );
    // Green 520 nm TOR Mini: a faint scattering ribbon and a bright surface spot.
    this.geometry.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(
        [
          0.01,
          0.4,
          0.003,
          0.01,
          0.4,
          0.003,
          0.01,
          0.4,
          0.003,
          0.01,
          0.4,
          0.003,
          0.6,
          SPOT_PEAK,
          0.15,
          0.6,
          SPOT_PEAK,
          0.15,
          0.6,
          SPOT_PEAK,
          0.15,
          0.6,
          SPOT_PEAK,
          0.15,
        ],
        3
      )
    );
    this.geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    // The designator dims for a dark-adapted view, but never below the weapon module.
    const spot = (SPOT_PEAK * MODULE_LUMINANCE) / SCENE_LUX;
    const power = max(1, this.power.mul(autoDimmer(spot * DESIGNATOR.power)));
    this.material.colorNode = attribute('color', 'vec3')
      .mul(MODULE_LUMINANCE / SCENE_LUX)
      .mul(power);
    this.material.opacityNode = float(1).sub(smoothstep(0.1, 1, uv().sub(0.5).mul(2).length()));
    this.mesh.name = 'weapon-laser';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** Draw the beam and return the surface it lands on (pooled), or null for none. */
  update(
    camera: THREE.PerspectiveCamera,
    viewCamera: THREE.PerspectiveCamera,
    emitter: THREE.Object3D,
    physics: EngineSystems['physics'],
    owner: unknown,
    height: number,
    maxRange: number,
    beam = MODULE
  ): ReturnType<EngineSystems['physics']['raycast']> | null {
    // Sampling after the firing overlay keeps the ribbon on the lens and along
    // its -Z axis during sway, recoil and ADS alike.
    if (!sampleMountedEmitter(camera, viewCamera, emitter, physics, this.origin, this.direction)) {
      this.mesh.visible = false;
      return null;
    }
    this.power.value = beam.power;
    const hit = physics.raycast(this.origin, this.direction, maxRange, MASK.BULLET, owner);
    this.end.copy(hit.point);
    this.normal.copy(hit.normal);

    this.up.copy(camera.position).sub(this.origin);
    // Size the beam and spot in part by their projected coverage under temporal AA.
    const pixelScale =
      (Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 2 * beam.width) / height;
    this.side.crossVectors(this.direction, this.up).normalize();
    const startWidth = Math.max(0.0012, this.origin.distanceTo(camera.position) * pixelScale * 0.4);
    const distance = this.end.distanceTo(camera.position);
    const endWidth = Math.max(0.0012, distance * pixelScale * 0.4);
    this.side.multiplyScalar(startWidth);
    this.corner(0, this.origin, this.side, 1);
    this.corner(1, this.origin, this.side, -1);
    this.side.multiplyScalar(endWidth / startWidth);
    this.corner(2, this.end, this.side, -1);
    this.corner(3, this.end, this.side, 1);
    if (hit.hit) {
      // Collision can sit slightly behind the rendered surface. Bias only the
      // spot towards the camera along the sightline so it still projects onto the hit.
      this.end.lerp(camera.position, Math.min(0.025 / distance, 0.1));
      this.up.copy(camera.position).sub(this.end).normalize();
      // Recover some screen coverage on sloped surfaces without a grazing-angle blowup.
      const facing = Math.max(0.35, this.up.dot(this.normal));
      const radius = Math.max(0.004, distance * pixelScale * (3 / Math.sqrt(facing)));
      this.up.set(0, Math.abs(this.normal.y) < 0.9 ? 1 : 0, Math.abs(this.normal.y) < 0.9 ? 0 : 1);
      this.side.crossVectors(this.normal, this.up).normalize().multiplyScalar(radius);
      this.vertical.crossVectors(this.normal, this.side).normalize().multiplyScalar(radius);
      for (let i = 0; i < 4; i++) {
        this.corner(
          i + 4,
          this.end,
          this.side,
          i === 0 || i === 3 ? -1 : 1,
          this.vertical,
          i < 2 ? -1 : 1
        );
      }
    }
    this.geometry.setDrawRange(0, hit.hit ? 12 : 6);
    this.positions.needsUpdate = true;
    this.mesh.visible = true;
    return hit.hit ? hit : null;
  }

  private corner(
    index: number,
    center: THREE.Vector3,
    side: THREE.Vector3,
    sign: number,
    vertical = this.vertical,
    verticalSign = 0
  ): void {
    this.positions.setXYZ(
      index,
      center.x + side.x * sign + vertical.x * verticalSign,
      center.y + side.y * sign + vertical.y * verticalSign,
      center.z + side.z * sign + vertical.z * verticalSign
    );
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
