import * as THREE from 'three';

import { STATE } from '../../src/ai/agent-state.ts';
import type { Agent } from '../../src/ai/agent.ts';
import { Animator } from '../../src/ai/animator.ts';
import { AiSystem } from '../../src/ai/index.ts';
import type { BakedCoverPoint } from '../../src/ai/nav-format.ts';
import type { CoverMap } from '../../src/ai/nav.ts';
import { RIG } from '../../src/ai/rig.ts';
import type { EventBus } from '../../src/core/registry.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { Health } from '../../src/player/health.ts';
import { PlayerSystem } from '../../src/player/index.ts';
import { Movement } from '../../src/player/movement.ts';
import type { PlayerStance } from '../../src/player/tuning.ts';
import {
  type AgentPatch,
  emptyCover,
  emptyNav,
  makeAgent,
  makeAi,
  makeRng,
} from './agent-fixture.ts';
import { createTestContext } from './context.ts';

/** Presentation is inert in brain tests, but retains the actual animator state contract. */
export function brainAnimator(
  over: Partial<Pick<Animator, 'muzzleWorld' | 'muzzleDir'>> = {}
): Animator {
  const animator = new Animator(RIG, RIG.createSkeleton().bones);
  animator.fire = (): void => {};
  animator.reload = (): void => {};
  // The rifle is up, and lanes are planned from the muzzle a test poses.
  Object.defineProperty(animator, 'shouldered', { value: true });
  Object.assign(animator, { muzzlePlanned: animator.muzzleWorld });
  if (over.muzzleWorld) animator.muzzleWorld.copy(over.muzzleWorld);
  if (over.muzzleDir) animator.muzzleDir.copy(over.muzzleDir);
  return animator;
}

export function brainPhysics(sight = true): PhysicsSystem {
  const physics = new PhysicsSystem();
  physics.lineOfSight = (): boolean => sight;
  return physics;
}

/** Real physics whose hits are published on `events`. */
export function eventPhysics(events: EventBus): PhysicsSystem {
  const physics = new PhysicsSystem();
  physics.ctx = createTestContext({ events });
  return physics;
}

export function makeCombatAgent(
  defaults: AgentPatch,
  ...overrides: AgentPatch[]
): { agent: Agent; cover: CoverMap } {
  const ai = makeAi();
  const phys = brainPhysics();
  const cover = emptyCover(phys);
  ai.cover = cover;
  const agent = makeAgent(
    {
      state: STATE.COMBAT,
      stateTime: 2,
      hasTarget: true,
      lastKnownKind: 'visual',
      ai,
      phys,
      grenade: { held: false, cooldown: 99 },
      combat: { wrapDone: true },
      travel: { repathTimer: 5 },
    },
    defaults,
    ...overrides
  );
  cover.protects = (): boolean => true;
  const claimed = overrides.findLast((o): boolean => !!o.cover)?.cover;
  if (claimed) agent.coverPos.set(claimed.x, claimed.y, claimed.z);
  return { agent, cover };
}

/** A soldier with working senses and navigation, registered in its AI, for patrol and search. */
export function trackingAgent(over: AgentPatch = {}): Agent {
  const ai = over.ai ?? makeAi();
  const agent = makeAgent(
    {
      eyeHeight: 1.5,
      rng: makeRng(),
      ai,
      phys: brainPhysics(),
      animator: brainAnimator({ muzzleWorld: new THREE.Vector3(0, 1.4, 0) }),
      travel: { repathTimer: 5 },
    },
    over
  );
  if (!ai.agents.includes(agent)) ai.agents.push(agent);
  return agent;
}

export function coverPoint(over: Partial<BakedCoverPoint> = {}): BakedCoverPoint {
  return {
    x: 0,
    y: 0,
    z: 0,
    dx: 0,
    dz: 1,
    high: false,
    claimed: -1,
    dist: 0,
    surface: 1,
    ...over,
  };
}

/** A real player posed without running movement: set `position`, then `_syncHitbox()`. */
export class BrainPlayer extends PlayerSystem {
  declare hitbox: NonNullable<PlayerSystem['hitbox']>;
  constructor(physics = new PhysicsSystem(), stance: PlayerStance = 'stand') {
    super();
    this.ctx = createTestContext();
    this.hitbox = physics.addCollider({
      layer: physics.LAYER.PLAYER,
      surface: 'flesh',
      owner: this,
      part: 'torso',
      radius: 0.3,
    });
    this.movement = new Movement(this.ctx);
    this.movement.stance = stance;
    this.health = new Health(this.ctx, null);
    this._syncHitbox();
  }
}

/** Real AiSystem wired to test physics and an optional player at a fixed 60 Hz step. */
export function brainAi(
  physics: PhysicsSystem,
  player: BrainPlayer | null,
  events?: EventBus
): AiSystem {
  const ai = new AiSystem();
  ai.ctx = createTestContext({
    ...(events ? { events } : {}),
    providers: { physics, ...(player ? { player } : {}) },
  });
  ai.ctx.time.dt = 1 / 60;
  ai.phys = physics;
  ai.grid = emptyNav();
  ai.cover = emptyCover(physics);
  return ai;
}

export function midpointRng(): Rng {
  const rng = new Rng(1);
  rng.float = (): number => 0.5;
  rng.range = (a: number, b: number): number => (a + b) * 0.5;
  rng.int = (a: number): number => a;
  rng.gauss = (): number => 0;
  return rng;
}
