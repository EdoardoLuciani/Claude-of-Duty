import * as THREE from 'three';

interface AuthoredActionState {
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<string, THREE.AnimationAction>>;
  name: string | null;
  time: number;
}

export function createAuthoredActions(
  mixer: THREE.AnimationMixer,
  clips: THREE.AnimationClip[]
): Record<string, THREE.AnimationAction> {
  const actions: Record<string, THREE.AnimationAction> = {};
  for (const clip of clips) {
    const action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    actions[clip.name] = action;
  }
  return actions;
}

/** Sample authored time without advancing the mixer; mechanism overrides stay in each adapter. */
export function sampleAuthoredAction(state: AuthoredActionState, name: string, time: number): void {
  const action = state.actions[name];
  if (!action) throw new Error(`[weapons] missing authored action '${name}'`);
  if (name !== state.name) {
    if (state.name) {
      const previous = state.actions[state.name];
      if (!previous) throw new Error(`[weapons] missing authored action '${state.name}'`);
      previous.stop();
    }
    action.reset().play();
    state.name = name;
  }
  action.paused = false;
  state.time = Math.min(time, action.getClip().duration);
  action.time = state.time;
  state.mixer.update(0);
}

/** Detachable-magazine adapters share these authored gesture names; frozen because
 * every adapter reads the same object (extend by spreading, as AX338 does). */
export const MAGAZINE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  reloadTac: 'Reload_Tactical',
  reloadEmpty: 'Reload_Empty',
  inspect: 'Inspect',
  draw: 'Draw',
  holster: 'Holster',
});

interface AuthoredFireState {
  fireTime: number;
  _sample(name: string, time: number): void;
}

interface FireOptions {
  aliases?: Readonly<Record<string, string>>;
  /** Authored Fire seconds per gameplay second. */
  speed?: number;
  /** Whether an empty shot plays `Last_Shot` instead of `Fire`. */
  lastShot?: boolean;
}

/** Advance the fire clock once and sample the gesture, the shot or Idle; the adapter then
 * applies its own mechanical overrides. Returns the authored gesture, if any. */
export function sampleAuthoredFire(
  state: AuthoredFireState,
  clips: Partial<Record<string, { duration: number }>>,
  dt: number,
  clipName: string | null,
  clipTime: number,
  empty: boolean,
  { aliases = MAGAZINE_ALIASES, speed = 1, lastShot = true }: FireOptions = {}
): string | undefined {
  state.fireTime += dt * speed;
  const gesture = clipName === null ? undefined : aliases[clipName];
  if (gesture) state._sample(gesture, clipTime);
  else if (state.fireTime < (clips.Fire?.duration ?? 0))
    state._sample(empty && lastShot ? 'Last_Shot' : 'Fire', state.fireTime);
  else state._sample('Idle', 0);
  return gesture;
}

/** Lockback survives idle, inspect, draw and switches; only the empty reload releases it. */
export function lockedBack(
  state: { fireTime: number },
  gesture: string | undefined,
  empty: boolean,
  delay: number
): boolean {
  return empty && gesture !== 'Reload_Empty' && state.fireTime >= delay;
}

export function disposeAuthoredMixer(state: {
  mixer: THREE.AnimationMixer;
  root: THREE.Object3D;
}): void {
  state.mixer.stopAllAction();
  state.mixer.uncacheRoot(state.root);
}
