import * as THREE from 'three';

import { clamp01, lerp, smootherstep } from '../core/math.ts';
import { loadBandage } from './bandage-mesh.ts';
import {
  BANDAGE_CONTACT,
  BANDAGE_ELBOW_R,
  BANDAGE_PATH,
  BANDAGE_POSES,
  BANDAGE_SEGMENTS,
  BANDAGE_WIDTH,
} from './bandage-path.ts';
import { handBasis } from './hands.ts';
import type { Viewmodel } from './viewmodel.ts';

/** Camera-space utility staging, independent of the equipped weapon's hip
 *  transform. The bent left arm presents a stationary, horizontal forearm. */
const BANDAGE_L = {
  hand: [-0.015, -0.13, -0.48],
  elbow: [-0.306, -0.13, -0.48],
  shoulder: [-0.23, -0.22, -0.18236262],
  // Tuck the fist out of the fixed elbow's forearm sweep.
  finger: [0.5, 0, -0.866025],
  back: [0.866025, 0, 0.5],
};
const BANDAGE_R = {
  shoulder: [0.42, -0.24, -0.25135399],
  tensionSettle: 0.1,
  release: 0.12,
};

const _handR = new THREE.Vector3();
const _handQuatR = new THREE.Quaternion();
const _handL = new THREE.Vector3();
const _handQuatL = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();

/** The bandage: a presented left forearm wound by the right hand. */
export class HeldBandage {
  asset: Awaited<ReturnType<typeof loadBandage>> | null = null;
  state: number = 0;
  progress: number = 0;
  private finger: Float32Array = new Float32Array(3);
  private back: Float32Array = new Float32Array(3);
  private elbowL: THREE.Vector3 = new THREE.Vector3();
  private elbowR: THREE.Vector3 = new THREE.Vector3();

  constructor(private readonly vm: Viewmodel) {}

  async load(): Promise<void> {
    const { vm } = this;
    this.asset = await loadBandage();
    vm.armR.hand.add(this.asset.roll);
    vm.armL.forePivot.add(this.asset.wrap, this.asset.tail);
  }

  dispose(): void {
    this.asset?.dispose();
    this.asset?.roll.removeFromParent();
    this.asset?.wrap.removeFromParent();
    this.asset?.tail.removeFromParent();
  }

  hold(): void {
    const { vm } = this;
    if (this.state === 1) return;
    this.state = 1;
    this.progress = 0;
    if (this.asset) this.asset.roll.visible = true;
    const w = vm.active;
    if (w) w.group.visible = false;
    this.sync(0);
  }

  setProgress(p: number): void {
    this.progress = clamp01(p);
  }

  end(): void {
    const { vm } = this;
    if (this.state === 0) return;
    this.state = 0;
    this.progress = 0;
    if (this.asset) this.asset.roll.visible = false;
    this.sync(0);
    const w = vm.active;
    if (w) w.group.visible = true;
  }

  /** Left forearm presented; right hand winds the bandage as progress advances. */
  solveHands(): void {
    const { vm } = this;
    // Raise/stow the authored pose as a unit. Neither elbow nor upper arm
    // participates in the winding motion; only the right forearm and hand do.
    vm.armL.shoulder.fromArray(BANDAGE_L.shoulder);
    vm.armR.shoulder.fromArray(BANDAGE_R.shoulder);
    vm.armL.bodyUp.set(0, 1, 0);
    vm.armR.bodyUp.set(0, 1, 0);
    const p = this.progress;
    const wind = clamp01((p - 0.2) / 0.62);
    const finish = smootherstep(0, 1, (p - 0.93) / 0.07);
    const press = Math.sin(Math.PI * clamp01((p - 0.82) / 0.08)) ** 2;
    _handL.fromArray(BANDAGE_L.hand);
    this.elbowL.fromArray(BANDAGE_L.elbow);
    handBasis(_handQuatL, BANDAGE_L.finger, BANDAGE_L.back);
    if (vm.armL.pose !== 'bandageFist') vm.armL.setPose('bandageFist', 0.12);
    vm.armL.solve(_handL, _handQuatL, this.elbowL);

    // Sample the authored guide in the solved left forearm's space.
    const at = wind * (BANDAGE_PATH.length - 1);
    const i = Math.min(BANDAGE_PATH.length - 2, Math.floor(at));
    const f = at - i;
    const a = BANDAGE_PATH[i],
      b = BANDAGE_PATH[i + 1];
    vm.armL.forePivot.updateWorldMatrix(true, false);
    _v.set(lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f));
    // Restore the circular radius lost by linear guide interpolation. Both
    // winding and finishing stay on the fixed elbow's rigid reach sphere.
    const grow = 1 - BANDAGE_R.tensionSettle * press + BANDAGE_R.release * finish;
    const along = _v.z - BANDAGE_ELBOW_R[2];
    const radius = Math.sqrt(vm.armR.l2 ** 2 - along ** 2) * grow;
    const scale = radius / Math.hypot(_v.x, _v.y);
    _v.x *= scale;
    _v.y *= scale;
    _v.z = BANDAGE_ELBOW_R[2] + Math.sqrt(vm.armR.l2 ** 2 - radius ** 2);
    vm.armL.forePivot.localToWorld(_v);
    vm.rig.worldToLocal(_v);
    _handR.copy(_v);
    // The elbow stays planted. Keep the hand's long axis exactly in line with
    // the forearm, including between guide keys and during the finishing pull.
    this.elbowR.fromArray(BANDAGE_ELBOW_R);
    vm.armL.forePivot.localToWorld(this.elbowR);
    vm.rig.worldToLocal(this.elbowR);
    // Blender's back-of-hand track supplies the small pronation adjustments.
    vm.armL.forePivot.getWorldQuaternion(_q2);
    vm.rig.getWorldQuaternion(_q).invert();
    _q2.premultiply(_q);
    const finger = this.finger;
    const back = this.back;
    _v.copy(_handR).sub(this.elbowR).normalize();
    finger[0] = _v.x;
    finger[1] = _v.y;
    finger[2] = _v.z;
    _v.set(lerp(a[6], b[6], f), lerp(a[7], b[7], f), lerp(a[8], b[8], f))
      .applyQuaternion(_q2)
      .normalize();
    back[0] = _v.x;
    back[1] = _v.y;
    back[2] = _v.z;
    handBasis(_handQuatR, finger, back);
    const pose = p < 0.15 || p > 0.9 ? 'bandageLoose' : 'bandage';
    if (vm.armR.pose !== pose) vm.armR.setPose(pose, 0.12);
    if (p >= 0.12) {
      // Authored pressure beats: tighten on the pull, soften to feed the roll.
      // Keep a firm cylinder hold, with slightly different pressure per finger.
      const grip =
        clamp01(lerp(a[10], b[10], f) + 0.15 * press) *
        smootherstep(0, 1, (p - 0.12) / 0.08) *
        (1 - smootherstep(0, 1, (p - 0.9) / 0.08));
      const soft = BANDAGE_POSES.bandageLoose,
        firm = BANDAGE_POSES.bandage;
      for (let k = 0; k < 4; k++)
        for (let j = 0; j < 3; j++) {
          vm.armR.fingers[k].joints[j].rotation.x = -lerp(
            soft.fingers[k][j],
            firm.fingers[k][j],
            clamp01(grip * (1.06 - 0.04 * k))
          );
        }
      for (let j = 0; j < 2; j++)
        vm.armR.thumb.joints[j].rotation.x = -lerp(soft.thumb[j], firm.thumb[j], grip);
      vm.armR.updateFlex();
    }
    vm.armR.solve(_handR, _handQuatR, this.elbowR);
    // Cloth and physical winding share the authored, nonuniform timing.
    this.sync(lerp(a[9], b[9], f));
  }

  private sync(feed: number): void {
    const { vm } = this;
    const asset = this.asset;
    if (!asset) return;
    const section = Math.floor(feed * BANDAGE_SEGMENTS);
    asset.wrap.geometry.setDrawRange(0, section * 24);
    // A roll actually pays out cloth: its diameter and face angle change.
    const radius = 1 - feed * 0.38;
    asset.body.scale.set(1, radius, radius);
    asset.cap.scale.copy(asset.body.scale);
    asset.body.rotation.x = feed * Math.PI * 4.8;
    asset.cap.rotation.x = asset.body.rotation.x;
    asset.tail.visible = this.state === 1 && feed > 0 && this.progress < 0.9;
    if (!asset.tail.visible) return;
    const contact = BANDAGE_CONTACT[section];
    vm.armR.hand.updateWorldMatrix(true, false);
    _v.set(0, -0.019 * radius, 0); // inner lip: the free span must not run through the roll
    _v2.set(1, -0.019 * radius, 0); // axle supplies the free end's width
    asset.roll.localToWorld(_v);
    asset.roll.localToWorld(_v2);
    asset.wrap.worldToLocal(_v);
    asset.wrap.worldToLocal(_v2);
    _v2.sub(_v).normalize();
    const pos = asset.tail.geometry.attributes.position;
    const x0 = _v.x,
      y0 = _v.y,
      z0 = _v.z;
    const x1 = Math.hypot(contact[0], contact[1]),
      z1 = contact[2];
    // Join the roll to the CURRENT contact, not a fixed +X waypoint. The
    // tensioned span stays outside the sleeve even across the azimuth seam.
    const angle0 = Math.atan2(y0, x0);
    const delta = Math.atan2(
      Math.sin(Math.atan2(contact[1], contact[0]) - angle0),
      Math.cos(Math.atan2(contact[1], contact[0]) - angle0)
    );
    const r0 = Math.hypot(x0, y0);
    for (let i = 0; i <= 12; i++) {
      const blend = i / 12;
      const free = Math.min(1, blend * 2);
      const seated = Math.max(0, blend * 2 - 1);
      const angle = angle0 + delta * seated;
      const r = blend <= 0.5 ? lerp(r0, x1 + 0.006, free) : x1 + 0.006 * (1 - seated);
      const x = r * Math.cos(angle),
        y = r * Math.sin(angle);
      const z = lerp(z0, z1, free);
      _v3
        .set(_v2.x * (1 - blend), _v2.y * (1 - blend), _v2.z * (1 - blend) + blend)
        .normalize()
        .multiplyScalar(BANDAGE_WIDTH * 0.5);
      pos.setXYZ(i * 2, x - _v3.x, y - _v3.y, z - _v3.z);
      pos.setXYZ(i * 2 + 1, x + _v3.x, y + _v3.y, z + _v3.z);
    }
    pos.needsUpdate = true;
    asset.tail.geometry.computeVertexNormals();
  }

  /** Raise and stow the braced forearm as a unit. */
  placeRig(): void {
    const { vm } = this;
    // No idle sway, weapon recoil or weapon-specific hip transform can move
    // the braced left forearm while the other hand winds around it.
    const present = smootherstep(0, 1, this.progress / 0.16);
    const stow = smootherstep(0, 1, (this.progress - 0.93) / 0.07);
    vm.rig.position.set(0, -0.35 * (1 - present + stow), 0);
    vm.rig.quaternion.identity();
  }
}
