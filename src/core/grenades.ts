import { type Object3D, Vector3, type Vector3Like } from 'three';

import type { RigidBody } from '../physics/rigidbody.ts';
import type { EngineContext, EngineSystems } from './context.ts';

/** An uncooked, near-vertical long throw from level ground flies for ~3.2 s;
 * the fuse leaves a small margin for it to land before detonation. */
export const GRENADE_FUSE = 3.5;
export const GRENADE_RADIUS = 10; // m
export const GRENADE_DAMAGE = 250;
/** The thrown body, whoever throws it. */
export const GRENADE_BODY = {
  radius: 0.05,
  mass: 0.42,
  restitution: 0.28,
  friction: 0.7,
  rollingResistance: 0.3, // lumpy steel, not a smooth ball
  surfaceType: 'metal',
} as const;

export interface LiveGrenade {
  body: RigidBody;
  mesh: Object3D;
  fuse: number;
  /** Thrower captured at spawn. */
  source: unknown;
  /** Its throw's id; see DamageCause. */
  shot: number;
}

type GrenadePhysics = Pick<EngineSystems['physics'], 'removeRigidBody'>;

/** Put a thrown grenade, whose mesh is already in the scene, in the air and on its owner's list. */
export function launchGrenade(
  grenades: LiveGrenade[],
  { mesh, fuse, source }: Pick<LiveGrenade, 'mesh' | 'fuse' | 'source'>,
  position: Vector3Like,
  velocity: Vector3Like,
  ctx: Pick<EngineContext, 'events'>,
  physics: Pick<EngineSystems['physics'], 'addRigidBody' | 'nextShotId'>
): void {
  // Release can occur after this frame's physics-to-render sync.
  mesh.position.copy(position);
  const body = physics.addRigidBody({ ...GRENADE_BODY, position, velocity, object3D: mesh });
  const shot = physics.nextShotId();
  grenades.push({ body, mesh, fuse, source, shot });
  ctx.events.emit('grenade:throw', {
    source,
    shot,
    position: body.position,
    velocity: body.linearVelocity,
  });
}

function removeGrenade(grenade: LiveGrenade, physics: GrenadePhysics): void {
  physics.removeRigidBody(grenade.body);
  grenade.mesh.removeFromParent();
}

export function clearGrenades(grenades: LiveGrenade[], physics: GrenadePhysics): void {
  for (const grenade of grenades) removeGrenade(grenade, physics);
  grenades.length = 0;
}

/** Tick the owner's list at its usual point in the scaled frame. */
export function updateGrenades(
  grenades: LiveGrenade[],
  dt: number,
  ctx: Pick<EngineContext, 'events'>,
  physics: GrenadePhysics
): void {
  // A blast can cause a player to drop a new grenade; its fuse starts next tick.
  for (let i = grenades.length - 1; i >= 0; i--) {
    const grenade = grenades[i];
    grenade.fuse -= dt;
    if (grenade.fuse > 0) continue;
    // Emit before cleanup, with an independent position for listeners to retain.
    ctx.events.emit('explosion', {
      kind: 'grenade',
      position: new Vector3().copy(grenade.body.position),
      radius: GRENADE_RADIUS,
      damage: GRENADE_DAMAGE,
      source: grenade.source,
      shot: grenade.shot,
    });
    removeGrenade(grenade, physics);
    grenades.splice(i, 1);
  }
}
