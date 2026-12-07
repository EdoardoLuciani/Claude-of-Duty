import {
  Fn,
  If,
  globalId,
  textureSize,
  storageTexture,
  uniform,
  uniformTexture,
  velocity,
  wgsl,
  wgslFn,
} from 'three/tsl';
import { HalfFloatType, Matrix4, StorageTexture, Vector2, Vector4 } from 'three/webgpu';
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

// A five-fetch cubic cross. Solve the inner tap's centroid AFTER choosing the
// four negative lobes. Both the DC gain and first spatial moment are then exact
// at every phase: repeated fractional reprojections don't push a ramp sideways.
const resample = wgsl(`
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
`);

const resolve = wgslFn(
  `fn temporalResolve(pixel: vec2u, beauty: texture_2d<f32>, guide: texture_2d<f32>,
    motion: texture_2d<f32>, hist: texture_2d<f32>, linear: sampler, dims: vec4f,
    phase: vec4f, skyToPrev: mat4x4f, eyeShift: f32) -> vec4f {
  // dims = input size, inverse display size. phase = input jitter, gain ratio, history valid.
  let uv = (vec2f(pixel) + 0.5) * dims.zw;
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

  // A jitter sample is an observation, not a blurred 3x3 image. Transport a
  // local ramp to the output centre, but don't extrapolate across extrema.
  let obs = clamp(c + limitedSlope(c - l, r - c) * delta.x + limitedSlope(c - t, b - c) * delta.y, lo, hi);
  let distance = abs(delta) / (dims.xy * dims.zw);
  let support = 1.0 - smoothstep(vec2f(0.48), vec2f(0.60), distance);
  let mass = max(0.025, support.x * support.y);

  // A lone observation is not an integral. On a cut or a genuinely new
  // surface, interpolate the current frame rather than magnifying one texel.
  let area = dims.x * dims.z * dims.y * dims.w;
  let upscaling = area < 0.999;
  var spatial: vec3f;
  if (upscaling) {
    spatial = clamp(cubicCross(beauty, linear, p, 1.0 / dims.xy), lo, hi);
  } else {
    spatial = textureSampleLevel(beauty, linear, (p + 0.5) / dims.xy, 0).rgb;
  }
  let seed = vec4f(spatial, packSurface(z, 1));
  if (phase.w == 0.0) { return seed; }

  // The sky never writes object velocity. Reproject a direction (w=0), not
  // a stationary screen pixel and not a finite point translated with the eye.
  let ray = skyToPrev * vec4f(uv * vec2f(2, -2) + vec2f(-1, 1), 1, 1);
  var prev = uv - textureLoad(motion, at, 0).xy * vec2f(0.5, -0.5);
  let skyUV = ray.xy / max(0.0001, ray.w) * vec2f(0.5, -0.5) + 0.5;
  if (z == 0.0) {
    if (ray.w <= 0.0) { return seed; }
    prev = skyUV;
  }
  if (any(prev < vec2f(0)) || any(prev >= vec2f(1))) { return seed; }

  let dstSize = vec2f(textureDimensions(hist));
  let hpos = prev * dstSize;
  let point = textureLoad(hist, vec2i(hpos), 0);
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
    if (correspondence <= 0.0) { return seed; }
  }

  let travel = length((prev - uv) * dstSize);
  var h = point.rgb;
  if (travel > 0.015) { h = cubicCross(hist, linear, hpos - 0.5, dims.zw); }
  h *= phase.z; // history and observation must have the same pre-exposure

  // Allow small radiometric disagreement on an established surface, never an
  // HDR outlier simply because the last frame happened to contain a lamp.
  let oldMass = surfaceMass(point.a);
  let pad = (0.002 + min(c, hi - lo) * 0.08) * (oldMass / 15.0);
  let rectified = clamp(h, max(vec3f(0), lo - pad), hi + pad);
  let residual = abs(h - rectified) / (0.02 + rectified);
  let agreement = 1.0 - clamp(max(residual.r, max(residual.g, residual.b)), 0.0, 1.0);
  let still = 1.0 - smoothstep(0.02, 1.5, travel);
  let confidence = min(oldMass, mix(5.0, 15.0, still)) * agreement * correspondence;
  let retained = confidence * (1.0 + area * still * smoothstep(8.0, 15.0, confidence));

  // Compensate only the *current* minification footprint, not the stored
  // history. A bounded Laplacian cannot recursively sharpen a highlight.
  let detail = clamp((c - (l + r + t + b) * 0.25) * (1.0 - area) / 3.0, -0.15 * c, 0.15 * c);
  let observation = mix(obs, c, still * mass) + detail;
  // Under motion a subnative input misses some output pixels on every phase.
  // Fill the missing support from the bounded spatial reconstruction instead
  // of repeatedly filtering history with almost no new information.
  let fill = select(0.0, 0.75 * (1.0 - still) * (1.0 - mass), upscaling);
  let result = (rectified * retained + observation * mass + (spatial + detail) * fill) / (retained + mass + fill);
  let u = fract(f32(((pixel.x * 73u) ^ (pixel.y * 151u)) & 255u) / 256.0 + phase.y + 0.5);
  return vec4f(historyRound(result, u), packSurface(z, confidence + select(0.0, 1.0, u < mass)));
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

/** One display-resolution dispatch. Both images alternate between sampled and
 * storage roles; no depth copy, seed draw, intermediate sharpen or readback. */
export class TemporalResolve {
  private readonly buffers = [new StorageTexture(), new StorageTexture()];
  private readonly history = uniformTexture(this.buffers[1]);
  private readonly destination = storageTexture(this.buffers[0]);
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
  private lastGain = 0;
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
    this.kernel = Fn((): void => {
      const extent = textureSize(this.history).toIVec2();
      If(globalId.x.lessThan(extent.x).and(globalId.y.lessThan(extent.y)), (): void => {
        this.destination.store(
          globalId.xy,
          resolve({
            pixel: globalId.xy,
            beauty,
            guide,
            motion,
            hist: this.history,
            linear: this.history,
            dims: this.dims,
            phase: this.phase,
            skyToPrev: this.skyToPrev,
            eyeShift: this.eyeShift,
          })
        );
      });
    })()
      .computeKernel([8, 8, 1])
      .setName('World temporal resolve');
    this.kernel.dispatchSize = this.dispatch;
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
      this.dispatch[0] = Math.ceil(width / 8);
      this.dispatch[1] = Math.ceil(height / 8);
      dims.set(inputW, inputH, 1 / width, 1 / height);
      this.reset();
    }
    this.history.value = this.buffers[1 - this.index];
    this.output.value = this.destination.value = this.buffers[this.index];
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
    const j = jitter[this.sample];
    this.phase.value.set(
      j.x,
      j.y,
      this.lastGain ? gain / this.lastGain : 1,
      this.lastGain && !cut ? 1 : 0
    );
    this.lastView.copy(camera.matrixWorldInverse);
    this.lastProjection.copy(this.projection);
    this.lastGain = gain;
    this.index = 1 - this.index;
    this.sample = (this.sample + 1) % PHASES;
    // Translate clip XY by jitter * clip W. Unlike setViewOffset this preserves
    // aspect, film shift and authored sub-frusta; velocity stays unjittered.
    this.velocityProjection = velocity.projectionMatrix;
    velocity.setProjectionMatrix(this.projection);
    camera.projectionMatrix.elements[8] += (2 * j.x) / inputW;
    camera.projectionMatrix.elements[9] -= (2 * j.y) / inputH;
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
  }
}
