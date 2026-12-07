import { wgsl, wgslFn } from 'three/tsl';

import type { TransferField } from '../core/sky-transfer-format.ts';
import { WIDTH, address, height } from './sky-transfer-plane.ts';
import { chartVolume } from './sky-transfer-volume.ts';

// Immutable open-addressed index, below 50% occupancy. One texel contains the full
// key (including wall side), receiver index, octahedral normal, depth and sky fraction.
function hash(k: number): number {
  k = Math.imul(k ^ (k >>> 16), 0x7feb352d);
  k = Math.imul(k ^ (k >>> 15), 0x846ca68b);
  return (k ^ (k >>> 16)) >>> 0;
}
export function makeChartIndex(
  t: TransferField,
  access: Uint8Array,
  reach: Uint32Array
): { data: Uint32Array; mask: number } {
  const n = t.keys.length;
  const size = Math.max(WIDTH, 2 ** Math.ceil(Math.log2(2 * (n + t.clips.length / 3))));
  // Append the immutable air supports in the same binding as the chart hash.
  const out = new Uint32Array(4 * size + 4 * WIDTH * height(reach.length / 4));
  out.set(reach, 4 * size);
  function insert(key: number, id: number, z: number, support: number): void {
    let slot = hash(key) & (size - 1);
    while (out[4 * slot + 1]) {
      if (out[4 * slot] === key) out[4 * slot + 1] |= 0x80000000;
      slot = (slot + 1) & (size - 1);
    }
    out[slot * 4] = key;
    out[slot * 4 + 1] = id + 1;
    out[slot * 4 + 2] = (z & 65535) | (t.normals[id] << 16) | (t.normals[n + id] << 24);
    out[slot * 4 + 3] = access[id] | (support << 16);
  }
  for (let i = 0; i < n; i++) insert(t.keys[i], i, t.depth[i], t.support[i]);
  for (let i = 0; i < t.clips.length; i += 3)
    insert(t.clips[i], t.clips[i + 1], t.clips[i + 2], t.clips[i + 2] >>> 16);
  return { data: out, mask: size - 1 };
}
const find = wgsl(
  `fn chartFind(chart: texture_2d<u32>, mask:u32, face: i32, layer: i32, uv: vec2i,expected:f32) -> vec4u {
  if (layer < -256 || layer > 255 || any(uv < vec2i(-512)) || any(uv > vec2i(511))) { return vec4u(0); }
  let key = (u32(face*512 + layer+256) << 20u) | (u32(uv.x+512) << 10u) | u32(uv.y+512);
  var h = (key ^ (key >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  var slot = (h ^ (h >> 16u)) & mask;
  var v = textureLoad(chart, transferAddress(slot), 0);
  while(v.y!=0u && v.x!=key){
    slot = (slot+1u) & mask;
    v = textureLoad(chart, transferAddress(slot), 0);
  }
  if((v.y&0x80000000u)==0u){return v;}

  // Only clipped duplicates need a nearest-depth search. Keep the first on ties.
  v.y&=0x7fffffffu;
  var best=v;
  var distance=abs(f32(layer)+f32(i32(v.z<<16u)>>16u)/32767-expected);
  loop {
    slot = (slot+1u) & mask;
    v = textureLoad(chart, transferAddress(slot), 0);
    if(v.y==0u){break;}
    if(v.x==key){
      let last=(v.y&0x80000000u)==0u;
      v.y&=0x7fffffffu;
      let dz=abs(f32(layer)+f32(i32(v.z<<16u)>>16u)/32767-expected);
      if(dz<distance){distance=dz;best=v;}
      if(last){break;}
    }
  }
  return best;
}`,
  [address]
);

// Weights reach zero *before* a sample's measured tangent support ends. A
// boolean depth/support test changes the entire normalized stencil at once.
const tapType = wgsl(`struct ReceiverTap { light:vec4f, weight:f32 }`);
const gather = wgsl(
  `fn layerTap(chart:texture_2d<u32>,mask:u32,field:texture_3d<f32>,shape:vec3u,face:i32,coord:vec2i,layer:i32,
 expected:f32,uv:vec2f,n:vec3f)->ReceiverTap {
 let e=chartFind(chart,mask,face,layer,coord,expected);let miss=ReceiverTap(vec4f(0),0);
 if(e.y==0u){return miss;}
 let z=f32(layer)+f32(i32(e.z<<16u)>>16u)/32767.0;
 let dz=abs(z-expected);if(dz>=.06){return miss;}
 let delta=uv-vec2f(coord)*.25;
 let q=vec2u((e.w>>select(16u,20u,delta.x>0))&15u,(e.w>>select(24u,28u,delta.y>0))&15u);
 let end=vec2f(q)+.05;let support=select(1-smoothstep(max(end-.65,vec2f(0)),end,14*abs(delta)),vec2f(1),q==vec2u(15));
 var oct=vec2f(f32((e.z>>16u)&255u),f32(e.z>>24u))/127.5-1;
 let ny=1-abs(oct.x)-abs(oct.y);
 if(ny<0){oct=(1-abs(oct.yx))*select(vec2f(1),vec2f(-1),oct<vec2f(0));}
 let w=(1-smoothstep(.035,.06,dz))*support.x*support.y*smoothstep(.80,.90,dot(normalize(vec3f(oct.x,ny,oct.y)),n));
 if(w<=0){return miss;}
 let i=e.y-1u;
 let at=vec3u(i%shape.x,(i/shape.x)%shape.y,shape.z+i/(shape.x*shape.y));
 let E=textureLoad(field,at,0).rgb;
 return ReceiverTap(vec4f(E,f32(e.w&255u)/255),w);
}`,
  [tapType, find]
);
const tap = wgsl(
  `fn chartTap(chart:texture_2d<u32>,mask:u32,field:texture_3d<f32>,shape:vec3u,face:i32,coord:vec2i,
 expected:f32,uv:vec2f,n:vec3f)->ReceiverTap {
 let layer=i32(floor(expected+.5));let a=layerTap(chart,mask,field,shape,face,coord,layer,expected,uv,n);
 // The query plane, not the receiver, can cross the integer layer boundary.
 let dy=expected-f32(layer);if(abs(dy)<.44){return a;}
 let b=layerTap(chart,mask,field,shape,face,coord,layer+select(-1,1,dy>0),expected,uv,n);
 let w=a.weight+b.weight;if(w==0){return a;}
 return ReceiverTap((a.light*a.weight+b.light*b.weight)/w,min(w,1.0));
}`,
  [gather]
);
export const chartSample = wgslFn(
  `fn chartSample(air:texture_3d<f32>,s:sampler,origin:vec3f,shape:vec3u,chart: texture_2d<u32>,mask:u32,
    p: vec3f, n: vec3f, worldNormal: vec3f, ambient: vec3f) -> vec4f {
  let a = abs(n);
  var axis = select(0u, 1u, a.y > a.x);
  if (a.z > a[axis]) { axis = 2u; }
  let u = select(0u, 2u, axis == 0u);
  let v = select(1u, 2u, axis == 1u);
  let face = i32(axis)*2 + select(0, 1, n[axis]<0);
  let uv = vec2f(p[u],p[v]);
  let slope = vec2f(n[u],n[v])/n[axis];
  // Prolong the coarse lattice only at missing half-metre vertices. Blending
  // both grids at the fragment doubles the coarse corner's influence and
  // produces visible metre-sized scallops even on a perfectly linear field.
  let base=vec2i(floor(uv));
  let fine=vec2i(floor(uv*2.0));
  let f=fract(uv*2.0);
  var taps:array<ReceiverTap,4>;var loaded=0u;
  var sum=vec4f(0);var w=0.0;var complete=1.0;
  var correction=vec4f(0);var correctionW=0.0;
  // Exactly one fine corner is also a whole-metre corner. Visit it first
  // so prolongation can reuse that tap rather than probing the hash again.
  let parity=fine&vec2i(1);let first=parity.x+2*parity.y;
  for(var step=0;step<4;step++){
    let j=(first+step)&3;let corner=vec2i(j&1,j>>1);let coord=fine+corner;
    let b=select(1-f,f,corner!=vec2i(0));let weight=b.x*b.y;
    if(weight<=0){continue;}
    let expected=p[axis]-dot(vec2f(coord)*0.5-uv,slope);
    let t=chartTap(chart,mask,air,shape,face,2*coord,expected,uv,worldNormal);
    var node=t.light*t.weight;var nodeW=t.weight;
    if(step==0){taps[j]=t;loaded=1u<<u32(j);}
    if(t.weight<1.0 && any((coord&vec2i(1))!=vec2i(0))){
      let cf=vec2f(coord)*0.5-vec2f(base);var cs=vec4f(0);var coverage=0.0;
      for(var k=0;k<4;k++){
        let ck=vec2i(k&1,k>>1);let cb=select(1-cf,cf,ck!=vec2i(0));let c=cb.x*cb.y;
        if(c<=0.0){continue;}
        let cg=base+ck;
        let bit=1u<<u32(k);
        var cached:ReceiverTap;
        if((loaded&bit)==0u){
          cached=chartTap(chart,mask,air,shape,face,4*cg,p[axis]-dot(vec2f(cg)-uv,slope),uv,worldNormal);
          taps[k]=cached;loaded|=bit;
        }else{cached=taps[k];}
        let cw=c*cached.weight;
        cs+=cw*cached.light;coverage+=cw;
      }
      let ow=(1-t.weight)*smoothstep(.5,1.0,coverage);
      node+=ow*cs;nodeW+=ow*coverage;
    }
    sum+=weight*node;w+=weight*nodeW;
    complete=min(complete,nodeW);
    let delta=max(0.0,b.x+b.y-1)-weight;
    correction+=delta*node;correctionW+=delta*nodeW;
  }
  if(complete<1){
    let cc=2*fine+vec2i(1);
    let t=chartTap(chart,mask,air,shape,face,cc,p[axis]-dot(vec2f(cc)*.25-uv,slope),uv,worldNormal);
    let cw=1-2*max(abs(f.x-.5),abs(f.y-.5));
    let influence=(1-complete)*t.weight;
    sum+=influence*(correction+cw*t.light);w+=influence*(correctionW+cw);
  }
  if(w>=.125){return sum/w;}
  // Choose the receiving side at contact, without stepping through the next wall.
  let free=chartVolume(air,s,chart,mask+1u,p+.01*n,origin,shape.z,n,ambient);
  return mix(free,sum/max(w,.000001),smoothstep(0,.125,w));
}`,
  [tap, chartVolume]
);
