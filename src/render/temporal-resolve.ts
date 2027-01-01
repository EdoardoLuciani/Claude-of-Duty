import type ComputeNode from 'three/src/nodes/gpgpu/ComputeNode.js';
import {
  Fn,
  globalId,
  If,
  storageTexture,
  textureSize,
  uint,
  uniform,
  uniformTexture,
  velocity,
  wgsl,
  wgslFn,
} from 'three/tsl';
import {
  HalfFloatType,
  Matrix4,
  NearestFilter,
  RedIntegerFormat,
  StorageTexture,
  UnsignedIntType,
  Vector2,
  Vector4,
} from 'three/webgpu';
import type { PerspectiveCamera, TextureNode } from 'three/webgpu';

import { HALF_FLOAT_MAX } from './pre-gain.ts';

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
  return surfaceZ(a);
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
fn maxc(v: vec3f) -> f32 {
  return max(v.r, max(v.g, v.b));
}
fn relErr(diff: vec3f, base: vec3f, eps: f32) -> f32 {
  return maxc(diff / (eps + base));
}
// Intense HDR emitters (lamp lenses, discs) keep the 1x path so glare flux is conserved.
fn hdrWeight(y: f32) -> f32 {
  return smoothstep(4.0, 12.0, y);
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
fn resampleJet(hist: texture_2d<f32>, gradHist: texture_2d<u32>, prev: vec2f) -> JetSample {
  let dim = vec2i(textureDimensions(hist));
  let dstMax = dim - vec2i(1);
  let p = prev * vec2f(dim) - vec2f(0.5);
  let b = vec2i(floor(p));
  let f = fract(p);

  let x0 = clamp(b.x, 0, dstMax.x);
  let x1 = clamp(b.x + 1, 0, dstMax.x);
  let y0 = clamp(b.y, 0, dstMax.y);
  let y1 = clamp(b.y + 1, 0, dstMax.y);

  let c00 = textureLoad(hist, vec2i(x0, y0), 0).rgb;
  let c10 = textureLoad(hist, vec2i(x1, y0), 0).rgb;
  let c01 = textureLoad(hist, vec2i(x0, y1), 0).rgb;
  let c11 = textureLoad(hist, vec2i(x1, y1), 0).rgb;
  let rgbBil = mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
  let y = vec4f(luma(c00), luma(c10), luma(c01), luma(c11));

  // Least-squares colour change per unit of luma over the cell. Moving along it to the
  // Hermite luma keeps coloured edges saturated; flat cells scale the bilinear colour.
  let yBil = luma(rgbBil);
  let dy = y - dot(y, vec4f(0.25));
  let cov = c00 * dy.x + c10 * dy.y + c01 * dy.z + c11 * dy.w;
  let lam = 1e-3 * yBil * yBil + 1e-5;
  let chroma = select(vec3f(1.0), rgbBil / yBil, yBil > 1e-6);
  let slope = (cov + lam * chroma) / (dot(dy, dy) + lam);

  let g00 = unpack2x16float(textureLoad(gradHist, vec2i(x0, y0), 0).x);
  let g10 = unpack2x16float(textureLoad(gradHist, vec2i(x1, y0), 0).x);
  let g01 = unpack2x16float(textureLoad(gradHist, vec2i(x0, y1), 0).x);
  let g11 = unpack2x16float(textureLoad(gradHist, vec2i(x1, y1), 0).x);

  // Estimate cell mixed partial f_xy from the four already-loaded gradients.
  let fxy = 0.25 * ((g01.x - g00.x + g11.x - g10.x) + (g10.y - g00.y + g11.y - g01.y));
  // Cubic Hermite basis and derivatives: h00 = 1 - h01, dh00 = -dh01.
  let fm1 = f - 1.0;
  let h01 = f * f * (3.0 - 2.0 * f);
  let h11 = f * f * fm1;
  let h10 = f * fm1 * fm1;
  let dh01 = -6.0 * f * fm1;
  let dh11 = f * (3.0 * f - 2.0);
  let dh10 = fm1 * (3.0 * f - 1.0);

  // Hermite rows along x: values with x-slopes, y-slopes with the twist.
  let fx0 = mix(y.x, y.y, h01.x) + h10.x * g00.x + h11.x * g10.x;
  let fx1 = mix(y.z, y.w, h01.x) + h10.x * g01.x + h11.x * g11.x;
  let gy0 = mix(g00.y, g10.y, h01.x) + (h10.x + h11.x) * fxy;
  let gy1 = mix(g01.y, g11.y, h01.x) + (h10.x + h11.x) * fxy;
  let yH = max(0.0, mix(fx0, fx1, h01.y) + h10.y * gy0 + h11.y * gy1);
  let dfx0 = dh01.x * (y.y - y.x) + dh10.x * g00.x + dh11.x * g10.x;
  let dfx1 = dh01.x * (y.w - y.z) + dh10.x * g01.x + dh11.x * g11.x;
  let dgy0 = dh01.x * (g10.y - g00.y) + (dh10.x + dh11.x) * fxy;
  let dgy1 = dh01.x * (g11.y - g01.y) + (dh10.x + dh11.x) * fxy;
  let gxH = mix(dfx0, dfx1, h01.y) + h10.y * dgy0 + h11.y * dgy1;
  let gyH = dh01.y * (fx1 - fx0) + dh10.y * gy0 + dh11.y * gy1;
  return JetSample(max(vec3f(0.0), rgbBil + slope * (yH - yBil)), vec2f(gxH, gyH));
}
// Previous-frame UV of a sample at display uv. The sky never writes object
// velocity: reproject its view direction instead.
fn prevUV(motion: texture_2d<f32>, idx: vec2i, uv: vec2f, z: f32, ray: vec4f) -> vec2f {
  return select(uv - textureLoad(motion, idx, 0).xy * vec2f(0.5, -0.5),
    ray.xy / max(0.0001, ray.w) * vec2f(0.5, -0.5) + 0.5, z == 0.0);
}
// prevUV, or -1 when the sample has no history.
fn reproject(motion: texture_2d<f32>, idx: vec2i, uv: vec2f, z: f32, ray: vec4f) -> vec2f {
  let prev = prevUV(motion, idx, uv, z, ray);
  let ok = all(prev >= vec2f(0.0)) && all(prev < vec2f(1.0)) && (z != 0.0 || ray.w > 0.0);
  return select(vec2f(-1.0), prev, ok);
}
// Display-pixel offset s -> (box support, Gaussian SR weight, ~0.05 at 1 px).
fn srWeight(s: vec2f) -> vec2f {
  let axis = 1.0 - smoothstep(vec2f(0.48), vec2f(0.60), abs(s));
  let box = axis.x * axis.y;
  return vec2f(box, max(box, exp(-3.0 * dot(s, s))));
}
fn limitedSlope(left: vec3f, right: vec3f) -> vec3f {
  return clamp(left, min(right, vec3f(0.0)), max(right, vec3f(0.0)));
}
// Stochastic rounding *before* the rgba16float store: sub-ULP innovations
// survive long histories, regardless of the device's storage rounding mode.
fn historyRound(value: vec3f, u: f32) -> vec3f {
  let c = clamp(value, vec3f(0), vec3f(${HALF_FLOAT_MAX}));
  let exponent = bitcast<vec3u>(max(c, vec3f(0.00006103515625))) & vec3u(0x7f800000u);
  let ulp = bitcast<vec3f>(exponent - vec3u(10u << 23u));
  return floor(c / ulp + u) * ulp;
}
// Without usable history, seed from the current frame alone.
fn seed(beauty: texture_2d<f32>, linear: sampler, p: vec2f, invIn: vec2f,
  lo: vec3f, hi: vec3f, z: f32) -> vec4f {
  return vec4f(clamp(textureSampleLevel(beauty, linear, (p + 0.5) * invIn, 0).rgb, lo, hi), packSurface(z, 1));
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
  let inIdx = vec2i(inPixel);
  let c = textureLoad(beauty, inIdx, 0).rgb;
  if (phase.w == 0.0 || hdrWeight(luma(c)) >= 1.0) { return vec4f(0.0, 0.0, 0.0, -1.0); }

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
  let hIn = resampleJet(hist, gradHist, prev).rgb * phase.z;
  let res = c - hIn;
  let padIn = vec3f(0.002) + (hi - lo) * 0.08;
  let locusErr = relErr(max(abs(res) - padIn, vec3f(0.0)), min(c, hIn), 0.02);
  return vec4f(clamp(res, vec3f(-${HALF_FLOAT_MAX}), vec3f(${HALF_FLOAT_MAX})), min(locusErr, ${HALF_FLOAT_MAX}));
}`,
  [metadata, resample]
);

const resolve = wgslFn(
  `fn temporalResolve(pixel: vec2u, beauty: texture_2d<f32>, guide: texture_2d<f32>,
    motion: texture_2d<f32>, residual: texture_2d<f32>, hist: texture_2d<f32>,
    linear: sampler, gradHist: texture_2d<u32>, dims: vec4f, phase: vec4f,
    skyToPrev: mat4x4f, eyeShift: f32, jet: ptr<private, u32>) -> vec4f {
  // Naga (Firefox) can't store to a storage-texture parameter, so the kernel stores
  // *jet; seed returns keep the zero gradient it was initialised with.
  // dims = input size, inverse display size. phase = input jitter, gain ratio, history valid.
  let uv = (vec2f(pixel) + 0.5) * dims.zw;
  let scale = dims.xy * dims.zw;
  let invScale = 1.0 / scale;
  let invIn = 1.0 / dims.xy;
  // Location of the output centre on this frame's *jittered input* lattice.
  let p = uv * dims.xy - 0.5 - phase.xy;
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
  let zCell = array<f32, 4>(z00, z10, z01, z11);
  let iCell = array<vec2i, 4>(i00, i10, i01, i11);
  let edgeCell = !sameSurface(z00, z10, 1.0, 0.0)
              || !sameSurface(z00, z01, 1.0, 0.0)
              || !sameSurface(z00, z11, 1.0, 0.0);

  let kNear = select(0, 1, frac.x >= 0.5) + select(0, 2, frac.y >= 0.5);
  var at = iCell[kNear];
  var z = zCell[kNear];
  let directHit = all(abs((p - vec2f(at)) * invScale) <= vec2f(0.5));
  if (!edgeCell) {
    // Continuous planar depth interpolation across smooth same-surface cells.
    z = mix(mix(z00, z10, frac.x), mix(z01, z11, frac.x), frac.y);
  }

  let area = scale.x * scale.y;
  let dstDim = vec2i(textureDimensions(hist));
  let dstSize = vec2f(dstDim);
  let dstMax = dstDim - vec2i(1);
  let ray = skyToPrev * vec4f(uv * vec2f(2, -2) + vec2f(-1, 1), 1, 1);

  // On depth-discontinuity cells, give unhit display sub-pixels the foreground-most
  // corner surface that the display-resolution depth history confirms (closest corner
  // breaks same-surface ties) instead of a coarse nearest-texel Voronoi block.
  var prev = vec2f(-1.0);
  if (edgeCell && !directHit && phase.w > 0.0) {
    var bestKey = 1e10;
    var bestD2 = 1e10;
    for (var k = 0; k < 4; k++) {
      let zk = zCell[k];
      let key = select(zk, 1e9, zk == 0.0);
      let d = vec2f(iCell[k]) - p;
      let d2 = dot(d, d);
      // Once a corner is accepted (prev set), z holds its depth.
      let same = prev.x >= 0.0 && sameSurface(zk, z, 1.0, 0.0);
      if (!select(key < bestKey, d2 < bestD2, same)) { continue; }
      let prevK = reproject(motion, iCell[k], uv, zk, ray);
      if (prevK.x < 0.0) { continue; }
      let histZ = surfaceZ(textureLoad(hist, clamp(vec2i(prevK * dstSize), vec2i(0), dstMax), 0).a);
      if (sameSurface(zk, histZ, ray.w, eyeShift)) {
        at = iCell[k];
        z = zk;
        prev = prevK;
        bestKey = key;
        bestD2 = d2;
      }
    }
  }
  let delta = p - vec2f(at);

  let c = textureLoad(beauty, at, 0).rgb;
  let l = textureLoad(beauty, max(at - vec2i(1, 0), vec2i(0)), 0).rgb;
  let r = textureLoad(beauty, min(at + vec2i(1, 0), last), 0).rgb;
  let t = textureLoad(beauty, max(at - vec2i(0, 1), vec2i(0)), 0).rgb;
  let b = textureLoad(beauty, min(at + vec2i(0, 1), last), 0).rgb;
  let lo = min(c, min(min(l, r), min(t, b)));
  let hi = max(c, max(max(l, r), max(t, b)));
  let loY = luma(lo);
  let hiY = luma(hi);

  // A resolved edge already matched history at prev.
  if (prev.x < 0.0 && phase.w > 0.0) { prev = reproject(motion, at, uv, z, ray); }
  if (prev.x < 0.0) { return seed(beauty, linear, p, invIn, lo, hi, z); }

  let hpos = prev * dstSize;
  let hIdx = clamp(vec2i(hpos), vec2i(0), dstMax);
  let point = textureLoad(hist, hIdx, 0);
  let prevZ = surfaceZ(point.a);
  let travel = length((prev - uv) * dstSize);
  let still = 1.0 - smoothstep(0.02, 1.5, travel);
  let offsets = array<vec2i, 4>(vec2i(-1, 0), vec2i(1, 0), vec2i(0, -1), vec2i(0, 1));
  var correspondence = 1.0;
  var zOut = z;
  if (!sameSurface(z, prevZ, ray.w, eyeShift)) {
    // Coverage can change under jitter without a disocclusion: reuse history if
    // the old surface touches the 4-neighbour guide footprint at matching motion;
    // if a thin static surface missed the guide entirely, rescue via display-res history
    // depth borders (two-sided when prevZ is closer to reject moving disocclusions).
    correspondence = 0.0;
    var guideHit = false;
    for (var k = 0; k < 4; k++) {
      let n = clamp(at + offsets[k], vec2i(0), last);
      let nz = textureLoad(guide, n, 0).r;
      if (sameSurface(nz, prevZ, ray.w, eyeShift)) {
        let alt = prevUV(motion, n, uv, nz, ray);
        correspondence = 1.0 - smoothstep(0.0, 1.5, length((alt - prev) * dstSize));
        guideHit = true;
        break;
      }
    }
    // Neighbours (bit k) where the history already held the current surface.
    var border = 0u;
    if (!guideHit) {
      let corStep = i32(ceil(max(invScale.x, invScale.y)));
      for (var k = 0; k < 4; k++) {
        let z1 = surfaceZ(textureLoad(hist, clamp(hIdx + offsets[k], vec2i(0), dstMax), 0).a);
        var m = sameSurface(z, z1, ray.w, eyeShift);
        if (corStep > 1) {
          let z2 = surfaceZ(textureLoad(hist, clamp(hIdx + offsets[k] * corStep, vec2i(0), dstMax), 0).a);
          m = m || sameSurface(z, z2, ray.w, eyeShift);
        }
        if (m) { border |= 1u << u32(k); }
      }
      let closer = z > 0.0 && (prevZ == 0.0 || z < prevZ);
      if (select((border & 3u) == 3u || (border & 12u) == 12u, border != 0u, closer)) { correspondence = still; }
    }
    // Layers that move together (fronds, railings) can't uncover each other, so a
    // mismatch on their border is jitter aliasing: keep history instead of reseeding.
    // Away from a border the old surface really left.
    if (correspondence <= 0.0 && edgeCell && border != 0u) {
      var spread = 0.0;
      for (var k = 0; k < 4; k++) {
        let alt = prevUV(motion, iCell[k], uv, zCell[k], ray);
        spread = max(spread, length((alt - prev) * dstSize));
      }
      correspondence = 1.0 - smoothstep(0.25, 1.0, spread);
    }
    if (correspondence <= 0.0) {
      return seed(beauty, linear, p, invIn, lo, hi, z);
    }
    // Hold display-res surface depth across off-centre jitter misses while still so
    // downstream fog does not toggle near/far haze on every jitter phase.
    if (still > 0.5 && max(abs(delta.x), abs(delta.y)) > 0.25) {
      zOut = prevZ;
    }
  }

  let hdrGuard = hdrWeight(max(hiY, luma(point.rgb) * phase.z));
  let jetW = 1.0 - hdrGuard;

  var h = point.rgb;
  var gPrev = vec2f(0.0);
  if (travel <= 0.015) {
    gPrev = unpack2x16float(textureLoad(gradHist, hIdx, 0).x);
  } else {
    if (hdrGuard < 1.0) {
      let moved = resampleJet(hist, gradHist, prev);
      h = moved.rgb;
      gPrev = moved.grad;
    }
    if (hdrGuard > 0.0) { h = mix(h, cubicCross(hist, linear, hpos - 0.5, dims.zw), hdrGuard); }
  }
  h *= phase.z;
  gPrev *= phase.z;

  // Bound stored gradient by local neighborhood contrast so disappeared HDR
  // lamps immediately collapse g -> 0 with zero trailing.
  let gLim = max(hiY - loY, 0.005) * 2.5;
  let gClamped = clamp(gPrev, vec2f(-gLim), vec2f(gLim));

  // 1x neighborhood rectification for HDR emitters and the fallback blend.
  let oldMass = surfaceMass(point.a);
  let pad = (0.002 + min(c, hi - lo) * 0.08) * (oldMass / 15.0);
  let rect1x = clamp(h, max(vec3f(0.0), lo - pad), hi + pad);
  let agree1x = 1.0 - saturate(relErr(abs(h - rect1x), rect1x, 0.02));

  // 2x2 depth-gated adjoint back-projection of the low-res forward residuals.
  // Gaussian SR kernel (~0.05 at 1 display px) limits cross-pixel bleed
  // at native 100% while seamlessly combining same-surface sub-native samples;
  // off-centre, a bilinear term tracks lighting drift (Pass 1 rejects HDR emitters).
  let wDisp = srWeight(-delta * invScale);
  let inBox = wDisp.x;
  let wNearest = wDisp.y;
  let a2 = area * area;
  let aMove = a2 * (1.0 - still);
  let dcScale = (1.0 - wNearest) * 0.6;
  var resSum = vec3f(0.0);
  var wSum = 0.0;
  var errSum = 0.0;
  var gNum = vec2f(0.0);
  var gDen = vec2f(0.0);
  if (hdrGuard < 1.0) {
    for (var k = 0; k < 4; k++) {
      let rk = textureLoad(residual, iCell[k], 0);
      if (rk.a < 0.0 || (edgeCell && !sameSurface(z, zCell[k], 1.0, 0.0))) { continue; }
      let sk = (vec2f(iCell[k]) - p) * invScale;
      let wk = srWeight(sk);
      let wkSr = mix(wk.y, wk.x, aMove);
      let bil = select(1.0 - frac.x, frac.x, (k & 1) == 1) * select(1.0 - frac.y, frac.y, k >= 2);
      let w = wkSr + dcScale * bil;
      resSum += rk.rgb * w;
      wSum += w;
      errSum += rk.a * w;
      gNum += (wkSr * luma(rk.rgb)) * sk;
      gDen += wkSr * sk * sk;
    }
  }

  let hasRes = wSum > 0.0001;
  let wMove = min(wSum, 1.0);
  let resMove = select(vec3f(0.0), resSum / wSum, hasRes);
  let locusErr = select(1.0, errSum / wSum, hasRes);
  let trailExcess = (1.0 - still) * smoothstep(2.0, 4.0, luma(h) / max(hiY, 0.01));
  // No residual (locusErr = 1) or an HDR emitter (jetW = 0) zeroes locusAgree.
  let locusAgree = (1.0 - smoothstep(0.20, 0.50, locusErr)) * (1.0 - trailExcess) * (1.0 - a2 * aMove) * jetW;
  let agreeJet = max(agree1x, locusAgree);

  // Reciprocal display-res history agreement: only relax rejection while still when
  // the new sample c already lies inside the previous frame's local history range
  // with real local contrast (protects thin jittered edges without trailing area
  // lighting changes like muzzle-flash spill or moving shadows on static geometry).
  // agree1x >= 0.99 already saturates agreement, so skip the history loads there.
  var histAgree = 0.0;
  if (still > 0.0 && hdrGuard < 1.0 && agree1x < 0.99) {
    let hStep = i32(round(0.75 * max(invScale.x, invScale.y)));
    var hMin = point.rgb;
    var hMax = point.rgb;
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
    let hasEdge = smoothstep(0.35, 0.85, maxc(hDiff) / max(maxc(abs(c - h)), 0.0001));
    let hPad = vec3f(0.002) + hDiff * 0.08;
    let cRect = clamp(c, max(vec3f(0.0), hMin - hPad), hMax + hPad);
    let cBase = min(c, cRect) + select(vec3f(0.0), hDiff * 0.5, edgeCell);
    histAgree = (1.0 - saturate(relErr(abs(c - cRect), cBase, 0.005))) * hasEdge;
  }
  let stillTrust = still * jetW * histAgree;
  let effAgree = mix(agreeJet, 1.0, 0.75 * stillTrust);
  let confidence = min(oldMass, mix(4.0, 15.0, still)) * effAgree * correspondence;
  // Each resampling of moving, upscaled history adds error, so it weighs less than its mass.
  let prior = confidence / (1.0 + 0.35 * (1.0 - area) * (1.0 - still) * confidence);
  let retained = prior * (1.0 + area * still * smoothstep(8.0, 15.0, confidence));

  let wBp = mix(wMove, inBox, still);

  let massHit = mix(wNearest, inBox, still);
  let wFall = max(massHit, (1.0 - agree1x) * (1.0 - stillTrust));
  // A jitter sample is an observation, not a blurred 3x3 image. Transport a
  // local ramp to the output centre, but don't extrapolate across extrema.
  let obs = clamp(c + limitedSlope(c - l, r - c) * delta.x + limitedSlope(c - t, b - c) * delta.y, lo, hi);

  // One weighted update from the rectified history: the observation, replaced by
  // back-projected residuals as they earn trust, or by the raw sample when still.
  let trust = select(0.0, agreeJet * jetW, hasRes);
  let hBase = mix(rect1x, h, max(locusAgree, stillTrust));
  let moving = mix(obs - hBase, resMove + h - hBase, trust);
  let innovation = mix(moving, c - hBase, still * inBox);
  let wObs = mix(wFall, wBp, trust);
  let result = max(vec3f(0.0), hBase + innovation * (wObs / max(retained + wObs, 0.0001)));

  // 2x2 adjoint gradient update driven by the exact Hermite residuals along sk.
  let nEff = max(retained * mix(1.0, 0.5, still), 2.0);
  let gOut = clamp((gClamped + (6.0 / (nEff + 6.0 * gDen)) * gNum) * trust, vec2f(-gLim), vec2f(gLim));
  *jet = pack2x16float(gOut);

  let u = fract(f32(((pixel.x * 73u) ^ (pixel.y * 151u)) & 255u) / 256.0 + phase.y + 0.5);
  return vec4f(historyRound(result, u), packSurface(zOut, confidence + f32(u < massHit)));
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
  private readonly inverse = new Matrix4();
  private readonly lastProjection = new Matrix4();
  private readonly lastView = new Matrix4();
  private readonly relative = new Matrix4();
  private index = 0;
  private sample = 0;
  private phaseBaseX = 0;
  private phaseBaseY = 0;
  private lastGain = 0;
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
    let vdx = 0;
    let vdy = 0;
    if (valid) {
      // Screen-centre shift; w = relative.elements[10] >= 0.85 since there was no cut.
      const e = this.skyToPrev.value.elements;
      const rw = e[11] + e[15];
      vdx = -((e[8] + e[12]) / rw) * 0.5 * width;
      vdy = ((e[9] + e[13]) / rw) * 0.5 * height;
    }
    if (Math.hypot(vdx, vdy) < 0.25) {
      this.phaseBaseX = 0;
      this.phaseBaseY = 0;
    } else {
      this.phaseBaseX = (this.phaseBaseX + vdx * (inputW / width)) % 1;
      this.phaseBaseY = (this.phaseBaseY + vdy * (inputH / height)) % 1;
    }
    const j = jitter[this.sample];
    this.sample = (this.sample + 1) % PHASES;
    const sx = j.x + this.phaseBaseX;
    const sy = j.y + this.phaseBaseY;
    const jx = sx - Math.floor(sx + 0.5);
    const jy = sy - Math.floor(sy + 0.5);
    this.phase.value.set(jx, jy, this.lastGain ? gain / this.lastGain : 1, valid ? 1 : 0);
    this.lastView.copy(camera.matrixWorldInverse);
    this.lastProjection.copy(this.projection);
    this.lastGain = gain;
    this.index = 1 - this.index;
    // Translate clip XY by jitter * clip W. Unlike setViewOffset this preserves
    // aspect, film shift and authored sub-frusta; velocity stays unjittered.
    velocity.setProjectionMatrix(this.projection);
    camera.projectionMatrix.elements[8] += (2 * jx) / inputW;
    camera.projectionMatrix.elements[9] -= (2 * jy) / inputH;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }

  end(): void {
    velocity.setProjectionMatrix(null);
    this.camera.projectionMatrix.copy(this.projection);
    this.camera.projectionMatrixInverse.copy(this.inverse);
  }
}
