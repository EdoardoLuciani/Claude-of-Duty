import {
  Fn,
  Var,
  globalId,
  storageTexture,
  texture,
  uniform,
  uniformArray,
  wgsl,
  wgslFn,
} from 'three/tsl';
import {
  HalfFloatType,
  Matrix4,
  StorageArrayTexture,
  Vector2,
  Vector4,
  type DataTexture,
  type ComputeNode,
  type Node,
} from 'three/webgpu';

import { BAND_SHIFT, BEND, DETAIL, MID, TILES } from '../core/sky-transfer-bounce.ts';
import type { TransferField } from '../core/sky-transfer-format.ts';
import { HOURS } from '../core/sky-transfer-grid.ts';
import { WIDTH, address, height, plane, transferTexel } from './sky-transfer-plane.ts';

// Each workgroup reads the same tiles for adjacent receivers.
function bouncePlane(codes: Uint16Array, n: number): DataTexture {
  const stride = 4 * Math.ceil(n / 4),
    pairs = new Uint32Array(codes.buffer, codes.byteOffset, codes.length / 2),
    out = new Uint32Array(4 * WIDTH * height((stride * TILES) / 8));
  for (let i = 0; i < n; i++)
    for (let t = 0; t < TILES / 2; t++) out[t * stride + i] = pairs[i * (TILES / 2) + t];
  return plane(out);
}

const block = wgsl(
  `fn bounceCode(tile:i32,id:u32,stride:u32,codes:texture_2d<u32>)->u32 {
  let t=u32(clamp(tile,0,${TILES - 1}));
  let word=textureLoad(codes,transferAddress((t/2u)*stride+id/4u),0)[id%4u];
  return extractBits(word,(t%2u)*16u,16u);
}`,
  [address]
);
const decode = wgsl(`fn decodeRoots(prev:u32,code:u32,next:u32,w:mat4x4f,odd:vec4f)->vec4f {
  let f=vec3f(vec3u(prev,code,next)&vec3u(63))/63.0;
  let root=f*(${1 + BEND}-${BEND}*f); let c=root.y; let l=root.x-c; let r=root.z-c;
  let h=max(l*w[0]+r*w[1],vec4f(0));
  let slope=(r-l)/16.0;
  let z=(vec3u(code)>>vec3u(${BAND_SHIFT.join(',')}))&vec3u(15,7,7);
  let mid=array<f32,8>(${MID.join(',')}); let fine=vec4f(${DETAIL.join(',')});
  let magnitude=vec3f(mid[z.x>>1u],fine[z.y>>1u],fine[z.z>>1u])*(.5+1.5*max(abs(l),abs(r)));
  let band=vec3f(dot(h,w[2])+2*slope,dot(h,w[3])+slope,dot(h,odd)+slope)
    + select(magnitude,-magnitude,(z&vec3u(1))!=vec3u(0));
  return max(vec4f(0),c+vec4f(-band.x-band.y,-band.x+band.y,band.x-band.z,band.x+band.z));
}`);
// Nonuniform monotone Hermite tangent, already scaled by the interval width.
const slope = wgsl(`fn clockSlope(x:f32,y:f32,w:vec2f)->f32 {
  if(w.x==0.0 || x*y<=0.0){return 0.0;}
  return x*y/dot(w,vec2f(y,x));
}`);
// Four consecutive intervals need only three synthesized tiles.
const tilePowers = wgslFn(
  `fn tilePowers(t:i32,id:u32,codes:texture_2d<u32>,stride:u32,w:mat4x4f,odd:vec4f)->mat4x4f {
  let l=bounceCode(t-1,id,stride,codes); let c=bounceCode(t,id,stride,codes); let r=bounceCode(t+1,id,stride,codes);
  let a=decodeRoots(bounceCode(t-2,id,stride,codes),l,c,w,odd);
  let b=decodeRoots(l,c,r,w,odd);
  let d=decodeRoots(c,r,bounceCode(t+2,id,stride,codes),w,odd);
  // Form tangents from the knots that really fit in the half-float cache.
  return mat4x4f(quantizeToF16(a*a),quantizeToF16(b*b),quantizeToF16(d*d),vec4f(0));
}`,
  [address, block, decode]
);
const knotPair = wgslFn(
  `fn knotPair(p:mat4x4f,k:u32,w0:vec2f,w1:vec2f)->vec4f {
  let a=p[1]; let s=array<f32,6>(p[0].w,a.x,a.y,a.z,a.w,p[2].x);
  let d=s[k+2u]-s[k+1u];
  return vec4f(s[k+1u],s[k+2u],clockSlope(s[k+1u]-s[k],d,w0),clockSlope(d,s[k+3u]-s[k+2u],w1));
}`,
  [slope]
);
const samplePair =
  wgslFn(`fn samplePair(pairs:texture_2d_array<f32>,at:vec2i,left:i32,basis:vec4f)->f32 {
  let pair=left/2;let a=textureLoad(pairs,at,pair,0);
  if((left&1)==0){return max(0.0,dot(a,basis));}
  let b=textureLoad(pairs,at,pair+1,0);
  return max(0.0,dot(vec4f(a.y,b.x,a.w,b.z),basis));
}`);
/** Cache each normalized knot and its outgoing-interval tangent exactly once. */
export class BounceAtlas {
  readonly pairs;
  constructor(n: number) {
    this.pairs = new StorageArrayTexture(WIDTH, height(n), HOURS / 2);
    this.pairs.name = 'World solar knot pairs';
    this.pairs.type = HalfFloatType;
    this.pairs.generateMipmaps = false;
  }
  /** The compressed texture is only upload scratch. Its lifetime ends once the
   * caller has submitted the expansion, not when the player leaves the map. */
  stage(t: Pick<TransferField, 'hours' | 'codes' | 'weights'>): {
    kernel: ComputeNode;
    dispose(): void;
  } {
    const n = t.codes.length / TILES,
      codes = bouncePlane(t.codes, n),
      { hours } = t;
    const tangents = uniformArray(
      Array.from(hours, (_, i): Vector2 => {
        if (i === 0 || i === HOURS - 1) return new Vector2();
        const a = hours[i] - hours[i - 1],
          b = hours[i + 1] - hours[i];
        return new Vector2(((2 * b + a) * a) / (3 * (a + b) * b), (b + 2 * a) / (3 * (a + b)));
      }),
      'vec2'
    );
    const stride = uniform(Math.ceil(n / 4), 'uint'),
      w = uniform(new Matrix4().fromArray(t.weights)),
      odd = uniform(new Vector4().fromArray(t.weights, 16));
    const kernel = Fn((): void => {
      const id = globalId.x,
        t = globalId.y;
      const powers = Var(
        tilePowers({
          t: t.toInt(),
          id,
          codes: texture(codes),
          stride,
          w,
          odd,
        })
      );
      const a = transferTexel({ i: id }).toIVec2();
      for (let k = 0; k < 4; k += 2) {
        const i = t.mul(4).add(k);
        storageTexture(this.pairs)
          .depth(t.mul(2).add(k / 2))
          .store(
            a,
            knotPair({
              p: powers,
              k,
              w0: tangents.element(i),
              w1: tangents.element(i.add(1)),
            }).toVec4()
          );
      }
    })()
      .computeKernel([64])
      .setName('Expand world solar day');
    kernel.dispatchSize = [Math.ceil(n / 64), TILES, 1];
    return {
      kernel,
      dispose(): void {
        kernel.dispose();
        codes.dispose();
      },
    };
  }
  sample(at: Node<'ivec2'>, left: Node<'int'>, basis: Node<'vec4'>): Node<'float'> {
    return samplePair({ pairs: texture(this.pairs), at, left, basis }).toFloat();
  }
  dispose(): void {
    this.pairs.dispose();
  }
}
