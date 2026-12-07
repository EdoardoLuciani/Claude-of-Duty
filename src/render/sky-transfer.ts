import {
  Fn,
  globalId,
  ivec2,
  renderGroup,
  texture,
  textureStore,
  texture3D,
  uniform,
  uvec3,
  vec3,
  vec4,
  wgslFn,
} from 'three/tsl';
import {
  DataTexture,
  FloatType,
  StorageTexture,
  Vector3,
  Vector4,
  type ComputeNode,
  type Matrix4,
  type Node,
  type Renderer,
} from 'three/webgpu';

import { readTransfer, type TransferField } from '../core/sky-transfer-format.ts';
import {
  HOURS,
  LOBES,
  SCATTER_AZ,
  SCATTER_Y,
  SCATTER_BINS,
  coneWeight,
  decodeScatter,
  decodeOct,
} from '../core/sky-transfer-grid.ts';
import type { SkySystem } from '../sky/index.ts';
import { LocalSkyProbes } from './local-sky-probes.ts';
import { BounceAtlas } from './sky-transfer-bounce.ts';
import { chartSample, makeChartIndex } from './sky-transfer-charts.ts';
import { WIDTH, height, plane, halfPlane, address, transferTexel } from './sky-transfer-plane.ts';
import { TransferVolume, airGrid, chartVolume } from './sky-transfer-volume.ts';
// Each cone carries its own solid angle (filter footprint) and cosine integral (energy).
// Store coordinates in the lighting equirect's native QuadMesh UVs: latitude runs from -π/2 at row zero to +π/2.
function cones(t: TransferField, width: number, height: number): DataTexture {
  const out = halfPlane(t.keys.length * LOBES),
    words = new Uint16Array(t.sky.buffer),
    weights = new Float16Array(t.sky.buffer);
  // Cones reuse the same two-byte directions. Project that finite domain once,
  // not once per lobe, and leave zero-energy lobes zero in the upload plane.
  const directions = new Float64Array(65536 * 3);
  for (let key = 0; key < 65536; key++) {
    const [x, y, z] = decodeOct(key & 255, key >>> 8);
    const elevation = Math.atan2(y, Math.hypot(x, z));
    directions[3 * key] = Math.atan2(z, x) / (2 * Math.PI) + 0.5;
    directions[3 * key + 1] = 0.5 + elevation / Math.PI;
    directions[3 * key + 2] = 2 * Math.PI ** 2 * Math.max(0.01, Math.cos(elevation));
  }
  for (let i = 0; i < t.keys.length * LOBES; i++) {
    const weight = coneWeight(weights, i);
    if (weight === 0) continue;
    const d = 3 * words[i * 3];
    const area = words[i * 3 + 1] * ((2 * Math.PI) / 65535);
    // Equivalent equirectangular texel area; keep the whole filter above the horizon.
    const footprint = Math.sqrt((area * width * height) / directions[d + 2]);
    const lod = Math.max(0, Math.min(Math.log2(height / 2), Math.log2(Math.max(1, footprint))));
    out[i * 4] = directions[d];
    out[i * 4 + 1] = Math.max(0.5 + 2 ** Math.ceil(lod - 1) / height, directions[d + 1]);
    out[i * 4 + 2] = lod;
    out[i * 4 + 3] = weight;
  }
  return plane(out);
}
function scatteredSky(t: TransferField): DataTexture {
  const out = halfPlane((t.keys.length * SCATTER_BINS) / 4),
    view = new DataView(t.scatter.buffer);
  for (let i = 0; i < t.keys.length; i++)
    for (let k = 0; k < SCATTER_BINS; k++) out[i * SCATTER_BINS + k] = decodeScatter(view, i, k);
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
    const [, y] = decodeOct(t.normals[i], t.normals[n + i]);
    const potential = 1 - Math.acos(y) / Math.PI;
    access[i] = Math.round(Math.min(255, area / (257 * Math.max(0.001, potential))));
  }
  return access;
}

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
export class SkyTransfer {
  readonly local: LocalSkyProbes;
  private readonly dispatch: ComputeNode[] = [];
  private readonly chart;
  private readonly mask;
  private readonly volume;
  private readonly atlasShape;
  private readonly cones;
  private readonly bounce;
  private readonly hours;
  private readonly left = uniform(0, 'int');
  private readonly resolved;
  private readonly skyKernel;
  private readonly scatter;
  private readonly sectors = new StorageTexture(SCATTER_BINS + 1, 1);
  private readonly sectorKernel;
  private readonly inverse;
  private readonly basis = uniform(new Vector4(0, 0, 0, 0));
  private readonly slopes = uniform(new Vector4(0, 0, 0, 0));
  readonly sun = uniform(new Vector3());
  private interval = -2;
  private revision = -1;
  private fraction = NaN;

  constructor(bytes: ArrayBuffer, inverse: Matrix4, sky: SkySystem) {
    const t = readTransfer(new Uint8Array(bytes)),
      n = t.keys.length;
    const local = inverse.clone();
    for (let j = 0; j < 3; j++) local.elements[12 + j] -= t.origin[j];
    this.inverse = uniform(local).setGroup(renderGroup);
    this.hours = t.hours.slice(); // Don't retain the inflated sky for its clock.
    this.bounce = new BounceAtlas(t);
    const access = skyAccess(t);
    const grid = airGrid(t, access);
    // The map cannot resize. Literal strides let the shader divide chart indices by constants.
    this.atlasShape = uvec3(grid.w, 2 * grid.h, grid.d);
    const { data, mask } = makeChartIndex(t, access, grid.reach);
    this.chart = plane(data);
    this.mask = mask;
    this.cones = cones(t, sky.envEquirect.width, sky.envEquirect.height);
    this.resolved = new StorageTexture(WIDTH, height(n));
    this.resolved.generateMipmaps = this.sectors.generateMipmaps = false;
    this.resolved.type = FloatType;
    this.resolved.name = 'World sky irradiance';
    const env = texture(sky.envEquirect.texture);
    const id = globalId.x;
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
        transferTexel({ i: id }).toIVec2(),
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
    this.volume = new TransferVolume(
      t,
      this.resolved,
      this.sectors,
      grid,
      (id): Node<'float'> => this.bounce.sample(id, this.left, this.basis, this.slopes),
      this.sun
    );
    this.local = new LocalSkyProbes(this, sky);
  }
  update(renderer: Renderer, sky: SkySystem): void {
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
    this.interval = j;
    const u = j < 0 ? 0 : (hour - h[j - 1]) / (h[j] - h[j - 1]);

    const { color: c, intensity } = sky.sunLight;
    const beam = this.sun.value,
      r = c.r * intensity,
      g = c.g * intensity,
      b = c.b * intensity;
    const delta = Math.max(Math.abs(r - beam.x), Math.abs(g - beam.y), Math.abs(b - beam.z));
    const liveChanged =
      delta > 0.005 * Math.max(r, g, b, beam.x, beam.y, beam.z) ||
      (intensity > 0 && Math.abs(u - this.fraction) >= 0.005);
    const work = this.dispatch;
    work.length = 0;
    const expansion = this.bounce.expansion;
    if (expansion) work.push(expansion);
    const skyChanged = this.revision !== sky.envRevision;
    if (skyChanged) {
      this.revision = sky.envRevision;
      work.push(this.sectorKernel, this.skyKernel);
    }
    const dirty = skyChanged || liveChanged || (changed && intensity > 0);
    if (changed || dirty) {
      this.left.value = Math.max(0, j - 1);
      if (j > 1 && j < HOURS - 1) {
        const a = h[j - 1] - h[j - 2],
          b = h[j] - h[j - 1],
          c = h[j + 1] - h[j],
          blend = u * u * (3 - 2 * u);
        this.basis.value.set(1 - blend, blend, u * (1 - u) ** 2, -u * u * (1 - u));
        // Weighted harmonic secants, scaled to this interval's width.
        this.slopes.value.set(
          ((2 * b + a) * a) / (3 * (a + b) * b),
          (b + 2 * a) / (3 * (a + b)),
          (2 * c + b) / (3 * (b + c)),
          ((c + 2 * b) * c) / (3 * (b + c) * b)
        );
      } else {
        this.basis.value.set(j < 0 ? 0 : 1 - u, u, 0, 0);
        this.slopes.value.setScalar(0);
      }
    }
    if (dirty) {
      beam.set(r, g, b);
      this.fraction = u;
      work.push(this.volume.copy, this.volume.kernel);
    }
    this.local.prepare(work, sky, dirty);
    if (work.length) void renderer.compute(work);
    if (expansion) {
      expansion.dispose(); // Submitted ahead of its first consumer; never run on a seek.
      this.bounce.expansion = null;
      work.length = 0;
    }
  }
  sample(position: Node<'vec3'>, normal: Node<'vec3'>, ambient: Node<'vec3'>): Node<'vec4'> {
    const air = texture3D(this.volume.atlas);
    return chartSample({
      air,
      s: air,
      origin: vec3(this.volume.origin),
      shape: this.atlasShape,
      chart: texture(this.chart),
      mask: this.mask,
      p: this.inverse.mul(vec4(position, 1)).xyz,
      n: this.inverse.mul(vec4(normal, 0)).xyz,
      worldNormal: normal,
      ambient,
    }).toVec4();
  }
  sampleAir(position: Node<'vec3'>, normal: Node<'vec3'>, ambient: Node<'vec3'>): Node<'vec4'> {
    const air = texture3D(this.volume.atlas);
    return chartVolume
      .call({
        air,
        s: air,
        chart: texture(this.chart),
        offset: this.mask + 1,
        p: this.inverse.mul(vec4(position, 1)).xyz,
        origin: vec3(this.volume.origin),
        depth: this.volume.depth,
        n: this.inverse.mul(vec4(normal, 0)).xyz,
        ambient,
      })
      .toVec4();
  }
  dispose(): void {
    this.local.dispose();
    this.volume.dispose();
    this.skyKernel.dispose();
    this.sectorKernel.dispose();
    this.sectors.dispose();
    this.scatter.dispose();
    this.bounce.dispose();
    for (const texture of [this.chart, this.cones, this.resolved]) texture.dispose();
  }
}
