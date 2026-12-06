import { wgsl, wgslFn } from 'three/tsl';
import type { DataTexture } from 'three/webgpu';

import { BAND_SHIFT, BEND, DETAIL, MID, TILES } from '../core/sky-transfer-bounce.ts';
import { HOURS } from '../core/sky-transfer-grid.ts';
import { WIDTH, address, height, plane } from './sky-transfer-plane.ts';

// At an interval change the whole dispatch reads the same tiles. Keep adjacent
// receivers in adjacent lanes, without expanding the bottleneck on upload.
export function bouncePlane(codes: Uint16Array, n: number): DataTexture {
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
const slope = wgsl(`fn clockSlope(x:f32,y:f32,a:f32,b:f32)->f32 {
  if(x*y<=0.0){return 0.0;}
  let w1=2*b+a; let w2=b+2*a;
  return (w1+w2)*x*y/(w1*y+w2*x);
}`);
// Resolve just the one or two output tiles containing the four Hermite knots.
export const resolveBounce = wgslFn(
  `fn resolveBounce(id:u32,codes:texture_2d<u32>,stride:u32,w:mat4x4f,odd:vec4f,gains:texture_2d<f32>,right:i32,spans:vec3f)->vec4f {
  if(spans.y<=0.0){return vec4f(0);}
  let gain=textureLoad(gains,transferAddress(id/4u),0)[id%4u];
  if(gain==0.0){return vec4f(0);}
  let t=max(0,right-2)/4;
  let cur=bounceCode(t,id,stride,codes); let next=bounceCode(t+1,id,stride,codes);
  let a=decodeRoots(bounceCode(t-1,id,stride,codes),cur,next,w,odd);
  var b=a;
  if(min(${HOURS - 1},right+1)/4!=t){b=decodeRoots(cur,next,bounceCode(t+2,id,stride,codes),w,odd);}
  var s=vec4f(0);
  for(var k=0u;k<4u;k++){
    let h=clamp(right-2+i32(k),0,${HOURS - 1}); s[k]=gain*select(b[h%4],a[h%4],h/4==t);
  }
  let v=s*s; let d=v.z-v.y;
  if(spans.x==0.0 || spans.z==0.0){return vec4f(v.y,v.z,d,d);}
  return vec4f(v.y,v.z,spans.y*clockSlope((v.y-v.x)/spans.x,d/spans.y,spans.x,spans.y),
    spans.y*clockSlope(d/spans.y,(v.w-v.z)/spans.z,spans.y,spans.z));
}`,
  [address, block, decode, slope]
);
