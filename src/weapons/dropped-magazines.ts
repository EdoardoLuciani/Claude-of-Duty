import * as THREE from 'three';

import type { EngineSystems } from '../core/context.ts';
import type { WeaponId } from './defs.ts';
import type { WeaponSystem } from './index.ts';
import type { ViewModel } from './viewmodel.ts';

/** Seconds a dropped magazine stays in the world; also its debris body lifetime. */
const DROPPED_MAG_LIFETIME = 22;
interface DroppedMagazine {
  group: THREE.Object3D;
  body: ReturnType<EngineSystems['physics']['spawnDebris']> | null;
  until: number;
}

/** Empty magazines left in the world, two reusable props per weapon. */
export class DroppedMagazines {
  pools: Map<WeaponId, DroppedMagazine[]> = new Map();
  private velocity: THREE.Vector3 = new THREE.Vector3();
  all: DroppedMagazine[] = [];

  constructor(private readonly weapons: WeaponSystem) {}

  /** Spawn the discarded magazine as a real rigid body in the world. */
  drop(): void {
    const { weapons } = this;
    const w = weapons.viewmodel.active;
    if (!w) return;
    const proxy = this.proxy(w);
    if (!proxy) return;
    const mag = w.parts.magazine;
    if (!mag) return;
    mag.updateMatrixWorld();
    proxy.group.position.setFromMatrixPosition(mag.matrixWorld);
    proxy.group.quaternion.setFromRotationMatrix(mag.matrixWorld);
    proxy.group.visible = true;
    // Magazine geometry hangs below its origin, so bias the body centre down.
    const half = w.magLen * 0.45;
    proxy.group.position.y -= half * 0.4;

    const vel = this.velocity.set(0, -0.7, 0);
    vel.add(weapons.player.velocity);
    vel.x += weapons.rng.signed() * 0.25;
    vel.z += weapons.rng.signed() * 0.25;

    proxy.body = weapons.physics.spawnDebris(proxy.group.position, vel, {
      size: Math.max(0.02, w.magLen * 0.28),
      surface: 'rubber',
      mass: 0.38,
      lifetime: DROPPED_MAG_LIFETIME,
      restitution: 0.18,
      object3D: proxy.group,
    });
    proxy.until = weapons.ctx.time.elapsed + DROPPED_MAG_LIFETIME;
  }

  private releaseBody(p: DroppedMagazine): void {
    const { weapons } = this;
    if (p.body) weapons.physics.removeRigidBody(p.body);
    p.body = null;
  }

  /** Two reusable world-space magazine props per weapon. */
  proxy(w: NonNullable<ViewModel['active']>): DroppedMagazine | null {
    const { weapons } = this;
    const magazine = w.parts.magazine;
    if (!magazine) return null;
    let pool = this.pools.get(w.id);
    if (!pool) {
      pool = [];
      for (let i = 0; i < 2; i++) {
        const group = new THREE.Object3D();
        group.name = `dropped-mag-${w.id}-${i}`;
        group.visible = false;
        // Share the viewmodel's geometry and materials; the world copy needs no
        // resources of its own.
        magazine.traverse((object: THREE.Object3D): void => {
          if (object instanceof THREE.Mesh) {
            const m = new THREE.Mesh(object.geometry, object.material);
            m.position.copy(object.position);
            m.quaternion.copy(object.quaternion);
            m.castShadow = true;
            group.add(m);
          }
        });
        weapons.ctx.scene.add(group);
        pool.push({ group, body: null, until: 0 });
        this.all.push(pool[i]);
      }
      this.pools.set(w.id, pool);
    }
    // Reuse the oldest.
    let best = pool[0];
    for (const p of pool) if (p.until < best.until) best = p;
    this.releaseBody(best);
    return best;
  }

  /** Hide the magazines whose time is up. */
  private retire(now: number): void {
    for (const p of this.all) {
      if (p.group.visible && p.until && now > p.until) {
        p.group.visible = false;
        this.releaseBody(p);
      }
    }
  }

  clear(): void {
    for (const p of this.all) {
      p.group.visible = false;
      this.releaseBody(p);
      p.until = 0;
    }
  }

  dispose(): void {
    for (const p of this.all) {
      p.group.removeFromParent();
      this.releaseBody(p);
    }
    this.all.length = 0;
  }
}
