import * as THREE from 'three';

import { STATE } from '../../../src/ai/agent-state.ts';
import { Agent } from '../../../src/ai/agent.ts';
import { INFANTRY } from '../../../src/ai/capabilities.ts';
import type { AiSystem } from '../../../src/ai/index.ts';
import { NAV_PROFILE } from '../../../src/ai/nav-format.ts';
import type { SurfaceNav } from '../../../src/ai/nav.ts';
import { applyDefinedPatch } from '../../../src/core/patch.ts';
import type { CharacterController } from '../../../src/physics/character.ts';
import type { PhysicsSystem } from '../../../src/physics/index.ts';
import { detachFixtureAgent, makeAi } from '../agent-fixture.ts';
import type { NavigationCase } from './fixtures.ts';

export interface WalkerFixture {
  physics: PhysicsSystem;
  grid: SurfaceNav;
}
export interface WalkerOptions {
  scale?: number;
  speed?: number;
  dt?: number;
}
export interface Recovery {
  from: [number, number, number];
  to: [number, number, number];
}
export class WalkerAgent extends Agent {
  declare controller: CharacterController;
  declare ai: AiSystem;
  recoveries: Recovery[] = [];
}
export interface TraversalResult {
  arrived: boolean;
  /** Why a run failed, for assertion messages. */
  status: string | null;
  horizontalError: number;
  floorError: number;
  recovery: Recovery[];
  recoveryAttempts: number;
}

// Independent direct-controller traversal, without consulting the navigator.
export function canConnect(
  physics: PhysicsSystem,
  from: THREE.Vector3,
  to: THREE.Vector3
): boolean {
  const c = physics.createCharacter({
    radius: NAV_PROFILE.radius,
    height: NAV_PROFILE.height,
    stepHeight: INFANTRY.stepHeight,
    slopeLimit: INFANTRY.slopeRadians,
    position: from,
  });
  c.probeGround();
  let vy = 0;
  const frames = Math.ceil((Math.hypot(to.x - from.x, to.z - from.z) / 1.5) * 60) + 20;
  for (let i = 0; i < frames; i++) {
    const dx = to.x - c.position.x,
      dz = to.z - c.position.z,
      d = Math.hypot(dx, dz);
    if (d < 0.12 && Math.abs(to.y - c.position.y) < 0.18) return true;
    const step = Math.min(d, 1.5 / 60);
    vy += physics.gravity / 60;
    c.move(d ? (dx / d) * step : 0, vy / 60, d ? (dz / d) * step : 0);
    if (c.grounded) vy = 0;
  }
  return false;
}

export function makeWalker(
  fixture: WalkerFixture,
  from: THREE.Vector3,
  id = 1,
  { scale = INFANTRY.maxScale }: WalkerOptions = {}
): WalkerAgent {
  const physics = fixture.physics;
  const radius = INFANTRY.radius * scale,
    height = INFANTRY.height * scale;
  const ai = makeAi(fixture.grid);
  ai.phys = physics;
  ai.groundAt = (x: number, z: number, y: number): number => physics.groundHeight(x, z, y);
  // Real Agent movement/navigation and path requests; omit only rendering, senses and gun.
  const a = new WalkerAgent(ai, { position: from });
  detachFixtureAgent(a);
  applyDefinedPatch<Agent>(a, {
    id,
    ai,
    phys: physics,
    state: STATE.COMBAT,
    position: from.clone(),
    scale,
    radius,
    height,
    controller: physics.createCharacter({
      radius,
      height,
      position: from,
      stepHeight: INFANTRY.stepHeight,
      slopeLimit: INFANTRY.slopeRadians,
    }),
    desiredSpeed: 1.5,
  });
  if (!a.controller) throw new Error('walker requires a controller');
  a.animator.turn = (): void => {};
  a.animator.vault = (): void => {};
  const teleport = a.controller.teleport.bind(a.controller);
  a.controller.teleport = (x, y, z): void => {
    a.recoveries.push({ from: a.position.toArray(), to: [x, y, z] });
    return teleport(x, y, z);
  };
  ai.agents.push(a);
  return a;
}

export function execute(
  fixture: WalkerFixture,
  sample: NavigationCase,
  options: WalkerOptions = {}
): TraversalResult {
  const a = makeWalker(fixture, sample.from, 1, options);
  a.desiredSpeed = options.speed ?? 1.5;
  const dt = options.dt ?? 1 / 60;
  a.travel.goTo(sample.to);
  const initialOutcome = a.travel.pathOutcome;
  let pathDistance = 0,
    anchor = sample.from;
  for (const p of a.travel.path.slice(0, a.travel.pathLen)) {
    pathDistance += anchor.distanceTo(p);
    anchor = p;
  }
  const seconds = Math.min(240, Math.max(15, (pathDistance / 1.5) * 1.6 + 8));
  // Never credit emergency repositioning as traversal.
  for (let t = 0; t < seconds && a.travel.hasMoveTarget && !a.recoveries.length; t += dt) {
    a.ai._pathBudget = 2;
    if (a.travel.pathPending) a.travel.goTo(a.travel.pendingDest);
    a.locomotion.update(dt);
    a.recovery.update(dt);
  }
  const horizontalError = Math.hypot(a.position.x - sample.to.x, a.position.z - sample.to.z);
  const floorError = Math.abs(a.position.y - sample.to.y);
  const arrived =
    initialOutcome === 'success' &&
    !a.recoveries.length &&
    horizontalError <= 0.5 &&
    floorError <= 0.18;
  const result = {
    arrived,
    status: a.travel.hasMoveTarget ? 'timeout' : a.travel.pathOutcome,
    horizontalError,
    floorError,
    recovery: a.recoveries,
    recoveryAttempts: a.recovery.attempts,
  };
  return result;
}
