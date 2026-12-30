import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { Node, UniformNode } from 'three/webgpu';

import { lerp, smootherstep } from '../core/math.ts';
import { displayReferred } from '../render/pre-gain.ts';
import type { WeaponEntry } from './runtime-types.ts';
import { SNIPER_RETICLE, sniperMradScale, sniperReticleCoverage } from './sniper-reticle.ts';
import type { Viewmodel } from './viewmodel.ts';

/** Half an arcminute in radians: a MOA diameter's angular radius per unit. */
const MOA_HALF = Math.PI / (180 * 120);

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'XYZ');
const _m = new THREE.Matrix4();

// Distance from p to the segment a-b, then the authored w-feathered edge.
const segmentEdge = (
  p: Node<'vec2'>,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  w: number
): Node<'float'> => {
  const a = TSL.vec2(ax, ay);
  const pa = p.sub(a);
  const ba = TSL.vec2(bx, by).sub(a);
  const h = TSL.clamp(TSL.dot(pa, ba).div(TSL.dot(ba, ba)), 0, 1);
  return TSL.smoothstep(0, w, TSL.length(pa.sub(ba.mul(h)))).oneMinus();
};

/** What the player aims with: the collimated dot and the scope overlay. */
export class Sights {
  declare maskUniforms: {
    uAlpha: UniformNode<'float', number>;
    uAspect: UniformNode<'float', number>;
    uSniper: UniformNode<'float', number>;
    uOffset: UniformNode<'vec2', THREE.Vector2>;
  };
  declare reticleUniforms: {
    uAlpha: UniformNode<'float', number>;
    uAspect: UniformNode<'float', number>;
    uChevron: UniformNode<'float', number>;
    uMradScale: UniformNode<'float', number>;
  };
  // ---- reticle ----------------------------------------------------------
  reticle: THREE.Object3D = new THREE.Object3D();
  declare reticleRing: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  declare dotCore: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  /** The optic's clear window on the lens plane, in view (= anchor) space. */
  declare window: {
    center: UniformNode<'vec3', THREE.Vector3>;
    right: UniformNode<'vec3', THREE.Vector3>;
    up: UniformNode<'vec3', THREE.Vector3>;
    half: UniformNode<'vec2', THREE.Vector2>;
    corner: UniformNode<'float', number>;
  };
  scopeOverlay: THREE.Object3D = new THREE.Object3D();
  declare scopeMask: THREE.Mesh<THREE.BufferGeometry, MeshBasicNodeMaterial>;
  declare scopeReticle: THREE.Mesh<THREE.BufferGeometry, MeshBasicNodeMaterial>;
  /** ADS blend of the last posed frame. */
  private ads = 0;

  constructor(private readonly vm: Viewmodel) {
    this.reticle.name = 'ow-reticle';
    vm.anchor.add(this.reticle);
    // The view camera copies the anchor, so view space is the anchor space the window is
    // solved in. A rounded-rectangle distance cuts every reticle fragment at the opening.
    const win = (this.window = {
      center: TSL.uniform(new THREE.Vector3()),
      right: TSL.uniform(new THREE.Vector3(1, 0, 0)),
      up: TSL.uniform(new THREE.Vector3(0, 1, 0)),
      half: TSL.uniform(new THREE.Vector2(0.01, 0.01)),
      corner: TSL.uniform(0.01),
    });
    const toLens = TSL.positionView.sub(win.center);
    const q = TSL.abs(TSL.vec2(toLens.dot(win.right), toLens.dot(win.up)))
      .sub(win.half)
      .add(win.corner)
      .toVar();
    const edge = TSL.length(TSL.max(q, 0))
      .add(TSL.min(TSL.max(q.x, q.y), 0))
      .sub(win.corner);
    const inWindow = TSL.smoothstep(0, -0.0003, edge);
    // Unit-radius dot, scaled by its published angular size in updateReticle.
    // Additive, at a fixed on-screen level whatever the camera gain.
    const dot = new MeshBasicNodeMaterial({
      color: new THREE.Color(0xff1206).multiplyScalar(0.95),
      transparent: true,
      blending: THREE.CustomBlending,
      depthWrite: false,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
      side: THREE.DoubleSide,
    });
    dot.name = 'ow-reticle-dot';
    dot.colorNode = TSL.materialColor.mul(displayReferred);
    dot.opacityNode = TSL.materialOpacity.mul(inWindow);
    this.dotCore = new THREE.Mesh(new THREE.CircleGeometry(1, 32), dot);
    // Optional circle (EXPS3); shares the dot's material, so one opacity fades both.
    this.reticleRing = new THREE.Mesh(new THREE.RingGeometry(0.84, 1, 96), dot);
    this.reticleRing.visible = false;
    for (const mark of [this.dotCore, this.reticleRing]) {
      mark.renderOrder = 21;
      mark.frustumCulled = false;
      mark.castShadow = false;
      this.reticle.add(mark);
    }

    this.scopeOverlay.name = 'ow-scope';
    this.scopeOverlay.visible = false;
    vm.anchor.add(this.scopeOverlay);
    // Fullscreen ADS overlays. The scene draws them at a fixed clip-space
    // position (vertexNode), so they do not depend on the world camera, and they
    // are authored in TSL like every other production material.
    const maskU = (this.maskUniforms = {
      uAlpha: TSL.uniform(1),
      uAspect: TSL.uniform(16 / 9),
      uSniper: TSL.uniform(0),
      uOffset: TSL.uniform(new THREE.Vector2()),
    });
    // The eyepiece rides the gun: the picture slides inside the ring as the bore moves.
    const mp = TSL.uv().mul(2).sub(1).sub(maskU.uOffset).toVar();
    const mr = TSL.length(TSL.vec2(mp.x.mul(maskU.uAspect), mp.y));
    const maskHole = TSL.float(0.72);
    const maskEdge = TSL.smoothstep(maskHole, maskHole.add(0.08), mr);
    const maskRim = TSL.smoothstep(maskHole.sub(0.012), maskHole, mr).mul(
      TSL.smoothstep(maskHole, maskHole.add(0.018), mr).oneMinus()
    );
    const maskMat = new MeshBasicNodeMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    maskMat.vertexNode = TSL.vec4(TSL.positionLocal.xy, 0, 1);
    // Display-referred like the chevron: night camera gain would otherwise light the rim white.
    maskMat.colorNode = TSL.mix(TSL.vec3(0), TSL.vec3(0.1, 0.1, 0.09), maskRim.mul(0.35)).mul(
      displayReferred
    );
    // Sniper only: a defined aperture with restrained inner lens shadow. Keep
    // the existing MCX mask, color and transition completely unchanged.
    const sniperRadius = SNIPER_RETICLE.apertureRadius;
    const edgeAA = TSL.fwidth(mr).max(0.0001);
    const sniperEdge = TSL.smoothstep(
      TSL.float(sniperRadius).sub(edgeAA.mul(0.5)),
      TSL.float(sniperRadius).add(edgeAA.mul(0.5)),
      mr
    );
    const lensShadow = TSL.smoothstep(sniperRadius - 0.045, sniperRadius, mr).mul(0.18);
    maskMat.opacityNode = maskU.uSniper
      .greaterThan(0.5)
      .select(TSL.max(sniperEdge, lensShadow), maskEdge)
      .mul(maskU.uAlpha);
    const mask = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), maskMat);
    mask.frustumCulled = false;
    mask.renderOrder = 30;
    mask.castShadow = false;
    this.scopeOverlay.add(mask);
    this.scopeMask = mask;

    const retU = (this.reticleUniforms = {
      uAlpha: TSL.uniform(1),
      uChevron: TSL.uniform(0),
      uAspect: TSL.uniform(16 / 9),
      uMradScale: TSL.uniform(sniperMradScale(20)),
    });
    const rp = TSL.uv().mul(2).sub(1).toVar();
    const rc = TSL.vec2(rp.x.mul(retU.uAspect), rp.y);
    const chevron = segmentEdge(rc, -0.07, -0.07, 0, 0, 0.012).add(
      segmentEdge(rc, 0, 0, 0.07, -0.07, 0.012)
    );
    let stadia = segmentEdge(rc, 0, -0.13, 0, -0.63, 0.006);
    for (let i = 1; i <= 4; i++) {
      const y = -0.14 - i * 0.1;
      const w = 0.12 - i * 0.018;
      stadia = stadia.add(segmentEdge(rc, -w, y, w, y, 0.006));
    }
    const mil = sniperReticleCoverage(rc.div(retU.uMradScale));
    // The sniper quad reaches the aperture, unlike the original small overlay.
    const milRadius = TSL.length(rc);
    const milAA = TSL.fwidth(milRadius).max(0.0001);
    const milClip = TSL.smoothstep(
      TSL.float(sniperRadius).sub(milAA.mul(0.5)),
      TSL.float(sniperRadius).add(milAA.mul(0.5)),
      milRadius
    ).oneMinus();
    const chevronCol = TSL.mix(
      TSL.vec3(0.015),
      TSL.vec3(0.85, 0.04, 0.012),
      TSL.clamp(chevron, 0, 1)
    );
    const chevronAlpha = TSL.clamp(chevron.add(stadia), 0, 1).mul(retU.uAlpha);
    const milAlpha = mil.mul(milClip).mul(retU.uAlpha);
    const useChevron = retU.uChevron.greaterThan(0.5);
    const reticleMat = new MeshBasicNodeMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    reticleMat.vertexNode = TSL.vec4(
      TSL.positionLocal.xy.mul(useChevron.select(0.55, 1)).add(maskU.uOffset),
      0,
      1
    );
    reticleMat.colorNode = useChevron.select(chevronCol.mul(displayReferred), TSL.vec3(0));
    reticleMat.opacityNode = useChevron.select(chevronAlpha, milAlpha);
    const milMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), reticleMat);
    milMesh.frustumCulled = false;
    milMesh.renderOrder = 31;
    milMesh.castShadow = false;
    this.scopeOverlay.add(milMesh);
    this.scopeReticle = milMesh;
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
    if (!w.mountedOptic || w.mountedOptic.optic.kind === 'scope') {
      this.reticle.visible = false;
      return;
    }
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
    if (s <= 0.02) {
      this.reticle.visible = false;
      return;
    }
    _v2.copy(_v3).multiplyScalar(s); // dot position in camera space
    // MOA belongs to the target/world view, not the independently framed weapon camera:
    // narrowing weapon FOV must not magnify the reticle.
    const worldTan = Math.tan((vm.ctx.camera.fov * Math.PI) / 360);
    const viewTan = Math.tan((vm.ctx.viewCamera.fov * Math.PI) / 360);
    const ringRadius = (s * viewTan * Math.tan((optic.ringMoa ?? 0) * MOA_HALF)) / worldTan;
    // Below pixel resolution, use the optic's explicit small readability floor.
    const height = vm.ctx.get('render').screenSize.height;
    const dotRadius =
      s *
      viewTan *
      Math.max(Math.tan(optic.dotMoa * MOA_HALF) / worldTan, optic.minDotPixels / height);
    // The window clips per pixel; skip drawing once no mark can reach the opening.
    const { window: opening } = optic;
    const reach =
      Math.hypot(opening.halfWidth, opening.halfHeight) + Math.max(ringRadius, dotRadius);
    if (Math.hypot(_v2.x - _v.x, _v2.y - _v.y) > reach) {
      this.reticle.visible = false;
      return;
    }
    const win = this.window;
    win.center.value.copy(_v);
    win.right.value.set(1, 0, 0).transformDirection(_m).applyQuaternion(vm.rig.quaternion);
    win.up.value.set(0, 1, 0).transformDirection(_m).applyQuaternion(vm.rig.quaternion);
    win.half.value.set(opening.halfWidth, opening.halfHeight);
    win.corner.value = opening.corner;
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
    this.scopeOverlay.visible = scoped && ads > 0.85 && !accessory;
    const gunVisible = !scoped || 1 - smootherstep(0.72, 0.96, ads) > 0.02;
    const armsVisible = accessory || gunVisible;
    if (!accessory) w.group.visible = gunVisible;
    vm.armL.root.visible = armsVisible;
    vm.armR.root.visible = armsVisible;
    const mask = this.maskUniforms;
    mask.uAlpha.value = smootherstep(0.82, 0.97, ads);
    mask.uAspect.value = vm.ctx.viewCamera.aspect;
    mask.uSniper.value = optic?.reticle === 'p4fl' ? 1 : 0;
    const reticle = this.reticleUniforms;
    reticle.uAlpha.value = smootherstep(0.88, 0.99, ads);
    reticle.uChevron.value = optic?.reticle === 'chevron' ? 1 : 0;
    reticle.uAspect.value = vm.ctx.viewCamera.aspect;
    reticle.uMradScale.value = sniperMradScale(vm.ctx.camera.fov);
  }

  /** Rotate the zoomed world camera with scope recoil after `applyFireVibe`, so the
   * magnified view jumps with the bore and the scope aperture never slides off-screen.
   * Gameplay pose resets on the next frame; `anchor` and `boreDir` stay untouched. Pausing
   * (dt = 0) stops that reset, so the last live view is held rather than rotated again. */
  applyScopeRecoil(dt: number): void {
    const { vm } = this;
    const w = vm.active;
    if (dt <= 0 || !this.scopeOverlay.visible || !w?.mountedOptic) return;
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
    this.maskUniforms.uOffset.value.set((_v.x / z) * p[0], (_v.y / z) * p[5]);
  }

  /** Hide both until the next posed frame, after the optic changes. */
  hide(): void {
    this.reticle.visible = false;
    this.scopeOverlay.visible = false;
  }

  dispose(): void {
    this.dotCore.geometry.dispose();
    this.dotCore.material.dispose();
    this.reticleRing.geometry.dispose();
    this.scopeMask.geometry.dispose();
    this.scopeMask.material.dispose();
    this.scopeReticle.geometry.dispose();
    this.scopeReticle.material.dispose();
  }
}
