import * as THREE from 'three';

import { STATE } from './agent-state.ts';
import type { AiState } from './agent-state.ts';
import type { Agent } from './agent.ts';
import type { NavRoute } from './nav.ts';
import { createPathCompletion } from './path-result.ts';

const PATH_OBJECTIVE: Partial<Record<AiState, string>> = {
  [STATE.ALERT]: 'search',
  [STATE.PATROL]: 'patrol',
  [STATE.FLANK]: 'flank',
  [STATE.RETREAT]: 'retreat',
};

/** The route a soldier is following, and requests for new ones. */
export class Travel {
  readonly route: NavRoute;
  pathPending = false;
  hasMoveTarget = false;
  declare pathReason: string | null;
  declare pathStartSurface: number;
  declare pathGoalSurface: number;
  path: THREE.Vector3[] = [];
  pathLen: number = 0;
  pathIndex: number = 0;
  repathTimer: number = 0;
  readonly moveTarget: THREE.Vector3;
  /** Longest route worth taking to the cover just picked. */
  coverPathMax: number = Infinity;
  /** Destination of a path request deferred by the frame budget. */
  pendingDest: THREE.Vector3 = new THREE.Vector3();
  private readonly completion = createPathCompletion();
  pathOutcome: string | null = null;
  pathObjective: string | null = null;
  pathReqFloor: number = NaN;
  pathResFloor: number = NaN;
  /** The pending request waits on background proofs from the actor's current foot position. */
  waitingNav = false;

  constructor(private readonly agent: Agent) {
    this.route = { points: this.path, ladderSteps: [] };
    this.moveTarget = agent.position.clone();
  }

  /** Drop the route and any request still waiting for one. */
  stop(): void {
    this.hasMoveTarget = this.pathPending = false;
    this.pathLen = 0;
  }

  /** Local 1-metre step — does not spend the A* budget. */
  stepTo(dest: THREE.Vector3, objective: string | null = 'local'): void {
    const { agent } = this;
    if (agent.climb.live) return;
    this.route.ladderSteps.length = 0;
    if (!this.path[0]) this.path[0] = new THREE.Vector3();
    this.path[0].copy(dest);
    this.pathLen = 1;
    this.pathIndex = 0;
    this.hasMoveTarget = true;
    this.pathPending = false;
    this.moveTarget.copy(dest);
    this.pathObjective = objective;
  }

  goTo(dest: THREE.Vector3): boolean {
    const { agent } = this;
    if (agent.climb.live) {
      this.pendingDest.copy(dest);
      agent.climb.live.deferred = true;
      return false;
    }
    agent.navStart.radius = agent.navGoal.radius = agent.radius;
    agent.navStart.height = agent.navGoal.height = agent.height;
    if (!this.pathPending) this.waitingNav = false;
    this.pathObjective =
      PATH_OBJECTIVE[agent.state] ??
      (agent.cover ? 'cover' : agent.role === 'wrap' ? 'wrap' : 'move');
    const dy = dest.y;
    if (
      !agent.cover ||
      agent.coverPos.distanceToSquared(dest) > 0.01 ||
      agent.squad?.elevated === agent
    ) {
      this.coverPathMax = Infinity;
    }
    this.pendingDest.copy(dest);
    // Validate actual feet and goal; do not hide a bad start by snapping it.
    const result = agent.ai.requestPath(agent.position, dest, this.path, this.completion, agent);
    this.pathOutcome = result.outcome;
    if (result.outcome === 'deferred') {
      // A deferral leaves the active route and the last resolved diagnostics alone.
      this.pathPending = true;
      if (result.reason === 'attachment-pending') this.waitingNav = true;
      return false;
    }
    const { count: n, reason } = result;
    this.pathReqFloor = dy;
    this.pathResFloor = result.resolvedFloor;
    this.pathReason = reason;
    this.pathStartSurface = result.startSurface;
    this.pathGoalSurface = result.goalSurface;
    this.pathPending = false;
    const coverPathMax = this.coverPathMax;
    // Unavailable navigation did not attempt the route or consume its cost limit.
    if (reason !== 'nav-unavailable') {
      this.waitingNav = false;
      this.coverPathMax = Infinity;
    }
    if (n > 0 && Number.isFinite(coverPathMax)) {
      if (this.routeLength(n) > coverPathMax) {
        agent.combat.rejectCover('cover-route-cost');
        return false;
      }
    }
    if (n === 0) {
      this.fail();
      return false;
    }
    if (agent.reposition.active && !agent.reposition.admitted) agent.reposition.admit();
    this.pathLen = n;
    this.pathIndex = 0;
    this.moveTarget.copy(this.path[n - 1]);
    this.hasMoveTarget = true;
    // Query success cannot erase execution failures without physical progress.
    if (!agent.recovery.count) agent.patrol.failStreak = 0;
    agent.patrol.wait = 0;
    agent.search.noteRoute();
    return true;
  }

  /** Metres from the soldier through the first `count` points of the route. */
  routeLength(count = this.pathLen): number {
    const { path } = this;
    let length = this.agent.position.distanceTo(path[0]);
    for (let i = 1; i < count; i++) length += path[i - 1].distanceTo(path[i]);
    return length;
  }

  /** The route exists but the soldier cannot physically walk it. */
  failExecution(): void {
    this.pathOutcome = 'invalid';
    this.pathReason = 'execution-blocked';
    if (this.pathObjective === 'local') this.pathObjective = 'move';
    this.fail();
  }

  private fail(): void {
    this.stop();
    this.agent.patrol.noteRouteFailure();
  }

  cancelProof(): void {
    const { agent } = this;
    agent.ai.grid?.worker?.cancel(`${agent.id}:path`);
  }
}
