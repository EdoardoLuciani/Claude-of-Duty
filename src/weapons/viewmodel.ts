import * as THREE from 'three';

import type { EngineSystems } from '../core/context.ts';
import { clamp, clamp01, damp, lerp, smootherstep } from '../core/math.ts';
import { isMesh } from '../core/three-guards.ts';
import { MASK } from '../physics/surfaces.ts';
import { loadArmAsset } from './arm-asset.ts';
import {
  type AttachmentConfig,
  type BuiltWeaponDef,
  FOREGRIP_IDS,
  perSlot,
} from './attachment-rules.ts';
import {
  type AttachmentAssets,
  configureWeaponAttachments,
  releaseAttachmentMounts,
} from './attachments.ts';
import { createWeaponAnimation } from './authored-animation.ts';
import { requiredNode } from './authored-model.ts';
import { loadBandage } from './bandage-mesh.ts';
import { BANDAGE_POSES } from './bandage-path.ts';
import type { Clip } from './clips.ts';
import { createForegripMotion } from './foregrip-motion.ts';
import { Arm } from './hands.ts';
import { HeldBandage } from './held-bandage.ts';
import { HeldGrenade } from './held-grenade.ts';
import { HeldRadio } from './held-radio.ts';
import type { ReticleMaterials } from './materials-tsl.ts';
import type {
  ViewmodelContext,
  ViewState,
  WeaponEntry,
  WeaponModelRecord,
} from './runtime-types.ts';
import { Sights } from './sights.ts';
import { Sway, type ViewOffset } from './sway.ts';
import { ViewRecoil } from './view-recoil.ts';

/** First-person pose stack: base hip/ADS/sprint/low-ready, sway, stride bob, lag, recoil, then clips.
 * ADS translation aligns the authored sight to camera axis at the selected eye relief.
 * viewScene -> anchor (world-camera transform) -> rig -> weapon and two-bone IK arms;
 * the collimated reticle remains on the optical axis in camera space.
 */

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'XYZ');
const _m = new THREE.Matrix4();
/** Weapon root under the rig. A hidden inactive weapon skips the forced per-frame
 * matrix walks; the active one stays current while hidden (scoped ADS). */
class WeaponGroup extends THREE.Object3D {
  constructor(private readonly owner: Pick<Viewmodel, 'active'>) {
    super();
  }

  override updateMatrixWorld(force?: boolean): void {
    if (this.visible || this.owner.active?.group === this) super.updateMatrixWorld(force);
  }
}

/** Map a rigid first-person ray (direction, and origin if given) through the separate
 * view FOV into world framing in place, so it lands where the player sees it. */
function viewRayToWorld(
  camera: THREE.PerspectiveCamera,
  viewCamera: THREE.PerspectiveCamera,
  direction: THREE.Vector3,
  origin?: THREE.Vector3
): void {
  camera.updateMatrixWorld();
  viewCamera.updateMatrixWorld();
  const ratio =
    Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) /
    Math.tan(THREE.MathUtils.degToRad(viewCamera.fov / 2));
  if (origin) {
    origin.applyMatrix4(viewCamera.matrixWorldInverse);
    origin.x *= ratio;
    origin.y *= ratio;
    origin.applyMatrix4(camera.matrixWorld);
  }
  direction.transformDirection(viewCamera.matrixWorldInverse);
  direction.x *= ratio;
  direction.y *= ratio;
  direction.transformDirection(camera.matrixWorld);
}

/** Whether `object` is drawn in the view pass. A scope hides the gun; its sockets then keep
 * their true eye-relative geometry, outside the magnified view, instead of the FOV remap.
 * The start gate hides the whole view scene until after this frame's pose; that is not a
 * hidden gun, so the walk stops below the scene. */
function drawnInView(object: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o && !(o instanceof THREE.Scene); o = o.parent)
    if (!o.visible) return false;
  return true;
}

const _toLens = new THREE.Vector3();

/** Sample a mounted emitter's lens and -Z axis in world framing, after the final viewmodel
 * pose and firing vibration. False when the lens has crossed a world surface from the eye. */
export function sampleMountedEmitter(
  camera: THREE.PerspectiveCamera,
  viewCamera: THREE.PerspectiveCamera,
  emitter: THREE.Object3D,
  physics: EngineSystems['physics'],
  origin: THREE.Vector3,
  direction: THREE.Vector3
): boolean {
  emitter.updateWorldMatrix(true, false);
  origin.setFromMatrixPosition(emitter.matrixWorld);
  direction.set(0, 0, -1).transformDirection(emitter.matrixWorld);
  if (drawnInView(emitter)) viewRayToWorld(camera, viewCamera, direction, origin);
  _toLens.subVectors(origin, camera.position);
  return !physics.raycastAny(camera.position, _toLens, _toLens.length(), MASK.WORLD);
}

export class Viewmodel {
  declare ctx: ViewmodelContext;
  anchor: THREE.Object3D = new THREE.Object3D();
  rig: THREE.Object3D = new THREE.Object3D();
  declare armAsset: import('./arm-asset.ts').ArmAsset;
  // ---- arms -------------------------------------------------------------
  // Camera-space viewmodel stance: the firing shoulder sits farther back;
  // the support shoulder stays forward so it can reach the rear handguard.
  // A firing shoulder almost at the eye left too little shoulder/wrist
  // distance for these bone lengths and folded the wrist backwards.
  armR: Arm = new Arm(1, {
    scale: 1,
    shoulderX: 0.205,
    shoulderY: -0.2,
    shoulderZ: 0.28,
    pose: 'grip',
  });
  // Keep the support grip within reach instead of stretching the forearm.
  // The pistol supplies a less-bladed support shoulder in its definition.
  armL: Arm = new Arm(-1, {
    scale: 0.97,
    shoulderX: 0.2,
    shoulderY: -0.22,
    shoulderZ: 0.02,
    pose: 'clamp',
  });
  active: WeaponEntry | null = null;
  // Blender supplies the arms' UV PBR maps and local self-occlusion bake.
  // Body-fixed shoulders, expressed in camera space and re-based into rig
  // space every frame so the elbows do not swing when the gun moves.
  shoulderR: THREE.Vector3 = new THREE.Vector3(0.205, -0.2, 0.28);
  shoulderL: THREE.Vector3 = new THREE.Vector3(-0.2, -0.22, 0.02);
  _adsPos: THREE.Vector3 = new THREE.Vector3();
  _adsQuat: THREE.Quaternion = new THREE.Quaternion();
  _sightLocal: THREE.Vector3 = new THREE.Vector3();
  // Each part owns its state; what they share is in this class.
  readonly heldGrenade: HeldGrenade;
  readonly heldRadio: HeldRadio;
  readonly heldBandage: HeldBandage;
  readonly sights: Sights;
  readonly sway: Sway;
  readonly recoil: ViewRecoil;
  private readonly _offset: ViewOffset = { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0 };
  // ---- animation state --------------------------------------------------
  weapons: Map<WeaponEntry['id'], WeaponEntry> = new Map();
  // preallocated working state
  _basePos: THREE.Vector3 = new THREE.Vector3();
  _baseQuat: THREE.Quaternion = new THREE.Quaternion();
  _handPos: THREE.Vector3 = new THREE.Vector3();
  _handQuat: THREE.Quaternion = new THREE.Quaternion();
  _handPosL: THREE.Vector3 = new THREE.Vector3();
  _handQuatL: THREE.Quaternion = new THREE.Quaternion();
  _tmpPos: THREE.Vector3 = new THREE.Vector3();
  _tmpQuat: THREE.Quaternion = new THREE.Quaternion();
  adsT: number = 0;
  // clip playback
  clip: Clip | null = null;
  clipPrevT: number = 0;
  clipT: number = 0;
  debugFrozen: boolean = false;
  lowReadyT: number = 0;
  onClipEvent: ((name: string, clipName: string) => void) | null = null;
  sprintT: number = 0;

  constructor(ctx: ViewmodelContext, mats: ReticleMaterials) {
    this.ctx = ctx;

    this.anchor.name = 'ow-viewmodel-anchor';
    this.rig.name = 'ow-viewmodel-rig';
    this.anchor.add(this.rig);
    ctx.viewScene.add(this.anchor);

    this.rig.add(this.armR.root);
    this.rig.add(this.armL.root);
    this.heldGrenade = new HeldGrenade(this);
    this.heldRadio = new HeldRadio(this);
    this.heldBandage = new HeldBandage(this);
    this.sights = new Sights(this, mats);
    this.sway = new Sway(ctx.rng.fork());
    this.recoil = new ViewRecoil();
  }

  /** A grenade, the radio or the bandage is out, and the gun is stowed. */
  get holdingAccessory(): boolean {
    return Boolean(this.heldGrenade.state || this.heldRadio.state || this.heldBandage.state);
  }

  /** Mount a required authored GLB and its weapon-local animation adapter. */
  addWeapon(
    model: WeaponModelRecord,
    def: BuiltWeaponDef,
    config: AttachmentConfig,
    assets: AttachmentAssets
  ): WeaponEntry {
    let tris = 0;
    const meshes: THREE.Mesh[] = [];
    const animation = createWeaponAnimation(model, def);
    const group = new WeaponGroup(this);
    group.name = `weapon-${model.id}`;
    group.visible = false;
    this.rig.add(group);
    group.add(model.scene);
    model.scene.traverse((node: THREE.Object3D): void => {
      if (!isMesh(node)) return;
      meshes.push(node);
      const index = node.geometry.getIndex();
      tris += (index ? index.count : node.geometry.getAttribute('position').count) / 3;
    });
    // Adapters expose only detachable, cartridge-free magazine shells here.
    const parts = { magazine: animation.magazineBody };
    // Before fitting a muzzle device: its exit shares this name under MOUNT_muzzle.
    const muzzleSocket = requiredNode(model.root, 'SOCKET_muzzle');

    const foregripMotions: WeaponEntry['foregripMotions'] = {};
    for (const id of FOREGRIP_IDS) {
      const fit = def.fits?.foregrip?.[id];
      if (fit) foregripMotions[id] = createForegripMotion(fit, model.root);
    }
    const entry: WeaponEntry = {
      id: model.id,
      slotGroups: perSlot((): THREE.Group => new THREE.Group()),
      foregripMotions,
      foregripMotion: null,
      baseMuzzleSocket: muzzleSocket,
      muzzleSocket,
      ejectionSocket: requiredNode(model.root, 'SOCKET_ejection'),
      laserEmitter: null,
      flashlightEmitter: null,
      mountedOptic: null,
      def,
      model,
      group,
      parts,
      meshes,
      tris,
      animation,
      clips: model.clips(),
      // the sight point and its axis, in weapon space
      sight: new THREE.Vector3().fromArray(model.nodes.sight),
      eyeRelief: def.eyeRelief,
      ejectDir: new THREE.Vector3().fromArray(model.nodes.ejectDir).normalize(),
      magLen: model.magSize.len,
      shell: model.shell,
      lhandPose: `support:${model.id}`,
      rhandPose: `grip:${model.id}`,
    };
    this.armR.poses[entry.rhandPose] = model.handPoses.right;
    this.armL.poses[entry.lhandPose] = model.handPoses.left;
    configureWeaponAttachments(entry, config, assets);
    this.weapons.set(model.id, entry);
    return entry;
  }

  setActive(id: WeaponEntry['id']): WeaponEntry | null {
    const w = this.weapons.get(id);
    if (!w || w === this.active) return this.active;
    if (this.active) {
      this.active.group.visible = false;
      this.active.foregripMotion?.cancelRegrip();
      this.active.animation.reset();
    }
    this.active = w;
    w.animation.reset();
    w.group.visible = !this.holdingAccessory;
    this.recoil.reset();
    if (w.parts.magazine) w.parts.magazine.visible = true;
    this.armR.setPose(w.rhandPose);
    this.armL.setPose(w.lhandPose);
    return w;
  }

  play(name: string): number {
    const w = this.active;
    if (!w) return 0;
    const clip = w.clips[name] as (typeof w.clips)[string] | undefined;
    if (!clip) return 0;
    // Cutting a clip short eases a released support hand back to the grip.
    if (this.clip) this.stopClip(true);
    w.animation.reset();
    this.clip = clip;
    this.clipT = 0;
    this.clipPrevT = -1;
    return clip.duration;
  }

  stopClip(regrip = false): void {
    const w = this.active;
    if (w) {
      if (regrip) w.foregripMotion?.beginRegrip(w.animation, this.armL, this.armR);
      else w.foregripMotion?.cancelRegrip();
      w.animation.reset();
    }
    this.clip = null;
  }

  get clipName(): string | null {
    return this.clip?.name ?? null;
  }

  /** Kick the gun for one shot; see `ViewRecoil.kick`. */
  addRecoil(rise: number, yaw: number, roll: number, travel: number): void {
    const w = this.active;
    if (!w) return;
    w.animation.fire();
    this.recoil.kick(rise, yaw, roll, travel);
  }

  /** Load shared skins before adding weapons and their calibrated hand poses. */
  async loadArms(renderer: Parameters<typeof loadArmAsset>[0]): Promise<void> {
    const [arms, bandage] = await Promise.all([loadArmAsset(renderer), loadBandage()]);
    this.armAsset = arms;
    this.armR.attachAsset(this.armAsset);
    this.armL.attachAsset(this.armAsset);
    Object.assign(this.armR.poses, BANDAGE_POSES);
    Object.assign(this.armL.poses, BANDAGE_POSES);
    this.heldBandage.asset = bandage;
    this.armR.hand.add(this.heldBandage.asset.roll);
    this.armL.forePivot.add(this.heldBandage.asset.wrap, this.heldBandage.asset.tail);
  }

  update(dt: number, s: ViewState): void {
    if (!this.active) return;
    // Defensive: a non-positive or absurd dt would integrate the whole
    // animation stack backwards (a negative step snaps ADS straight to 1).
    dt = dt > 0 ? (dt < 0.1 ? dt : 0.1) : 0;
    // Resolve clip callbacks before resolving pose/FOV; holster can activate another gun.
    if (this.clip) this.advanceClip(this.clip, dt);

    const w = this.active;
    this.armR.updatePose(dt);
    this.armL.updatePose(dt);
    this.syncToCamera();
    this.sway.trackTurn(this.anchor.quaternion, dt);
    const ads = this.easeStance(w.def, s, dt);

    // The order fixes how the parts add up: sway, recoil, then jumps and landings.
    this.placeBase(w, ads);
    const offset = this._offset;
    this.sway.write(offset, w.def, s, ads, this.sprintT, dt);
    this.recoil.step(w, ads, dt);
    this.recoil.add(offset);
    this.sway.addFootfalls(offset, dt);
    this.heldGrenade.update(dt);
    if (this.heldBandage.state) this.heldBandage.placeRig();
    else if (this.heldRadio.state) this.heldRadio.placeRig(dt);
    else this.placeRig(w, ads, offset);
    this.rig.updateMatrix();
    this.rig.updateMatrixWorld(true);

    w.animation.update(dt, this.clipName, this.clipT, s.empty, s.magazineLoaded, s.remainingRounds);
    w.model.root.updateMatrixWorld(true);
    this._solveHands(w, dt);
    this.frameView(w.def.viewFov, ads);
    // Reticle sizing must use the projection that renders this same frame.
    this.sights.updateReticle(w, ads);
    this.sights.updateScope(w, ads);
  }

  /** Play `c` forward, firing the events it passes. */
  private advanceClip(c: Clip, dt: number): void {
    const w = this.active;
    if (!w) return;
    // The arms swing the gun out of and into the holster: a heavier build moves slower.
    const swing = c.name === 'draw' || c.name === 'holster';
    this.clipT += swing ? dt * w.def.clipRate : dt;
    const tt = clamp(this.clipT, 0, c.duration);
    // Callbacks may restart this same Clip; keep their reset cursor intact.
    const prevT = this.clipPrevT;
    this.clipPrevT = tt;
    for (const ev of c.events) {
      if (ev.t > prevT && ev.t <= tt) this.onClipEvent?.(ev.name, c.name);
    }
    // An end callback can start draw (or the next tube reload) immediately.
    // Do not clear that new clip while finishing the previous one.
    if (this.clip === c && this.clipT >= c.duration) {
      this.stopClip();
    }
  }

  /** Move the ADS, sprint and low-ready blends toward `s`. Returns the shaped ADS blend. */
  private easeStance(def: BuiltWeaponDef, s: ViewState, dt: number): number {
    const adsRate = 1 / Math.max(0.05, def.adsTime);
    // Pumping keeps held ADS; its authored handling motion remains additive.
    const wantAds =
      this.clip && this.clip.name !== 'draw' && this.clip.name !== 'pump' ? 0 : s.ads ? 1 : 0;
    // Linear rate with a smootherstep shaping: a spring here reads as mushy.
    this.adsT = clamp01(this.adsT + (wantAds ? adsRate : -adsRate * 1.25) * dt);

    const sprintTarget = s.sprint && !this.clip ? 1 : 0;
    // Coming down out of the sprint carry and back up into it is the same swing.
    this.sprintT = damp(this.sprintT, sprintTarget, 9 * def.swingRate, dt);
    this.lowReadyT = damp(this.lowReadyT, s.lowReady ? 1 : 0, 8, dt);
    return smootherstep(0, 1, this.adsT);
  }

  /** The gun's rest pose: hip, sprint, low-ready and sighted, blended. */
  private placeBase(w: WeaponEntry, ads: number): void {
    const { def } = w;
    const hipP = def.hipPos;
    const hipR = def.hipRot;
    this._basePos.set(hipP[0], hipP[1], hipP[2]);
    _e.set(hipR[0], hipR[1], hipR[2], 'XYZ');
    this._baseQuat.setFromEuler(_e);

    // Sprint / low-ready poses replace the hip pose.
    if (this.sprintT > 1e-3) {
      const p = def.sprintPos;
      const r = def.sprintRot;
      this._tmpPos.set(p[0], p[1], p[2]);
      _e.set(r[0], r[1], r[2], 'XYZ');
      this._tmpQuat.setFromEuler(_e);
      this._basePos.lerp(this._tmpPos, this.sprintT);
      this._baseQuat.slerp(this._tmpQuat, this.sprintT);
    }
    if (this.lowReadyT > 1e-3) {
      const p = def.lowReadyPos;
      const r = def.lowReadyRot;
      this._tmpPos.set(p[0], p[1], p[2]);
      _e.set(r[0], r[1], r[2], 'XYZ');
      this._tmpQuat.setFromEuler(_e);
      this._basePos.lerp(this._tmpPos, this.lowReadyT);
      this._baseQuat.slerp(this._tmpQuat, this.lowReadyT);
    }

    if (ads > 1e-4) {
      const cant = def.adsCant;
      _e.set(cant[0], cant[1], cant[2], 'XYZ');
      this._adsQuat.setFromEuler(_e);
      // sight point in rig space, then the translation that lands it on axis
      this._sightLocal.copy(w.sight).applyQuaternion(this._adsQuat);
      this._adsPos.set(0, 0, -w.eyeRelief).sub(this._sightLocal);
      this._basePos.lerp(this._adsPos, ads);
      this._baseQuat.slerp(this._adsQuat, ads);
    }
  }

  /** Rest pose plus this frame's offset. */
  private placeRig(w: WeaponEntry, ads: number, offset: ViewOffset): void {
    this.rig.position.set(
      this._basePos.x + offset.px,
      this._basePos.y + offset.py,
      this._basePos.z + offset.pz
    );
    const { rot } = this.recoil;
    // On collimated 1x optics at ADS, pivot recoil near the cheek plane (-40 mm) when the
    // authored rig origin sits further forward so the window tracks the bore arc and the dot
    // stays inside the glass during bursts without altering rig.quaternion or iron-sight feel.
    if (
      ads > 1e-4 &&
      w.mountedOptic &&
      w.mountedOptic.optic.kind !== 'scope' &&
      this.rig.position.z < -0.04 &&
      rot.lengthSq() > 1e-10
    ) {
      _v.set(this.rig.position.x, this.rig.position.y, this.rig.position.z + 0.04);
      _e.set(rot.x, rot.y, rot.z, 'XYZ');
      _q.setFromEuler(_e);
      _v2.copy(_v).applyQuaternion(_q).sub(_v).multiplyScalar(ads);
      this.rig.position.add(_v2);
    }
    _e.set(offset.rx, offset.ry, offset.rz, 'XYZ');
    _q.setFromEuler(_e);
    this.rig.quaternion.copy(this._baseQuat).multiply(_q);
  }

  private frameView(adsFov: number, ads: number): void {
    const fovBase = 60;
    const targetFov = fovBase * lerp(1, adsFov, ads);
    const vcam = this.ctx.viewCamera;
    if (Math.abs(vcam.fov - targetFov) > 1e-3) {
      vcam.fov = targetFov;
      vcam.updateProjectionMatrix();
    }
  }

  _solveHands(w: WeaponEntry, dt: number): void {
    if (this.heldBandage.state) {
      this.heldBandage.solveHands();
      return;
    }
    // Weapon shoulders are body-fixed: express camera-space anchors in rig space.
    _q.copy(this.rig.quaternion).invert();
    const hipShoulderZ = w.def.firingShoulderZ ?? 0.28;
    this.shoulderR.z = lerp(
      hipShoulderZ,
      w.def.adsFiringShoulderZ ?? hipShoulderZ,
      smootherstep(0, 1, this.adsT)
    );
    _v.copy(this.shoulderR).sub(this.rig.position).applyQuaternion(_q);
    this.armR.shoulder.copy(_v);
    this.shoulderL.z = w.def.supportShoulderZ ?? 0.02;
    _v.copy(this.shoulderL).sub(this.rig.position).applyQuaternion(_q);
    this.armL.shoulder.copy(_v);
    this.armR.bodyUp.set(0, 1, 0).applyQuaternion(_q);
    this.armL.bodyUp.copy(this.armR.bodyUp);
    this.armR.bodyRight.set(1, 0, 0).applyQuaternion(_q);
    this.armL.bodyRight.copy(this.armR.bodyRight);
    this.armR.pole.set(0.46, -0.86, 0.22).normalize().applyQuaternion(_q);
    this.armL.pole.set(-0.46, -0.86, 0.22).normalize().applyQuaternion(_q);

    // Grenade state: both arms leave the weapon and work the grenade.
    if (this.heldGrenade.state) {
      this.heldGrenade.solveHands();
      return;
    }

    // Radio state: the right hand presents the radio; the left
    // hangs free. Mutually exclusive with the grenade by construction.
    if (this.heldRadio.state) {
      this.heldRadio.solveHands();
      return;
    }

    // Authored wrists drive upper/forearm IK; authored fingers then replace
    // the pose-blended fingers. Weapon pose names keep utility transitions eased.
    if (w.rhandPose !== this.armR.pose) this.armR.setPose(w.rhandPose, 0.1);
    if (w.lhandPose !== this.armL.pose) this.armL.setPose(w.lhandPose, 0.1);
    w.animation.handTarget('right', this._handPos, this._handQuat);
    this.armR.solve(this._handPos, this._handQuat);
    w.animation.handTarget('left', this._handPosL, this._handQuatL);
    w.foregripMotion?.target(w.animation, this.rig, this._handPosL, this._handQuatL, dt);
    this.armL.solve(this._handPosL, this._handQuatL);
    w.animation.applyHands(this.armL, this.armR);
    w.foregripMotion?.apply(w.animation, this.armL);
  }

  /** Copy the gameplay camera onto the viewmodel anchor and view camera. */
  syncToCamera(): void {
    const cam = this.ctx.camera;
    const vcam = this.ctx.viewCamera;
    cam.updateMatrixWorld();
    this.anchor.position.setFromMatrixPosition(cam.matrixWorld);
    this.anchor.quaternion.setFromRotationMatrix(cam.matrixWorld);
    // Force the hierarchy: child updateMatrixWorld() does not refresh ancestors,
    // so a stale vibrated matrixWorld would leak into muzzleWorld().
    this.anchor.updateMatrixWorld(true);
    vcam.position.copy(this.anchor.position);
    vcam.quaternion.copy(this.anchor.quaternion);
  }

  /** Foreground light receiver in the view pass's world space. */
  skyProbePosition(out: THREE.Vector3): THREE.Vector3 {
    return this.active?.group.visible
      ? this.muzzleWorld(out)
      : this.armL.hand.getWorldPosition(out);
  }

  /** Active bore exit in world space for projectiles, flash, smoke and tracers. */
  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    const w = this.active;
    if (!w) return out.set(0, 0, 0);
    // getWorldPosition refreshes only the socket's ancestor chain, not the whole rig.
    return w.muzzleSocket.getWorldPosition(out);
  }

  /** Put world-rendered brass on the screen-space first-person port. */
  ejectCase(position: THREE.Vector3, direction: THREE.Vector3): void {
    const w = this.active;
    if (!w) return;
    w.ejectionSocket.getWorldPosition(position);
    direction.copy(w.ejectDir).transformDirection(w.model.root.matrixWorld);
    if (drawnInView(w.ejectionSocket))
      viewRayToWorld(this.ctx.camera, this.ctx.viewCamera, direction, position);
  }

  /** Bore direction in world space. */
  boreDir(out: THREE.Vector3): THREE.Vector3 {
    const w = this.active;
    if (!w) return out.set(0, 0, -1);
    out.set(0, 0, -1);
    out.applyQuaternion(w.animation.poseQ);
    out.transformDirection(w.group.matrixWorld).normalize();
    return out;
  }

  /** Where a shot leaves, in world framing: along the bore through its screen point while
   * the gun is drawn, at its true angle once the scope overlay shows (as its reticle does,
   * even while the gun is still fading out). Sights never steer it. */
  aimDir(out: THREE.Vector3): THREE.Vector3 {
    this.boreDir(out);
    const w = this.active;
    if (w && !this.sights.scopeOverlay.visible && drawnInView(w.muzzleSocket))
      viewRayToWorld(this.ctx.camera, this.ctx.viewCamera, out);
    return out;
  }

  // Engine teardown disposes every system, even one whose init never ran or failed.
  /* oxlint-disable typescript/no-unnecessary-condition */
  dispose(): void {
    for (const w of this.weapons.values()) {
      releaseAttachmentMounts(w);
      w.animation.dispose();
      for (const m of w.meshes) m.geometry.dispose();
    }
    this.weapons.clear();
    this.armL.dispose();
    this.armR.dispose();
    this.armAsset?.dispose();
    // Detach the held visual before weapons release the shared asset.
    this.heldGrenade.group.clear();
    this.heldRadio.asset?.dispose();
    this.heldRadio.asset = null;
    this.heldBandage.asset?.dispose();
    this.heldBandage.asset?.roll.removeFromParent();
    this.heldBandage.asset?.wrap.removeFromParent();
    this.heldBandage.asset?.tail.removeFromParent();
    this.sights?.dispose();
    this.heldRadio?.group.removeFromParent();
    this.anchor.removeFromParent();
  }
  /* oxlint-enable typescript/no-unnecessary-condition */
}

export type ViewModel = Viewmodel;
