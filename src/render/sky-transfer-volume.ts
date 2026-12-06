import { Fn, globalId, ivec2, ivec3, texture, textureLoad, textureStore, vec4 } from 'three/tsl';
import {
  DataTexture,
  HalfFloatType,
  RGBAIntegerFormat,
  Storage3DTexture,
  UnsignedIntType,
  Vector3,
  type Node,
  type StorageTexture,
} from 'three/webgpu';

import type { TransferField } from '../core/sky-transfer-format.ts';
import { SCATTER_BINS } from '../core/sky-transfer-grid.ts';
import { REFLECTANCE } from '../physics/diffuse-reflectance.ts';

const columnKey = (x: number, z: number): number => (x + 256) * 1024 + z + 256;

// Uncharted geometry samples a continuous air field. Bind the two vertical lobes
// at FIXED lattice sites, not at the moving fragment: renormalizing the last
// surviving chart column and then switching to PMREM makes rectangles on props.
function bindings(
  t: TransferField,
  access: Uint8Array
): { ids: DataTexture; w: number; h: number; d: number; count: number; origin: Vector3 } {
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  const columns = new Map<number, number[]>();
  const depths = new Float32Array(t.keys.length);
  for (let i = 0; i < t.keys.length; i++) {
    const k = t.keys[i],
      face = k >>> 29,
      axis = face >> 1,
      layer = ((k >>> 20) & 511) - 256,
      u = (((k >>> 10) & 1023) - 512) / 4,
      v = ((k & 1023) - 512) / 4;
    const dep = layer + t.depth[i] / 32767;
    depths[i] = dep;
    const p = axis === 1 ? [u, dep, v] : axis === 0 ? [dep, v, u] : [u, v, dep];
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], Math.floor(p[d]));
      hi[d] = Math.max(hi[d], Math.ceil(p[d]));
    }
    if (axis !== 1 || u % 1 || v % 1) continue;
    const id = columnKey(u, v);
    let col = columns.get(id);
    if (!col) {
      col = [];
      columns.set(id, col);
    }
    col.push(i);
  }
  const [nx, h, d] = hi.map((v, j): number => 1 + v - lo[j]),
    w = nx + (nx % 2);
  const count = w * h * d,
    tw = 512;
  const links = new Uint32Array(tw * Math.ceil(count / tw) * 4);
  for (let z = 0; z < d; z++)
    for (let x = 0; x < w; x++) {
      const col = columns.get(columnKey(x + lo[0], z + lo[2]));
      if (!col) continue;
      for (let y = 0; y < h; y++) {
        const height = y + lo[1] + 0.5;
        let below = -Infinity,
          above = Infinity,
          f = -1,
          c = -1;
        for (const i of col) {
          const dep = depths[i];
          if (dep <= height && dep > below) {
            below = dep;
            f = t.keys[i] >>> 29 === 2 ? i : -1;
          }
          if (dep > height && dep < above) {
            above = dep;
            c = t.keys[i] >>> 29 === 3 ? i : -1;
          }
        }
        const o = 4 * ((z * h + y) * w + x);
        links[o] = f + 1;
        links[o + 1] = c + 1;
        if (f >= 0) links[o + 2] = access[f] | (Math.round(255 * REFLECTANCE[t.surface[f]]) << 8);
        if (c >= 0) links[o + 3] = access[c];
      }
    }
  const ids = new DataTexture(
    links,
    tw,
    links.length / (4 * tw),
    RGBAIntegerFormat,
    UnsignedIntType
  );
  ids.needsUpdate = true;
  return { ids, w, h, d, count, origin: new Vector3(lo[0], lo[1] + 0.5, lo[2]) };
}

/** Filtered upper/lower air lobes + point-sampled surface irradiance in one binding. */
export class TransferVolume {
  readonly atlas;
  readonly origin;
  readonly depth;
  readonly kernel;
  readonly copy;
  private ids;
  constructor(
    t: TransferField,
    field: StorageTexture,
    sectors: StorageTexture,
    fw: number,
    access: Uint8Array,
    basis: Node<'vec4'>,
    sun: Node<'vec3'>
  ) {
    const { ids, w, h, d, count, origin } = bindings(t, access);
    this.origin = origin;
    this.depth = d;
    this.ids = ids;
    this.atlas = new Storage3DTexture(w, h * 2, d + Math.ceil(t.keys.length / (w * h * 2)));
    this.atlas.type = HalfFloatType;
    const atlas = this.atlas;
    // Surface rows share the same sampled binding as the air slabs: PBR world
    // materials already use the guaranteed per-stage texture budget on WebGPU.
    const lighting = (a: Node<'ivec2'>): Node<'vec3'> =>
      textureLoad(texture(field), a).rgb.add(
        sun.mul(
          textureLoad(texture(field), a.add(ivec2(1, 0)))
            .dot(basis)
            .max(0)
        )
      );
    this.copy = Fn((): void => {
      const i = globalId.x,
        k = i.mul(2),
        a = ivec2(k.mod(fw).toInt(), k.div(fw).toInt()),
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
      textureStore(atlas, p, vec4(lighting(a), 1));
    })()
      .compute(t.keys.length)
      .setName('Combine surface irradiance');
    this.kernel = Fn((): void => {
      const i = globalId.x,
        x = i.mod(w).toInt(),
        y = i.div(w).mod(h).toInt(),
        z = i.div(w * h).toInt();
      const entry = textureLoad(
        texture(ids),
        ivec2(i.mod(512).toInt(), i.div(512).toInt())
      ).toUVec4();
      const fk = entry.x.toFloat().max(1).toUint().sub(1).mul(2),
        ck = entry.y.toFloat().max(1).toUint().sub(1).mul(2);
      const fa = ivec2(fk.mod(fw).toInt(), fk.div(fw).toInt()),
        ca = ivec2(ck.mod(fw).toInt(), ck.div(fw).toInt());
      const fSky = vec4(lighting(fa), entry.z.bitAnd(255).toFloat().div(255)),
        cSky = vec4(lighting(ca), entry.w.toFloat().div(255));
      const floor = entry.x.notEqual(0),
        ceil = entry.y.notEqual(0),
        rho = entry.z.shiftRight(8).toFloat().div(255);
      const open = vec4(textureLoad(texture(sectors), ivec2(SCATTER_BINS, 0)).rgb, 1);
      const up = floor.select(fSky, ceil.select(cSky, open)),
        down = ceil.select(cSky, vec4(up.rgb.mul(rho), 0));
      textureStore(atlas, ivec3(x, y, z), up);
      textureStore(atlas, ivec3(x, y.add(h), z), down);
    })()
      .compute(count)
      .setName('Resolve air irradiance');
  }
  dispose(): void {
    this.copy.dispose();
    this.kernel.dispose();
    this.atlas.dispose();
    this.ids.dispose();
  }
}
export const volumeShader = `fn chartVolume(air:texture_3d<f32>,s:sampler,p:vec3f,origin:vec3f,depth:u32,n:vec3f,ambient:vec3f)->vec4f {
 let dims=vec3f(textureDimensions(air));let hi=vec3f(dims.x,dims.y*.5,f32(depth))-1;
 let q=p-origin;let c=clamp(q,vec3f(0),hi);let uv=(c+.5)/dims;
 let sky=mix(textureSampleLevel(air,s,uv+vec3f(0,.5,0),0),textureSampleLevel(air,s,uv,0),.5+.5*n.y);
 return mix(sky,vec4f(ambient,1),smoothstep(0,1,length(c-q)));
}`;
