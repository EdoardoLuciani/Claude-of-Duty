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
const SURFACE_Z_WGSL = `fn surfaceZ(a: f32) -> f32 {
  return unpack2x16float(pack2x16float(vec2f(a, 0.0)) & 65520u).x - 1.0;
}`;
export const surfaceZ = wgslFn(SURFACE_Z_WGSL);
const surfaceDepth = wgsl(SURFACE_Z_WGSL);
const metadata = wgsl(`
fn packSurface(z: f32, mass: f32) -> f32 {
  let bits = pack2x16float(vec2f(1.0 + z, 0.0));
  return unpack2x16float((bits & 65520u) | u32(clamp(round(mass), 1.0, 15.0))).x;
}
fn surfaceMass(a: f32) -> f32 { return f32(pack2x16float(vec2f(a, 0)) & 15u); }
fn sameSurface(z: f32, prevZ: f32, rayScale: f32, shift: f32) -> bool {
  if (z == 0 || prevZ == 0) { return z == prevZ; }
  return abs(z * rayScale + shift - prevZ) <= 0.06 * max(z, 1.0);
}
`);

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

const resolve = wgslFn(
  `fn temporalResolve(pixel: vec2u, beauty: texture_2d<f32>, guide: texture_2d<f32>,
    motion: texture_2d<f32>, hist: texture_2d<f32>, linear: sampler,
    gradHist: texture_2d<u32>, dims: vec4f, phase: vec4f, skyToPrev: mat4x4f,
    eyeShift: f32, jet: ptr<private, u32>) -> vec4f {
  // dims = input size, inverse display size. phase = input jitter, gain ratio, history valid.
  let uv = (vec2f(pixel) + 0.5) * dims.zw;
  let scale = dims.xy * dims.zw;
  let invScale = 1.0 / scale;
  let invIn = 1.0 / dims.xy;
  // Location of the output centre on this frame's *jittered input* lattice.
  let p = uv * dims.xy - 0.5 - phase.xy;
  let nearest = floor(p + 0.5);
  let delta = p - nearest;
  let last = vec2i(dims.xy) - 1;
  let at = clamp(vec2i(nearest), vec2i(0), last);
  let z = textureLoad(guide, at, 0).r;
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
  let distance = abs(delta) * invScale;
  let support = 1.0 - smoothstep(vec2f(0.48), vec2f(0.60), distance);
  let hit = support.x * support.y;

  let area = scale.x * scale.y;
  let upscaling = area < 0.999;
  let mass = select(max(0.025, hit), hit, upscaling);
  if (phase.w == 0.0) {
    return seed(beauty, linear, p, invIn, upscaling, lo, hi, z);
  }

  // The sky never writes object velocity. Reproject a direction (w=0), not
  // a stationary screen pixel and not a finite point translated with the eye.
  let ray = skyToPrev * vec4f(uv * vec2f(2, -2) + vec2f(-1, 1), 1, 1);
  var prev = uv - textureLoad(motion, at, 0).xy * vec2f(0.5, -0.5);
  let skyUV = ray.xy / max(0.0001, ray.w) * vec2f(0.5, -0.5) + 0.5;
  if (z == 0.0) {
    if (ray.w <= 0.0) {
      return seed(beauty, linear, p, invIn, upscaling, lo, hi, z);
    }
    prev = skyUV;
  }
  if (any(prev < vec2f(0)) || any(prev >= vec2f(1))) {
    return seed(beauty, linear, p, invIn, upscaling, lo, hi, z);
  }

  let dstDim = vec2i(textureDimensions(hist));
  let dstSize = vec2f(dstDim);
  let dstMax = dstDim - vec2i(1);
  let hpos = prev * dstSize;
  let hIdx = clamp(vec2i(hpos), vec2i(0), dstMax);
  let point = textureLoad(hist, hIdx, 0);
  let prevZ = surfaceZ(point.a);
  var correspondence = 1.0;
  if (!sameSurface(z, prevZ, ray.w, eyeShift)) {
    // Coverage can change under jitter without a disocclusion. Reuse that
    // mixed pixel only if the old surface still touches the footprint AND
    // both surfaces trace back to nearly the same display pixel. Unlike a
    // static-camera exception this still rejects an independently moving edge.
    let offsets = array<vec2i, 4>(vec2i(-1, 0), vec2i(1, 0), vec2i(0, -1), vec2i(0, 1));
    correspondence = 0.0;
    for (var k = 0; k < 4; k++) {
      let n = clamp(at + offsets[k], vec2i(0), last);
      let nz = textureLoad(guide, n, 0).r;
      if (sameSurface(nz, prevZ, ray.w, eyeShift)) {
        let alt = select(uv - textureLoad(motion, n, 0).xy * vec2f(0.5, -0.5), skyUV, nz == 0);
        correspondence = 1.0 - smoothstep(0.25, 1.5, length((alt - prev) * dstSize));
        break;
      }
    }
    if (correspondence <= 0.0) {
      return seed(beauty, linear, p, invIn, upscaling, lo, hi, z);
    }
  }

  let hdrGuard = hdrWeight(max(hiY, luma(point.rgb) * phase.z));

  let travel = length((prev - uv) * dstSize);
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
  let sJet = clamp(sDisp, vec2f(-0.55), vec2f(0.55));
  let still = 1.0 - smoothstep(0.02, 1.5, travel);

  // Predictive rectification: test the expected jittered observation L + g·δ
  // against the neighborhood bounds instead of falsely chopping converged
  // sub-pixel extrema. On HDR emitters (hdrGuard=1) this is the 1x rectification.
  let pad = (0.002 + min(c, hi - lo) * 0.08) * (oldMass / 15.0);
  let padY = (0.002 + min(cY, hiY - loY) * 0.08) * (oldMass / 15.0);
  let rect1x = clamp(h, max(vec3f(0.0), lo - pad), hi + pad);
  let res1x = abs(h - rect1x) / (0.02 + rect1x);
  let agree1x = 1.0 - clamp(max(res1x.r, max(res1x.g, res1x.b)), 0.0, 1.0);

  let hY = luma(h);
  let predOff = dot(gClamped, sJet) * (1.0 - still);
  let yPred = hY + predOff;
  let yPredRect = clamp(yPred, max(0.0, loY - padY), hiY + padY);
  let ySlack = min(abs(predOff), (hiY - loY) * 0.5);
  let yRect = clamp(hY + (yPredRect - yPred), max(0.0, loY - padY - ySlack), hiY + padY + ySlack);
  let hScaled = withLuma(h, hY, yRect);
  let rgbSlack = min(vec3f(abs(predOff)), (hi - lo) * 0.5);
  var rectJet = clamp(hScaled, max(vec3f(0.0), lo - pad - rgbSlack), hi + pad + rgbSlack);

  let lumaRes = abs(yPred - yPredRect) / (0.02 + yPredRect);
  let residual = abs(hScaled - rectJet) / (0.02 + rectJet);
  var agreeJet = 1.0 - clamp(max(lumaRes, max(residual.r, max(residual.g, residual.b))), 0.0, 1.0);

  // For unhit subnative display pixels, test anti-ghosting at the actual
  // low-res sample locus instead of chopping converged peaks with coarse taps,
  // and sync low-frequency view-dependent lighting drift via (c - hIn).
  if (upscaling && hit < 0.5 && hdrGuard < 1.0 && oldMass >= 2.0) {
    let hposIn = clamp(hpos + sDisp, vec2f(0.5), dstSize - vec2f(0.5));
    let hIn = resampleJet(hist, gradHist, hposIn, dstMax).rgb * phase.z;
    let padIn = vec3f(0.002) + (hi - lo) * 0.08;
    let inDiff = max(abs(c - hIn) - padIn, vec3f(0.0)) / (0.02 + min(c, hIn));
    let locusErr = max(inDiff.r, max(inDiff.g, inDiff.b));
    let trailGuard = 1.0 - (1.0 - still) * smoothstep(2.0, 4.0, hY / max(hiY, 0.01));
    let unlock = (1.0 - smoothstep(0.15, 0.45, locusErr))
               * smoothstep(2.0, 5.0, oldMass)
               * (1.0 - hit)
               * trailGuard;
    let dcGain = (1.0 - still) * (1.0 - hit) / (min(oldMass, 5.0) + 1.0);
    let hSynced = max(vec3f(0.0), h + (c - hIn) * dcGain);
    rectJet = mix(rectJet, hSynced, unlock);
    agreeJet = mix(agreeJet, 1.0, unlock);
  }

  let rectified = mix(rectJet, rect1x, hdrGuard);
  let agreement = mix(agreeJet, agree1x, hdrGuard);
  let confidence = min(oldMass, mix(5.0, 15.0, still)) * agreement * correspondence;
  let retained = confidence * (1.0 + area * still * smoothstep(8.0, 15.0, confidence));

  // Compensate only the *current* minification footprint in motion, not converged
  // holds or stored history. Under motion, transport the current jitter sample
  // via the learned sub-pixel gradient (bounded to avoid coarse-lattice overshoot).
  let detail = clamp((c - (l + r + t + b) * 0.25) * (1.0 - area) / 3.0, -0.15 * c, 0.15 * c) * (1.0 - still);
  let detailY = luma(detail);
  let obsY = max(0.0, cY - predOff);
  let obsJet = clamp(withLuma(c, cY, obsY), max(vec3f(0.0), lo - rgbSlack), hi + rgbSlack);
  let obsMove = mix(obs, obsJet, smoothstep(2.0, 5.0, confidence) * (1.0 - hdrGuard));
  let observation = mix(obsMove, c, still * mass) + detail;

  // Under motion a subnative input misses some output pixels on every phase;
  // only blend spatial fill while history confidence is still low.
  let fill = select(0.0, 0.75 * (1.0 - still) * (1.0 - mass) * smoothstep(4.0, 1.0, confidence), upscaling);
  let holdFallback = select(0.0, 0.025 * still * (1.0 - smoothstep(0.0, 1.0, confidence)), upscaling && mass < 0.025);
  let spatialW = fill + holdFallback;
  var spatial = obs;
  if (spatialW > 0.0001) { spatial = upscaled(beauty, linear, p, invIn, lo, hi); }
  let wSum = retained + mass + spatialW;
  let result = select(
    spatial,
    (rectified * retained + observation * mass + (spatial + detail) * spatialW) / wSum,
    wSum > 0.0001
  );

  // Online WLS / NLMS gradient update from the bounded jitter offset sJet.
  let innov = (cY + detailY) - (luma(rectified) + dot(gClamped, sJet));
  let s2 = dot(sJet, sJet);
  let nEff = mix(max(retained, 2.0), max(retained * 0.5, 4.0), still);
  let gGain = (6.0 * mass) / (nEff + mass * (1.0 + 6.0 * s2));
  let gOut = clamp(gClamped + gGain * innov * sJet, vec2f(-gLim), vec2f(gLim)) * (1.0 - hdrGuard);
  *jet = pack2x16float(gOut);

  let zPrevExpected = select(0.0, max(0.0, (prevZ - eyeShift) / max(ray.w, 0.0001)), prevZ > 0.0);
  let zOut = select(z, zPrevExpected, upscaling && mass < 0.1 && agreement > 0.25);
  let u = fract(f32(((pixel.x * 73u) ^ (pixel.y * 151u)) & 255u) / 256.0 + phase.y + 0.5);
  return vec4f(historyRound(result, u), packSurface(zOut, confidence + select(0.0, 1.0, u < mass)));
}`,
  [surfaceDepth, metadata, resample]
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

/** One display-resolution dispatch. Both images alternate between sampled and
 * storage roles; no depth copy, seed draw, intermediate sharpen or readback. */
export class TemporalResolve {
  private readonly buffers = [new StorageTexture(), new StorageTexture()];
  private readonly gradBuffers = [new StorageTexture(), new StorageTexture()];
  private readonly history = uniformTexture(this.buffers[1]);
  private readonly destination = storageTexture(this.buffers[0]);
  private readonly gradHistory = uniformTexture(this.gradBuffers[1]);
  private readonly gradDestination = storageTexture(this.gradBuffers[0]);
  readonly output = uniformTexture(this.buffers[0]);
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
  private lastPhaseX = 0;
  private lastPhaseY = 0;
  private hasLastPhase = false;
  readonly kernel;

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
    this.kernel = Fn((): void => {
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
    this.kernel.dispatchSize = this.dispatch;
  }

  reset(): void {
    this.lastGain = 0;
    this.sample = 0;
    this.blockUsed = 0;
    this.phaseBaseX = 0;
    this.phaseBaseY = 0;
    this.jitterEmaX = 0;
    this.jitterEmaY = 0;
    this.hasLastPhase = false;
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
    const sparse = inputW * inputH * 2 <= width * height;
    let jx: number;
    let jy: number;
    if (!sparse) {
      const j = jitter[this.sample];
      jx = j.x;
      jy = j.y;
      this.sample = (this.sample + 1) % PHASES;
    } else {
      let vx = 0;
      let vy = 0;
      if (!valid) {
        this.phaseBaseX = 0;
        this.phaseBaseY = 0;
        this.jitterEmaX = 0;
        this.jitterEmaY = 0;
        this.hasLastPhase = false;
      } else {
        const e = this.skyToPrev.value.elements;
        const rw = e[11] + e[15];
        if (rw > 0.0001) {
          vx = -((e[8] + e[12]) / rw) * 0.5 * inputW;
          vy = ((e[9] + e[13]) / rw) * 0.5 * inputH;
        }
      }
      const moving = valid && Math.hypot(vx, vy) >= 0.02;
      const blockBase = this.sample & ~3;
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
        this.phaseBaseX = (((this.phaseBaseX + vx) % 1) + 1) % 1;
        this.phaseBaseY = (((this.phaseBaseY + vy) % 1) + 1) % 1;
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
          const ex = Math.max(0, Math.abs(cx) - 0.46);
          const ey = Math.max(0, Math.abs(cy) - 0.46);
          let dPrev = 0;
          if (this.hasLastPhase) {
            const px = (((this.phaseBaseX - cx) % 1) + 1) % 1;
            const py = (((this.phaseBaseY - cy) % 1) + 1) % 1;
            let dx = Math.abs(px - this.lastPhaseX);
            if (dx > 0.5) dx = 1 - dx;
            let dy = Math.abs(py - this.lastPhaseY);
            if (dy > 0.5) dy = 1 - dy;
            dPrev = dx * dx + dy * dy;
          }
          const score = 0.5 * dPrev - (bx * bx + by * by) - 2 * (ex * ex + ey * ey);
          if (score > bestScore) {
            bestScore = score;
            pick = b;
            jx = cx;
            jy = cy;
          }
        }
      }
      this.blockUsed |= 1 << pick;
      if (this.blockUsed === 15) {
        this.blockUsed = 0;
        this.sample = (blockBase + 4) % PHASES;
      }
      this.jitterEmaX = 0.7 * this.jitterEmaX + jx;
      this.jitterEmaY = 0.7 * this.jitterEmaY + jy;
      this.lastPhaseX = (((this.phaseBaseX - jx) % 1) + 1) % 1;
      this.lastPhaseY = (((this.phaseBaseY - jy) % 1) + 1) % 1;
      this.hasLastPhase = true;
    }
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
    this.kernel.dispose();
    for (const buffer of this.buffers) buffer.dispose();
    for (const buffer of this.gradBuffers) buffer.dispose();
  }
}
