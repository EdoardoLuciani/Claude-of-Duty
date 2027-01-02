/** Plays a soldier's clips. Every motion is authored in tools/blender/soldiers/motion.py. */
import * as THREE from 'three';

/** Metres a second the feet of each loop were authored for. */
const PACE = { run: 4.4, sneak: 2.2 } as const;
const WAYS = ['forward', 'left', 'back', 'right'] as const;
const LEGS = /^(Hips|Spine|UpLeg|Leg|Foot|Toe)/;
const ADDED = ['pitch', 'fire', 'hit'] as const;
/** When the hand lets go of the grenade, as a share of `throw`. */
const RELEASE = 0.56;
const FADE = 0.15;

export interface Motion {
  bones: THREE.Object3D;
  clips: THREE.AnimationClip[];
}

/** The exporter writes every bone into every clip: leave each its own half of the body. */
export function readMotion({
  scene,
  animations,
}: {
  scene: THREE.Object3D;
  animations: THREE.AnimationClip[];
}): Motion {
  const bones = scene.getObjectByName('Hips');
  if (!bones) throw new Error('[soldiers] the motion file has no skeleton');
  for (const clip of animations) {
    const added = ADDED.some((name): boolean => name === clip.name),
      lower = /^(stand|crouch|run|sneak)/.test(clip.name);
    clip.tracks = clip.tracks.filter(
      ({ name }): boolean =>
        (name.endsWith('.quaternion') || name === 'Hips.position') &&
        (added || LEGS.test(name) === lower)
    );
    if (added)
      THREE.AnimationUtils.makeClipAdditive(clip, clip.name === 'pitch' ? 15 : 0, undefined, 30);
  }
  return { bones, clips: animations };
}

export class Puppet {
  /** Stands at the soldier's feet and faces where they face. */
  readonly root: THREE.Group = new THREE.Group();
  readonly bones = new Map<string, THREE.Bone>();
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = new Map<string, THREE.AnimationAction>();
  /** Where the legs are in their stride, 0 to 1. */
  private stride = 0;
  /** Points of the rifle in the firing hand, once the puppet wears a model. */
  sockets: ReadonlyMap<string, THREE.Vector3> | null = null;
  /** A boot came down in the last update. */
  footfall = false;

  constructor({ bones, clips }: Motion) {
    const copy = (from: THREE.Object3D): THREE.Bone => {
      const bone = new THREE.Bone();
      bone.name = from.name;
      bone.position.copy(from.position);
      bone.quaternion.copy(from.quaternion);
      for (const child of from.children) bone.add(copy(child));
      this.bones.set(bone.name, bone);
      return bone;
    };
    this.root.add(copy(bones));
    this.mixer = new THREE.AnimationMixer(this.root);
    for (const clip of clips) {
      const action = this.mixer.clipAction(clip);
      this.actions.set(clip.name, action);
      if (['reload', 'throw', 'fire', 'hit'].includes(clip.name)) action.setLoop(THREE.LoopOnce, 1);
      else action.play().setEffectiveWeight(0);
    }
    this.action('pitch').setEffectiveWeight(1).timeScale = 0;
    this.pose(0, { ahead: 0, left: 0, crouch: false, pitch: 0, aiming: true });
  }

  private action(name: string): THREE.AnimationAction {
    const action = this.actions.get(name);
    if (!action) throw new Error(`[soldiers] no clip "${name}"`);
    return action;
  }

  /** Play a clip once from the start, `seconds` long if given. */
  play(name: 'reload' | 'throw' | 'fire' | 'hit', seconds?: number): void {
    const action = this.action(name).reset();
    if (seconds) action.setDuration(seconds);
    action.play();
  }
  /** Seconds into `throw` at which the grenade flies. */
  get release(): number {
    return this.action('throw').getClip().duration * RELEASE;
  }

  /** `ahead` and `left` are the speed in those directions, `pitch` the aim above level in radians. */
  pose(
    dt: number,
    now: { ahead: number; left: number; crouch: boolean; pitch: number; aiming: boolean }
  ): void {
    const speed = Math.hypot(now.ahead, now.left),
      gait = now.crouch ? 'sneak' : 'run',
      moving = Math.min(1, speed / (PACE[gait] * 0.4)),
      share = Math.abs(now.ahead) + Math.abs(now.left) || 1,
      want: Record<string, number> = {
        [now.crouch ? 'crouch' : 'stand']: 1 - moving,
        [`${gait}_${now.ahead >= 0 ? 'forward' : 'back'}`]: (moving * Math.abs(now.ahead)) / share,
        [`${gait}_${now.left >= 0 ? 'left' : 'right'}`]: (moving * Math.abs(now.left)) / share,
      };
    const before = this.stride,
      loop = this.action(`${gait}_forward`).getClip().duration;
    this.stride = (before + (dt * speed) / PACE[gait] / loop) % 1;
    // Each boot lands at the start of its half of the stride.
    this.footfall = moving > 0.5 && Math.floor(before * 2) !== Math.floor(this.stride * 2);
    const reach = dt > 0 ? Math.min(1, dt / FADE) : 1,
      blend = (name: string, to: number): THREE.AnimationAction => {
        const action = this.action(name);
        action.setEffectiveWeight(THREE.MathUtils.lerp(action.weight, to, reach));
        return action;
      };
    for (const name of ['stand', 'crouch']) blend(name, want[name] ?? 0);
    for (const kind of ['run', 'sneak'])
      for (const way of WAYS) {
        const action = blend(`${kind}_${way}`, want[`${kind}_${way}`] ?? 0);
        // All loops share one stride, so the feet agree while they blend.
        action.timeScale = 0;
        action.time = this.stride * action.getClip().duration;
      }
    const busy = ['reload', 'throw'].some((name): boolean => this.action(name).isRunning());
    blend('aim', busy || !now.aiming ? 0 : 1);
    blend('low', busy || now.aiming ? 0 : 1);
    this.action('pitch').time = THREE.MathUtils.clamp(
      0.5 + THREE.MathUtils.radToDeg(now.pitch) / 100,
      0,
      1
    );
    this.mixer.update(dt);
    this.root.updateMatrixWorld(true);
  }

  /** Where a point of the rifle is in the world. */
  point(socket: 'muzzle' | 'ejection', out: THREE.Vector3): THREE.Vector3 {
    const at = this.sockets?.get(socket);
    return at
      ? out.copy(at).applyMatrix4(this.bones.get('HandR')!.matrixWorld)
      : this.joint('HandR', out);
  }
  /** Where a bone is in the world. */
  joint(name: string, out: THREE.Vector3): THREE.Vector3 {
    return out.setFromMatrixPosition(this.bones.get(name)!.matrixWorld);
  }
}
