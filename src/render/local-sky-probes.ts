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
import { REFLECTANCE } from '../physics/diffuse-reflectance.ts';
import { makeHitRecord } from '../physics/math.ts';
import { MASK } from '../physics/surfaces.ts';
import type { SkySystem } from '../sky/index.ts';
import type { SkyTransfer } from './sky-transfer.ts';

const RAYS = 384;
const COARSE_RAYS = RAYS / 2;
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
    (): Vector3 => new Vector3(Infinity, 0, 0)
  );
  private readonly slots = new Map<Object3D, number>();
  private readonly subjects: (Object3D | null)[] = Array.from(
    { length: CHARACTERS },
    (): null => null
  );
  private readonly sunAt = new Int32Array(1 + CHARACTERS).fill(-1);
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
    for (let i = 0; i < RAYS; i++) {
      const j = 2 * (i % COARSE_RAYS) + Number(i >= COARSE_RAYS),
        y = ((j + 0.5) * 2) / RAYS - 1,
        a = j * 2.399963229728653,
        r = Math.sqrt(1 - y * y);
      this.data.set([r * Math.cos(a), y, r * Math.sin(a), 0], i * 4);
    }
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

  sampleView(p: Node<'vec3'>, n: Node<'vec3'>): Node<'vec4'> {
    return this.sample(
      int(0),
      p,
      n,
      uniform(this.anchors[0]).setGroup(renderGroup),
      uniform(this.anchors[1]).setGroup(renderGroup)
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
    return Fn((): Node<'vec4'> => {
      const light = vec4().toVar();
      If(site.greaterThanEqual(0), (): void => {
        light.assign(this.sample(site, p, n, a, b));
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
      for (const p of this.traced) p.x = Infinity;
    }

    let count = 0,
      retraced = false;
    for (let k = 0; k < 2; k++) {
      const i = this.nextView ^ k;
      const p = this.point.copy(this.anchors[i]);
      this.clipForeground(w, camera, p);
      // During continuous motion, give the other end the next frame unless
      // it has moved too far to keep its old lighting (e.g. a camera cut).
      const refreshed = this.refresh(
        w,
        i,
        p,
        retraced ? 0.15 : 0.045,
        this.sunAt[0] !== this.sunRevision
      );
      retraced ||= refreshed;
      if (refreshed || dirty) this.indices[count++] = i;
    }
    this.nextView ^= 1;
    this.sunAt[0] = this.sunRevision;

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
      if (this.subjects[j] !== actor.mesh) {
        this.subjects[j] = actor.mesh;
        this.traced[i].x = this.traced[i + 1].x = Infinity;
      }
      if (actor.lodIrrelevant) {
        if (dirty && Number.isFinite(this.traced[i].x)) {
          this.indices[count++] = i;
          this.indices[count++] = i + 1;
        }
        continue;
      }
      const low = this.anchors[i],
        high = this.anchors[i + 1];
      actor.animator.bonePos('LegR', low);
      low.lerp(actor.animator.bonePos('LegL', this.point), 0.5);
      actor.animator.bonePos('Head', high);
      const distance = Math.max(
        this.traced[i].distanceToSquared(low),
        this.traced[i + 1].distanceToSquared(high)
      );
      const sunMoved = this.sunAt[j + 1] !== this.sunRevision;
      const refresh = !characterUpdated && (distance >= 0.15 ** 2 || sunMoved);
      if (refresh) {
        characterUpdated = true;
        this.refresh(w, i, low, 0.15, sunMoved);
        this.refresh(w, i + 1, high, 0.15, sunMoved);
        this.sunAt[j + 1] = this.sunRevision;
        this.nextCharacter = (j + 1) % total;
        retraced = true;
      }
      if (refresh || distance < 0.45 ** 2) this.slots.set(actor.mesh, i);
      if (refresh || (dirty && Number.isFinite(this.traced[i].x))) {
        this.indices[count++] = i;
        this.indices[count++] = i + 1;
      }
    }
    for (let j = total; j < CHARACTERS && this.subjects[j]; j++) this.subjects[j] = null;
    if (!count) return;
    if (retraced) this.hits.needsUpdate = true;
    this.dirtySites.needsUpdate = true;
    this.gather.count = count * RAYS;
    this.integrate.count = count * CELLS;
    work.push(this.gather, this.integrate);
  }

  private refresh(
    w: StaticWorld,
    site: number,
    p: Vector3,
    threshold: number,
    sunMoved: boolean
  ): boolean {
    const moved = this.traced[site].distanceToSquared(p) >= threshold ** 2;
    if (!moved && !sunMoved) return false;
    if (moved) this.traced[site].copy(p);
    this.trace(w, site, p, moved, this.beam);
    return true;
  }

  private clipForeground(w: StaticWorld, camera: Vector3, p: Vector3): void {
    const d = this.offset.subVectors(p, camera),
      length = d.length();
    if (length <= 0.001) return;
    d.divideScalar(length);
    // The foreground can draw through scenery, but cannot borrow light from
    // the far side of a wall. Stop the gather on the camera's side of the hit.
    if (w.raycast(camera.x, camera.y, camera.z, d.x, d.y, d.z, length, MASK.SIGHT, this.hit))
      p.copy(camera).addScaledVector(d, Math.max(0, this.hit.t - 0.02));
  }

  private trace(w: StaticWorld, site: number, p: Vector3, moved: boolean, beam: boolean): void {
    const data = this.data,
      h = this.hit,
      dir = this.lastSun;
    const stride = 4 * HIT_WIDTH,
      base = stride * (1 + 2 * site),
      end = base + 4 * RAYS;
    let open = 0,
      samples = moved ? COARSE_RAYS : data[end];
    for (let i = 0; i < samples; i++) {
      const k = 4 * i,
        o = base + k,
        q = o + stride;
      if (moved) {
        if (w.raycast(p.x, p.y, p.z, data[k], data[k + 1], data[k + 2], 1000, MASK.SIGHT, h)) {
          data[o] = h.px;
          data[o + 1] = h.py;
          data[o + 2] = h.pz;
          data[o + 3] = REFLECTANCE[h.surface];
          data[q] = h.nx;
          data[q + 1] = h.ny;
          data[q + 2] = h.nz;
        } else {
          data[o + 3] = -1;
          if (data[k + 1] > 0) open++;
        }
        // A single direction must not stand in for a whole bright sky patch
        // in an otherwise dark room. Interleave extra directions under cover.
        if (i === COARSE_RAYS - 1 && open < COARSE_RAYS * 0.08) samples = RAYS;
      }
      if (data[o + 3] < 0) continue;
      const nx = data[q],
        ny = data[q + 1],
        nz = data[q + 2],
        cos = dir.x * nx + dir.y * ny + dir.z * nz;
      data[q + 3] =
        beam &&
        cos > 0 &&
        !w.raycastAny(
          data[o] + 0.003 * nx,
          data[o + 1] + 0.003 * ny,
          data[o + 2] + 0.003 * nz,
          dir.x,
          dir.y,
          dir.z,
          1000,
          MASK.SIGHT
        )
          ? cos
          : 0;
    }
    data[end] = samples;
  }

  dispose(): void {
    this.gather.dispose();
    this.integrate.dispose();
    this.hits.dispose();
    this.dirtySites.dispose();
    this.rays.dispose();
    this.atlas.dispose();
  }
}
