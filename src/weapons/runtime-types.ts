import type * as THREE from 'three';

import type { EngineContext, EngineSystems } from '../core/context.ts';
import type {
  AttachmentConfig,
  BuiltWeaponDef,
  ForegripId,
  OpticData,
  Slot,
} from './attachment-rules.ts';
import type { AuthoredWeapon } from './authored-weapon.ts';
import type { Clip } from './clips.ts';
import type { WeaponId, WeaponMode } from './defs.ts';
import type { ForegripMotion } from './foregrip-motion.ts';
import type { Arm } from './hands.ts';

export interface WeaponState {
  /** Private copy of the authored definition plus the stored build's stats. */
  def: BuiltWeaponDef;
  /** The gun's one stored build; its viewmodel entry only holds the mounted instances. */
  attachments: AttachmentConfig;
  laserEnabled: boolean;
  flashlightEnabled: boolean;
  mag: number;
  chambered: boolean;
  /** Sum of the spare packs; never stored separately. */
  readonly reserve: number;
  /** Nonempty spare magazines, belts, or shell bundles (see `ammoPack`), fullest first. */
  readonly spares: number[];
  mode: WeaponMode;
  modeIndex: number;
}
export type WeaponModelRecord = { [K in WeaponId]: AuthoredWeapon<K> }[WeaponId];
export interface WeaponEntry {
  id: WeaponId;
  /** Mounted instance group per slot; an empty group has no parent. */
  slotGroups: Record<Slot, THREE.Group>;
  /** Motion calibrated against the resting mount, not the live clip pose. */
  foregripMotions: Partial<Record<ForegripId, ForegripMotion>>;
  /** The mounted grip's motion; null exactly when no grip is mounted. */
  foregripMotion: ForegripMotion | null;
  /** The weapon's own `SOCKET_muzzle`, resolved before mounting any muzzle device
   * that shares the socket name. Never look the bore exit up by name afterwards. */
  readonly baseMuzzleSocket: THREE.Object3D;
  /** Active bore exit: the fitted device's exit, else `baseMuzzleSocket`. */
  muzzleSocket: THREE.Object3D;
  readonly ejectionSocket: THREE.Object3D;
  laserEmitter: THREE.Object3D | null;
  flashlightEmitter: THREE.Object3D | null;
  /** Mounted optic: live parent, mount-local sight datum and catalog presentation. */
  mountedOptic: { mount: THREE.Object3D; sight: THREE.Vector3; optic: OpticData } | null;
  def: BuiltWeaponDef;
  model: WeaponModelRecord;
  group: THREE.Object3D;
  parts: Record<string, THREE.Object3D | undefined>;
  meshes: THREE.Mesh[];
  tris: number;
  animation: WeaponAnimation;
  clips: Record<string, Clip>;
  sight: THREE.Vector3;
  /** Weapon-frame point recoil turns the gun about: `boreHeight` under the bore and `reach`
   * behind the muzzle (the butt plate's centre, or a pistol's shoulder line). */
  recoilPivot: THREE.Vector3;
  /** ADS eye distance for the mounted optic, else the authored iron-sight value. */
  eyeRelief: number;
  ejectDir: THREE.Vector3;
  magLen: number;
  shell?: { caseLen: number; rimR: number };
  lhandPose: string;
  rhandPose: string;
}
export interface WeaponAnimation {
  /** The sampled authored action and local time, not the viewmodel gesture alias or clock. */
  readonly name: string | null;
  readonly time: number;
  reset(): void;
  /** Poses local transforms only; callers refresh `model.root` world matrices after. */
  update(
    dt: number,
    clipName: string | null,
    clipT: number,
    empty: boolean,
    magazineLoaded?: boolean,
    remainingRounds?: number
  ): void;
  fire(): void;
  dispose(): void;
  magazineBody?: THREE.Object3D;
  /** Seconds from a shot until its case leaves the port; else the shot cadence decides. */
  ejectDelay?: number;
  poseQ: THREE.Quaternion;
  handTarget(side: 'left' | 'right', position: THREE.Vector3, quaternion: THREE.Quaternion): void;
  applyHands(left: Arm, right: Arm): void;
}
export interface ViewState {
  ads: boolean;
  sprint: boolean;
  lowReady: boolean;
  speed: number;
  airborne: boolean;
  empty: boolean;
  magazineLoaded?: boolean;
  remainingRounds?: number;
  /** Stance/movement factor on sway. */
  steadiness: number;
}
export interface ViewPoseKey {
  t?: number;
  hand: number[];
  finger: number[];
  back: number[];
  lhand: number[];
  lfinger: number[];
  lback: number[];
  rpose?: string;
}
export type ViewmodelContext = Pick<
  EngineContext,
  'scene' | 'camera' | 'viewScene' | 'viewCamera' | 'rng'
> & {
  canvas: Pick<HTMLCanvasElement, 'height'>;
  get(id: 'render'): Pick<EngineSystems['render'], 'screenSize'> | null;
};
