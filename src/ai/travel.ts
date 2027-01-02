import * as THREE from 'three';

import type { Agent } from './agent.ts';
import type { NavRoute } from './nav.ts';
import { createPathCompletion } from './path-result.ts';

/** The route a soldier is following, and requests for new ones. */
export class Travel {
  readonly route: NavRoute;
  pathPending = false;
  hasMoveTarget = false;
  path: THREE.Vector3[] = [];
  pathLen: number = 0;
  pathIndex: number = 0;
  readonly moveTarget: THREE.Vector3;
  /** Destination of a path request deferred by the frame budget. */
  pendingDest: THREE.Vector3 = new THREE.Vector3();
  /** The last resolved request; deferrals leave it alone. */
  readonly completion = createPathCompletion();
  pathOutcome: string | null = null;
  /** The pending request waits on background proofs from the actor's current foot position. */
  waitingNav = false;

  constructor(private readonly agent: Agent) {
    this.route = { points: this.path, ladderSteps: [] };
    this.moveTarget = agent.position.clone();
  }

  /** Stand still because that is the order: a route that failed before no longer matters. */
  hold(): void {
    this.completion.reason = null;
    this.stop();
  }

  /** Drop the route and any request still waiting for one. */
  stop(): void {
    this.hasMoveTarget = this.pathPending = false;
    this.pathLen = 0;
  }

  /** Local 1-metre step that does not spend the A* budget. */
  stepTo(dest: THREE.Vector3): void {
    this.route.ladderSteps.length = 0;
    if (!this.path[0]) this.path[0] = new THREE.Vector3();
    this.path[0].copy(dest);
    this.pathLen = 1;
    this.pathIndex = 0;
    this.hasMoveTarget = true;
    this.pathPending = false;
    this.moveTarget.copy(dest);
  }

  goTo(dest: THREE.Vector3): boolean {
    const { agent } = this;
    if (agent.climb.live) {
      this.pendingDest.copy(dest);
      agent.climb.live.deferred = true;
      return false;
    }
    if (!this.pathPending) this.waitingNav = false;
    this.pendingDest.copy(dest);
    // Validate actual feet and goal; do not hide a bad start by snapping it.
    const result = agent.ai.requestPath(agent, dest, this.completion);
    this.pathOutcome = result.outcome;
    if (result.outcome === 'deferred') {
      // A deferral leaves the active route alone.
      this.pathPending = true;
      if (result.reason === 'attachment-pending') this.waitingNav = true;
      return false;
    }
    const n = result.count;
    this.pathPending = false;
    this.waitingNav = false;
    if (n === 0) {
      this.stop();
      return false;
    }
    this.pathLen = n;
    this.pathIndex = 0;
    this.moveTarget.copy(this.path[n - 1]);
    this.hasMoveTarget = true;
    return true;
  }

  /** The route exists but the soldier cannot physically walk it. */
  failExecution(): void {
    this.pathOutcome = 'invalid';
    this.completion.reason = 'execution-blocked';
    this.stop();
  }

  cancelProof(): void {
    const { agent } = this;
    agent.ai.grid.worker?.cancel(`${agent.id}:path`);
  }
}
