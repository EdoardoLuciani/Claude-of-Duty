import {
  Fn,
  If,
  Return,
  globalId,
  ivec2,
  ivec3,
  texture,
  textureLoad,
  textureStore,
  vec4,
  wgsl,
} from 'three/tsl';
import {
  FunctionNode,
  HalfFloatType,
  Storage3DTexture,
  Vector3,
  type DataTexture,
  type Node,
  StorageTexture,
} from 'three/webgpu';

import type { TransferField } from '../core/sky-transfer-format.ts';
import { chartCoords, CLIPPED, SCATTER_BINS } from '../core/sky-transfer-grid.ts';
import { REFLECTANCE } from '../physics/diffuse-reflectance.ts';
import { WIDTH, address, height, plane, transferTexel } from './sky-transfer-plane.ts';

const columnKey = (x: number, z: number): number => (x + 256) * 1024 + z + 256;

/** Bind the floor and ceiling at fixed air probes. The whole-metre chart rays on
 * all three axes also tell us where a trilinear edge pierces a physical sheet. */
export function airGrid(
  t: TransferField,
  access: Uint8Array
): {
  ids: DataTexture;
  reach: Uint32Array;
  w: number;
  h: number;
  d: number;
  origin: Vector3;
} {
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  const columns = new Map<number, number[]>();
  const depths = new Float32Array(t.keys.length),
    faces = new Uint8Array(t.keys.length);
  for (let i = 0; i < t.keys.length; i++) {
    const { face, layer, u: qu, v: qv } = chartCoords(t.keys[i]),
      axis = face >> 1,
      u = qu / 4,
      v = qv / 4;
    const dep = layer + t.depth[i] / 32767;
    depths[i] = dep;
    faces[i] = face;
    const p = axis === 1 ? [u, dep, v] : axis === 0 ? [dep, v, u] : [u, v, dep];
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], Math.floor(p[d]));
      hi[d] = Math.max(hi[d], Math.ceil(p[d]));
    }
    if (t.surface[i] & CLIPPED || axis !== 1 || u % 1 || v % 1) continue;
    columns.getOrInsertComputed(columnKey(u, v), (): number[] => []).push(i);
  }
  const [nx, h, d] = hi.map((v, j): number => 1 + v - lo[j]),
    w = nx + (nx % 2);
  const links = new Uint32Array(WIDTH * height(w * h * d) * 4);
  for (let z = 0; z < d; z++)
    for (let x = 0; x < w; x++) {
      const col = columns.get(columnKey(x + lo[0], z + lo[2]));
      if (!col) continue;
      for (let y = 0; y < h; y++) {
        const site = y + lo[1];
        let below = -Infinity,
          above = Infinity,
          f = -1,
          c = -1,
          overhead = -1;
        for (const i of col) {
          const dep = depths[i],
            up = faces[i] === 2;
          // A site coincident with a sheet belongs to its free side.
          if (dep < site - 0.001 || (up && dep <= site + 0.001)) {
            if (dep > below) {
              below = dep;
              f = up ? i : -1;
            }
          } else if (dep < above) {
            above = dep;
            overhead = i;
            c = up ? -1 : i;
          }
        }
        // Embedded probes (e.g. below a rug and its floor slab) can see only
        // the BACK of the floor above. Extend its surface value rather than
        // turning a blocked upward ray into an unobstructed sky measurement.
        if (f < 0 && c < 0) f = overhead;
        const o = 4 * ((z * h + y) * w + x);
        links[o] = f + 1;
        links[o + 1] = c + 1;
        if (f >= 0) links[o + 2] = access[f] | (Math.round(255 * REFLECTANCE[t.surface[f]]) << 8);
        if (c >= 0) links[o + 3] = access[c];
      }
    }

  // Six 5-bit distances per probe (-X, +X, -Y, +Y, -Z, +Z); the high bit
  // flags a cell that cannot use the hardware trilinear sampler unmodified.
  const reach = new Uint32Array(w * h * d),
    strides = [1, w, w * h];
  for (let i = 0; i < t.keys.length; i++) {
    const { face, u, v } = chartCoords(t.keys[i]);
    if (t.surface[i] & CLIPPED || u % 4 || v % 4) continue;
    const axis = face >> 1,
      stride = strides[axis],
      a = axis === 0 ? 2 : 0,
      b = axis === 1 ? 2 : 1,
      base = (u / 4 - lo[a]) * strides[a] + (v / 4 - lo[b]) * strides[b],
      dep = depths[i] - lo[axis];
    for (let j = Math.floor(dep); j <= Math.ceil(dep); j++) {
      const delta = dep - j,
        positive = Math.abs(delta) < 0.001 ? (face & 1) !== 0 : delta > 0,
        shift = 5 * (2 * axis + Number(positive)),
        code = 31 - Math.round(30 * Math.abs(delta)),
        at = base + j * stride;
      // Zero means clear for the full footprint; larger means closer. Store
      // the first crossing from EACH end (a wall can have two faces on one edge).
      if (code > ((reach[at] >>> shift) & 31))
        reach[at] = (reach[at] & ~(31 << shift)) | (code << shift);
    }
  }
  // Most of the volume is free air. A clean cell needs just hardware filtering.
  for (let z = 0; z < d; z++)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const at = (z * h + y) * w + x;
        for (let k = 0; k < 8; k++) {
          const dx = k & 1,
            dy = (k >> 1) & 1,
            dz = k >> 2;
          if (x + dx >= w || y + dy >= h || z + dz >= d) continue;
          const mask = (31 << (5 - 5 * dx)) | (31 << (15 - 5 * dy)) | (31 << (25 - 5 * dz));
          if (reach[at + dx + dy * w + dz * w * h] & mask) {
            reach[at] |= 0x80000000;
            break;
          }
        }
      }
  return { ids: plane(links), reach, w, h, d, origin: new Vector3(...lo) };
}

/** Filtered upper/lower air lobes + point-sampled surface irradiance in one binding. */
export class TransferVolume {
  readonly atlas;
  readonly origin;
  readonly depth;
  readonly kernel;
  readonly copy;
  private ids;
  private readonly surface;
  constructor(
    t: TransferField,
    field: StorageTexture,
    sectors: StorageTexture,
    grid: ReturnType<typeof airGrid>,
    bounce: (at: Node<'ivec2'>) => Node<'float'>,
    sun: Node<'vec3'>
  ) {
    const { ids, w, h, d, origin } = grid;
    this.origin = origin;
    this.depth = d;
    this.ids = ids;
    this.atlas = new Storage3DTexture(w, h * 2, d + Math.ceil(t.keys.length / (w * h * 2)));
    this.atlas.type = HalfFloatType;
    this.atlas.generateMipmaps = false; // Air and surface charts only sample level zero.
    const atlas = this.atlas;
    this.surface = new StorageTexture(WIDTH, height(t.keys.length));
    this.surface.type = HalfFloatType;
    this.surface.generateMipmaps = false;
    // Surface rows share the same sampled binding as the air slabs: PBR world
    // materials already use the guaranteed per-stage texture budget on WebGPU.
    this.copy = Fn((): void => {
      const i = globalId.x,
        a = transferTexel({ i }).toIVec2(),
        p = ivec3(
          i.mod(w).toInt(),
          i
            .div(w)
            .mod(2 * h)
            .toInt(),
          i
            .div(w * h * 2)
            .toInt()
            .add(d)
        );
      const sky = textureLoad(texture(field), a);
      // Keep the receiver's gain² in FP32; even very dim days use the full
      // normalized range in the byte clock atlas. Air can reuse the
      // finished surface without sampling a 3D texture it is also writing.
      const lit = vec4(sky.rgb.add(sun.mul(sky.a.mul(bounce(a)))), 1).toVar();
      textureStore(atlas, p, lit);
      textureStore(this.surface, a, lit);
    })()
      .compute(t.keys.length)
      .setName('Combine surface irradiance');
    this.kernel = Fn((): void => {
      // Keep adjacent writes together in all three dimensions of the air texture.
      const x = globalId.x.toInt(),
        y = globalId.y.toInt(),
        z = globalId.z.toInt();
      If(x.greaterThanEqual(w).or(y.greaterThanEqual(h)).or(z.greaterThanEqual(d)), (): void => {
        Return();
      });
      const i = globalId.z.mul(h).add(globalId.y).mul(w).add(globalId.x);
      const entry = textureLoad(texture(ids), transferTexel({ i }).toIVec2()).toUVec4();
      const fk = entry.x.toFloat().max(1).toUint().sub(1),
        ck = entry.y.toFloat().max(1).toUint().sub(1);
      const fa = transferTexel({ i: fk }).toIVec2(),
        ca = transferTexel({ i: ck }).toIVec2();
      const fSky = vec4(
          textureLoad(texture(this.surface), fa).rgb,
          entry.z.bitAnd(255).toFloat().div(255)
        ),
        cSky = vec4(textureLoad(texture(this.surface), ca).rgb, entry.w.toFloat().div(255));
      const floor = entry.x.notEqual(0),
        ceil = entry.y.notEqual(0),
        rho = entry.z.shiftRight(8).toFloat().div(255);
      const open = vec4(textureLoad(texture(sectors), ivec2(SCATTER_BINS, 0)).rgb, 1);
      const up = floor.select(fSky, ceil.select(cSky, open)),
        down = ceil.select(cSky, vec4(up.rgb.mul(rho), 0));
      textureStore(atlas, ivec3(x, y, z), up);
      textureStore(atlas, ivec3(x, y.add(h), z), down);
    })()
      .computeKernel([8, 4, 2])
      .setName('Resolve air irradiance');
    this.kernel.dispatchSize = [Math.ceil(w / 8), Math.ceil(h / 4), Math.ceil(d / 2)];
  }
  dispose(): void {
    this.copy.dispose();
    this.kernel.dispose();
    this.atlas.dispose();
    this.surface.dispose();
    this.ids.dispose();
  }
}
const airReach = wgsl(
  `fn airReach(chart:texture_2d<u32>,offset:u32,i:u32)->u32 {
 return textureLoad(chart,transferAddress(offset+i/4u),0)[i%4u];
}`,
  [address]
);
export const chartVolume = new FunctionNode(
  `fn chartVolume(air:texture_3d<f32>,s:sampler,chart:texture_2d<u32>,offset:u32,p:vec3f,origin:vec3f,depth:u32,n:vec3f,ambient:vec3f)->vec4f {
 let dims=textureDimensions(air);let size=vec3u(dims.x,dims.y/2u,depth);
 let q=p-origin;let c=clamp(q,vec3f(0),vec3f(size-1u));let base=vec3u(floor(c));
 let at=(base.z*size.y+base.y)*size.x+base.x;
 let guard=airReach(chart,offset,at);
 let blend=.5+.5*n.y;var sky:vec4f;
 if((guard&0x80000000u)==0u){
   let uv=(c+.5)/vec3f(dims);
   sky=mix(textureSampleLevel(air,s,uv+vec3f(0,.5,0),0),textureSampleLevel(air,s,uv,0),blend);
 }else{
   let f=fract(c);var sum=vec4f(0);var mass=0.0;
   for(var k=0u;k<8u;k++){
     let corner=vec3u(k&1u,(k>>1u)&1u,k>>2u);let upper=corner!=vec3u(0);
     let b=select(1-f,f,upper);let w=b.x*b.y*b.z;if(w==0.0){continue;}
     let site=base+corner;let i=(site.z*size.y+site.y)*size.x+site.x;
     let g=airReach(chart,offset,i);
     let shifts=vec3u(5,15,25)-5u*corner;
     let limit=vec3f(vec3u(31)-((vec3u(g)>>shifts)&vec3u(31)))/30.0;
     // Renormalize on this side of the sheet. A soft distance penalty avoids
     // switching to outdoor ambient if every corner of a thin gap is clipped.
     let over=abs(f-vec3f(corner))-limit;
     let weight=w*exp2(-min(100.0,200.0*max(0.0,max(over.x,max(over.y,over.z)))));
     let up=textureLoad(air,site,0);let down=textureLoad(air,site+vec3u(0,size.y,0),0);
     sum+=weight*mix(down,up,blend);mass+=weight;
   }
   sky=sum/mass;
 }
 return mix(sky,vec4f(ambient,1),smoothstep(0,1,length(c-q)));
}`,
  [airReach],
  'wgsl'
);
