import { wgsl, wgslFn } from 'three/tsl';

import type { TransferField } from '../core/sky-transfer-format.ts';
import { LOBES } from '../core/sky-transfer-grid.ts';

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
    out[slot * 4 + 3] = Math.round(Math.min(65535, area / Math.max(0.001, potential)));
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

// Interpolate compatible receivers, projecting each corner onto the fragment's
// tangent plane before choosing its layer. Black irradiance is a valid result.
const gather = wgsl(
  `fn chartGather(chart: texture_2d<u32>, field: texture_2d<f32>, face: i32,
    uv: vec2f, depth: f32, slope: vec2f, n: vec3f, basis: vec4f, sun: vec3f,
    step: i32, sum: ptr<function,vec4f>) -> f32 {
  let grid = uv * (2.0/f32(step));
  let origin = vec2i(floor(grid));
  let f = fract(grid);
  var w = 0.0;
  for (var j=0; j<4; j++) {
    let corner = vec2i(j & 1,j >> 1);
    let coord = (origin+corner)*step;
    let b = select(1-f, f, corner != vec2i(0));
    let weight = b.x*b.y;
    if (weight <= 0) { continue; }
    let expected = depth - dot(vec2f(coord)*0.5-uv, slope);
    let layer = i32(floor(expected+0.5));
    let entry = chartFind(chart, face, layer, coord);
    if (entry.y == 0u) { continue; }
    let z = f32(layer) + f32(i32(entry.z << 16u) >> 16u)/32767.0;
    if (abs(z-expected) > 0.22) { continue; }
    var oct = vec2f(f32((entry.z >> 16u) & 255u), f32(entry.z >> 24u))/127.5-1;
    let ny = 1 - abs(oct.x) - abs(oct.y);
    if (ny < 0) { oct = (1-abs(oct.yx))*select(vec2f(1), vec2f(-1), oct < vec2f(0)); }
    if (dot(normalize(vec3f(oct.x, ny, oct.y)), n) < 0.65) { continue; }

    let i = (entry.y-1u)*2u;
    let width = textureDimensions(field).x;
    let at = vec2u(i%width, i/width);
    let sky = textureLoad(field, at, 0).rgb;
    let bounce = dot(textureLoad(field, at+vec2u(1,0), 0), basis);
    *sum += weight*vec4f(sky + sun*max(0.0,bounce), f32(entry.w)/65535.0);
    w += weight;
  }
  return w;
}`,
  [find]
);

// Visual trim, actors and props need not coincide with a baked surface. Use the
// nearest upward-facing receiver below each metre-grid corner as a visibility
// estimate, not as a solar emitter. Never borrow a roof from above the query.
const floorAccess = wgsl(
  `fn floorAccess(chart: texture_2d<u32>, p: vec3f) -> f32 {
  let f = fract(p.xz);
  var access = 0.0;
  for (var j=0; j<4; j++) {
    let corner = vec2i(j & 1,j >> 1);
    let coord = 2*(vec2i(floor(p.xz))+corner);
    var open = 1.0;
    for (var dy=0; dy<5; dy++) {
      let layer = i32(floor(p.y+0.5))-dy;
      let entry = chartFind(chart, 2, layer, coord);
      let depth = f32(layer) + f32(i32(entry.z << 16u) >> 16u)/32767.0;
      if (entry.y != 0u && depth <= p.y) {
        open = f32(entry.w)/65535.0;
        break;
      }
    }
    let b = select(1-f, f, corner != vec2i(0));
    access += b.x*b.y*open;
  }
  return access;
}`,
  [find]
);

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
  var sum = vec4f(0);
  var w = chartGather(chart, field, face, uv, p[axis], slope, worldNormal, basis, sun, 1, &sum);
  if (w < 0.999) {
    var coarse = vec4f(0);
    let cw = chartGather(chart, field, face, uv, p[axis], slope, worldNormal, basis, sun, 2, &coarse);
    sum += (1-w)*coarse;
    w += (1-w)*cw;
  }
  if (w > 0.0001) { return sum/w; }
  let access = floorAccess(chart,p);
  return vec4f(ambient*access, access);
}`,
  [gather, floorAccess]
);
