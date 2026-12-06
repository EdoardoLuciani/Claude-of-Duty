import { wgsl, wgslFn } from 'three/tsl';

import type { TransferField } from '../core/sky-transfer-format.ts';
import { LOBES } from '../core/sky-transfer-grid.ts';
import { REFLECTANCE } from '../physics/diffuse-reflectance.ts';
import { volumeShader } from './sky-transfer-volume.ts';

// Immutable open-addressed index, below 50% occupancy. One texel contains the full
// key (including wall side), receiver index, octahedral normal, depth and sky fraction.
function hash(k: number): number {
  k = Math.imul(k ^ (k >>> 16), 0x7feb352d);
  k = Math.imul(k ^ (k >>> 15), 0x846ca68b);
  return (k ^ (k >>> 16)) >>> 0;
}
export function makeChartIndex(t: TransferField, width: number): Uint32Array {
  const n = t.keys.length,
    size = Math.max(width, 2 ** Math.ceil(Math.log2(2 * n))),
    out = new Uint32Array(size * 4),
    areas = new Uint16Array(t.sky.buffer);
  for (let i = 0; i < n; i++) {
    const key = t.keys[i];
    let slot = hash(key) & (size - 1);
    while (out[slot * 4 + 1]) slot = (slot + 1) & (size - 1);
    let area = 0;
    for (let k = 0; k < LOBES; k++) area += areas[(i * LOBES + k) * 3 + 1];
    out[slot * 4] = key;
    out[slot * 4 + 1] = i + 1;
    out[slot * 4 + 2] = (t.depth[i] & 65535) | (t.normals[i] << 16) | (t.normals[n + i] << 24);
    // Fraction of the unobstructed upper sky seen by this oriented hemisphere.
    let x = t.normals[i] / 127.5 - 1,
      z = t.normals[n + i] / 127.5 - 1;
    const y = 1 - Math.abs(x) - Math.abs(z);
    if (y < 0) [x, z] = [(1 - Math.abs(z)) * Math.sign(x), (1 - Math.abs(x)) * Math.sign(z)];
    const potential = 1 - Math.acos(y / Math.hypot(x, y, z)) / Math.PI;
    out[slot * 4 + 3] =
      Math.round(Math.min(255, area / (257 * Math.max(0.001, potential)))) |
      (Math.round(255 * REFLECTANCE[t.surface[i]]) << 8) |
      (t.support[i] << 16);
  }
  return out;
}
const find = wgsl(`fn chartFind(chart: texture_2d<u32>, face: i32, layer: i32, uv: vec2i) -> vec4u {
  if (layer < -256 || layer > 255 || any(uv < vec2i(-512)) || any(uv > vec2i(511))) { return vec4u(0); }
  let key = (u32(face*512 + layer+256) << 20u) | (u32(uv.x+512) << 10u) | u32(uv.y+512);
  var h = (key ^ (key >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  let dims = textureDimensions(chart);
  let mask = dims.x*dims.y - 1u;
  var slot = (h ^ (h >> 16u)) & mask;
  loop {
    let v = textureLoad(chart, vec2u(slot%dims.x, slot/dims.x), 0);
    if (v.y == 0u || v.x == key) { return v; }
    slot = (slot+1u) & mask;
  }
}`);

const support = wgsl(`fn chartSupports(packed:u32,delta:vec2f)->bool {
  let q=vec2u((packed>>select(16u,20u,delta.x>0.0))&15u,(packed>>select(24u,28u,delta.y>0.0))&15u);
  return all((q==vec2u(15u)) | (abs(delta)*14.0 <= vec2f(q)+0.05));
}`);
// Interpolate compatible receivers, projecting each corner onto the fragment's
// tangent plane before choosing its layer. Black irradiance is a valid result.
const gather = wgsl(
  `fn chartTap(chart:texture_2d<u32>, field:texture_2d<f32>, face:i32, coord:vec2i,
      expected:f32,uv:vec2f,n:vec3f,basis:vec4f,sun:vec3f)->vec4f {
    let layer=i32(floor(expected+0.5));
    let entry=chartFind(chart,face,layer,coord);
    let miss=vec4f(0,0,0,-1);
    if(entry.y==0u){return miss;}
    if(!chartSupports(entry.w,uv-vec2f(coord)*0.25)){return vec4f(0,0,0,-2);}
    let z=f32(layer)+f32(i32(entry.z<<16u)>>16u)/32767.0;
    if(abs(z-expected)>0.06){return miss;}
    var oct=vec2f(f32((entry.z>>16u)&255u),f32(entry.z>>24u))/127.5-1;
    let ny=1-abs(oct.x)-abs(oct.y);
    if(ny<0){oct=(1-abs(oct.yx))*select(vec2f(1),vec2f(-1),oct<vec2f(0));}
    if(dot(normalize(vec3f(oct.x,ny,oct.y)),n)<0.8){return miss;}
    let i=(entry.y-1u)*2u;
    let width=textureDimensions(field).x;
    let at=vec2u(i%width,i/width);
    let sky=textureLoad(field,at,0).rgb;
    let bounce=dot(textureLoad(field,at+vec2u(1,0),0),basis);
    return vec4f(sky+sun*max(0.0,bounce),f32(entry.w&255u)/255.0);
  }`,
  [find, support]
);

const volume = wgsl(volumeShader, [find, support]);

export const chartSample = wgslFn(
  `fn chartSample(chart: texture_2d<u32>, field: texture_2d<f32>,
    p: vec3f, n: vec3f, worldNormal: vec3f, basis: vec4f, sun: vec3f, ambient: vec3f) -> vec4f {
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
  let cc=2*fine+vec2i(1);
  let centre=chartTap(chart,field,face,cc,p[axis]-dot(vec2f(cc)*0.25-uv,slope),uv,worldNormal,basis,sun);
  let micro=centre.w>=0.0;
  let cw=select(0.0,1-2*max(abs(f.x-.5),abs(f.y-.5)),micro);
  var taps:array<vec4f,4>;var loaded:array<bool,4>;
  var sum=cw*centre;var w=cw;
  for(var j=0;j<4;j++){
    let corner=vec2i(j&1,j>>1);let coord=fine+corner;
    let b=select(1-f,f,corner!=vec2i(0));let weight=select(b.x*b.y,max(0.0,b.x+b.y-1),micro);
    if(weight<=0.0){continue;}
    let expected=p[axis]-dot(vec2f(coord)*0.5-uv,slope);
    var tap=chartTap(chart,field,face,2*coord,expected,uv,worldNormal,basis,sun);
    if(!micro && tap.w == -1.0 && any((coord&vec2i(1))!=vec2i(0))){
      let cf=vec2f(coord)*0.5-vec2f(base);var cs=vec4f(0);var cw=0.0;
      for(var k=0;k<4;k++){
        let ck=vec2i(k&1,k>>1);let cb=select(1-cf,cf,ck!=vec2i(0));let c=cb.x*cb.y;
        if(c<=0.0){continue;}
        let cg=base+ck;
        if(!loaded[k]){
          taps[k]=chartTap(chart,field,face,4*cg,p[axis]-dot(vec2f(cg)-uv,slope),uv,worldNormal,basis,sun);
          loaded[k]=true;
        }
        if(taps[k].w>=0.0){cs+=c*taps[k];cw+=c;}
      }
      if(cw>0){tap=cs/cw;}
    }
    if(tap.w>=0){sum+=weight*tap;w+=weight;}
  }
  if(w>0.0001){return sum/w;}
  // Gather in the free half-space rather than on the trim/wall intersection.
  return chartVolume(chart,field,p+0.18*n,n,basis,sun,ambient);
}`,
  [gather, volume]
);
