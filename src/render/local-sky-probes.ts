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
const PROBE_TAU = 0.1;
const PROBE_SETTLE_SECONDS = 0.8;
const PROBE_TELEPORT_SQ = 1 ** 2;
const VIEW_TRACE_THRESHOLD = 0.03;
const CHARACTER_TRACE_THRESHOLD = 0.15;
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
  private readonly prevCube = new StorageTexture(CELLS, SITES);
  private readonly alphas = new Float32Array(SITES);
  private readonly alphaAttr = new StorageBufferAttribute(this.alphas, 1);
  private readonly gather;
  private readonly integrate;
  private readonly saveCube;
  private readonly traced = Array.from(
    { length: SITES },
    (): {
      p: Vector3;
      lastP: Vector3;
      actor: AiActor | null;
      sun: number;
      usable: boolean;
      settling: number;
      justTraced: boolean;
    } => ({
      p: new Vector3(Infinity, 0, 0),
      lastP: new Vector3(Infinity, 0, 0),
      actor: null,
      sun: -1,
      usable: false,
      settling: 0,
      justTraced: false,
    })
  );
  private readonly slots = new Map<Object3D, number>();
  private readonly free = Array.from({ length: CHARACTERS }, (_, i): number => CHARACTERS - i);
  private readonly trace;
  private readonly viewSite = uniform(-1, 'int').setGroup(renderGroup);
  private readonly viewFallback = uniform(new Vector3()).setGroup(renderGroup);
  private lastTime = NaN;
  private readonly resultPoint = new Vector3();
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
    this.rays.type = this.cube.type = this.prevCube.type = FloatType;
    this.rays.generateMipmaps = this.cube.generateMipmaps = this.prevCube.generateMipmaps = false;
    this.data.set(directions());
    this.hits.type = FloatType;
    this.hits.addLayerUpdate(0);
    this.trace = new LocalSkyTrace(sky.ctx.get('physics').staticWorld, (error): void =>
      sky.ctx.engine.fail('render', 'local skylight worker', error)
    );
    const env = texture(sky.envEquirect.texture),
      h = texture(this.hits),
      rays = texture(this.rays),
      cube = texture(this.cube),
      prevCube = texture(this.prevCube),
      alphas = storage(this.alphaAttr, 'float', SITES).toReadOnly(),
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
        alpha = alphas.element(site);
      If(alpha.greaterThan(0), (): void => {
        const texel = ivec2(cell.toInt(), site),
          prev = textureLoad(prevCube, texel),
          next = integrate({ cell, site: site.toUint(), hits: h, rays }).toVec4(),
          out = alpha.greaterThanEqual(1).select(next, mix(prev, next, alpha));
        textureStore(this.cube, texel, out);
      });
    })()
      .compute(SITES * CELLS)
      .setName('Integrate local directional irradiance');
    this.saveCube = Fn((): void => {
      const site = i.div(CELLS).toInt(),
        cell = i.mod(CELLS);
      If(alphas.element(site).greaterThan(0), (): void => {
        const texel = ivec2(cell.toInt(), site);
        textureStore(this.prevCube, texel, textureLoad(cube, texel));
      });
    })()
      .compute(SITES * CELLS)
      .setName('Store local directional irradiance');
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
      w = ctx.get('physics').staticWorld,
      camera = ctx.camera.position;

    const now = ctx.time.elapsed;
    const dt = Number.isFinite(this.lastTime) ? Math.max(0, now - this.lastTime) : 0;
    this.lastTime = now;

    const dir =
      sky.sunLight.intensity > 0
        ? this.sunDir.copy(sky.sunLight.position).normalize()
        : this.sunDir.set(0, 0, 0);
    if (this.lastSun.distanceToSquared(dir) > 0.000002) {
      this.lastSun.copy(dir);
      this.sunRevision++;
    }

    for (let i = 1; i < SITES; i++) {
      const probe = this.traced[i],
        actor = probe.actor;
      if (!actor || actor.group.parent) continue;
      this.slots.delete(actor.mesh);
      probe.actor = null;
      this.resetSite(probe);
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

    // Advance every active site's current position and reset its EMA only on a
    // teleport (~1 m) or solid-wall crossing.
    const view = ctx.peek('weapons')?.viewmodel,
      p = this.point.copy(camera);
    view?.skyProbePosition(p).lerp(camera, 0.5);
    this.clampForeground(w, camera, p);
    this.viewFallback.value.copy(p);
    this.advanceSite(w, this.traced[0], p);

    for (let i = 1; i < SITES; i++) {
      const probe = this.traced[i],
        actor = probe.actor;
      if (!actor || actor.lodIrrelevant) {
        this.resetSite(probe);
        continue;
      }
      this.advanceSite(w, probe, actor.animator.bonePos('Spine2', this.point));
    }

    const trace = this.trace,
      batch = trace.batch,
      ready = trace.ready;
    if (trace.take()) {
      const { rows, sites } = batch;
      for (let k = 0; k < batch.count; k++) {
        const { site, owner, x, y, z } = sites[k],
          probe = this.traced[site],
          sample = this.resultPoint.set(x, y, z);
        if (site === 0) {
          if (!this.reachable(w, probe.lastP, sample) || this.segmentHits(w, camera, sample))
            continue;
        } else if (probe.actor?.id !== owner || !this.reachable(w, probe.lastP, sample)) continue;
        this.hits.addLayerUpdate(1 + site);
        const dst = 2 * ROW * (1 + site),
          src = 2 * ROW * k;
        for (let j = 0; j < 2 * ROW; j++) this.data[dst + j] = rows[src + j];
        probe.p.set(x, y, z);
        probe.sun = batch.sunRevision;
        probe.justTraced = true;
      }
    }

    if (ready) {
      batch.count = 0;
      this.plan(0, this.traced[0].lastP, VIEW_TRACE_THRESHOLD);
    }
    let scheduled = false;
    const start = this.nextCharacter;
    for (let k = 0; k < CHARACTERS; k++) {
      const i = 1 + ((start + k) % CHARACTERS),
        probe = this.traced[i];
      if (!probe.actor || probe.actor.lodIrrelevant) continue;
      if (ready && !scheduled && this.plan(i, probe.lastP, CHARACTER_TRACE_THRESHOLD)) {
        scheduled = true;
        this.nextCharacter = i % CHARACTERS;
      }
    }
    if (ready && batch.count) {
      batch.sunRevision = this.sunRevision;
      this.lastSun.toArray(batch.sun);
      trace.submit();
    }

    let anyBlend = false;
    for (let i = 0; i < SITES; i++) {
      const probe = this.traced[i],
        hadCube = probe.usable;
      if (probe.justTraced) probe.usable = true;
      let alpha = 0;
      if (probe.usable) {
        if (probe.justTraced || dirty) probe.settling = PROBE_SETTLE_SECONDS;
        if (!hadCube || (dirty && dt === 0)) {
          alpha = 1;
          probe.settling = 0;
        } else if (probe.settling > 0 && dt > 0) {
          probe.settling = Math.max(0, probe.settling - dt);
          alpha = probe.settling === 0 ? 1 : 1 - Math.exp(-dt / PROBE_TAU);
        }
      }
      this.alphas[i] = alpha;
      if (alpha > 0) anyBlend = true;
    }
    this.viewSite.value = this.traced[0].usable ? 0 : -1;

    const changed = this.hits.layerUpdates.size > 0;
    if (changed) this.hits.needsUpdate = true;
    if (changed || dirty) work.push(this.gather);
    if (anyBlend) {
      this.alphaAttr.needsUpdate = true;
      work.push(this.integrate, this.saveCube);
    }
  }

  private resetSite(probe: (typeof this.traced)[number]): void {
    probe.p.x = Infinity;
    probe.lastP.x = Infinity;
    probe.usable = false;
    probe.settling = 0;
    probe.justTraced = false;
  }

  private advanceSite(w: StaticWorld, probe: (typeof this.traced)[number], pos: Vector3): void {
    probe.justTraced = false;
    if (!this.reachable(w, probe.lastP, pos)) {
      probe.p.x = Infinity;
      probe.usable = false;
      probe.settling = 0;
    }
    probe.lastP.copy(pos);
  }

  private reachable(w: StaticWorld, from: Vector3, to: Vector3): boolean {
    return from.distanceToSquared(to) < PROBE_TELEPORT_SQ && !this.segmentHits(w, from, to);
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

  private segmentHits(w: StaticWorld, from: Vector3, to: Vector3): boolean {
    const d = this.offset.subVectors(to, from),
      length = d.length();
    if (length <= 0.000001) return false;
    d.divideScalar(length);
    return w.raycast(from.x, from.y, from.z, d.x, d.y, d.z, length, MASK.SIGHT, this.hit);
  }

  private clampForeground(w: StaticWorld, camera: Vector3, p: Vector3): void {
    if (this.segmentHits(w, camera, p))
      p.copy(camera).addScaledVector(this.offset, Math.max(0, this.hit.t - 0.02));
  }

  _settle(): Promise<void> {
    return this.trace.settle();
  }

  dispose(): void {
    this.trace.dispose();
    this.gather.dispose();
    this.integrate.dispose();
    this.saveCube.dispose();
    this.hits.dispose();
    this.rays.dispose();
    this.cube.dispose();
    this.prevCube.dispose();
  }
}
