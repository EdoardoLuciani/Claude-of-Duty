import type { EngineContext } from '../core/context.ts';
import { n3, vec } from './diagnostic-values.ts';

const AIM_RANGE = 24;

/** Describe the map around an F7 mark: what the player looks at and stands near. */
export function probeMap(ctx: EngineContext): Record<string, unknown> {
  const player = ctx.get('player');
  const physics = ctx.get('physics');
  const world = ctx.get('world');
  const feet = player.feetPosition;
  const eye = ctx.camera.position;
  const forward = player.forward.clone().normalize();

  const hit = physics.raycast(eye, forward, AIM_RANGE, physics.MASK.WORLD);
  // Hits are pooled; copy before the probes below reuse them.
  const target = hit.hit ? hit.point.clone() : null;
  const aim = hit.hit
    ? {
        mesh: physics.staticWorld.objects[hit.staticObject].name,
        surface: hit.surface,
        distance: n3(hit.distance),
        point: vec(hit.point),
        normal: vec(hit.normal),
      }
    : null;
  const look = target ?? eye.clone().addScaledVector(forward, 4);
  return {
    pose: {
      feet: vec(feet),
      eye: vec(eye),
      forward: vec(forward),
      yaw: n3(player.yaw),
      pitch: n3(player.pitch),
      fov: n3(ctx.camera.fov),
      stance: player.stance,
    },
    aim,
    near: {
      building: world.nearestBuilding(feet.x, feet.z),
      buildingLook: world.nearestBuilding(look.x, look.z),
      groundFeet: n3(physics.groundHeight(feet.x, feet.z, feet.y + 2)),
      groundHit: target ? n3(physics.groundHeight(target.x, target.z, target.y + 2)) : null,
    },
  };
}
