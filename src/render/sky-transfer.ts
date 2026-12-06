import {
  Fn,
  globalId,
  ivec2,
  renderGroup,
  texture,
  textureStore,
  texture3D,
  uniform,
  vec4,
  wgslFn,
  wgsl,
} from 'three/tsl';
import {
  DataTexture,
  FloatType,
  HalfFloatType,
  RGBAFormat,
  RGBAIntegerFormat,
  StorageTexture,
  UnsignedIntType,
  Vector3,
  Vector4,
  type ComputeNode,
  type Matrix4,
  type Node,
  type Renderer,
} from 'three/webgpu';

import {
  COORDS,
  FEATURES,
  CONTEXTS,
  projectClock,
  liftFeatures,
  readTransfer,
  type TransferField,
} from '../core/sky-transfer-format.ts';
import {
  HOURS,
  LOBES,
  SCATTER_AZ,
  SCATTER_Y,
  SCATTER_BINS,
  SCATTER_BYTES,
} from '../core/sky-transfer-grid.ts';
import type { StaticWorld } from '../physics/bvh.ts';
import type { SkySystem } from '../sky/index.ts';
import { chartSample, makeChartIndex } from './sky-transfer-charts.ts';
import { chartGutters, type GutterCell } from './sky-transfer-gutters.ts';
import { TransferVolume } from './sky-transfer-volume.ts';
import { ViewSkyProbe } from './view-sky-probe.ts';

const WIDTH = 512;
const height = (texels: number): number => Math.ceil(texels / WIDTH);
function halfPlane(texels: number): Float16Array {
  return new Float16Array(WIDTH * height(texels) * 4);
}
function plane(data: Float16Array | Float32Array | Uint32Array): DataTexture {
  const integer = data instanceof Uint32Array;
  const tex = new DataTexture(
    data instanceof Float16Array ? new Uint16Array(data.buffer) : data,
    WIDTH,
    data.length / (4 * WIDTH),
    integer ? RGBAIntegerFormat : RGBAFormat,
    integer ? UnsignedIntType : data instanceof Float32Array ? FloatType : HalfFloatType
  );
  tex.needsUpdate = true;
  return tex;
}

// Each cone carries its own solid angle (filter footprint) and cosine integral (energy).
// Store coordinates in the lighting equirect's native QuadMesh UVs: latitude runs from -π/2 at row zero to +π/2.
function cones(t: TransferField, width: number, height: number): DataTexture {
  const out = halfPlane(t.keys.length * LOBES),
    words = new Uint16Array(t.sky.buffer),
    weights = new Float16Array(t.sky.buffer);
  for (let i = 0; i < t.keys.length * LOBES; i++) {
    const x = t.sky[i * 6] / 127.5 - 1,
      z = t.sky[i * 6 + 1] / 127.5 - 1,
      y = Math.max(0, 1 - Math.abs(x) - Math.abs(z));
    const elevation = Math.atan2(y, Math.hypot(x, z));
    const area = words[i * 3 + 1] * ((2 * Math.PI) / 65535);
    // Equivalent equirectangular texel area; keep the whole filter above the horizon.
    const footprint = Math.sqrt(
      (area * width * height) / (2 * Math.PI ** 2 * Math.max(0.01, Math.cos(elevation)))
    );
    const lod = Math.max(0, Math.min(Math.log2(height / 2), Math.log2(Math.max(1, footprint))));
    out[i * 4] = Math.atan2(z, x) / (2 * Math.PI) + 0.5;
    out[i * 4 + 1] = Math.max(0.5 + 2 ** Math.ceil(lod - 1) / height, 0.5 + elevation / Math.PI);
    out[i * 4 + 2] = lod;
    out[i * 4 + 3] = weights[i * 3 + 2];
  }
  return plane(out);
}
function scatteredSky(t: TransferField): DataTexture {
  const out = halfPlane((t.keys.length * SCATTER_BINS) / 4),
    peak = new Float16Array(t.scatter.buffer);
  for (let i = 0; i < t.keys.length; i++) {
    const o = i * SCATTER_BYTES,
      gain = peak[(o + SCATTER_BYTES - 2) / 2] / 225;
    for (let k = 0; k < SCATTER_BINS; k++) {
      const q = (t.scatter[o + (k >> 1)] >> ((k & 1) * 4)) & 15;
      out[i * SCATTER_BINS + k] = q * q * gain;
    }
  }
  return plane(out);
}
// Equal-solid-angle averages. Integrate in azimuth and sin(elevation), not UV;
// never let the bright synthetic lower hemisphere enter a sky path.
const sectorMean = wgslFn(`fn sectorMean(bin:u32,sky:texture_2d<f32>,s:sampler)->vec3f {
  var sum=vec3f(0);
  for(var y=0u;y<16u;y++){for(var x=0u;x<16u;x++){
    var u=(f32(bin%${SCATTER_AZ}u)+(f32(x)+0.5)/16.0)/${SCATTER_AZ}.0;
    var h=(f32(bin/${SCATTER_AZ}u)+(f32(y)+0.5)/16.0)/${SCATTER_Y}.0;
    var weight=1.0;if(bin==${SCATTER_BINS}u){u=(f32(x)+.5)/16.0;h=(f32(y)+.5)/16.0;weight=h*6.2831853;}
    sum+=weight*textureSampleLevel(sky,s,vec2f(u,0.5+asin(h)/3.14159265),0).rgb;
  }}
  return sum/256.0;
}`);
function skyAccess(t: TransferField): Uint8Array {
  const n = t.keys.length,
    areas = new Uint16Array(t.sky.buffer),
    access = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let area = 0;
    for (let k = 0; k < LOBES; k++) area += areas[(i * LOBES + k) * 3 + 1];
    // Fraction of the unobstructed upper sky seen by this oriented hemisphere.
    let x = t.normals[i] / 127.5 - 1,
      z = t.normals[n + i] / 127.5 - 1;
    const y = 1 - Math.abs(x) - Math.abs(z);
    if (y < 0) [x, z] = [(1 - Math.abs(z)) * Math.sign(x), (1 - Math.abs(x)) * Math.sign(z)];
    const potential = 1 - Math.acos(y / Math.hypot(x, y, z)) / Math.PI;
    access[i] = Math.round(Math.min(255, area / (257 * Math.max(0.001, potential))));
  }
  return access;
}
const ROW = Math.ceil((FEATURES + 1) / 4);
function features(t: TransferField): DataTexture {
  const n = t.keys.length,
    out = halfPlane(n * ROW),
    x = new Float32Array(FEATURES);
  for (let i = 0; i < n; i++) {
    const c = t.context[i],
      scale = 2 ** t.exponent[i];
    for (let k = 0; k < COORDS; k++)
      x[k + 1] = t.coordinates[k * n + i] * scale * t.unit[c * COORDS + k];
    liftFeatures(x, c, t.gateScale, t.gateBias);
    const off = i * ROW * 4;
    out.set(x, off);
    out[off] = c; // implicit constant feature = 1
    out[off + FEATURES] = t.gain[i];
  }
  return plane(out);
}

const address = wgsl(
  `fn transferAddress(i:u32)->vec2u { return vec2u(i % ${WIDTH}u, i / ${WIDTH}u); }`
);
const resolveSky = wgslFn(
  `fn resolveSky(id:u32, cones:texture_2d<f32>, sky:texture_2d<f32>, filterSky:sampler, scatter:texture_2d<f32>, sectors:texture_2d<f32>)->vec3f {
  var E=vec3f(0);
  for(var k=0u;k<${LOBES}u;k++) {
    let cone=textureLoad(cones, transferAddress(id*${LOBES}u+k),0);
    E += textureSampleLevel(sky,filterSky,cone.xy,cone.z).rgb * cone.w;
  }
  for(var j=0u;j<${SCATTER_BINS / 4}u;j++) {
    let weights=textureLoad(scatter,transferAddress(id*${SCATTER_BINS / 4}u+j),0);
    for(var k=0u;k<4u;k++){E+=weights[k]*textureLoad(sectors,vec2u(j*4u+k,0),0).rgb;}
  }
  return E;
}`,
  [address]
);
const slope = wgsl(`fn clockSlope(x:f32,y:f32,a:f32,b:f32)->f32 {
  if(x*y<=0.0){return 0.0;}
  let w1=2*b+a; let w2=b+2*a;
  return (w1+w2)*x*y/(w1*y+w2*x);
}`);
// Four adjacent knots, decoded together. Store Hermite coefficients once per interval;
// the material evaluates the exact fractional hour and applies the current solar illuminance.
const resolveBounce = wgslFn(
  `fn resolveBounce(id:u32, rows:texture_2d<f32>, clock:texture_2d<f32>, mean:vec4f, spans:vec3f)->vec4f {
  if(spans.y<=0.0){return vec4f(0);}
  let base=id*${ROW}u;
  let context=u32(textureLoad(rows,transferAddress(base),0).x);
  let gain=textureLoad(rows,transferAddress(base+${ROW - 1}u),0).w;
  if(gain==0.0){return vec4f(0);}
  var s=mean;
  for(var r=0u;r<${ROW}u;r++) {
    var x=textureLoad(rows,transferAddress(base+r),0);
    if(r==0u){x.x=1.0;}
    for(var k=0u;k<4u;k++) {
      let f=r*4u+k;
      if(f<${FEATURES}u){s+=x[k]*textureLoad(clock,transferAddress(context*${FEATURES}u+f),0);}
    }
  }
  s=max(s,vec4f(0)); let v=gain*s*s; let d=v.z-v.y;
  if(spans.x==0.0 || spans.z==0.0){return vec4f(v.y,v.z,d,d);}
  return vec4f(v.y,v.z,spans.y*clockSlope((v.y-v.x)/spans.x,d/spans.y,spans.x,spans.y),
    spans.y*clockSlope(d/spans.y,(v.w-v.z)/spans.z,spans.y,spans.z));
}`,
  [address, slope]
);

export class SkyTransfer {
  readonly view: ViewSkyProbe;
  private readonly dispatch: ComputeNode[] = [];
  private readonly chart;
  private readonly volume;
  private readonly cones;
  private readonly features;
  private readonly clockData = new Float32Array(WIDTH * height(CONTEXTS * FEATURES) * 4);
  private readonly clock = plane(this.clockData);
  private readonly table;
  private readonly hours;
  private readonly mean;
  private readonly windowMean = uniform(new Vector4());
  private readonly spans = uniform(new Vector3());
  private readonly resolved;
  private readonly skyKernel;
  private readonly scatter;
  private readonly sectors = new StorageTexture(SCATTER_BINS + 1, 1);
  private readonly sectorKernel;
  private readonly bounceKernel;
  private readonly inverse;
  private readonly basis = uniform(new Vector4());
  private readonly sun = uniform(new Vector3());
  private interval = -2;
  private revision = -1;
  private hour = NaN;

  constructor(bytes: ArrayBuffer, inverse: Matrix4, sky: SkySystem, world?: StaticWorld) {
    const t = readTransfer(new Uint8Array(bytes)),
      n = t.keys.length;
    const local = inverse.clone();
    for (let j = 0; j < 3; j++) local.elements[12 + j] -= t.origin[j];
    this.inverse = uniform(local).setGroup(renderGroup);
    this.hours = t.hours;
    this.mean = t.mean;
    this.table = projectClock(t);
    const access = skyAccess(t);
    this.chart = plane(
      makeChartIndex(
        t,
        WIDTH,
        access,
        world ? chartGutters(t, world, local) : new Map<number, GutterCell[]>()
      )
    );
    this.features = features(t);
    this.cones = cones(t, sky.envEquirect.width, sky.envEquirect.height);
    this.resolved = new StorageTexture(WIDTH, height(2 * n));
    this.resolved.generateMipmaps = this.sectors.generateMipmaps = false;
    this.resolved.type = FloatType;
    this.resolved.name = 'World sky irradiance and unit solar bounce';
    const env = texture(sky.envEquirect.texture);
    const id = globalId.x;
    const p = ivec2(id.mul(2).mod(WIDTH).toInt(), id.mul(2).div(WIDTH).toInt());
    this.scatter = scatteredSky(t);
    this.sectors.type = FloatType;
    this.sectorKernel = Fn((): void => {
      textureStore(
        this.sectors,
        ivec2(id.toInt(), 0),
        vec4(sectorMean({ bin: id, sky: env, s: env }).toVec3(), 1)
      );
    })()
      .compute(SCATTER_BINS + 1)
      .setName('Mean lighting sky by solid angle');
    this.skyKernel = Fn((): void => {
      textureStore(
        this.resolved,
        p,
        vec4(
          resolveSky({
            id,
            cones: texture(this.cones),
            sky: env,
            filterSky: env,
            scatter: texture(this.scatter),
            sectors: texture(this.sectors),
          }).toVec3(),
          1
        )
      );
    })()
      .compute(n)
      .setName('Resolve world sky cones');
    this.bounceKernel = Fn((): void => {
      textureStore(
        this.resolved,
        p.add(ivec2(1, 0)),
        resolveBounce({
          id,
          rows: texture(this.features),
          clock: texture(this.clock),
          mean: this.windowMean,
          spans: this.spans,
        }).toVec4()
      );
    })()
      .compute(n)
      .setName('Decode world solar bounce');
    this.volume = new TransferVolume(
      t,
      this.resolved,
      this.sectors,
      WIDTH,
      access,
      this.basis,
      this.sun
    );
    this.view = new ViewSkyProbe(this, sky);
  }
  update(renderer: Renderer, sky: SkySystem, world?: StaticWorld, camera?: Vector3): void {
    const h = this.hours,
      hour = sky.hour;
    let j = this.interval;
    if (!(j > 0 && h[j - 1] <= hour && hour <= h[j])) {
      j =
        hour < h[0] || hour > h[HOURS - 1]
          ? -1
          : Math.max(
              1,
              h.findIndex((v): boolean => v >= hour)
            );
    }
    const changed = j !== this.interval;
    if (changed) {
      this.interval = j;
      if (j < 0) this.spans.value.set(0, 0, 0);
      else {
        this.spans.value.set(
          j === 1 ? 0 : h[j - 1] - h[j - 2],
          h[j] - h[j - 1],
          j === HOURS - 1 ? 0 : h[j + 1] - h[j]
        );
        for (let k = 0; k < 4; k++) {
          const knot = Math.max(0, Math.min(HOURS - 1, j - 2 + k));
          this.windowMean.value.setComponent(k, this.mean[knot]);
          for (let f = 0; f < CONTEXTS * FEATURES; f++)
            this.clockData[f * 4 + k] = this.table[f * HOURS + knot];
        }
        this.clock.needsUpdate = true;
      }
    }
    const u = j < 0 ? 0 : (hour - h[j - 1]) / (h[j] - h[j - 1]);
    const blend = u * u * (3 - 2 * u);
    this.basis.value.set(1 - blend, blend, u * (1 - u) ** 2, -u * u * (1 - u));
    const { color: c, intensity } = sky.sunLight;
    const beam = this.sun.value,
      r = c.r * intensity,
      g = c.g * intensity,
      b = c.b * intensity;
    const liveChanged = hour !== this.hour || r !== beam.x || g !== beam.y || b !== beam.z;
    this.hour = hour;
    beam.set(r, g, b);
    const work = this.dispatch;
    work.length = 0;
    if (changed) work.push(this.bounceKernel);
    const skyChanged = this.revision !== sky.envRevision;
    if (skyChanged) {
      this.revision = sky.envRevision;
      work.push(this.sectorKernel, this.skyKernel);
    }
    if (skyChanged || changed || liveChanged) {
      work.push(this.volume.copy, this.volume.kernel);
    }
    if (world && camera) this.view.prepare(work, world, camera, sky);
    if (work.length) void renderer.compute(work);
  }
  sample(position: Node<'vec3'>, normal: Node<'vec3'>, ambient: Node<'vec3'>): Node<'vec4'> {
    const air = texture3D(this.volume.atlas);
    return chartSample({
      air,
      s: air,
      origin: uniform(this.volume.origin),
      depth: this.volume.depth,
      chart: texture(this.chart),
      p: this.inverse.mul(vec4(position, 1)).xyz,
      n: this.inverse.mul(vec4(normal, 0)).xyz,
      worldNormal: normal,
      ambient,
    }).toVec4();
  }
  dispose(): void {
    this.view.dispose();
    this.volume.dispose();
    this.skyKernel.dispose();
    this.sectorKernel.dispose();
    this.sectors.dispose();
    this.scatter.dispose();
    this.bounceKernel.dispose();
    for (const texture of [this.chart, this.features, this.cones, this.clock, this.resolved])
      texture.dispose();
  }
}
