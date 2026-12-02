import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshStandardNodeMaterial } from 'three/webgpu';

import type { SystemId, EngineContext, EngineSystems } from '../core/context.ts';
import { errorMessage } from '../core/guards.ts';

/**
 * RADIO — carpet-bomb strike: bomber, falling bombs, blast chain.
 *
 * The radio item (equip, requests, charges) lives in WeaponSystem._updateRadio.
 * Damage uses the canonical `explosion` event, same as a grenade.
 *
 *   radio.callStrike()   start one strike; no-op while one is airborne
 *   radio.clearStrike()  remove the active strike (restart/capture cleanup)
 *   radio.active         strikes in flight
 *
 * Events: radio:strike { position }
 */

const CARPET = {
  planeSpeed: 40, // m/s along the flight path
  altitude: 55, // m the bomber flies above the ground
  dropStep: 20, // m between bomb lines along the path
  lateral: [-14, -7, 0, 7, 14], // m offsets of the five bomb streams
  radius: 20, // m blast radius per bomb (the grenade is 10)
  damage: 1400, // one-shot even a fully armoured target mid-blast
  blastHeight: 0.08, // keep the LOS origin clear of the ground triangle
};

const BOMB_FALL = 9.8; // m/s²
const BOMB_MAX_AGE = 20; // s before an un-detonated bomb is retired
const ALTITUDE = CARPET.altitude;
/** Horizontal distance a bomb travels while falling (speed × fall time). */
const LEAD = CARPET.planeSpeed * Math.sqrt((2 * ALTITUDE) / BOMB_FALL);

const matBody = new MeshStandardNodeMaterial({
  color: 0x3b3f33,
  roughness: 0.72,
  metalness: 0.4,
});
const matDark = new MeshStandardNodeMaterial({
  color: 0x26281e,
  roughness: 0.85,
  metalness: 0.3,
});
const matProp = new MeshStandardNodeMaterial({
  color: 0x1a1c16,
  roughness: 0.9,
  metalness: 0.1,
  transparent: true,
  opacity: 0.55,
  depthWrite: false,
  side: THREE.DoubleSide,
});
const matBomb = new MeshStandardNodeMaterial({
  color: 0x2c2f24,
  roughness: 0.8,
  metalness: 0.35,
});
const matGlow = new MeshStandardNodeMaterial({
  color: 0x300000,
  emissive: 0xff3010,
  emissiveIntensity: 3,
});

/** Bake a primitive into its place in a merged model: rotate about X, then move. */
function part(
  geometry: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  rotX = 0
): THREE.BufferGeometry {
  return geometry.rotateX(rotX).translate(x, y, z);
}

/** Merge parts into one geometry; `groups` keeps one draw group per part. */
function merge(parts: THREE.BufferGeometry[], groups = false): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, groups);
  for (const geometry of parts) geometry.dispose();
  return merged;
}

const QUARTER = Math.PI / 2;
const ENGINES = [-6.5, 6.5];

/** Shared bomber and bomb models; RadioSystem frees them in dispose(). */
const GEO = {
  // Group 0 takes matBody, group 1 matDark.
  plane: merge(
    [
      merge([
        part(new THREE.CylinderGeometry(0.95, 0.95, 12.5, 12), 0, 0, 0, QUARTER),
        part(new THREE.BoxGeometry(22, 0.16, 2.8), 0, 0.35, -0.6),
        part(new THREE.BoxGeometry(7, 0.12, 1.5), 0, 0.4, 5.6),
        part(new THREE.BoxGeometry(0.12, 2.4, 1.8), 0, 1.7, 5.4),
      ]),
      merge([
        part(new THREE.ConeGeometry(0.95, 3.2, 12), 0, 0, -7.85, -QUARTER),
        part(new THREE.ConeGeometry(0.7, 1.6, 10), 0, 0, 7.05, QUARTER),
        ...ENGINES.map((x): THREE.BufferGeometry =>
          part(new THREE.CylinderGeometry(0.62, 0.72, 2.6, 12), x, 0.32, -3.8, QUARTER)
        ),
      ]),
    ],
    true
  ),
  // Translucent blur discs stand in for the spinning propellers.
  props: merge(
    ENGINES.map((x): THREE.BufferGeometry =>
      part(new THREE.CircleGeometry(0.95, 14), x, 0.32, -5.1)
    )
  ),
  // Nose down. Group 0 takes matBomb, group 1 the tail glow.
  bomb: merge(
    [
      merge([
        part(new THREE.CylinderGeometry(0.16, 0.16, 1.1, 8), 0, 0, 0, QUARTER),
        part(new THREE.ConeGeometry(0.16, 0.5, 8), 0, 0, 0.8, QUARTER),
        part(new THREE.ConeGeometry(0.12, 0.35, 8), 0, 0, -0.72, -QUARTER),
      ]),
      part(new THREE.SphereGeometry(0.06, 6, 6), 0, 0, -0.66),
    ],
    true
  ).rotateX(QUARTER),
};

function bomberMesh(): THREE.Mesh {
  const plane = new THREE.Mesh(GEO.plane, [matBody, matDark]);
  plane.add(new THREE.Mesh(GEO.props, matProp));
  return plane;
}

/** One strike's bombs. A bomb keeps its drop-order slot, and so its motion history. */
function bombBatch(capacity: number): THREE.InstancedMesh {
  const batch = new THREE.InstancedMesh(GEO.bomb, [matBomb, matGlow], capacity);
  batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  batch.count = 0;
  batch.frustumCulled = false; // Instances move every frame; the bounds would go stale.
  return batch;
}

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);
const _matrix = new THREE.Matrix4();

interface Bomb {
  slot: number;
  position: THREE.Vector3;
  lx: number;
  lz: number;
  vy: number;
  age: number;
}
interface Strike {
  plane: THREE.Mesh;
  start: THREE.Vector3;
  dir: THREE.Vector3;
  speed: number;
  travel: number;
  /** Travel of the final drop; the strike stays airborne until just past it. */
  lastDrop: number;
  dropIdx: number;
  bombs: Bomb[];
  /** Every bomb of this strike, in drop order. */
  batch: THREE.InstancedMesh;
  engine: ReturnType<EngineSystems['audio']['startAircraft']>;
}
type RadioContext = Pick<EngineContext, 'scene' | 'get' | 'peek' | 'events'>;

export class RadioSystem {
  static readonly id = 'radio';
  static readonly deps: SystemId[] = ['world'];
  ctx!: RadioContext;
  _world!: EngineSystems['world'];
  _physics: EngineSystems['physics'] | null = null;
  _player: EngineSystems['player'] | null = null;
  _audio: EngineSystems['audio'] | null = null;
  /** Active strikes: { plane, bombs, travel, start, dir } */
  active: Strike[] = [];
  _warmed: boolean = false;
  _off: (() => void)[] = [];

  async init(ctx: RadioContext): Promise<void> {
    this.ctx = ctx;
    this._world = ctx.get('world');
    this._player = null;
    this._off.push(ctx.events.on('game:restart', (): void => this.clearStrike()));
  }

  /** Warm real MRT/forward variants without starting a strike or drawing geometry. */
  async prewarmMaterials(): Promise<
    | { ok: false; reason: string }
    | { ok: true; graphWarm: Awaited<ReturnType<EngineSystems['render']['warmGraph']>> }
    | { ok: false; error: string }
    | undefined
  > {
    if (this._warmed) return;
    const render = this.ctx.peek('render');
    const renderer = render?.renderer;
    if (!renderer) return { ok: false, reason: 'no renderer' };

    const stage = new THREE.Group();
    const bombs = bombBatch(1);
    bombs.count = 1;
    stage.add(bomberMesh(), bombs);
    this.ctx.scene.add(stage);
    try {
      render.patchMaterials(stage);
      const graphWarm = await render.warmGraph();
      this._warmed = true;
      return { ok: true, graphWarm };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    } finally {
      // Meshes borrow shared geometry/materials; only detach the staging tree.
      stage.removeFromParent();
      bombs.dispose();
    }
  }

  /** Start a strike. No-op while one is already airborne. */
  callStrike(): boolean {
    if (this.active.length) return false;
    const bounds = this._world.bounds;

    // Street axis from spawn yaw; forward is (-sin(yaw), -cos(yaw)).
    const sp = this._world.spawn(0);
    const yaw = sp?.yaw ?? Math.atan2(-0.832, -0.832);
    const dx = -Math.sin(yaw);
    const dz = -Math.cos(yaw);

    const min = bounds.min;
    const max = bounds.max;
    const cx = (min.x + max.x) / 2;
    const cz = (min.z + max.z) / 2;
    // Project the map's half-extents: start and end are offsets from its centre,
    // not world coordinates (the range need not be centred on the origin).
    const halfSpan = ((max.x - min.x) * Math.abs(dx) + (max.z - min.z) * Math.abs(dz)) / 2;
    const startT = -halfSpan - LEAD;

    const lastDrop = Math.floor((2 * halfSpan + 1e-3) / CARPET.dropStep) * CARPET.dropStep;
    if (!Number.isFinite(lastDrop) || lastDrop < 0) return false;

    const start = new THREE.Vector3(cx + dx * startT, ALTITUDE, cz + dz * startT);
    const dir = new THREE.Vector3(dx, 0, dz);
    const plane = bomberMesh();
    plane.position.copy(start);
    plane.rotation.y = Math.atan2(-dx, -dz);
    plane.rotation.z = 0.05;
    const lines = lastDrop / CARPET.dropStep + 1;
    const batch = bombBatch(lines * CARPET.lateral.length);
    this.ctx.scene.add(plane, batch);

    const strike: Strike = {
      plane,
      start,
      dir,
      speed: CARPET.planeSpeed,
      travel: 0,
      lastDrop,
      dropIdx: 0,
      bombs: [],
      batch,
      engine: null,
    };
    this.active.push(strike);

    this.ctx.events.emit('radio:strike', { position: start });
    this._audio = this._audio ?? this.ctx.peek('audio');
    strike.engine = this._audio?.startAircraft(plane.position) ?? null;
    return true;
  }

  update(dt: number): void {
    if (!this.active.length) return;
    const physics = this._physics ?? (this._physics = this.ctx.peek('physics'));
    const audio = this._audio ?? (this._audio = this.ctx.peek('audio'));

    for (let i = this.active.length - 1; i >= 0; i--) {
      const s = this.active[i];
      s.travel += s.speed * dt;

      s.plane.position.copy(s.start).addScaledVector(s.dir, s.travel);
      s.plane.position.y = ALTITUDE;
      s.plane.rotation.z = 0.05 + Math.sin(s.travel * 0.11) * 0.035;

      const reached = Math.min(s.travel, s.lastDrop);
      while (s.dropIdx * CARPET.dropStep <= reached) {
        s.dropIdx++;
        for (const off of CARPET.lateral) this._dropBomb(s, off);
      }
      // Audio may still be loading on the gesture that launched the strike.
      // Attach at the current plane position once ready; never restart mid-flight.
      const airborne = s.travel < s.lastDrop + LEAD + 30;
      if (airborne) {
        if (!s.engine || s.engine.ended) s.engine = audio?.startAircraft(s.plane.position) ?? null;
        s.engine?.move(s.plane.position, dt <= 0);
      } else {
        // Bombs over missing ground may survive longer than the visible pass.
        // Their retirement must not keep/restart an aircraft loop off-map.
        s.engine?.stop();
        s.engine = null;
      }

      // Horizontal follow is derived from the bomber; only vy is integrated.
      for (let b = s.bombs.length - 1; b >= 0; b--) {
        const bomb = s.bombs[b];
        const p = bomb.position;
        bomb.age += dt;
        bomb.vy -= BOMB_FALL * dt;
        p.set(s.plane.position.x + bomb.lx, p.y + bomb.vy * dt, s.plane.position.z + bomb.lz);

        const gy = physics?.groundHeight(p.x, p.z, p.y + 2);
        if ((gy !== undefined && p.y <= gy) || bomb.age > BOMB_MAX_AGE) {
          const groundY = typeof gy === 'number' && Number.isFinite(gy) ? gy : p.y;
          this._detonate(bomb, groundY);
          s.batch.setMatrixAt(bomb.slot, HIDDEN);
          s.bombs.splice(b, 1);
        } else s.batch.setMatrixAt(bomb.slot, _matrix.makeTranslation(p));
      }
      s.batch.instanceMatrix.needsUpdate = true;

      if (!airborne && s.bombs.length === 0) {
        this._remove(s);
        this.active.splice(i, 1);
      }
    }
  }

  _dropBomb(s: Strike, lateral: number): void {
    const lx = -s.dir.z * lateral;
    const lz = s.dir.x * lateral;
    const position = new THREE.Vector3(
      s.plane.position.x + lx,
      s.plane.position.y,
      s.plane.position.z + lz
    );
    s.bombs.push({ slot: s.batch.count++, position, lx, lz, vy: 0, age: 0 });
  }

  _detonate(bomb: Bomb, groundY: number): void {
    bomb.position.y = groundY + CARPET.blastHeight;
    this.ctx.events.emit('explosion', {
      kind: 'bomb',
      position: bomb.position,
      radius: CARPET.radius,
      damage: CARPET.damage,
      source: this._player ?? (this._player = this.ctx.peek('player')),
    });
  }

  _remove(s: Strike): void {
    s.plane.removeFromParent();
    s.batch.removeFromParent();
    s.batch.dispose(); // Frees this strike's instance buffers; the model is shared.
  }

  clearStrike(): void {
    for (const s of this.active) {
      s.engine?.stop();
      this._remove(s);
    }
    this.active.length = 0;
  }

  dispose(): void {
    for (const off of this._off) off();
    this._off.length = 0;
    this.clearStrike();
    for (const geometry of Object.values(GEO)) geometry.dispose();
  }
}
