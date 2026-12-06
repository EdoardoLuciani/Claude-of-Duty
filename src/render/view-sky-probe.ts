import {
  Fn,
  If,
  globalId,
  ivec2,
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
  RGBAFormat,
  StorageTexture,
  Vector3,
  type Node,
  type ComputeNode,
} from 'three/webgpu';

import type { StaticWorld } from '../physics/bvh.ts';
import { REFLECTANCE } from '../physics/diffuse-reflectance.ts';
import { makeHitRecord } from '../physics/math.ts';
import { MASK } from '../physics/surfaces.ts';
import type { SkySystem } from '../sky/index.ts';
import type { SkyTransfer } from './sky-transfer.ts';

const RAYS = 64;
const integrate =
  wgslFn(`fn integrateView(axis:u32,hits:texture_2d<f32>,rays:texture_2d<f32>)->vec4f {
 var n=vec3f(0);n[axis/2u]=select(1.0,-1.0,axis%2u==1u);
 var sum=vec4f(0);var norm=0.0;
 for(var i=0u;i<${RAYS}u;i++){
  let w=max(0.0,dot(n,textureLoad(hits,vec2u(i,2),0).xyz));
  sum+=w*textureLoad(rays,vec2u(i,0),0);norm+=w;
 }
 return (sum/norm)*vec4f(3.14159265,3.14159265,3.14159265,1);
}`);
const lookup = wgslFn(`fn viewCube(cube:texture_2d<f32>,n:vec3f)->vec4f {
 var E=vec4f(0);for(var j=0u;j<3u;j++){
  E+=n[j]*n[j]*textureLoad(cube,vec2u(2u*j+select(0u,1u,n[j]<0.0),0),0);
 }return E;
}`);
const skyLookup = wgslFn(`fn viewSky(env:texture_2d<f32>,s:sampler,d:vec3f)->vec3f {
 return textureSampleLevel(env,s,vec2f(atan2(d.z,d.x)/6.2831853+0.5,0.5+asin(d.y)/3.14159265),0).rgb;
}`);
/** Sample outgoing surface radiance, not just open/blocked sky. Directions are
 * world-fixed. A change of camera orientation only rotates the receiving normal. */
export class ViewSkyProbe {
  private data = new Float32Array(4 * RAYS * 3);
  private hits = new DataTexture(this.data, RAYS, 3, RGBAFormat, FloatType);
  private rays = new StorageTexture(RAYS, 1);
  private cube = new StorageTexture(6, 1);
  private gather;
  private integrate;
  private pos = new Vector3(Infinity, 0, 0);
  private dir = new Vector3();
  private lastSun = new Vector3();
  private version = -1;
  private hour = NaN;
  private revision = -1;
  private hit = makeHitRecord();
  private beam = uniform(new Vector3());
  constructor(field: SkyTransfer, sky: SkySystem) {
    this.rays.type = this.cube.type = FloatType;
    this.rays.generateMipmaps = this.cube.generateMipmaps = false;
    for (let i = 0; i < RAYS; i++) {
      const y = ((i + 0.5) * 2) / RAYS - 1,
        a = i * 2.399963229728653,
        r = Math.sqrt(1 - y * y);
      this.data.set([r * Math.cos(a), y, r * Math.sin(a), 0], (2 * RAYS + i) * 4);
    }
    const env = texture(sky.envEquirect.texture),
      h = texture(this.hits),
      i = globalId.x,
      x = i.toInt();
    this.gather = Fn((): void => {
      const p = textureLoad(h, ivec2(x, 0)),
        n = textureLoad(h, ivec2(x, 1)),
        d = textureLoad(h, ivec2(x, 2)).xyz;
      const ambient = skyLookup({ env, s: env, d }).toVec3();
      If(p.w.lessThan(0), (): void => {
        const open = d.y.greaterThan(0);
        textureStore(this.rays, ivec2(x, 0), vec4(open.select(ambient, vec3(0)), open.toFloat()));
      }).Else((): void => {
        const indirect = field.sample(p.xyz, n.xyz, ambient.mul(Math.PI)).rgb;
        const L = indirect.add(this.beam.mul(n.w)).mul(p.w.div(Math.PI));
        textureStore(this.rays, ivec2(x, 0), vec4(L, 0));
      });
    })()
      .compute(RAYS)
      .setName('Gather camera incident radiance');
    this.integrate = Fn((): void => {
      textureStore(
        this.cube,
        ivec2(x, 0),
        integrate({ axis: i, hits: h, rays: texture(this.rays) }).toVec4()
      );
    })()
      .compute(6)
      .setName('Integrate view irradiance cube');
  }
  sample(normal: Node<'vec3'>): Node<'vec4'> {
    return lookup({ cube: texture(this.cube), n: normal }).toVec4();
  }
  prepare(work: ComputeNode[], w: StaticWorld, p: Vector3, sky: SkySystem): void {
    const dir = this.dir.copy(sky.sunLight.position).normalize(),
      h = this.hit,
      data = this.data;
    const moved = !this.pos.equals(p) || this.version !== w.version;
    const retrace = moved || this.lastSun.dot(dir) < 0.999999;
    if (retrace) {
      this.version = w.version;
      this.pos.copy(p);
      this.lastSun.copy(dir);
      for (let i = 0; i < RAYS; i++) {
        const o = 4 * i,
          q = o + 4 * RAYS,
          k = q + 4 * RAYS;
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
            data[q + 1] = 1;
          }
        }
        if (data[o + 3] < 0) continue;
        const nx = data[q],
          ny = data[q + 1],
          nz = data[q + 2],
          cos = dir.x * nx + dir.y * ny + dir.z * nz;
        data[q + 3] =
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
      this.hits.needsUpdate = true;
    }
    const { color: c, intensity } = sky.sunLight;
    const beam = this.beam.value;
    if (
      !retrace &&
      this.hour === sky.hour &&
      this.revision === sky.envRevision &&
      beam.x === c.r * intensity &&
      beam.y === c.g * intensity &&
      beam.z === c.b * intensity
    )
      return;
    this.hour = sky.hour;
    this.revision = sky.envRevision;
    beam.set(c.r, c.g, c.b).multiplyScalar(intensity);
    work.push(this.gather, this.integrate);
  }
  dispose(): void {
    this.gather.dispose();
    this.integrate.dispose();
    this.rays.dispose();
    this.cube.dispose();
    this.hits.dispose();
  }
}
