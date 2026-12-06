import {
  Fn,
  If,
  equirectUV,
  float,
  globalId,
  ivec2,
  renderGroup,
  texture,
  textureLoad,
  textureStore,
  uniform,
  vec3,
  vec4,
  wgslFn,
} from 'three/tsl';
import {
  DataTexture,
  FloatType,
  HalfFloatType,
  RedFormat,
  RGBAFormat,
  StorageTexture,
  Vector3,
  type ComputeNode,
  type Node,
  type Object3D,
} from 'three/webgpu';

import type { StaticWorld } from '../physics/bvh.ts';
import { MASK } from '../physics/surfaces.ts';
import type { SkySystem } from '../sky/index.ts';
import { RAYS, ROW, directions, type TraceSite } from './local-sky-rays.ts';
import { LocalSkyTrace } from './local-sky-trace.ts';
import type { SkyTransfer } from './sky-transfer.ts';

const CELLS = 6;
// One foreground site and one per soldier. Overflow uses baked air irradiance.
const CHARACTERS = 32;
const SITES = 1 + CHARACTERS;
const integrate = wgslFn(
  `fn integrateProbe(cell:u32,site:u32,hits:texture_2d<f32>,rays:texture_2d<f32>)->vec4f {
 var n=vec3f(0);n[cell/2u]=select(1.0,-1.0,cell%2u==1u);
 var sum=vec4f(0);var norm=0.0;
 for(var i=0u;i<${RAYS}u;i++){
  let w=max(0.0,dot(n,textureLoad(hits,vec2u(i,0),0).xyz));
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
  private readonly data = new Float32Array(ROW * (1 + 2 * SITES));
  private readonly hits = new DataTexture(this.data, RAYS, 1 + 2 * SITES, RGBAFormat, FloatType);
  private readonly indices = new Float32Array(SITES);
  private readonly dirtySites = new DataTexture(this.indices, SITES, 1, RedFormat, FloatType);
  private readonly rays = new StorageTexture(RAYS, SITES);
  private readonly atlas = new StorageTexture(CELLS, SITES);
  private readonly gather;
  private readonly integrate;
  private readonly traced = Array.from(
    { length: SITES },
    (): { p: Vector3; owner: number; sun: number } => ({
      p: new Vector3(Infinity, 0, 0),
      owner: -1,
      sun: -1,
    })
  );
  private readonly updated = new Uint8Array(SITES);
  private readonly slots = new Map<Object3D, number>();
  private readonly trace;
  private readonly eye;
  private readonly viewSite = uniform(-1, 'int').setGroup(renderGroup);
  private readonly point = new Vector3();
  private readonly offset = new Vector3();
  private readonly sunDir = new Vector3();
  private readonly lastSun = new Vector3();
  private sunRevision = 0;
  private nextCharacter = 0;

  constructor(field: SkyTransfer, sky: SkySystem) {
    this.rays.type = FloatType;
    this.atlas.type = HalfFloatType;
    this.rays.generateMipmaps = this.atlas.generateMipmaps = false;
    this.data.set(directions());
    this.eye = uniform(sky.ctx.camera.position).setGroup(renderGroup);
    this.trace = new LocalSkyTrace(sky.ctx.get('physics').staticWorld, (error): void =>
      sky.ctx.engine.fail('render', 'local skylight worker', error)
    );
    const env = texture(sky.envEquirect.texture),
      h = texture(this.hits),
      dirty = texture(this.dirtySites),
      i = globalId.x;
    const siteAt = (width: number): Node<'int'> =>
      textureLoad(dirty, ivec2(i.div(width).toInt(), 0)).x.toInt();
    this.gather = Fn((): void => {
      const site = siteAt(RAYS).toVar(),
        x = i.mod(RAYS).toInt(),
        row = site.mul(2).add(1),
        p = textureLoad(h, ivec2(x, row)),
        n = textureLoad(h, ivec2(x, row.add(1))),
        d = textureLoad(h, ivec2(x, 0)).xyz;
      const ambient = env.sample(equirectUV(d)).level(float(0)).rgb;
      If(p.w.lessThan(0), (): void => {
        const open = d.y.greaterThan(0);
        textureStore(
          this.rays,
          ivec2(x, site),
          vec4(open.select(ambient, vec3(0)), open.toFloat())
        );
      }).Else((): void => {
        const indirect = field.sample(p.xyz, n.xyz, ambient.mul(Math.PI)).rgb;
        const L = indirect.add(field.sun.mul(n.w)).mul(p.w.div(Math.PI));
        textureStore(this.rays, ivec2(x, site), vec4(L, 0));
      });
    })()
      .compute(RAYS)
      .setName('Gather local incident radiance');
    this.integrate = Fn((): void => {
      const site = siteAt(CELLS).toVar(),
        cell = i.mod(CELLS);
      textureStore(
        this.atlas,
        ivec2(cell.toInt(), site),
        integrate({ cell, site: site.toUint(), hits: h, rays: texture(this.rays) }).toVec4()
      );
    })()
      .compute(CELLS)
      .setName('Integrate local directional irradiance');
  }

  sample(
    position: Node<'vec3'>,
    n: Node<'vec3'>,
    air: (p: Node<'vec3'>) => Node<'vec4'>,
    subject?: 'view' | Object3D
  ): Node<'vec4'> {
    const view = subject === 'view',
      cube = texture(this.atlas);
    const site = view
      ? this.viewSite
      : uniform(-1, 'int').onObjectUpdate(({ object }): number => {
          const mesh = subject ?? object;
          return mesh ? (this.slots.get(mesh) ?? -1) : -1;
        });
    return Fn((): Node<'vec4'> => {
      const light = vec4().toVar();
      If(site.greaterThanEqual(0), (): void => {
        light.assign(probeLookup({ cube, site, n }).toVec4());
      }).Else((): void => {
        light.assign(air(view ? this.eye : position));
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
    view?.skyProbePosition(p);
    const dir =
      sky.sunLight.intensity > 0
        ? this.sunDir.copy(sky.sunLight.position).normalize()
        : this.sunDir.set(0, 0, 0);
    if (this.lastSun.distanceToSquared(dir) > 0.000002) {
      this.lastSun.copy(dir);
      this.sunRevision++;
    }

    this.updated.fill(0);
    const result = this.trace.take();
    if (result) {
      const { batch, rows } = result;
      for (const [k, { site, owner, x, y, z }] of batch.sites.entries()) {
        this.data.set(rows.subarray(2 * ROW * k, 2 * ROW * (k + 1)), ROW * (1 + 2 * site));
        const probe = this.traced[site];
        probe.p.set(x, y, z);
        probe.owner = owner;
        probe.sun = batch.sunRevision;
        this.updated[site] = 1;
      }
      this.hits.needsUpdate = true;
    }

    const requests: TraceSite[] = [],
      canTrace = this.trace.ready;
    let count = 0;
    const blocked = this.foregroundBlocked(w, camera, p);
    this.viewSite.value = !blocked && this.traced[0].p.distanceToSquared(p) < 0.18 ** 2 ? 0 : -1;
    if (canTrace && !blocked) this.plan(requests, 0, p, -1, 0.045);
    if (this.updated[0] || (dirty && Number.isFinite(this.traced[0].p.x)))
      this.indices[count++] = 0;

    const actors = ctx.peek('ai')?.agents ?? [],
      total = Math.min(actors.length, CHARACTERS),
      start = this.nextCharacter;
    this.slots.clear();
    let characterUpdated = false;
    // Refresh at most one character per frame, in round-robin order.
    for (let k = 0; k < total; k++) {
      const j = (start + k) % total,
        actor = actors[j],
        i = 1 + j;
      if (!actor.lodIrrelevant) {
        const chest = actor.animator.bonePos('Spine2', this.point),
          probe = this.traced[i];
        if (probe.owner === actor.id && probe.p.distanceToSquared(chest) < 0.45 ** 2)
          this.slots.set(actor.mesh, i);
        if (canTrace && !characterUpdated && this.plan(requests, i, chest, actor.id, 0.15)) {
          characterUpdated = true;
          this.nextCharacter = (j + 1) % total;
        }
      }
      if (this.updated[i] || (dirty && Number.isFinite(this.traced[i].p.x)))
        this.indices[count++] = i;
    }
    if (requests.length)
      this.trace.submit({
        sunRevision: this.sunRevision,
        sun: this.lastSun.toArray(),
        sites: requests,
      });
    if (!count) return;
    this.dirtySites.needsUpdate = true;
    this.gather.count = count * RAYS;
    this.integrate.count = count * CELLS;
    work.push(this.gather, this.integrate);
  }

  private plan(
    requests: TraceSite[],
    site: number,
    p: Vector3,
    owner: number,
    threshold: number
  ): boolean {
    const probe = this.traced[site];
    if (
      probe.owner === owner &&
      probe.sun === this.sunRevision &&
      probe.p.distanceToSquared(p) < threshold ** 2
    )
      return false;
    requests.push({ site, owner, x: p.x, y: p.y, z: p.z });
    return true;
  }

  private foregroundBlocked(w: StaticWorld, camera: Vector3, p: Vector3): boolean {
    const d = this.offset.subVectors(p, camera),
      length = d.length();
    if (length <= 0.001) return false;
    d.divideScalar(length);
    // The view pass can draw through scenery. Use the eye's air light there.
    return w.raycastAny(camera.x, camera.y, camera.z, d.x, d.y, d.z, length, MASK.SIGHT);
  }

  _settle(): Promise<void> {
    return this.trace.settle();
  }

  dispose(): void {
    this.trace.dispose();
    this.gather.dispose();
    this.integrate.dispose();
    this.hits.dispose();
    this.dirtySites.dispose();
    this.rays.dispose();
    this.atlas.dispose();
  }
}
