import * as THREE from 'three';

import { Agent } from '../../src/ai/agent.ts';
import { Animator } from '../../src/ai/animator.ts';
import { AiSystem } from '../../src/ai/index.ts';
import { CoverMap, type SurfaceNav } from '../../src/ai/nav.ts';
import { RIG } from '../../src/ai/rig.ts';
import type { SoldierModel } from '../../src/ai/soldier.ts';
import { applyDefinedPatch } from '../../src/core/patch.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { createTestContext } from './context.ts';
import { fixture } from './fixture.ts';
import { initializePlayer } from './player-fixture.ts';

// Exercise the real constructor, not a second, incomplete copy of Agent state.
// Brain-only tests replace presentation/physics explicitly; controller gates
// supply their real character after construction.
export const testSoldier = (scale = 1): SoldierModel => ({
  levels: [new THREE.BoxGeometry()],
  material: new THREE.MeshBasicMaterial(),
  weapon: {
    muzzle: [0, 0, 0],
    foregrip: [0, 0, 0],
    magBottom: [0, 0, 0],
    ejection: [0, 0, 0],
  },
  scale,
});
const model = testSoldier();

/** Agent fields to override; a component takes just the fields to change. */
export type AgentPatch = {
  [K in keyof Agent]?: K extends AgentComponent ? Partial<Agent[K]> : Agent[K];
};
const COMPONENTS = [
  'travel',
  'locomotion',
  'climb',
  'vault',
  'recovery',
  'patrol',
  'search',
  'positions',
  'combat',
  'peek',
  'reposition',
  'rifle',
  'grenade',
] as const satisfies readonly (keyof Agent)[];
type AgentComponent = (typeof COMPONENTS)[number];

const isComponent = (key: string): key is AgentComponent =>
  (COMPONENTS as readonly string[]).includes(key);

/** A detached agent with each patch applied in turn, later ones winning field by field. */
export function makeAgent(...patches: AgentPatch[]): Agent {
  const position = patches.findLast((p): boolean => p.position !== undefined)?.position;
  const a = new Agent(makeAi(), position ? { position } : {});
  detachFixtureAgent(a);
  a.id = 1;
  for (const patch of patches) {
    const own: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (!isComponent(key)) own[key] = value;
      else if (typeof value === 'object') applyDefinedPatch<object>(a[key], value ?? {});
    }
    applyDefinedPatch<object>(a, own);
  }
  if (!patches.some((p): boolean => p.travel?.route !== undefined)) {
    a.travel.route.points = a.travel.path;
  }
  return a;
}

/** Keep the original brain fixture's null-weapon animation defaults, without
 * weakening the operational SoldierModel weapon metadata contract. Brain tests
 * move without a controller unless they supply one. */
export function detachFixtureAgent(agent: Agent): void {
  agent.controller = null;
  agent.colliders = [];
  agent.group.removeFromParent();
  agent.mesh.skeleton.dispose();
  agent.animator = new Animator(RIG, agent.bones, {
    weapon: null,
    probe: agent.animator.probe ?? null,
    scale: agent.scale,
  });
}

export class FixtureAi extends AiSystem {
  deferred = 0;
}

/** Navigation over no ground at all: every projection misses and every route is unreachable. */
export const emptyNav = (): SurfaceNav =>
  fixture<SurfaceNav>({
    worker: null,
    coverPoints: [],
    ladders: [],
    components: new Map(),
    walkingComponents: new Map(),
    lastOutcome: 'unreachable',
    lastReason: null,
    resolvedFloor: NaN,
    startSurface: 0,
    goalSurface: 0,
    project: (): number => 0,
    sampleGround: (): number => 0,
    canStand: (): boolean => false,
    findPath: (): number => 0,
    findRoute: (): number => 0,
    dispose(): void {},
  });

/** A map without cover points, whatever its navigation holds. */
export const emptyCover = (phys: PhysicsSystem): CoverMap => new CoverMap(emptyNav(), phys);

export function makeAi(grid = emptyNav()): FixtureAi {
  const ai = new FixtureAi();
  // The player has no body, so it blocks no path, and stands out of everyone's sight;
  // tests place it with `playerPosition`.
  const player = initializePlayer(createTestContext());
  player.position.set(1e4, 0, 1e4);
  const physics = new PhysicsSystem();
  ai.ctx = createTestContext({ providers: { physics, player } });
  ai.rng = new Rng(1);
  ai.root = new THREE.Group();
  ai.variant = (): SoldierModel => model;
  ai.grid = grid;
  ai.cover = emptyCover(physics);
  ai.agents = [];
  ai.pathsPerFrame = 2;
  ai._pathBudget = 2;
  ai._pathCursor = 0;
  return ai;
}

// Preserve the existing search/patrol scenarios' deterministic sequence.
class FixtureRng extends Rng {
  private value: number;
  constructor(seed: number) {
    super(1);
    this.value = seed;
  }
  override float(): number {
    this.value = (this.value * 1.7 + 0.13) % 1;
    return this.value;
  }
  override int(min: number, _max?: number): number {
    return min;
  }
  override gauss(): number {
    return 0;
  }
  override fork(): Rng {
    return makeRng(this.float());
  }
}
export function makeRng(seed = 0.31): Rng {
  return new FixtureRng(seed);
}
