import * as THREE from 'three';

import type { AiSystem } from '../ai/index.ts';
import type { Soldier } from '../ai/soldier.ts';
import type { VariantName } from '../soldiers/model.ts';

const UP = new THREE.Vector3(0, 1, 0);

/** Shows `soldier` doing one thing, harmlessly: it still aims, fires and moves by itself. */
export function pose(
  soldier: Soldier,
  { move = 0, crouch = false, fire = false, reload = false } = {}
): void {
  soldier.power = 0;
  soldier.script = (s): void => {
    s.picks.set([move, 0, +crouch, +fire, 0]);
    s.crouch = crouch;
    if (reload) s.rounds = 0;
  };
}

/** The walkable spot in view nearest to a place in the picture: -1 to 1 across it, metres away. */
function slot(ai: AiSystem, across: number, depth: number, taken: THREE.Vector3[]): THREE.Vector3 {
  const { camera } = ai.ctx,
    { at, size } = ai.grid,
    wide = Math.tan((camera.fov * Math.PI) / 360) * camera.aspect,
    spot = new THREE.Vector3(),
    probe = new THREE.Vector3(),
    visible = (up: number): boolean =>
      ai.phys.lineOfSight(camera.position, probe.copy(spot).setY(spot.y + up), ai.phys.MASK.SIGHT);
  let best: THREE.Vector3 | null = null,
    least = Infinity;
  for (let cell = 0; cell < size; cell++) {
    spot.fromArray(at, cell * 3);
    if (Math.abs(spot.y + 1.7 - camera.position.y) > 1) continue;
    camera.worldToLocal(probe.copy(spot));
    const off = Math.abs(probe.x / (-probe.z * wide) - across) * 9 + Math.abs(-probe.z - depth) / 2;
    if (probe.z > -3 || off >= least || taken.some((t): boolean => t.distanceTo(spot) < 2.4))
      continue;
    // In the open, where the light is.
    if (ai.phys.raycastAny(spot, UP, 30, ai.phys.MASK.WORLD)) continue;
    if (!visible(1.25) || !visible(1.62)) continue;
    least = off;
    best = spot.clone();
  }
  if (!best) throw new Error('[ai] no room for the shot');
  taken.push(best);
  return best;
}

/** A firefight in front of the shot camera, with one man already down. */
export function stageFirefight(ai: AiSystem): void {
  const { camera } = ai.ctx,
    taken: THREE.Vector3[] = [];
  camera.updateMatrixWorld();
  // Low enough to rake down the street, so they are lit and not silhouettes.
  ai.ctx.get('sky').setTimeOfDay(17.9);
  const place = (variant: VariantName, across: number, depth: number): Soldier => {
    const at = slot(ai, across, depth, taken);
    return ai.spawn(variant, at, Math.atan2(camera.position.x - at.x, camera.position.z - at.z));
  };
  pose(place('vanguard', -0.44, 8), { fire: true });
  pose(place('breacher', 0.3, 12), { crouch: true, fire: true });
  pose(place('irregular', -0.14, 16), { move: 3 });
  pose(place('vanguard', 0.6, 9.5), { crouch: true, reload: true });
  pose(place('irregular', -0.26, 22), { fire: true });
  const casualty = place('breacher', -0.58, 9.4),
    hit = casualty.target(0, new THREE.Vector3());
  casualty.hurt(260, hit, hit.clone().sub(camera.position).normalize());
}
