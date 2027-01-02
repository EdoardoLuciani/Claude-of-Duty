/** The real AiSystem in a world of boxes, on the real skeleton but without the Blender clips, which
 * a clean checkout lacks. Its network is blank: soldiers act at random unless a test scripts them. */
import * as THREE from 'three';

import { AiSystem } from '../../src/ai/index.ts';
import { shapes } from '../../src/ai/net.ts';
import { INPUTS, type Soldier } from '../../src/ai/soldier.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { type SoldierModel, SoldierSystem, VARIANT_NAMES } from '../../src/soldiers/model.ts';
import type { Motion } from '../../src/soldiers/puppet.ts';
import type { WeaponSystem } from '../../src/weapons/index.ts';
import skeleton from '../../tools/blender/soldiers/skeleton.json';
import { createTestContext, createTestInput, type TestContextOptions } from './context.ts';
import { fixture } from './fixture.ts';
import { flatWorld, initializePlayer } from './player-fixture.ts';
import { addBox } from './static-world.ts';

const CLIPS = ['stand', 'crouch', 'aim', 'low', 'reload', 'throw', 'pitch', 'fire', 'hit'].concat(
  ['run', 'sneak'].flatMap((gait): string[] =>
    ['forward', 'left', 'back', 'right'].map((way): string => `${gait}_${way}`)
  )
);

function restMotion(): Motion {
  const { names, parent, worldMatrices } = skeleton,
    world = worldMatrices.map((m): THREE.Matrix4 => new THREE.Matrix4().fromArray(m)),
    bones = names.map((name, i): THREE.Bone => {
      const bone = new THREE.Bone(),
        local = world[i].clone();
      bone.name = name;
      if (parent[i] >= 0) local.premultiply(world[parent[i]].clone().invert());
      local.decompose(bone.position, bone.quaternion, bone.scale);
      return bone;
    });
  for (const [i, bone] of bones.entries()) if (parent[i] >= 0) bones[parent[i]].add(bone);
  return {
    bones: bones[0],
    clips: CLIPS.map((name): THREE.AnimationClip => new THREE.AnimationClip(name, 1, [])),
  };
}

export type Box = Parameters<typeof addBox>[1];

/** `boxes` stand on a 40 m floor. The player starts far outside it. */
export async function startAi(
  boxes: Box[] = [],
  { providers, ...options }: TestContextOptions = {}
): Promise<AiSystem> {
  const physics = new PhysicsSystem();
  for (const box of [[0, -0.5, 0, 40, 1, 40] satisfies Box, ...boxes]) addBox(physics, box);
  const world = flatWorld();
  world.transform = new THREE.Matrix4();
  const soldiers = new SoldierSystem();
  soldiers.motion = Promise.resolve(restMotion());
  for (const name of VARIANT_NAMES)
    soldiers.models.set(
      name,
      Promise.resolve<SoldierModel>({
        levels: [0, 1, 2].map((): THREE.BufferGeometry => new THREE.BufferGeometry()),
        material: new THREE.MeshBasicMaterial(),
        joints: skeleton.names,
        inverses: skeleton.names.map((): THREE.Matrix4 => new THREE.Matrix4()),
        sockets: new Map(),
      })
    );
  const weapons = fixture<WeaponSystem>({
    grenade: fixture<WeaponSystem['grenade']>({ live: [] }),
    createGrenade: (): THREE.Mesh => new THREE.Mesh(),
  });
  const ai = new AiSystem();
  const all = { physics, world, soldiers, weapons, ai, ...providers };
  const ctx = createTestContext({
    canvas: fixture<HTMLCanvasElement>({ height: 720 }),
    input: createTestInput(),
    providers: all,
    ...options,
  });
  physics.ctx = ctx;
  if (!all.player) {
    all.player = initializePlayer(ctx);
    all.player.teleport({ x: 1e4, y: 0, z: 1e4 }, 0);
    all.player._syncHitbox();
  }
  const weights = new Float32Array(shapes(INPUTS).reduce((a, b): number => a + b, 0)),
    { fetch } = globalThis;
  globalThis.fetch = Object.assign(async (): Promise<Response> => new Response(weights), fetch);
  try {
    await ai.init(ctx);
  } finally {
    globalThis.fetch = fetch;
  }
  return ai;
}

/** Hold these controls: a direction to move in (1 ahead, 3 left, 5 back, 7 right), fire, throw. */
export function hold(soldier: Soldier, { move = 0, crouch = false, fire = false } = {}): void {
  soldier.script = (s): void => {
    s.picks.set([move, 0, +crouch, +fire, 0]);
    s.crouch = crouch;
  };
}

/** Run the AI for some seconds, and the clock with it. */
export function run(ai: AiSystem, seconds: number, each?: () => void): void {
  const { time } = ai.ctx;
  for (let t = 0; t < seconds - 1e-6; t += 1 / 60) {
    time.elapsed += 1 / 60;
    ai.update(1 / 60, ai.ctx);
    each?.();
  }
}
