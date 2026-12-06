import { wgsl, wgslFn } from 'three/tsl';

import type { TransferField } from '../core/sky-transfer-format.ts';
import type { GutterCell } from './sky-transfer-gutters.ts';
import { volumeShader } from './sky-transfer-volume.ts';

// Immutable open-addressed index, below 50% occupancy. One texel contains the full
// key (including wall side), receiver index, octahedral normal, depth and sky fraction.
function hash(k: number): number {
  k = Math.imul(k ^ (k >>> 16), 0x7feb352d);
  k = Math.imul(k ^ (k >>> 15), 0x846ca68b);
  return (k ^ (k >>> 16)) >>> 0;
}
export function makeChartIndex(
  t: TransferField,
  width: number,
  access: Uint8Array,
  gutters: Map<number, GutterCell[]>
): Uint32Array {
  const n = t.keys.length;
  let count = 0;
  for (const cells of gutters.values()) count += cells.length;
  const size = Math.max(
    width,
    2 ** Math.ceil(Math.log2(Math.max(2 * (n + gutters.size), 2 * count + width + 1)))
  );
  const out = new Uint32Array(width * Math.ceil((size + 2 * count) / width) * 4);
  for (let i = 0; i < n; i++) {
    const key = t.keys[i];
    let slot = hash(key) & (size - 1);
    while (out[slot * 4 + 1]) slot = (slot + 1) & (size - 1);
    out[slot * 4] = key;
    out[slot * 4 + 1] = i + 1;
    out[slot * 4 + 2] = (t.depth[i] & 65535) | (t.normals[i] << 16) | (t.normals[n + i] << 24);
    out[slot * 4 + 3] = access[i] | (t.support[i] << 16);
  }
  let next = size;
  for (const [key, cells] of gutters) {
    let slot = hash(key) & (size - 1);
    while (out[4 * slot + 1]) slot = (slot + 1) & (size - 1);
    out[4 * slot] = key;
    out[4 * slot + 1] = next;
    out[4 * slot + 2] = cells.length;
    for (const c of cells) {
      out[4 * next] = c.plane;
      out[4 * next + 1] = c.lo;
      out[4 * next + 2] = c.hi;
      next++;
      for (let k = 0; k < 4; k++) out[4 * next + k] = c.rows[k] | (access[c.rows[k]] << 24);
      next++;
    }
  }
  return out;
}
const find = wgsl(`fn chartFind(chart: texture_2d<u32>, face: i32, layer: i32, uv: vec2i) -> vec4u {
  if (layer < -256 || layer > 255 || any(uv < vec2i(-512)) || any(uv > vec2i(511))) { return vec4u(0); }
  let key = (u32(face*512 + layer+256) << 20u) | (u32(uv.x+512) << 10u) | u32(uv.y+512);
  var h = (key ^ (key >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  let dims = textureDimensions(chart);
  let mask = (1u<<(31u-countLeadingZeros(dims.x*dims.y)))-1u;
  var slot = (h ^ (h >> 16u)) & mask;
  loop {
    let v = textureLoad(chart, vec2u(slot%dims.x, slot/dims.x), 0);
    if (v.y == 0u || v.x == key) { return v; }
    slot = (slot+1u) & mask;
  }
}`);

// Weights reach zero *before* a sample's measured tangent support ends. A
// boolean depth/support test changes the entire normalized stencil at once.
const tapType = wgsl(`struct ReceiverTap { light:vec4f, weight:f32 }`);
const gather = wgsl(
  `fn layerTap(chart:texture_2d<u32>,field:texture_3d<f32>,depth:u32,face:i32,coord:vec2i,layer:i32,
 expected:f32,uv:vec2f,n:vec3f)->ReceiverTap {
 let e=chartFind(chart,face,layer,coord);let miss=ReceiverTap(vec4f(0),0);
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
 let i=e.y-1u;let dims=textureDimensions(field);
 let at=vec3u(i%dims.x,(i/dims.x)%dims.y,depth+i/(dims.x*dims.y));
 let E=textureLoad(field,at,0).rgb;
 return ReceiverTap(vec4f(E,f32(e.w&255u)/255),w);
}`,
  [tapType, find]
);
const tap = wgsl(
  `fn chartTap(chart:texture_2d<u32>,field:texture_3d<f32>,depth:u32,face:i32,coord:vec2i,
 expected:f32,uv:vec2f,n:vec3f)->ReceiverTap {
 let layer=i32(floor(expected+.5));let a=layerTap(chart,field,depth,face,coord,layer,expected,uv,n);
 // The query plane, not the receiver, can cross the integer layer boundary.
 let dy=expected-f32(layer);if(abs(dy)<.44){return a;}
 let b=layerTap(chart,field,depth,face,coord,layer+select(-1,1,dy>0),expected,uv,n);
 let w=a.weight+b.weight;if(w==0){return a;}
 return ReceiverTap((a.light*a.weight+b.light*b.weight)/w,min(w,1.0));
}`,
  [gather]
);
const volume = wgsl(volumeShader);

export const chartSample = wgslFn(
  `fn chartSample(air:texture_3d<f32>,s:sampler,origin:vec3f,depth:u32,chart: texture_2d<u32>,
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
  // Complete a clipped face with its own receivers, not irradiance from air.
  // The odd/even address is unused by chart vertices and refinement centres.
  let layer=i32(floor(p[axis]+.5));
  let header=chartFind(chart,face,layer,2*fine+vec2i(1,0));
  let width=textureDimensions(chart).x;
  for(var j=0u;j<header.z && a[axis]>.9999;j++){
    let ptr=header.y+2u*j;let cell=textureLoad(chart,vec2u(ptr%width,ptr/width),0);
    let lo=vec2f(f32(cell.y&65535u),f32(cell.y>>16u))/65535;
    let hi=vec2f(f32(cell.z&65535u),f32(cell.z>>16u))/65535;
    if(abs(p[axis]-f32(layer)-f32(i32(cell.x))/32767)>.004 || any(f<lo-.0001)||any(f>hi+.0001)){continue;}
    let ids=textureLoad(chart,vec2u((ptr+1u)%width,(ptr+1u)/width),0);
    let frac=clamp((f-lo)/max(hi-lo,vec2f(.0001)),vec2f(0),vec2f(1));
    let dims=textureDimensions(air);var edge=vec4f(0);
    for(var k=0u;k<4u;k++){
      let id=ids[k]&0xffffffu;let at=vec3u(id%dims.x,(id/dims.x)%dims.y,depth+id/(dims.x*dims.y));
      let b=select(1-frac,frac,vec2u(k&1u,k>>1u)!=vec2u(0));
      edge+=b.x*b.y*vec4f(textureLoad(air,at,0).rgb,f32(ids[k]>>24u)/255);
    }
    return edge;
  }
  let cc=2*fine+vec2i(1);
  let centre=chartTap(chart,air,depth,face,cc,p[axis]-dot(vec2f(cc)*0.25-uv,slope),uv,worldNormal);
  let cw=(1-2*max(abs(f.x-.5),abs(f.y-.5)))*centre.weight;
  var taps:array<ReceiverTap,4>;var loaded:array<bool,4>;
  var sum=cw*centre.light;var w=cw;
  var complete=1.0;var linear=vec4f(0);var linearW=0.0;
  for(var j=0;j<4;j++){
    let corner=vec2i(j&1,j>>1);let coord=fine+corner;
    let b=select(1-f,f,corner!=vec2i(0));let weight=mix(b.x*b.y,max(0.0,b.x+b.y-1),centre.weight);
    if(weight<=0.0 && centre.weight==0){continue;}
    let expected=p[axis]-dot(vec2f(coord)*0.5-uv,slope);
    let t=chartTap(chart,air,depth,face,2*coord,expected,uv,worldNormal);
    var node=t.light*t.weight;var nodeW=t.weight;
    if(t.weight<1.0 && any((coord&vec2i(1))!=vec2i(0))){
      let cf=vec2f(coord)*0.5-vec2f(base);var cs=vec4f(0);var coverage=0.0;
      for(var k=0;k<4;k++){
        let ck=vec2i(k&1,k>>1);let cb=select(1-cf,cf,ck!=vec2i(0));let c=cb.x*cb.y;
        if(c<=0.0){continue;}
        let cg=base+ck;
        if(!loaded[k]){
          taps[k]=chartTap(chart,air,depth,face,4*cg,p[axis]-dot(vec2f(cg)-uv,slope),uv,worldNormal);
          loaded[k]=true;
        }
        cs+=c*taps[k].weight*taps[k].light;coverage+=c*taps[k].weight;
      }
      let ow=(1-t.weight)*smoothstep(.5,1.0,coverage);
      node+=ow*cs;nodeW+=ow*coverage;
    }
    sum+=weight*node;w+=weight*nodeW;
    complete=min(complete,nodeW);
    linear+=b.x*b.y*node;linearW+=b.x*b.y*nodeW;
  }
  // A complete, compatible sheet needs no edge triangulation. Millimetre
  // relief in plaster also generated refinement centres: interpolating their
  // independent estimates as four facets stamps a diamond into every cell.
  // Keep the centre only where it actually reconstructs an incomplete sheet.
  sum=mix(sum,linear,complete);w=mix(w,linearW,complete);
  if(w>=.125){return sum/w;}
  // The trilinear footprint spans a cell on either side. Keep its centre
  // a cell into the receiving hemisphere rather than sampling through plaster.
  let free=chartVolume(air,s,p+n,origin,depth,n,ambient);
  return mix(free,sum/max(w,.000001),smoothstep(0,.125,w));
}`,
  [tap, volume]
);
