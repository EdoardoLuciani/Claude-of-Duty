import {
  Fn,
  If,
  equirectUV,
  float,
  globalId,
  int,
  ivec2,
  renderGroup,
  texture,
  textureLoad,
  textureStore,
  uniform,
  vec3,
  vec4,
  wgsl,
  wgslFn,
} from 'three/tsl';
import {
  DataTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  RedFormat,
  RGBAFormat,
  StorageTexture,
  Vector3,
  type ComputeNode,
  type Node,
  type Object3D,
} from 'three/webgpu';

import type { StaticWorld } from '../physics/bvh.ts';
import { makeHitRecord } from '../physics/math.ts';
import { MASK } from '../physics/surfaces.ts';
import type { SkySystem } from '../sky/index.ts';
import { RAYS, ROW, directions, type TraceSite } from './local-sky-rays.ts';
import { LocalSkyTrace } from './local-sky-trace.ts';
import type { SkyTransfer } from './sky-transfer.ts';

const HIT_WIDTH = RAYS + 1;
const SIDE = 9;
// One segment for the foreground and each soldier. Extra actors (e.g. old
// corpses surviving into a new wave) can still use the baked air volume.
const CHARACTERS = 32;
const SITES = 2 * (1 + CHARACTERS);
const CELLS = SIDE * SIDE;

const octSign = wgsl(
  'fn octSign(p:vec2f)->vec2f { return select(vec2f(-1),vec2f(1),p>=vec2f(0)); }'
);
const integrate = wgslFn(
  `fn integrateProbe(cell:u32,site:u32,hits:texture_2d<f32>,rays:texture_2d<f32>)->vec4f {
 let xy=vec2f(vec2u(cell%${SIDE}u,cell/${SIDE}u))*${2 / (SIDE - 1)}-1;
 let z=1-abs(xy.x)-abs(xy.y);
 let n=normalize(vec3f(select((1-abs(xy.yx))*octSign(xy),xy,z>=0),z));
 var sum=vec4f(0);var norm=0.0;
 let samples=u32(textureLoad(hits,vec2u(${RAYS},1u+2u*site),0).x);
 for(var i=0u;i<samples;i++){
  let w=max(0.0,dot(n,textureLoad(hits,vec2u(i,0),0).xyz));
  sum+=w*textureLoad(rays,vec2u(i,site),0);norm+=w;
 }
 return (sum/norm)*vec4f(3.14159265,3.14159265,3.14159265,1);
}`,
  [octSign]
);
const lookup = wgslFn(
  `fn localSegment(atlas:texture_2d<f32>,s:sampler,site:i32,p:vec3f,n:vec3f,a:vec3f,b:vec3f)->vec4f {
 let v=b-a;
 let t=clamp(dot(p-a,v)/max(0.0001,dot(v,v)),0,1);
 let q=n/(abs(n.x)+abs(n.y)+abs(n.z));
 let xy=select((1-abs(q.yx))*octSign(q.xy),q.xy,q.z>=0);
 let uv=(xy*.5+.5)*${SIDE - 1}.0+.5;
 let dims=vec2f(textureDimensions(atlas));
 let c=(uv+vec2f(0,f32(site)*${SIDE}.0))/dims;
 return mix(textureSampleLevel(atlas,s,c,0),textureSampleLevel(atlas,s,c+vec2f(0,${SIDE}.0/dims.y),0),t);
}`,
  [octSign]
);

/** Small, world-aligned incident-light gathers at moving receivers. A probe
 * traces only the first segment; the baked static field supplies later bounces. */
export class LocalSkyProbes {
  private readonly data = new Float32Array(4 * HIT_WIDTH * (1 + 2 * SITES));
  private readonly hits = new DataTexture(
    this.data,
    HIT_WIDTH,
    1 + 2 * SITES,
    RGBAFormat,
    FloatType
  );
  private readonly indices = new Float32Array(SITES);
  private readonly dirtySites = new DataTexture(this.indices, SITES, 1, RedFormat, FloatType);
  private readonly rays = new StorageTexture(RAYS, SITES);
  private readonly atlas = new StorageTexture(SIDE, SIDE * SITES);
  private readonly gather;
  private readonly integrate;
  private readonly anchors = Array.from({ length: SITES }, (): Vector3 => new Vector3());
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
  private readonly viewReady = uniform(0, 'int').setGroup(renderGroup);
  private readonly point = new Vector3();
  private readonly offset = new Vector3();
  private readonly sunDir = new Vector3();
  private readonly lastSun = new Vector3();
  private version = -1;
  private beam = false;
  private sunRevision = 0;
  private nextView = 0;
  private nextCharacter = 0;
  private readonly hit = makeHitRecord();

  constructor(field: SkyTransfer, sky: SkySystem) {
    this.rays.type = FloatType;
    this.atlas.type = HalfFloatType;
    this.atlas.minFilter = this.atlas.magFilter = LinearFilter;
    this.rays.generateMipmaps = this.atlas.generateMipmaps = false;
    this.data.set(directions());
    this.eye = uniform(sky.ctx.camera.position).setGroup(renderGroup);
    this.trace = new LocalSkyTrace(sky.ctx.peek('physics')?.staticWorld, (error): void =>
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
      If(x.lessThan(textureLoad(h, ivec2(RAYS, row)).x.toInt()), (): void => {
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
      });
    })()
      .compute(RAYS)
      .setName('Gather local incident radiance');
    this.integrate = Fn((): void => {
      const site = siteAt(CELLS).toVar(),
        cell = i.mod(CELLS);
      textureStore(
        this.atlas,
        ivec2(cell.mod(SIDE).toInt(), cell.div(SIDE).toInt().add(site.mul(SIDE))),
        integrate({ cell, site: site.toUint(), hits: h, rays: texture(this.rays) }).toVec4()
      );
    })()
      .compute(CELLS)
      .setName('Integrate local directional irradiance');
  }

  private sample(
    site: Node<'int'>,
    p: Node<'vec3'>,
    n: Node<'vec3'>,
    a: Node<'vec3'>,
    b: Node<'vec3'>
  ): Node<'vec4'> {
    const atlas = texture(this.atlas);
    return lookup({ atlas, s: atlas, site, p, n, a, b }).toVec4();
  }

  sampleView(
    p: Node<'vec3'>,
    n: Node<'vec3'>,
    fallback: (eye: Node<'vec3'>) => Node<'vec4'>
  ): Node<'vec4'> {
    return this.withFallback(
      this.viewReady.notEqual(0),
      (): Node<'vec4'> =>
        this.sample(
          int(0),
          p,
          n,
          uniform(this.anchors[0]).setGroup(renderGroup),
          uniform(this.anchors[1]).setGroup(renderGroup)
        ),
      (): Node<'vec4'> => fallback(this.eye)
    );
  }

  sampleCharacter(
    p: Node<'vec3'>,
    n: Node<'vec3'>,
    fallback: () => Node<'vec4'>,
    subject?: Object3D
  ): Node<'vec4'> {
    const index = (object: Object3D | null): number => {
      const mesh = subject ?? object;
      return mesh ? (this.slots.get(mesh) ?? -1) : -1;
    };
    const site = uniform(-1, 'int').onObjectUpdate(({ object }): number => index(object));
    const a = uniform(new Vector3()).onObjectUpdate(
      ({ object }): Vector3 => this.anchors[index(object)] ?? this.anchors[0]
    );
    const b = uniform(new Vector3()).onObjectUpdate(
      ({ object }): Vector3 => this.anchors[index(object) + 1]
    );
    return this.withFallback(
      site.greaterThanEqual(0),
      (): Node<'vec4'> => this.sample(site, p, n, a, b),
      fallback
    );
  }

  private withFallback(
    valid: Node<'bool'>,
    local: () => Node<'vec4'>,
    fallback: () => Node<'vec4'>
  ): Node<'vec4'> {
    return Fn((): Node<'vec4'> => {
      const light = vec4().toVar();
      If(valid, (): void => {
        light.assign(local());
      }).Else((): void => {
        light.assign(fallback());
      });
      return light;
    })();
  }

  prepare(work: ComputeNode[], sky: SkySystem, dirty: boolean): void {
    const { ctx } = sky,
      w = ctx.peek('physics')?.staticWorld;
    if (!w) return;
    const camera = ctx.camera.position,
      view = ctx.peek('weapons')?.viewmodel,
      a = this.anchors[0],
      b = this.anchors[1];
    a.copy(camera);
    b.copy(camera);
    view?.skyProbeSegment(a, b);

    const beam = sky.sunLight.intensity > 0;
    const dir = this.sunDir.copy(sky.sunLight.position).normalize();
    if (beam !== this.beam || (beam && this.lastSun.dot(dir) < 0.999999)) {
      this.lastSun.copy(dir);
      this.sunRevision++;
    }
    this.beam = beam;
    if (this.version !== w.version) {
      this.version = w.version;
      for (const probe of this.traced) probe.p.x = Infinity;
    }

    this.trace.sync(w);
    this.updated.fill(0);
    const result = this.trace.take();
    if (result?.batch.version === this.version) {
      const { batch, rows } = result;
      for (const [k, { site, owner, x, y, z, moved }] of batch.sites.entries()) {
        this.data.set(rows.subarray(2 * ROW * k, 2 * ROW * (k + 1)), ROW * (1 + 2 * site));
        const probe = this.traced[site];
        if (moved) probe.p.set(x, y, z);
        probe.owner = owner;
        probe.sun = batch.sunRevision;
        this.updated[site] = 1;
      }
      this.hits.needsUpdate = true;
    }

    const requests: TraceSite[] = [],
      canTrace = this.trace.ready(this.version);
    let count = 0,
      viewReady = true;
    for (let k = 0; k < 2; k++) {
      const i = this.nextView ^ k;
      const p = this.point.copy(this.anchors[i]);
      const clipped = this.clipForeground(w, camera, p);
      // A gather in flight can follow ordinary motion for a frame or two.
      // Near a blocker, prefer the eye fallback to a result from the far side.
      const distance = this.traced[i].p.distanceToSquared(p);
      viewReady &&= distance < (clipped ? 0.039 : 0.18) ** 2;
      if (canTrace) this.plan(requests, i, p, -1, clipped ? 0.03 : requests.length ? 0.15 : 0.045);
      if (this.updated[i] || (dirty && Number.isFinite(this.traced[i].p.x)))
        this.indices[count++] = i;
    }
    this.viewReady.value = Number(viewReady);
    if (canTrace) this.nextView ^= 1;

    const actors = ctx.peek('ai')?.agents ?? [],
      total = Math.min(actors.length, CHARACTERS),
      start = this.nextCharacter;
    this.slots.clear();
    let characterUpdated = false;
    // Refresh at most one character pair per frame, in round-robin order.
    // Relighting retained hits is separate. Invalid pairs use the air volume.
    for (let k = 0; k < total; k++) {
      const j = (start + k) % total,
        actor = actors[j],
        i = 2 * (1 + j);
      if (!actor.lodIrrelevant) {
        const low = this.anchors[i],
          high = this.anchors[i + 1];
        actor.animator.bonePos('LegR', low);
        low.lerp(actor.animator.bonePos('LegL', this.point), 0.5);
        actor.animator.bonePos('Head', high);
        const a = this.traced[i],
          b = this.traced[i + 1],
          owner = actor.id;
        if (
          a.owner === owner &&
          b.owner === owner &&
          Math.max(a.p.distanceToSquared(low), b.p.distanceToSquared(high)) < 0.45 ** 2
        )
          this.slots.set(actor.mesh, i);
        if (canTrace && !characterUpdated) {
          const before = requests.length;
          this.plan(requests, i, low, owner, 0.15);
          this.plan(requests, i + 1, high, owner, 0.15);
          if (requests.length > before) {
            characterUpdated = true;
            this.nextCharacter = (j + 1) % total;
          }
        }
      }
      for (let k = i; k < i + 2; k++)
        if (this.updated[k] || (dirty && Number.isFinite(this.traced[k].p.x)))
          this.indices[count++] = k;
    }
    if (requests.length)
      this.trace.submit({
        type: 'trace',
        version: this.version,
        sunRevision: this.sunRevision,
        sun: this.lastSun.toArray(),
        beam,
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
  ): void {
    const probe = this.traced[site];
    const moved = owner !== probe.owner || probe.p.distanceToSquared(p) >= threshold ** 2;
    if (moved || probe.sun !== this.sunRevision)
      requests.push({ site, owner, x: p.x, y: p.y, z: p.z, moved });
  }

  private clipForeground(w: StaticWorld, camera: Vector3, p: Vector3): boolean {
    const d = this.offset.subVectors(p, camera),
      length = d.length();
    if (length <= 0.001) return false;
    d.divideScalar(length);
    // The foreground can draw through scenery, but cannot borrow light from
    // the far side of a wall. Stop the gather on the camera's side of the hit.
    if (!w.raycast(camera.x, camera.y, camera.z, d.x, d.y, d.z, length, MASK.SIGHT, this.hit))
      return false;
    p.copy(camera).addScaledVector(d, Math.max(0, this.hit.t - 0.02));
    return true;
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
