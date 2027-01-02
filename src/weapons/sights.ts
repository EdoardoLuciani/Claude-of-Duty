import * as THREE from 'three';

import { lerp, smootherstep } from '../core/math.ts';
import type { WeaponEntry } from './runtime-types.ts';
import type { Viewmodel } from './viewmodel.ts';

/** Half an arcminute in radians: a MOA diameter's angular radius per unit. */
const MOA_HALF = Math.PI / (180 * 120);

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'XYZ');
const _m = new THREE.Matrix4();

/** What the player aims with: the collimated dot and the scope overlay. */
export class Sights {
  /** The picture through a magnified optic, drawn over the screen. */
  readonly scope = {
    visible: false,
    /** Where the scope's axis lands on screen: the eyepiece rides the gun. */
    offset: new THREE.Vector2(),
    alpha: 0,
    reticle: undefined as 'chevron' | 'p4fl' | undefined,
    reticleAlpha: 0,
    /** Screen height, in half screens, of a milliradian. */
    milScale: 0,
  };
  // ---- reticle ----------------------------------------------------------
  reticle: THREE.Object3D = new THREE.Object3D();
  declare reticleRing: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  declare dotCore: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  /** The optic's clear window on the lens plane, in view (= anchor) space. */
  readonly window = {
    center: new THREE.Vector3(),
    right: new THREE.Vector3(1, 0, 0),
    up: new THREE.Vector3(0, 1, 0),
    half: new THREE.Vector2(0.01, 0.01),
    corner: 0.01,
  };
  /** ADS blend of the last posed frame. */
  private ads = 0;

  constructor(private readonly vm: Viewmodel) {
    this.reticle.name = 'ow-reticle';
    vm.anchor.add(this.reticle);
    // Unit-radius dot, scaled by its published angular size in updateReticle.
    // Additive, at a fixed on-screen level whatever the camera gain.
    // The renderer clips marks that are not tone mapped to `window`.
    const dot = new THREE.MeshBasicMaterial({
      name: 'ow-reticle-dot',
      color: new THREE.Color(0xff1206).multiplyScalar(0.95),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    this.dotCore = new THREE.Mesh(new THREE.CircleGeometry(1, 32), dot);
    // Optional circle (EXPS3); shares the dot's material, so one opacity fades both.
    this.reticleRing = new THREE.Mesh(new THREE.RingGeometry(0.84, 1, 96), dot);
    this.reticleRing.visible = false;
    for (const mark of [this.dotCore, this.reticleRing]) {
      this.reticle.add(mark);
    }
  }

  /**
   * The collimated dot.
   *
   * A red dot sight is a collimator: the reticle sits at optical infinity along
   * the tube axis, so its apparent direction from the eye is the tube axis —
   * independent of where the eye is. Reproducing that exactly (rather than
   * gluing a sprite to the glass) is why the dot stays on target while the
   * weapon sways, and why it vignettes out when you look through the tube from
   * an angle.
   */
  updateReticle(w: WeaponEntry, ads: number): void {
    const { vm } = this;
    this.reticle.visible = false;
    if (!w.mountedOptic || w.mountedOptic.optic.kind === 'scope') return;
    // Mounted glass can live on an animated slide/bone, not just the rig.
    const { mount, sight, optic } = w.mountedOptic;
    mount.updateWorldMatrix(true, false);
    _m.copy(w.group.matrixWorld).invert().multiply(mount.matrixWorld);
    _v.copy(sight).applyMatrix4(_m);
    _v3.set(0, 0, -1).transformDirection(_m);
    _v.applyQuaternion(vm.rig.quaternion).add(vm.rig.position);
    _v3.applyQuaternion(vm.rig.quaternion).normalize();

    // Where the axis ray from the eye crosses the lens plane.
    const s = _v.dot(_v3);
    if (s <= 0.02) return;
    _v2.copy(_v3).multiplyScalar(s); // dot position in camera space
    // MOA belongs to the target/world view, not the independently framed weapon camera:
    // narrowing weapon FOV must not magnify the reticle.
    const worldTan = Math.tan((vm.ctx.camera.fov * Math.PI) / 360);
    const viewTan = Math.tan((vm.ctx.viewCamera.fov * Math.PI) / 360);
    const ringRadius = (s * viewTan * Math.tan((optic.ringMoa ?? 0) * MOA_HALF)) / worldTan;
    // Below pixel resolution, use the optic's explicit small readability floor.
    const height = vm.ctx.get('render').screenSize.y;
    const dotRadius =
      s *
      viewTan *
      Math.max(Math.tan(optic.dotMoa * MOA_HALF) / worldTan, optic.minDotPixels / height);
    // The window clips per pixel; skip drawing once no mark can reach the opening.
    const { window: opening } = optic;
    const reach =
      Math.hypot(opening.halfWidth, opening.halfHeight) + Math.max(ringRadius, dotRadius);
    if (Math.hypot(_v2.x - _v.x, _v2.y - _v.y) > reach) return;
    const win = this.window;
    win.center.copy(_v);
    win.right.set(1, 0, 0).transformDirection(_m).applyQuaternion(vm.rig.quaternion);
    win.up.set(0, 1, 0).transformDirection(_m).applyQuaternion(vm.rig.quaternion);
    win.half.set(opening.halfWidth, opening.halfHeight);
    win.corner = opening.corner;
    this.reticle.visible = true;
    this.reticle.position.copy(_v2);
    this.reticle.lookAt(vm.anchor.getWorldPosition(_v));
    this.dotCore.scale.setScalar(dotRadius);
    // Brighter once the eye is behind the glass.
    this.dotCore.material.opacity = lerp(0.55, 1, ads) * optic.dotOpacity;
    this.reticleRing.visible = optic.ringMoa !== undefined;
    this.reticleRing.scale.setScalar(ringRadius);
  }

  updateScope(w: WeaponEntry, ads: number): void {
    const { vm } = this;
    this.ads = ads;
    const optic = w.mountedOptic?.optic;
    const scoped = optic?.kind === 'scope';
    const accessory = vm.holdingAccessory;
    const { scope } = this;
    scope.visible = scoped && ads > 0.85 && !accessory;
    const gunVisible = !scoped || 1 - smootherstep(0.72, 0.96, ads) > 0.02;
    const armsVisible = accessory || gunVisible;
    if (!accessory) w.group.visible = gunVisible;
    vm.armL.root.visible = armsVisible;
    vm.armR.root.visible = armsVisible;
    scope.alpha = smootherstep(0.82, 0.97, ads);
    scope.reticle = optic?.reticle;
    scope.reticleAlpha = smootherstep(0.88, 0.99, ads);
    scope.milScale = 0.001 / Math.tan((vm.ctx.camera.fov * Math.PI) / 360);
  }

  /** Rotate the zoomed world camera with scope recoil after `applyFireVibe`, so the
   * magnified view jumps with the bore and the scope aperture never slides off-screen.
   * Gameplay pose resets on the next frame; `anchor` and `boreDir` stay untouched. Pausing
   * (dt = 0) stops that reset, so the last live view is held rather than rotated again. */
  applyScopeRecoil(dt: number): void {
    const { vm } = this;
    const w = vm.active;
    if (dt <= 0 || !this.scope.visible || !w?.mountedOptic) return;
    const cam = vm.ctx.camera;
    const follow = smootherstep(0.82, 0.96, this.ads);
    if (follow > 1e-4 && vm.recoil.rot.lengthSq() > 1e-10) {
      _e.set(vm.recoil.rot.x * follow, vm.recoil.rot.y * follow, vm.recoil.rot.z * follow, 'XYZ');
      _q.setFromEuler(_e);
      cam.quaternion.multiply(_q);
      cam.updateMatrixWorld();
    }
    // The reticle marks the scope's own axis, at its true angle: the gun is hidden, so
    // project the mount's -Z through the world camera rather than the weapon framing.
    const { mount } = w.mountedOptic;
    mount.updateWorldMatrix(true, false);
    _v.set(0, 0, -1)
      .transformDirection(mount.matrixWorld)
      .transformDirection(cam.matrixWorldInverse);
    const z = Math.max(1e-3, -_v.z);
    const p = cam.projectionMatrix.elements;
    this.scope.offset.set((_v.x / z) * p[0], (_v.y / z) * p[5]);
  }

  /** Hide both until the next posed frame, after the optic changes. */
  hide(): void {
    this.reticle.visible = false;
    this.scope.visible = false;
  }
}
