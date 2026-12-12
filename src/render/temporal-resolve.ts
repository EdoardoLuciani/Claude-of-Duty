import type ComputeNode from 'three/src/nodes/gpgpu/ComputeNode.js';
import {
  Fn,
  If,
  globalId,
  uint,
  textureSize,
  storageTexture,
  uniform,
  uniformTexture,
  velocity,
  wgsl,
  wgslFn,
} from 'three/tsl';
import {
  HalfFloatType,
  MathUtils,
  Matrix4,
  NearestFilter,
  RedIntegerFormat,
  StorageTexture,
  UnsignedIntType,
  Vector2,
  Vector4,
} from 'three/webgpu';
import type { PerspectiveCamera, TextureNode } from 'three/webgpu';

// Alpha travels with the *unfiltered* history texel. Positive view metres (zero
// for sky) and four bits of accumulated sample mass fit in one half: truncating
// the mantissa costs <1.6% of (1 + z), below the correspondence tolerance. Bias
// away from zero so a sky lock doesn't depend on half-float denormal support.
const metadata = wgsl(`
fn packSurface(z: f32, mass: f32) -> f32 {
  let bits = pack2x16float(vec2f(1.0 + z, 0.0));
  return unpack2x16float((bits & 65520u) | u32(clamp(round(mass), 1.0, 15.0))).x;
}
fn surfaceMass(a: f32) -> f32 { return f32(pack2x16float(vec2f(a, 0)) & 15u); }
fn surfaceZ(a: f32) -> f32 { return unpack2x16float(pack2x16float(vec2f(a, 0)) & 65520u).x - 1.0; }
fn sameSurface(z: f32, prevZ: f32, rayScale: f32, shift: f32) -> bool {
  if (z == 0 || prevZ == 0) { return z == prevZ; }
  return abs(z * rayScale + shift - prevZ) <= 0.06 * max(z, 1.0);
}
`);

export const unpackSurfaceZ = wgslFn(
  `fn unpackSurfaceZ(a: f32) -> f32 {
  return max(0.0, surfaceZ(a));
}`,
  [metadata]
);

// Luma 1-jet history: stores (gx, gy) in 32-bit r32uint (pack2x16float, 4 B/px,
// 64 MiB at 4K) and reprojects both luma and its spatial gradient via 2D bicubic
// Hermite with cell-estimated twist f_xy over a 2x2 texel block (4 loads each).
const resample = wgsl(`
struct JetSample {
  rgb: vec3f,
  grad: vec2f,
};
fn luma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}
// Intense HDR emitters (lamp lenses, discs) keep the 1x path so glare flux is conserved.
fn hdrWeight(y: f32) -> f32 {
  return smoothstep(4.0, 12.0, y);
}
// Rescale rgb (luma yRef) to luma y, preserving chromaticity.
fn withLuma(rgb: vec3f, yRef: f32, y: f32) -> vec3f {
  return select(vec3f(y), rgb * (y / yRef), yRef > 1e-6);
}
fn cubicCross(hist: texture_2d<f32>, linear: sampler, p: vec2f, invSize: vec2f) -> vec3f {
  let base = floor(p) + 0.5;
  let f = fract(p);
  let g = 1.0 - f;
  let a = -0.65 * f * g * g;
  let d = -0.65 * g * f * f;
  let inner = 1.0 - a - d;
  let mid = (base + (f + a - 2.0 * d) / inner) * invSize;
  let xy = textureSampleLevel(hist, linear, mid, 0).rgb * (inner.x + inner.y - 1.0);
  let lr = textureSampleLevel(hist, linear, vec2f((base.x - 1) * invSize.x, mid.y), 0).rgb * a.x
         + textureSampleLevel(hist, linear, vec2f((base.x + 2) * invSize.x, mid.y), 0).rgb * d.x;
  let ud = textureSampleLevel(hist, linear, vec2f(mid.x, (base.y - 1) * invSize.y), 0).rgb * a.y
         + textureSampleLevel(hist, linear, vec2f(mid.x, (base.y + 2) * invSize.y), 0).rgb * d.y;
  return xy + lr + ud;
}
fn hermiteBasis(t: f32) -> vec4f {
  let t2 = t * t;
  let t3 = t2 * t;
  return vec4f(2.0 * t3 - 3.0 * t2 + 1.0, t3 - 2.0 * t2 + t, -2.0 * t3 + 3.0 * t2, t3 - t2);
}
fn hermiteDeriv(t: f32) -> vec4f {
  let t2 = t * t;
  return vec4f(6.0 * t2 - 6.0 * t, 3.0 * t2 - 4.0 * t + 1.0, -6.0 * t2 + 6.0 * t, 3.0 * t2 - 2.0 * t);
}
fn resampleJet(hist: texture_2d<f32>, gradHist: texture_2d<u32>, hpos: vec2f,
  dstMax: vec2i) -> JetSample {
  let p = hpos - vec2f(0.5);
  let b = vec2i(floor(p));
  let f = fract(p);

  let x0 = clamp(b.x, 0, dstMax.x);
  let x1 = clamp(b.x + 1, 0, dstMax.x);
  let y0 = clamp(b.y, 0, dstMax.y);
  let y1 = clamp(b.y + 1, 0, dstMax.y);

  let h00 = textureLoad(hist, vec2i(x0, y0), 0).rgb;
  let h10 = textureLoad(hist, vec2i(x1, y0), 0).rgb;
  let h01 = textureLoad(hist, vec2i(x0, y1), 0).rgb;
  let h11 = textureLoad(hist, vec2i(x1, y1), 0).rgb;
  let rgbBil = mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);

  let f00 = luma(h00);
  let f10 = luma(h10);
  let f01 = luma(h01);
  let f11 = luma(h11);
  let g00 = unpack2x16float(textureLoad(gradHist, vec2i(x0, y0), 0).x);
  let g10 = unpack2x16float(textureLoad(gradHist, vec2i(x1, y0), 0).x);
  let g01 = unpack2x16float(textureLoad(gradHist, vec2i(x0, y1), 0).x);
  let g11 = unpack2x16float(textureLoad(gradHist, vec2i(x1, y1), 0).x);

  // Estimate cell mixed partial f_xy from the four already-loaded gradients.
  let fxy = 0.25 * ((g01.x - g00.x + g11.x - g10.x) + (g10.y - g00.y + g11.y - g01.y));
  let hx = hermiteBasis(f.x);
  let hy = hermiteBasis(f.y);
  let dhx = hermiteDeriv(f.x);
  let dhy = hermiteDeriv(f.y);

  // Hermite rows along x: values with x-slopes, y-slopes with the twist.
  let v0 = vec4f(f00, g00.x, f10, g10.x);
  let v1 = vec4f(f01, g01.x, f11, g11.x);
  let s0 = vec4f(g00.y, fxy, g10.y, fxy);
  let s1 = vec4f(g01.y, fxy, g11.y, fxy);
  let fx0 = dot(hx, v0);
  let fx1 = dot(hx, v1);
  let gy0 = dot(hx, s0);
  let gy1 = dot(hx, s1);
  let yH = max(0.0, dot(hy, vec4f(fx0, gy0, fx1, gy1)));
  let gxH = dot(hy, vec4f(dot(dhx, v0), dot(dhx, s0), dot(dhx, v1), dot(dhx, s1)));
  let gyH = dot(dhy, vec4f(fx0, gy0, fx1, gy1));
  return JetSample(withLuma(rgbBil, luma(rgbBil), yH), vec2f(gxH, gyH));
}
// Previous-frame UV of a sample at display uv, or -1 when it has no history.
// The sky never writes object velocity: reproject its view direction instead.
fn reproject(motion: texture_2d<f32>, idx: vec2i, uv: vec2f, z: f32, ray: vec4f) -> vec2f {
  let prev = select(uv - textureLoad(motion, idx, 0).xy * vec2f(0.5, -0.5),
    ray.xy / max(0.0001, ray.w) * vec2f(0.5, -0.5) + 0.5, z == 0.0);
  let ok = all(prev >= vec2f(0.0)) && all(prev < vec2f(1.0)) && (z != 0.0 || ray.w > 0.0);
  return select(vec2f(-1.0), prev, ok);
}
// Display-pixel offset s -> (box support, compact SR weight vanishing just past 1 px).
fn srWeight(s: vec2f) -> vec2f {
  let axis = 1.0 - smoothstep(vec2f(0.48), vec2f(0.60), abs(s));
  let box = axis.x * axis.y;
  let s2 = dot(s, s);
  return vec2f(box, max(box, exp(-s2 / (2.0 * 0.42 * 0.42)) * (1.0 - smoothstep(0.85, 1.05, s2))));
}
fn limitedSlope(left: vec3f, right: vec3f) -> vec3f {
  return (sign(left) + sign(right)) * 0.5 * min(abs(left), abs(right));
}
// Stochastic rounding *before* the rgba16float store: sub-ULP innovations
// survive long histories, regardless of the device's storage rounding mode.
fn historyRound(value: vec3f, u: f32) -> vec3f {
  let c = clamp(value, vec3f(0), vec3f(65504));
  let exponent = bitcast<vec3u>(max(c, vec3f(0.00006103515625))) & vec3u(0x7f800000u);
  let ulp = bitcast<vec3f>(exponent - vec3u(10u << 23u));
  return floor(c / ulp + u) * ulp;
}
fn upscaled(beauty: texture_2d<f32>, linear: sampler, p: vec2f, invIn: vec2f,
  lo: vec3f, hi: vec3f) -> vec3f {
  return clamp(cubicCross(beauty, linear, p, invIn), lo, hi);
}
// Without usable history, seed from the current frame alone.
fn seed(beauty: texture_2d<f32>, linear: sampler, p: vec2f, invIn: vec2f,
  upscaling: bool, lo: vec3f, hi: vec3f, z: f32) -> vec4f {
  if (upscaling) {
    return vec4f(upscaled(beauty, linear, p, invIn, lo, hi), packSurface(z, 1));
  }
  return vec4f(textureSampleLevel(beauty, linear, (p + 0.5) * invIn, 0).rgb, packSurface(z, 1));
}
`);

// Pass 1 (input resolution): evaluate the 1-jet history at each low-res sample's
// exact jittered display-space locus and store (c - H_jet(x_in), locusErr).
// Alpha < 0 marks a sample without history (reset, HDR emitter, off-screen);
// Pass 2 depth-gates the rest.
const forwardResidual = wgslFn(
  `fn forwardResidual(inPixel: vec2u, beauty: texture_2d<f32>, guide: texture_2d<f32>,
    motion: texture_2d<f32>, hist: texture_2d<f32>, gradHist: texture_2d<u32>,
    dims: vec4f, phase: vec4f, skyToPrev: mat4x4f) -> vec4f {
  if (phase.w == 0.0) { return vec4f(0.0, 0.0, 0.0, -1.0); }
  let inIdx = vec2i(inPixel);
  let c = textureLoad(beauty, inIdx, 0).rgb;
  if (hdrWeight(luma(c)) >= 1.0) { return vec4f(0.0, 0.0, 0.0, -1.0); }

  let uvIn = (vec2f(inIdx) + 0.5 + phase.xy) / dims.xy;
  let ray = skyToPrev * vec4f(uvIn * vec2f(2, -2) + vec2f(-1, 1), 1, 1);
  let prev = reproject(motion, inIdx, uvIn, textureLoad(guide, inIdx, 0).r, ray);
  if (prev.x < 0.0) { return vec4f(0.0, 0.0, 0.0, -1.0); }

  let last = vec2i(dims.xy) - vec2i(1);
  let l = textureLoad(beauty, max(inIdx - vec2i(1, 0), vec2i(0)), 0).rgb;
  let r = textureLoad(beauty, min(inIdx + vec2i(1, 0), last), 0).rgb;
  let t = textureLoad(beauty, max(inIdx - vec2i(0, 1), vec2i(0)), 0).rgb;
  let b = textureLoad(beauty, min(inIdx + vec2i(0, 1), last), 0).rgb;
  let lo = min(c, min(min(l, r), min(t, b)));
  let hi = max(c, max(max(l, r), max(t, b)));
  let dstDim = vec2i(textureDimensions(hist));
  let dstSize = vec2f(dstDim);
  let dstMax = dstDim - vec2i(1);
  let hposIn = clamp(prev * dstSize, vec2f(0.5), dstSize - vec2f(0.5));
  let hIn = resampleJet(hist, gradHist, hposIn, dstMax).rgb * phase.z;
  let res = c - hIn;
  let padIn = vec3f(0.002) + (hi - lo) * 0.08;
  let inDiff = max(abs(res) - padIn, vec3f(0.0)) / (0.02 + min(c, hIn));
  let locusErr = max(inDiff.r, max(inDiff.g, inDiff.b));
  return vec4f(clamp(res, vec3f(-65504.0), vec3f(65504.0)), min(locusErr, 65504.0));
}`,
  [metadata, resample]
);

const resolve = wgslFn(
  `fn temporalResolve(pixel: vec2u, beauty: texture_2d<f32>, guide: texture_2d<f32>,
    motion: texture_2d<f32>, residual: texture_2d<f32>, hist: texture_2d<f32>,
    linear: sampler, gradHist: texture_2d<u32>, dims: vec4f, phase: vec4f,
    skyToPrev: mat4x4f, eyeShift: f32, jet: ptr<private, u32>) -> vec4f {
  // dims = input size, inverse display size. phase = input jitter, gain ratio, history valid.
  let uv = (vec2f(pixel) + 0.5) * dims.zw;
  let scale = dims.xy * dims.zw;
  let invScale = 1.0 / scale;
  let invIn = 1.0 / dims.xy;
  // Location of the output centre on this frame's *jittered input* lattice.
  let p = uv * dims.xy - 0.5 - phase.xy;
  let nearest = floor(p + 0.5);
  let last = vec2i(dims.xy) - 1;
  let base = vec2i(floor(p));
  let frac = p - vec2f(base);
  let i00 = clamp(base, vec2i(0), last);
  let i10 = clamp(base + vec2i(1, 0), vec2i(0), last);
  let i01 = clamp(base + vec2i(0, 1), vec2i(0), last);
  let i11 = clamp(base + vec2i(1, 1), vec2i(0), last);
  let z00 = textureLoad(guide, i00, 0).r;
  let z10 = textureLoad(guide, i10, 0).r;
  let z01 = textureLoad(guide, i01, 0).r;
  let z11 = textureLoad(guide, i11, 0).r;
  var zCell = array<f32, 4>(z00, z10, z01, z11);
  var iCell = array<vec2i, 4>(i00, i10, i01, i11);
  let edgeCell = !sameSurface(z00, z10, 1.0, 0.0)
              || !sameSurface(z00, z01, 1.0, 0.0)
              || !sameSurface(z00, z11, 1.0, 0.0);

  var at = clamp(vec2i(nearest), vec2i(0), last);
  var delta = p - vec2f(at);
  let directHit = max(abs(delta.x * invScale.x), abs(delta.y * invScale.y)) <= 0.5;
  var z = select(
    select(z00, z10, frac.x >= 0.5),
    select(z01, z11, frac.x >= 0.5),
    frac.y >= 0.5
  );
  if (!edgeCell && z00 > 0.0) {
    // Continuous planar depth interpolation across smooth same-surface cells.
    z = mix(mix(z00, z10, frac.x), mix(z01, z11, frac.x), frac.y);
  }

  let area = scale.x * scale.y;
  let upscaling = area < 0.999;
  let dstDim = vec2i(textureDimensions(hist));
  let dstSize = vec2f(dstDim);
  let dstMax = dstDim - vec2i(1);
  let ray = skyToPrev * vec4f(uv * vec2f(2, -2) + vec2f(-1, 1), 1, 1);
  let skyUV = ray.xy / max(0.0001, ray.w) * vec2f(0.5, -0.5) + 0.5;

  // On depth-discontinuity cells, resolve unhit display sub-pixels against the
  // display-resolution depth history (testing foreground with occlusion priority,
  // then background) instead of assigning a coarse nearest-texel Voronoi block.
  var prev = vec2f(-1.0);
  var resolvedEdge = false;
  if (edgeCell && !directHit && phase.w > 0.0) {
    var fgKey = 1e10;
    var bgKey = -1.0;
    var zFg = 0.0;
    var zBg = 0.0;
    for (var k = 0; k < 4; k++) {
      let zk = zCell[k];
      let key = select(zk, 1e9, zk == 0.0);
      if (key < fgKey) { fgKey = key; zFg = zk; }
      if (key > bgKey) { bgKey = key; zBg = zk; }
    }
    var fgIdx = at;
    var bgIdx = at;
    var fgD2 = 1e10;
    var bgD2 = 1e10;
    for (var k = 0; k < 4; k++) {
      let d = vec2f(iCell[k]) - p;
      let d2 = dot(d, d);
      if (sameSurface(zCell[k], zFg, 1.0, 0.0) && d2 < fgD2) { fgD2 = d2; fgIdx = iCell[k]; }
      if (sameSurface(zCell[k], zBg, 1.0, 0.0) && d2 < bgD2) { bgD2 = d2; bgIdx = iCell[k]; }
    }
    let zSide = array<f32, 2>(zFg, zBg);
    let iSide = array<vec2i, 2>(fgIdx, bgIdx);
    for (var k = 0; k < 2; k++) {
      let prevK = reproject(motion, iSide[k], uv, zSide[k], ray);
      if (prevK.x >= 0.0) {
        let ptK = textureLoad(hist, clamp(vec2i(prevK * dstSize), vec2i(0), dstMax), 0);
        if (sameSurface(zSide[k], surfaceZ(ptK.a), ray.w, eyeShift)) {
          at = iSide[k];
          z = zSide[k];
          prev = prevK;
          resolvedEdge = true;
          break;
        }
      }
    }
    delta = p - vec2f(at);
  }

  let c = textureLoad(beauty, at, 0).rgb;
  let l = textureLoad(beauty, max(at - vec2i(1, 0), vec2i(0)), 0).rgb;
  let r = textureLoad(beauty, min(at + vec2i(1, 0), last), 0).rgb;
  let t = textureLoad(beauty, max(at - vec2i(0, 1), vec2i(0)), 0).rgb;
  let b = textureLoad(beauty, min(at + vec2i(0, 1), last), 0).rgb;
  let lo = min(c, min(min(l, r), min(t, b)));
  let hi = max(c, max(max(l, r), max(t, b)));
  let cY = luma(c);
  let lY = luma(l);
  let rY = luma(r);
  let tY = luma(t);
  let bY = luma(b);
  let loY = min(cY, min(min(lY, rY), min(tY, bY)));
  let hiY = max(cY, max(max(lY, rY), max(tY, bY)));
  // Seed gradient; replaced below whenever history is usable. Naga (Firefox)
  // can't store to a storage texture parameter, so the kernel stores it.
  *jet = pack2x16float(vec2f(rY - lY, bY - tY) * (0.5 * scale) * (1.0 - hdrWeight(hiY)));

  // A jitter sample is an observation, not a blurred 3x3 image. Transport a
  // local ramp to the output centre, but don't extrapolate across extrema.
  let obs = clamp(c + limitedSlope(c - l, r - c) * delta.x + limitedSlope(c - t, b - c) * delta.y, lo, hi);
  if (phase.w == 0.0) {
    return seed(beauty, linear, p, invIn, upscaling, lo, hi, z);
  }

  if (!resolvedEdge) {
    prev = reproject(motion, at, uv, z, ray);
    if (prev.x < 0.0) {
      return seed(beauty, linear, p, invIn, upscaling, lo, hi, z);
    }
  }

  let hpos = prev * dstSize;
  let hIdx = clamp(vec2i(hpos), vec2i(0), dstMax);
  let point = textureLoad(hist, hIdx, 0);
  let prevZ = surfaceZ(point.a);
  let travel = length((prev - uv) * dstSize);
  let still = 1.0 - smoothstep(0.02, 1.5, travel);
  let corStep = max(1, i32(ceil(max(invScale.x, invScale.y))));
  let step = max(1, i32(round(0.75 * max(invScale.x, invScale.y))));
  let offsets = array<vec2i, 4>(vec2i(-1, 0), vec2i(1, 0), vec2i(0, -1), vec2i(0, 1));
  var correspondence = 1.0;
  var depthGated = edgeCell;
  var zOut = z;
  if (!resolvedEdge && !sameSurface(z, prevZ, ray.w, eyeShift)) {
    // Coverage can change under jitter without a disocclusion: reuse history if
    // the old surface touches the 4-neighbour guide footprint at matching motion;
    // if the thin surface missed the low-res footprint entirely while still,
    // rescue only when the new depth already bordered this pixel in 4K history
    // (two-sided when prevZ is closer to exclude wide moving disocclusions).
    correspondence = 0.0;
    var guideHit = false;
    for (var k = 0; k < 4; k++) {
      let n = clamp(at + offsets[k], vec2i(0), last);
      let nz = textureLoad(guide, n, 0).r;
      if (sameSurface(nz, prevZ, ray.w, eyeShift)) {
        let alt = select(uv - textureLoad(motion, n, 0).xy * vec2f(0.5, -0.5), skyUV, nz == 0);
        correspondence = 1.0 - smoothstep(0.25, 1.5, length((alt - prev) * dstSize));
        guideHit = true;
        break;
      }
    }
    if (!guideHit && still > 0.0) {
      let closer = z > 0.0 && (prevZ == 0.0 || z < prevZ);
      for (var axis = 0; axis < 2; axis++) {
        let dir = select(vec2i(1, 0), vec2i(0, 1), axis == 1);
        var negMatch = sameSurface(z, surfaceZ(textureLoad(hist, clamp(hIdx - dir, vec2i(0), dstMax), 0).a), ray.w, eyeShift);
        var posMatch = sameSurface(z, surfaceZ(textureLoad(hist, clamp(hIdx + dir, vec2i(0), dstMax), 0).a), ray.w, eyeShift);
        if (corStep > 1) {
          negMatch = negMatch || sameSurface(z, surfaceZ(textureLoad(hist, clamp(hIdx - dir * corStep, vec2i(0), dstMax), 0).a), ray.w, eyeShift);
          posMatch = posMatch || sameSurface(z, surfaceZ(textureLoad(hist, clamp(hIdx + dir * corStep, vec2i(0), dstMax), 0).a), ray.w, eyeShift);
        }
        if (select(negMatch && posMatch, negMatch || posMatch, closer)) {
          correspondence = still;
          break;
        }
      }
    }
    if (correspondence <= 0.0) {
      return seed(beauty, linear, p, invIn, upscaling, lo, hi, z);
    }
    // Keep 4K surface depth stable across off-centre jitter misses while still
    // (stops downstream fog from toggling near/far haze on every jitter phase);
    // unhit sub-native pixels also depth-gate surrounding background samples.
    let prevZCur = select(max(0.001, (prevZ - eyeShift) / max(ray.w, 0.0001)), 0.0, prevZ == 0.0);
    if (!directHit && still > 0.0) {
      z = prevZCur;
      zOut = prevZCur;
      depthGated = true;
    } else if (still > 0.5 && max(abs(delta.x), abs(delta.y)) > 0.25) {
      zOut = prevZCur;
    }
  }

  let hdrGuard = hdrWeight(max(hiY, luma(point.rgb) * phase.z));

  var h = point.rgb;
  var gPrev = vec2f(0.0);
  if (travel <= 0.015) {
    gPrev = unpack2x16float(textureLoad(gradHist, hIdx, 0).x);
  } else {
    if (hdrGuard < 1.0) {
      let moved = resampleJet(hist, gradHist, hpos, dstMax);
      h = moved.rgb;
      gPrev = moved.grad;
    }
    if (hdrGuard > 0.0) { h = mix(h, cubicCross(hist, linear, hpos - 0.5, dims.zw), hdrGuard); }
  }
  h *= phase.z;
  gPrev *= phase.z * (1.0 - hdrGuard);

  // Bound stored gradient by local neighborhood contrast so disappeared HDR
  // lamps immediately collapse g -> 0 with zero trailing.
  let oldMass = surfaceMass(point.a);
  let gLim = max(hiY - loY, 0.005) * 2.5;
  let gClamped = clamp(gPrev, vec2f(-gLim), vec2f(gLim));
  let sDisp = -delta * invScale;

  // 1x neighborhood rectification for HDR emitters and ghost fallback.
  let pad = (0.002 + min(c, hi - lo) * 0.08) * (oldMass / 15.0);
  let rect1x = clamp(h, max(vec3f(0.0), lo - pad), hi + pad);
  let res1x = abs(h - rect1x) / (0.02 + rect1x);
  let agree1x = 1.0 - clamp(max(res1x.r, max(res1x.g, res1x.b)), 0.0, 1.0);

  // 2x2 depth-gated adjoint back-projection of the low-res forward residuals.
  // Compact-support SR kernel (cutoff at 1 display px) avoids cross-pixel bleed
  // at native 100% while seamlessly combining same-surface sub-native samples;
  // outlier-damped bilinear DC average tracks lighting drift without HDR spikes.
  var resSrSum = vec3f(0.0);
  var wSrSum = 0.0;
  var resDcSum = vec3f(0.0);
  var wDcSum = 0.0;
  var errSum = 0.0;
  var wErrSum = 0.0;
  var gNum = vec2f(0.0);
  var sSum = vec2f(0.0);
  var gDen = 0.0;
  if (hdrGuard < 1.0) {
    for (var k = 0; k < 4; k++) {
      let rk = textureLoad(residual, iCell[k], 0);
      if (rk.a < 0.0 || (depthGated && !sameSurface(z, zCell[k], 1.0, 0.0))) { continue; }
      let sk = (vec2f(iCell[k]) - p) * invScale;
      let wk = srWeight(sk);
      let excessErr = max(0.0, rk.a - 0.6);
      let wClean = 1.0 / (1.0 + excessErr * excessErr);
      let wkSr = wk.y * mix(wClean, 1.0, wk.x);
      let bil = select(1.0 - frac.x, frac.x, (k & 1) == 1) * select(1.0 - frac.y, frac.y, k >= 2);
      let wkBil = bil * wClean;
      resSrSum += rk.rgb * wkSr;
      wSrSum += wkSr;
      resDcSum += rk.rgb * wkBil;
      wDcSum += wkBil;
      let wErr = wk.y + 0.02 * bil;
      errSum += rk.a * wErr;
      wErrSum += wErr;
      gNum += (wkSr * luma(rk.rgb)) * sk;
      sSum += wkSr * sk;
      gDen += wkSr * (1.0 + 6.0 * dot(sk, sk));
    }
  }

  let hasRes = wErrSum > 0.0001;
  let wSrEff = min(wSrSum, 1.0);
  let resSr = select(vec3f(0.0), resSrSum / wSrSum, wSrSum > 0.0001);
  let resDc = select(vec3f(0.0), resDcSum / wDcSum, wDcSum > 0.0001);
  let locusErr = select(1.0, errSum / wErrSum, hasRes);
  let hY = luma(h);
  let trailExcess = (1.0 - still) * smoothstep(2.0, 4.0, hY / max(hiY, 0.01));
  // Only unlock history outside [lo, hi] when the 2x2 low-pass DC residual does
  // not mirror the out-of-bounds offset (protects HF peaks while clamping DC lag).
  let padIn = vec3f(0.002) + (hi - lo) * 0.08;
  let outDiff = abs(h - rect1x);
  let errOut = max(outDiff.r, max(outDiff.g, outDiff.b));
  let dcExcess = max(abs(resDc) - padIn, vec3f(0.0));
  let errDc = max(dcExcess.r, max(dcExcess.g, dcExcess.b));
  let peakSupport = mix(1.0 - smoothstep(0.25, 0.75, errDc / max(errOut, 0.0001)), 1.0, still);
  let locusAgree = select(0.0, (1.0 - smoothstep(0.20, 0.50, locusErr)) * (1.0 - trailExcess) * peakSupport, hasRes);
  let agreeJet = max(agree1x, locusAgree);
  let ghost = 1.0 - agreeJet;

  // Reciprocal 4K history agreement: only relax rejection while still when the
  // new sample c already lies inside the previous frame's local 4K history range
  // (a sub-pixel edge/thin feature crossed by jitter, not an area lighting change
  // like muzzle-flash spill or a moving shadow on static geometry).
  var histAgree = 0.0;
  if (still > 0.0 && hdrGuard < 1.0 && (ghost > 0.01 || agree1x < 0.99)) {
    var hMin = point.rgb;
    var hMax = point.rgb;
    let hStep = select(step, corStep, depthGated);
    for (var k = 0; k < 4; k++) {
      let n1 = textureLoad(hist, clamp(hIdx + offsets[k], vec2i(0), dstMax), 0).rgb;
      hMin = min(hMin, n1);
      hMax = max(hMax, n1);
      if (hStep > 1) {
        let n2 = textureLoad(hist, clamp(hIdx + offsets[k] * hStep, vec2i(0), dstMax), 0).rgb;
        hMin = min(hMin, n2);
        hMax = max(hMax, n2);
      }
    }
    hMin *= phase.z;
    hMax *= phase.z;
    let hDiff = hMax - hMin;
    let hRange = max(hDiff.r, max(hDiff.g, hDiff.b));
    let chDiff = abs(c - h);
    let chErr = max(chDiff.r, max(chDiff.g, chDiff.b));
    let hasEdge = smoothstep(0.35, 0.85, hRange / max(chErr, 0.0001));
    let hPad = vec3f(0.001) + hDiff * select(0.08, 0.15, depthGated);
    let cRect = clamp(c, max(vec3f(0.0), hMin - hPad), hMax + hPad);
    let cRes = abs(c - cRect) / (0.005 + min(c, cRect) + select(vec3f(0.0), hDiff * 0.5, depthGated));
    let cInHist = 1.0 - clamp(max(cRes.r, max(cRes.g, cRes.b)), 0.0, 1.0);
    histAgree = select(cInHist * hasEdge, cInHist, depthGated && hasEdge > 0.2);
  }
  let stillTrust = still * (1.0 - hdrGuard) * histAgree;
  let agreement = mix(agreeJet, agree1x, hdrGuard);
  let effAgree = mix(agreement, mix(0.75, 1.0, agreement), stillTrust);
  let confidence = min(oldMass, mix(5.0, 15.0, still)) * effAgree * correspondence;
  let retained = confidence * (1.0 + area * still * smoothstep(8.0, 15.0, confidence));

  let wDisp = srWeight(sDisp);
  let inBox = wDisp.x;
  let wNearest = wDisp.y;
  let wDcEff = select(0.0, (1.0 - wSrEff) * 0.6 * smoothstep(1.5, 4.0, oldMass), wDcSum > 0.0001);
  let wMove = wSrEff + wDcEff;
  let resMove = select(vec3f(0.0), (resSr * wSrEff + resDc * wDcEff) / wMove, wMove > 0.0001);
  let wBp = mix(wMove, inBox, still);

  let unlock = max(locusAgree, stillTrust) * (1.0 - hdrGuard);
  let hBase = mix(rect1x, h, unlock);
  let shift = hBase - h;
  let resBp = mix(resMove - shift, c - hBase, still * inBox);
  let hBp = max(vec3f(0.0), hBase + resBp * (wBp / max(retained + wBp, 0.0001)));

  let wFall = max(mix(wNearest, inBox, still), max(ghost, 1.0 - agree1x) * (1.0 - stillTrust));
  let obsFall = mix(obs, c, still * inBox);
  let hFallback = (hBase * retained + obsFall * wFall) / max(retained + wFall, 0.0001);

  let trust = select(0.0, (1.0 - ghost) * (1.0 - hdrGuard), hasRes);
  let result = mix(hFallback, hBp, trust);

  // 2x2 adjoint gradient update driven by the exact Hermite residuals along sk.
  let gNumAdj = gNum - luma(shift) * sSum;
  let nEff = mix(max(retained, 2.0), max(retained * 0.5, 4.0), still);
  let gOut = clamp((gClamped + (6.0 / (nEff + gDen)) * gNumAdj) * trust, vec2f(-gLim), vec2f(gLim));
  *jet = pack2x16float(gOut);

  let massHit = mix(select(wNearest, mix(wSrEff, wNearest, hdrGuard), hasRes), inBox, still);
  let u = fract(f32(((pixel.x * 73u) ^ (pixel.y * 151u)) & 255u) / 256.0 + phase.y + 0.5);
  return vec4f(historyRound(result, u), packSurface(zOut, confidence + select(0.0, 1.0, u < massHit)));
}`,
  [metadata, resample]
);

// A centred, digitally shifted 2-D Sobol net. Short prefixes cover quadrants;
// over the full cycle each axis visits every stratum once with zero mean.
const PHASES = 32;
const jitter = Array.from({ length: PHASES }, (_, i): Vector2 => {
  let x = 11,
    y = 19,
    dx = PHASES / 2,
    dy = dx;
  for (let bits = i ^ (i >> 1); bits; bits >>= 1) {
    if (bits & 1) {
      x ^= dx;
      y ^= dy;
    }
    dx >>= 1;
    dy ^= dy >> 1;
  }
  return new Vector2((x + 0.5) / PHASES - 0.5, (y + 0.5) / PHASES - 0.5);
});

/** Two compute dispatches: input-res forward residual + display-res 2x2 adjoint
 * back-projection. History buffers alternate between sampled and storage roles. */
export class TemporalResolve {
  private readonly buffers = [new StorageTexture(), new StorageTexture()];
  private readonly gradBuffers = [new StorageTexture(), new StorageTexture()];
  private readonly residualBuf = new StorageTexture();
  private readonly history = uniformTexture(this.buffers[1]);
  private readonly destination = storageTexture(this.buffers[0]);
  private readonly gradHistory = uniformTexture(this.gradBuffers[1]);
  private readonly gradDestination = storageTexture(this.gradBuffers[0]);
  private readonly residualTex = uniformTexture(this.residualBuf);
  private readonly residualDest = storageTexture(this.residualBuf);
  readonly output = uniformTexture(this.buffers[0]);
  private readonly residualDispatch = [1, 1, 1];
  private readonly dispatch = [1, 1, 1];
  private readonly dims = uniform(new Vector4());
  private readonly phase = uniform(new Vector4());
  private readonly skyToPrev = uniform(new Matrix4());
  private readonly eyeShift = uniform(0);
  private readonly projection = new Matrix4();
  private velocityProjection: Matrix4 | null = null;
  private readonly inverse = new Matrix4();
  private readonly lastProjection = new Matrix4();
  private readonly lastView = new Matrix4();
  private readonly relative = new Matrix4();
  private index = 0;
  private sample = 0;
  private blockUsed = 0;
  private lastGain = 0;
  private phaseBaseX = 0;
  private phaseBaseY = 0;
  private jitterEmaX = 0;
  private jitterEmaY = 0;
  private lastPick = 0;
  readonly computeNodes: readonly [ComputeNode, ComputeNode];

  constructor(
    private readonly camera: PerspectiveCamera,
    beauty: TextureNode,
    guide: TextureNode,
    motion: TextureNode
  ) {
    for (const buffer of this.buffers) {
      buffer.name = 'World temporal history';
      buffer.type = HalfFloatType;
      buffer.generateMipmaps = false;
    }
    for (const buffer of this.gradBuffers) {
      buffer.name = 'World temporal luma jet';
      buffer.format = RedIntegerFormat;
      buffer.type = UnsignedIntType;
      buffer.minFilter = NearestFilter;
      buffer.magFilter = NearestFilter;
      buffer.generateMipmaps = false;
    }
    this.residualBuf.name = 'World temporal residual';
    this.residualBuf.type = HalfFloatType;
    this.residualBuf.generateMipmaps = false;

    const residualKernel = Fn((): void => {
      If(
        globalId.x.lessThan(this.dims.x.toUint()).and(globalId.y.lessThan(this.dims.y.toUint())),
        (): void => {
          this.residualDest.store(
            globalId.xy,
            forwardResidual({
              inPixel: globalId.xy,
              beauty,
              guide,
              motion,
              hist: this.history,
              gradHist: this.gradHistory,
              dims: this.dims,
              phase: this.phase,
              skyToPrev: this.skyToPrev,
            })
          );
        }
      );
    })()
      .computeKernel([8, 8, 1])
      .setName('World temporal residual');
    residualKernel.dispatchSize = this.residualDispatch;

    const kernel = Fn((): void => {
      const extent = textureSize(this.history).toIVec2();
      If(globalId.x.lessThan(extent.x).and(globalId.y.lessThan(extent.y)), (): void => {
        const jet = uint(0).toVar();
        this.destination.store(
          globalId.xy,
          resolve({
            pixel: globalId.xy,
            beauty,
            guide,
            motion,
            residual: this.residualTex,
            hist: this.history,
            linear: this.history,
            gradHist: this.gradHistory,
            dims: this.dims,
            phase: this.phase,
            skyToPrev: this.skyToPrev,
            eyeShift: this.eyeShift,
            jet,
          })
        );
        this.gradDestination.store(globalId.xy, jet);
      });
    })()
      .computeKernel([8, 8, 1])
      .setName('World temporal resolve');
    kernel.dispatchSize = this.dispatch;
    this.computeNodes = [residualKernel, kernel];
  }

  reset(): void {
    this.lastGain = 0;
    this.sample = 0;
    this.blockUsed = 0;
  }

  begin(width: number, height: number, inputW: number, inputH: number, gain: number): void {
    const camera = this.camera,
      dims = this.dims.value;
    if (
      width !== this.buffers[0].width ||
      height !== this.buffers[0].height ||
      inputW !== dims.x ||
      inputH !== dims.y
    ) {
      for (const buffer of this.buffers) buffer.setSize(width, height, 1);
      for (const buffer of this.gradBuffers) buffer.setSize(width, height, 1);
      this.residualBuf.setSize(inputW, inputH, 1);
      this.residualDispatch[0] = Math.ceil(inputW / 8);
      this.residualDispatch[1] = Math.ceil(inputH / 8);
      this.dispatch[0] = Math.ceil(width / 8);
      this.dispatch[1] = Math.ceil(height / 8);
      dims.set(inputW, inputH, 1 / width, 1 / height);
      this.reset();
    }
    this.history.value = this.buffers[1 - this.index];
    this.output.value = this.destination.value = this.buffers[this.index];
    this.gradHistory.value = this.gradBuffers[1 - this.index];
    this.gradDestination.value = this.gradBuffers[this.index];
    camera.updateWorldMatrix(true, false);
    this.projection.copy(camera.projectionMatrix);
    this.inverse.copy(camera.projectionMatrixInverse);
    this.relative.multiplyMatrices(this.lastView, camera.matrixWorld);
    this.eyeShift.value = -this.relative.elements[14];
    const cut =
      Math.hypot(
        this.relative.elements[12],
        this.relative.elements[13],
        this.relative.elements[14]
      ) > 2 || this.relative.elements[10] < 0.85;
    this.relative.setPosition(0, 0, 0);
    this.skyToPrev.value
      .multiplyMatrices(this.lastProjection, this.relative)
      .multiply(this.inverse);
    const valid = this.lastGain !== 0 && !cut;
    let jx: number;
    let jy: number;
    let vx = 0;
    let vy = 0;
    if (!valid) {
      this.jitterEmaX = 0;
      this.jitterEmaY = 0;
    } else {
      const e = this.skyToPrev.value.elements;
      const rw = e[11] + e[15];
      if (rw > 0.0001) {
        vx = -((e[8] + e[12]) / rw) * 0.5 * inputW;
        vy = ((e[9] + e[13]) / rw) * 0.5 * inputH;
      }
    }
    const moving = valid && Math.hypot(vx, vy) >= 0.02;
    const blockBase = this.sample;
    let pick = 0;
    if (!moving) {
      // Static holds snap back to the unshifted Sobol net so sub-pixel
      // strata stay aligned to the display-pixel lattice.
      this.phaseBaseX = 0;
      this.phaseBaseY = 0;
      for (let b = 0; b < 4; b++) {
        if ((this.blockUsed & (1 << b)) === 0) {
          pick = b;
          break;
        }
      }
      const j = jitter[blockBase + pick];
      jx = j.x;
      jy = j.y;
    } else {
      // Compensate screen-center rotational shift modulo 1 input pixel, and
      // permute each 4-phase Sobol quadrant block to keep raw jitter balanced
      // while guaranteeing all four sub-lattice quadrants are hit every block.
      this.phaseBaseX = MathUtils.euclideanModulo(this.phaseBaseX + vx, 1);
      this.phaseBaseY = MathUtils.euclideanModulo(this.phaseBaseY + vy, 1);
      const last = jitter[this.lastPick];
      let bestScore = -Infinity;
      jx = 0;
      jy = 0;
      for (let b = 0; b < 4; b++) {
        if ((this.blockUsed & (1 << b)) !== 0) continue;
        const s = jitter[blockBase + b];
        const sx = s.x + this.phaseBaseX;
        const sy = s.y + this.phaseBaseY;
        const cx = sx - Math.floor(sx + 0.5);
        const cy = sy - Math.floor(sy + 0.5);
        const bx = 0.7 * this.jitterEmaX + cx;
        const by = 0.7 * this.jitterEmaY + cy;
        // Wrapped distance from the previous raw phase; the shared shift cancels.
        let dx = Math.abs(s.x - last.x);
        if (dx > 0.5) dx = 1 - dx;
        let dy = Math.abs(s.y - last.y);
        if (dy > 0.5) dy = 1 - dy;
        const dPrev = dx * dx + dy * dy;
        const score = 0.5 * dPrev - (bx * bx + by * by);
        if (score > bestScore) {
          bestScore = score;
          pick = b;
          jx = cx;
          jy = cy;
        }
      }
    }
    this.blockUsed |= 1 << pick;
    this.lastPick = blockBase + pick;
    if (this.blockUsed === 15) {
      this.blockUsed = 0;
      this.sample = (blockBase + 4) % PHASES;
    }
    this.jitterEmaX = 0.7 * this.jitterEmaX + jx;
    this.jitterEmaY = 0.7 * this.jitterEmaY + jy;
    this.phase.value.set(jx, jy, this.lastGain ? gain / this.lastGain : 1, valid ? 1 : 0);
    this.lastView.copy(camera.matrixWorldInverse);
    this.lastProjection.copy(this.projection);
    this.lastGain = gain;
    this.index = 1 - this.index;
    // Translate clip XY by jitter * clip W. Unlike setViewOffset this preserves
    // aspect, film shift and authored sub-frusta; velocity stays unjittered.
    this.velocityProjection = velocity.projectionMatrix;
    velocity.setProjectionMatrix(this.projection);
    camera.projectionMatrix.elements[8] += (2 * jx) / inputW;
    camera.projectionMatrix.elements[9] -= (2 * jy) / inputH;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }

  end(): void {
    velocity.setProjectionMatrix(this.velocityProjection);
    this.camera.projectionMatrix.copy(this.projection);
    this.camera.projectionMatrixInverse.copy(this.inverse);
  }
  dispose(): void {
    for (const node of this.computeNodes) node.dispose();
    this.residualBuf.dispose();
    for (const buffer of this.buffers) buffer.dispose();
    for (const buffer of this.gradBuffers) buffer.dispose();
  }
}
