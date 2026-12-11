import {
  Fn,
  If,
  equirectUV,
  float,
  globalId,
  ivec2,
  mix,
  renderGroup,
  storage,
  texture,
  textureLoad,
  textureStore,
  uniform,
  vec4,
  wgslFn,
} from 'three/tsl';
import {
  DataArrayTexture,
  FloatType,
  HalfFloatType,
  StorageBufferAttribute,
  StorageTexture,
  Vector3,
  type ComputeNode,
  type Node,
  type Object3D,
} from 'three/webgpu';

import type { AiActor } from '../ai/index.ts';
import type { StaticWorld } from '../physics/bvh.ts';
import { makeHitRecord } from '../physics/math.ts';
import { MASK } from '../physics/surfaces.ts';
import type { SkySystem } from '../sky/index.ts';
import { RAYS, ROW, directions } from './local-sky-rays.ts';
import { LocalSkyTrace } from './local-sky-trace.ts';
import type { SkyTransfer } from './sky-transfer.ts';

const CELLS = 6;
// One foreground site and one per soldier. Overflow uses baked air irradiance.
const CHARACTERS = 32;
const SITES = 1 + CHARACTERS;
// The foreground cube eases toward each new trace or lighting change; after 8
// time constants it lands exactly on the target and stops dispatching.
const VIEW_TAU = 0.1;
const VIEW_SETTLE = 8 * VIEW_TAU;
// A longer step between frames is a teleport, not motion.
const VIEW_JUMP_SQ = 1 ** 2;
const integrate = wgslFn(
  `fn integrateProbe(cell:u32,site:u32,hits:texture_2d_array<f32>,rays:texture_2d<f32>)->vec4f {
 var n=vec3f(0);n[cell/2u]=select(1.0,-1.0,cell%2u==1u);
 var sum=vec4f(0);var norm=0.0;
 for(var i=0u;i<${RAYS}u;i++){
  let w=max(0.0,dot(n,textureLoad(hits,vec2u(i,0),0,0).xyz));
  sum+=w*textureLoad(rays,vec2u(i,site),0);norm+=w;
 }
 return (sum/norm)*vec4f(3.14159265,3.14159265,3.14159265,1);
}`
);
const probeLookup = wgslFn(`fn localProbe(cube:texture_2d<f32>,site:i32,n:vec3f)->vec4f {
 var E=vec4f(0);
 for(var j=0;j<3;j++) {
  E+=n[j]*n[j]*textureLoad(cube,vec2i(2*j+select(0,1,n[j]<0.0),site),0);
 }
 return E;
}`);

/** Small, world-aligned incident-light gathers at moving receivers. A probe
 * traces only the first segment; the baked static field supplies later bounces. */
export class LocalSkyProbes {
  // Layer zero holds the shared directions; each subsequent layer holds both rows of a site.
  private readonly data = new Float32Array(2 * ROW * (1 + SITES));
  private readonly hits = new DataArrayTexture(this.data, RAYS, 2, 1 + SITES);
  private readonly rays = new StorageTexture(RAYS, SITES);
  private readonly cube = new StorageTexture(CELLS, SITES);
  // Full-precision copy of the cube that the foreground blend reads back.
  private readonly history = new StorageBufferAttribute(new Float32Array(4 * CELLS * SITES), 4);
  private readonly gather;
  private readonly integrate;
  private readonly traced = Array.from(
    { length: SITES },
    (): { p: Vector3; actor: AiActor | null; sun: number; usable: boolean } => ({
      p: new Vector3(Infinity, 0, 0),
      actor: null,
      sun: -1,
      usable: false,
    })
  );
  private readonly slots = new Map<Object3D, number>();
  private readonly free = Array.from({ length: CHARACTERS }, (_, i): number => CHARACTERS - i);
  private readonly trace;
  private readonly viewSite = uniform(-1, 'int').setGroup(renderGroup);
  private readonly viewFallback = uniform(new Vector3()).setGroup(renderGroup);
  private readonly viewAlpha = uniform(1);
  private readonly viewFrom = new Vector3(Infinity, 0, 0);
  private viewSettle = 0;
  private lastTime = 0;
  // Character cubes refresh only with new rays, as before.
  private readonly refresh = uniform(1);
  private readonly origin = new Vector3();
  private readonly point = new Vector3();
  private readonly offset = new Vector3();
  private readonly hit = makeHitRecord();
  private readonly sunDir = new Vector3();
  private readonly lastSun = new Vector3();
  private sunRevision = 0;
  private nextCharacter = 0;

  constructor(
    private readonly field: SkyTransfer,
    sky: SkySystem
  ) {
    this.rays.type = FloatType;
    this.cube.type = HalfFloatType;
    this.rays.generateMipmaps = this.cube.generateMipmaps = false;
    this.data.set(directions());
    this.hits.type = FloatType;
    this.hits.addLayerUpdate(0);
    this.trace = new LocalSkyTrace(sky.ctx.get('physics').staticWorld, (error): void =>
      sky.ctx.engine.fail('render', 'local skylight worker', error)
    );
    const env = texture(sky.envEquirect.texture),
      h = texture(this.hits),
      history = storage(this.history, 'vec4', CELLS * SITES),
      i = globalId.x;
    this.gather = Fn((): void => {
      const site = i.div(RAYS).toInt(),
        x = i.mod(RAYS).toInt(),
        layer = site.add(1),
        p = textureLoad(h, ivec2(x, 0)).depth(layer),
        n = textureLoad(h, ivec2(x, 1)).depth(layer),
        d = textureLoad(h, ivec2(x, 0)).depth(float(0)).xyz;
      const ambient = env.sample(equirectUV(d)).level(float(0)).rgb,
        light = vec4().toVar();
      If(p.w.lessThan(0), (): void => {
        If(d.y.greaterThan(0), (): void => {
          light.assign(vec4(ambient, 1));
        });
      }).ElseIf(p.w.greaterThan(0), (): void => {
        const indirect = field.sample(p.xyz, n.xyz, ambient.mul(Math.PI)).rgb;
        const L = indirect.add(field.sun.mul(n.w)).mul(p.w.div(Math.PI));
        light.assign(vec4(L, 0));
      });
      textureStore(this.rays, ivec2(x, site), light);
    })()
      .compute(SITES * RAYS)
      .setName('Gather local incident radiance');
    this.integrate = Fn((): void => {
      const site = i.div(CELLS).toInt(),
        cell = i.mod(CELLS),
        alpha = site.equal(0).select(this.viewAlpha, this.refresh);
      If(alpha.greaterThan(0), (): void => {
        const next = integrate({ cell, site: site.toUint(), hits: h, rays: texture(this.rays) }),
          out = mix(history.element(i), next.toVec4(), alpha);
        history.element(i).assign(out);
        textureStore(this.cube, ivec2(cell.toInt(), site), out);
      });
    })()
      .compute(SITES * CELLS)
      .setName('Integrate local directional irradiance');
  }

  sample(
    position: Node<'vec3'>,
    n: Node<'vec3'>,
    ambient: Node<'vec3'>,
    subject?: 'view' | Object3D
  ): Node<'vec4'> {
    const cube = texture(this.cube);
    const site =
      subject === 'view'
        ? this.viewSite
        : uniform(-1, 'int').onObjectUpdate(({ object }): number => {
            const mesh = subject ?? object;
            const slot = mesh && this.slots.get(mesh);
            return typeof slot === 'number' && this.traced[slot].usable ? slot : -1;
          });
    return Fn((): Node<'vec4'> => {
      const light = vec4().toVar();
      If(site.greaterThanEqual(0), (): void => {
        light.assign(probeLookup({ cube, site, n }).toVec4());
      }).Else((): void => {
        light.assign(
          this.field.sampleAir(subject === 'view' ? this.viewFallback : position, n, ambient)
        );
      });
      return light;
    })();
  }

  prepare(work: ComputeNode[], sky: SkySystem, dirty: boolean): void {
    const { ctx } = sky,
      w = ctx.get('physics').staticWorld;
    const camera = ctx.camera.position,
      view = ctx.peek('weapons')?.viewmodel,
      p = this.point.copy(camera);
    view?.skyProbePosition(p).lerp(camera, 0.5);
    this.clampForeground(w, camera, p);
    this.viewFallback.value.copy(p);
    // Elapsed rather than time.dt, so out-of-frame updates (lux meter) don't advance the blend.
    const now = ctx.time.elapsed,
      dt = Math.max(0, now - this.lastTime);
    this.lastTime = now;
    // A teleport or a step through solid geometry breaks continuity: drop the
    // foreground cube and snap to the next trace.
    const foreground = this.traced[0];
    if (!this.reachable(w, this.viewFrom, p)) foreground.p.x = Infinity;
    this.viewFrom.copy(p);
    let snap = false,
      relit = dirty;
    if (dirty) this.viewSettle = VIEW_SETTLE;
    const dir =
      sky.sunLight.intensity > 0
        ? this.sunDir.copy(sky.sunLight.position).normalize()
        : this.sunDir.set(0, 0, 0);
    if (this.lastSun.distanceToSquared(dir) > 0.000002) {
      this.lastSun.copy(dir);
      this.sunRevision++;
    }

    const trace = this.trace,
      batch = trace.batch,
      ready = trace.ready;
    if (trace.take()) {
      const { rows, sites } = batch;
      for (let k = 0; k < batch.count; k++) {
        const { site, owner, x, y, z } = sites[k],
          probe = this.traced[site];
        if (site === 0) {
          // Skip results traced a teleport away or now hidden from the eye.
          const origin = this.origin.set(x, y, z);
          if (origin.distanceToSquared(p) >= VIEW_JUMP_SQ || this.segmentHits(w, camera, origin))
            continue;
          if (!Number.isFinite(probe.p.x)) snap = true;
          else {
            this.viewSettle = VIEW_SETTLE;
            if (!sites[k].primary) relit = true; // Same origin, new sun.
          }
        } else if (probe.actor?.id !== owner) continue;
        this.hits.addLayerUpdate(1 + site);
        const dst = 2 * ROW * (1 + site),
          src = 2 * ROW * k;
        for (let j = 0; j < 2 * ROW; j++) this.data[dst + j] = rows[src + j];
        probe.p.set(x, y, z);
        probe.sun = batch.sunRevision;
      }
    }

    for (let i = 1; i < SITES; i++) {
      const probe = this.traced[i],
        actor = probe.actor;
      if (!actor || actor.group.parent) continue;
      this.slots.delete(actor.mesh);
      probe.actor = null;
      probe.p.x = Infinity;
      probe.usable = false;
      this.free.push(i);
      this.data.fill(0, 2 * ROW * (1 + i), 2 * ROW * (2 + i));
      this.hits.addLayerUpdate(1 + i);
    }
    const actors = ctx.peek('ai')?.agents;
    if (actors)
      for (let i = 0; i < actors.length && this.free.length; i++) {
        const actor = actors[i];
        if (actor.lodIrrelevant || this.slots.has(actor.mesh)) continue;
        const slot = this.free.pop()!;
        this.traced[slot].actor = actor;
        this.slots.set(actor.mesh, slot);
      }

    this.viewSite.value = Number.isFinite(foreground.p.x) ? 0 : -1;
    if (ready) {
      batch.count = 0;
      this.plan(0, p, 0.045);
    }
    let scheduled = false;
    const start = this.nextCharacter;
    for (let k = 0; k < CHARACTERS; k++) {
      const i = 1 + ((start + k) % CHARACTERS),
        probe = this.traced[i],
        actor = probe.actor;
      if (!actor || actor.lodIrrelevant) {
        probe.usable = false;
        continue;
      }
      const chest = actor.animator.bonePos('Spine2', this.point);
      probe.usable = probe.p.distanceToSquared(chest) < 0.45 ** 2;
      if (ready && !scheduled && this.plan(i, chest, 0.15)) {
        scheduled = true;
        this.nextCharacter = i % CHARACTERS;
      }
    }
    if (ready && batch.count) {
      batch.sunRevision = this.sunRevision;
      this.lastSun.toArray(batch.sun);
      trace.submit();
    }
    // Ease with elapsed time. Frozen time (briefing, pause, lux meter) freezes
    // motion but not lighting, so an hour change still lands on the weapon.
    let alpha = 0;
    if (snap || (relit && dt === 0)) {
      alpha = 1;
      this.viewSettle = 0;
    } else if (this.viewSettle > 0 && dt > 0) {
      this.viewSettle = Math.max(0, this.viewSettle - dt);
      alpha = this.viewSettle === 0 ? 1 : 1 - Math.exp(-dt / VIEW_TAU);
    }
    this.viewAlpha.value = alpha;
    const changed = this.hits.layerUpdates.size > 0;
    if (changed) this.hits.needsUpdate = true;
    this.refresh.value = changed || dirty ? 1 : 0;
    if (changed || dirty) work.push(this.gather);
    if (changed || dirty || alpha > 0) work.push(this.integrate);
  }

  private reachable(w: StaticWorld, from: Vector3, to: Vector3): boolean {
    return from.distanceToSquared(to) < VIEW_JUMP_SQ && !this.segmentHits(w, from, to);
  }

  private segmentHits(w: StaticWorld, from: Vector3, to: Vector3): boolean {
    const d = this.offset.subVectors(to, from),
      length = d.length();
    if (length <= 0.000001) return false;
    d.divideScalar(length);
    return w.raycastAny(from.x, from.y, from.z, d.x, d.y, d.z, length, MASK.SIGHT);
  }

  private plan(site: number, p: Vector3, threshold: number): boolean {
    const probe = this.traced[site],
      primary = probe.p.distanceToSquared(p) >= threshold ** 2;
    if (!primary && probe.sun === this.sunRevision) return false;
    const batch = this.trace.batch,
      k = batch.count++,
      request = batch.sites[k];
    request.site = site;
    request.owner = probe.actor?.id ?? -1;
    request.primary = primary;
    if (!primary) {
      // Relight the accepted intersections in place on the transferred rows.
      const dst = 2 * ROW * k,
        src = 2 * ROW * (1 + site);
      for (let j = 0; j < 2 * ROW; j++) batch.rows[dst + j] = this.data[src + j];
      p = probe.p;
    }
    request.x = p.x;
    request.y = p.y;
    request.z = p.z;
    return true;
  }

  private clampForeground(w: StaticWorld, camera: Vector3, p: Vector3): void {
    const d = this.offset.subVectors(p, camera),
      length = d.length();
    if (length <= 0.001) return;
    d.divideScalar(length);
    if (w.raycast(camera.x, camera.y, camera.z, d.x, d.y, d.z, length, MASK.SIGHT, this.hit))
      p.copy(camera).addScaledVector(d, Math.max(0, this.hit.t - 0.02));
  }

  _settle(): Promise<void> {
    return this.trace.settle();
  }

  dispose(): void {
    this.trace.dispose();
    this.gather.dispose();
    this.integrate.dispose();
    this.hits.dispose();
    this.rays.dispose();
    this.cube.dispose();
  }
}
