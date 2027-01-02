import {
  Fn,
  globalId,
  ivec2,
  ivec3,
  renderGroup,
  storage,
  texture,
  texture3D,
  textureStore,
  uniform,
  uvec2,
  uvec3,
  vec4,
  wgslFn,
} from 'three/tsl';
import {
  type ComputeNode,
  Data3DTexture,
  FloatType,
  HalfFloatType,
  type Matrix4,
  type Node,
  RedIntegerFormat,
  type Renderer,
  Storage3DTexture,
  StorageBufferAttribute,
  StorageTexture,
  UnsignedIntType,
  Vector3,
} from 'three/webgpu';

import {
  FACE_BYTES,
  FACES,
  LEVELS,
  LOOKUP_BIAS,
  PAST_FALLOFF,
  PAST_LIMIT,
  PEAK_OFFSET,
  PEAK_STEPS,
  REACH_BITS,
  REACH_LEAST,
  REACH_MAX,
  readTransfer,
  SECTORS,
  SKY_AT,
  SKY_AZ,
  SKY_ROWS,
  SUN_AT,
  type TransferField,
} from '../core/sky-transfer.ts';
import type { SkySystem } from '../sky/index.ts';

const WORDS = FACE_BYTES / 4;
// Above the reach bits: a probe is stored here, and the cell towards +XYZ is free of surfaces.
const PRESENT = 0x80000000,
  CLEAR = 0x40000000;
// A site inside geometry repeats a neighbour, for the odd receiver with nothing better around.
const BORROWED = 0x3fffffff;
// Resolve again once the sun has crossed this much of an hour knot, or changed this much.
const SUN_STEP = 0.002;

interface Lattice {
  /** Reach and flags of every site, or how far to drop from a cell without probes. */
  reach: Uint32Array;
  /** Pairs of lattice site and the probe that lights it. */
  sites: Uint32Array;
}
function lattice({ size: [w, h, d], sites, reach }: TransferField): Lattice {
  const out = new Uint32Array(w * h * d),
    pairs: number[] = [],
    strides = [1, w, w * h],
    // A clear cell has all eight probes, and nothing across any edge between them. Borrowed
    // sites, added on the way, never pass: their every edge reads as blocked.
    corners = Array.from({ length: 8 }, (_, k): { offset: number; edges: number } => {
      const x = k & 1,
        y = (k >> 1) & 1,
        z = k >> 2;
      return {
        offset: x + y * w + z * w * h,
        edges: [x ^ 1, 2 + (y ^ 1), 4 + (z ^ 1)].reduce(
          (mask, face): number => mask | (REACH_MAX << (REACH_BITS * face)),
          0
        ),
      };
    });
  for (let i = 0; i < sites.length; i++) out[sites[i]] = PRESENT | reach[i];
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i];
    pairs.push(site, i);
    if (
      corners.every(({ offset, edges }): boolean => {
        const word = out[site + offset];
        return word !== 0 && !(word & edges);
      })
    )
      out[site] |= CLEAR;
    for (const stride of strides)
      for (const next of [site - stride, site + stride])
        if (!out[next]) {
          out[next] = PRESENT | BORROWED;
          pairs.push(next, i);
        }
  }
  // Open air far above a floor stores nothing: note how many cells down the highest probes are.
  const lit = (site: number): boolean =>
    corners.some(({ offset }): boolean => (out[site + offset] & PRESENT) !== 0);
  for (let site = 0; site < out.length; site++)
    if (Math.floor(site / w) % h && !lit(site)) {
      const below = site - w;
      out[site] = lit(below) ? 1 : out[below] && out[below] + 1;
    }
  return { reach: out, sites: Uint32Array.from(pairs) };
}

// Averages over solid angle: integrate in azimuth and height, not in texture space.
const sectorMean = wgslFn(`fn sectorMean(sector:u32,sky:texture_2d<f32>,s:sampler)->vec3f {
  var rows=array<f32,${SKY_ROWS.length}>(${SKY_ROWS.join()});
  let row=sector/${SKY_AZ}u;
  var sum=vec3f(0);
  for(var y=0u;y<16u;y++){for(var x=0u;x<16u;x++){
    let u=(f32(sector%${SKY_AZ}u)+(f32(x)+.5)/16)/${SKY_AZ};
    let h=mix(rows[row],rows[row+1u],(f32(y)+.5)/16);
    sum+=textureSampleLevel(sky,s,vec2f(u,.5+asin(h)/3.14159265),0).rgb;
  }}
  return sum/256;
}`);
const faceLight =
  wgslFn(`fn faceLight(peaks:u32,sky:vec3u,sun:vec2u,sectors:texture_2d<f32>,beam:vec3f,hour:f32)->vec4f {
  let scale=exp2(vec2f(vec2u(peaks,peaks>>8u)&vec2u(255u))/${PEAK_STEPS}-${PEAK_OFFSET})/${LEVELS ** 2};
  var light=vec3f(0);
  for(var k=0u;k<${SECTORS}u;k++){
    let w=f32((sky[k/8u]>>(4u*(k%8u)))&15u);
    light+=w*w*textureLoad(sectors,vec2u(k,0),0).rgb;
  }
  let knot=u32(hour);
  let pair=vec2f(vec2u(sun.x>>(4u*(knot%8u)),sun.y>>(4u*((knot+1u)%8u)))&vec2u(15u));
  let bounce=mix(pair.x*pair.x,pair.y*pair.y,fract(hour));
  return vec4f(scale.x*light+scale.y*bounce*beam,f32((peaks>>16u)&255u)/255);
}`);
// Trilinear between the probes this point can see. Each probe knows how far it can see along the
// axes; its weight falls off steeply past that. Measuring how far past as a share of the reach
// tells a probe just behind a floor from one a beam cuts off shortly before the ceiling.
export const VOLUME_LIGHT = `fn volumeLight(light:texture_3d<f32>,s:sampler,reach:texture_3d<u32>,p:vec3f,n:vec3f,ambient:vec3f)->vec4f {
  let size=textureDimensions(reach);
  let q=p+${LOOKUP_BIAS}*n-.5;
  let c=clamp(q,vec3f(0),vec3f(size-1u));
  let outside=smoothstep(0,1,length(c-q));
  if(outside>=1){return vec4f(ambient,1);}
  var cell=vec3u(c);var f=c-vec3f(cell);
  let guard=textureLoad(reach,cell,0).x;
  let faces=vec3u(0,2,4)+vec3u(n>vec3f(0));
  // Most surfaces face along one axis: skip the faces that would add nothing.
  let lobes=n*n;
  var sum=vec4f(0);
  if((guard&${CLEAR}u)!=0u){
    let dims=vec3f(textureDimensions(light));
    for(var a=0;a<3;a++){
      if(lobes[a]<.001){continue;}
      let at=c+.5+vec3f(0,f32(faces[a]*size.y),0);
      sum+=lobes[a]*textureSampleLevel(light,s,at/dims,0);
    }
    return mix(sum,vec4f(ambient,1),outside);
  }
  if((guard&${PRESENT}u)==0u&&guard>0u){cell.y-=guard;f.y=0;}
  var mass=0.;
  for(var k=0u;k<8u;k++){
    let corner=vec3u(k&1u,(k>>1u)&1u,k>>2u);
    let site=cell+corner;
    let b=select(1-f,f,corner==vec3u(1));
    let word=textureLoad(reach,site,0).x;
    var w=b.x*b.y*b.z;
    if(w<=0||(word&${PRESENT}u)==0u){continue;}
    if((word&${BORROWED}u)==${BORROWED}u){w*=1e-20;}
    else{
      let bits=(vec3u(word)>>(${REACH_BITS}u*(vec3u(1,3,5)-corner)))&vec3u(${REACH_MAX}u);
      let past=abs(f-vec3f(corner))*${REACH_MAX - 1}/max(vec3f(${REACH_MAX}u-bits),vec3f(${REACH_LEAST}));
      w*=exp2(-clamp(${PAST_FALLOFF}*(max(past.x,max(past.y,past.z))-1),0,${PAST_LIMIT}));
    }
    for(var a=0;a<3;a++){
      if(lobes[a]<.001){continue;}
      sum+=w*lobes[a]*textureLoad(light,site+vec3u(0,faces[a]*size.y,0),0);
    }
    mass+=w;
  }
  if(mass<=0){return vec4f(ambient,1);}
  return mix(sum/mass,vec4f(ambient,1),outside);
}`;
const volumeLight = wgslFn(VOLUME_LIGHT);

/** Indirect light from the sky and the sun, read from one probe volume by every receiver. */
export class SkyTransfer {
  readonly inverse;
  private readonly hours;
  readonly light;
  readonly reach;
  private readonly sectors = new StorageTexture(SECTORS, 1);
  private readonly average;
  private readonly resolve;
  private readonly work: ComputeNode[] = [];
  /** Buffers whose data is only needed until the first upload. */
  private readonly uploads: StorageBufferAttribute[];
  private readonly beam = uniform(new Vector3());
  private readonly knot = uniform(0);
  private revision = -1;

  constructor(bytes: ArrayBuffer, inverse: Matrix4, sky: SkySystem) {
    const field = readTransfer(new Uint8Array(bytes)),
      [w, h, d] = field.size,
      { reach, sites } = lattice(field),
      local = inverse.clone();
    for (let j = 0; j < 3; j++) local.elements[12 + j] -= field.origin[j];
    this.inverse = uniform(local).setGroup(renderGroup);
    this.hours = field.hours.slice(); // Don't retain the whole asset for its clock.

    this.reach = new Data3DTexture(reach, w, h, d);
    this.reach.format = RedIntegerFormat;
    this.reach.type = UnsignedIntType;
    this.reach.needsUpdate = true;
    this.reach.onUpdate = (): void => {
      this.reach.image.data = null;
    };
    // One slab per face, stacked along Y.
    this.light = new Storage3DTexture(w, FACES * h, d);
    this.light.name = 'World indirect light';
    this.light.type = HalfFloatType;
    this.sectors.type = FloatType;
    this.light.generateMipmaps = this.sectors.generateMipmaps = false;

    const env = texture(sky.envEquirect.texture),
      id = globalId.x,
      probes = field.sites.length; // The shader must not capture the asset either.
    this.average = Fn((): void => {
      textureStore(
        this.sectors,
        ivec2(id.toInt(), 0),
        vec4(sectorMean({ sector: id, sky: env, s: env }).toVec3(), 1)
      );
    })()
      .compute(SECTORS)
      .setName('Average sky sectors');
    const faces = new StorageBufferAttribute(new Uint32Array(field.faces.buffer), 1),
      targets = new StorageBufferAttribute(sites, 2);
    this.uploads = [faces, targets];
    const words = storage(faces, 'uint').toReadOnly(),
      pairs = storage(targets, 'uvec2').toReadOnly();
    this.resolve = Fn((): void => {
      const pair = pairs.element(id.div(FACES)),
        face = id.mod(FACES),
        at = face.mul(probes).add(pair.y).mul(WORDS).toVar(),
        word = (i: Node<'uint'> | number): Node<'uint'> => words.element(at.add(i)),
        knot = this.knot.toUint(),
        sun = (k: Node<'uint'>): Node<'uint'> => word(k.div(8).add(SUN_AT / 4));
      const light = faceLight({
        peaks: word(0),
        sky: uvec3(word(SKY_AT / 4), word(SKY_AT / 4 + 1), word(SKY_AT / 4 + 2)),
        sun: uvec2(sun(knot), sun(knot.add(1))),
        sectors: texture(this.sectors),
        beam: this.beam,
        hour: this.knot,
      });
      const site = pair.x;
      textureStore(
        this.light,
        ivec3(
          site.mod(w).toInt(),
          site.div(w).mod(h).add(face.mul(h)).toInt(),
          site.div(w * h).toInt()
        ),
        light.toVec4()
      );
    })()
      .compute((sites.length / 2) * FACES)
      .setName('Resolve probe light');
  }

  update(renderer: Renderer, sky: SkySystem): void {
    const { hours, beam, knot, work } = this,
      { hour, sunLight, envRevision } = sky,
      { color, intensity } = sunLight;
    const next = Math.max(
        1,
        hours.findIndex((h): boolean => h >= hour)
      ),
      day = hour >= hours[0] && hour <= hours[hours.length - 1],
      // Stay below the last knot, whose successor does not exist.
      at = Math.min(
        hours.length - 1.0001,
        next - 1 + (hour - hours[next - 1]) / (hours[next] - hours[next - 1])
      ),
      power = day ? intensity : 0,
      r = color.r * power,
      g = color.g * power,
      b = color.b * power;
    const skyChanged = this.revision !== envRevision,
      change = Math.max(
        Math.abs(r - beam.value.x),
        Math.abs(g - beam.value.y),
        Math.abs(b - beam.value.z)
      ),
      sunChanged =
        change > 0.005 * Math.max(r, g, b, beam.value.x, beam.value.y, beam.value.z) ||
        (power > 0 && Math.abs(at - knot.value) >= SUN_STEP);
    if (!skyChanged && !sunChanged) return;
    this.revision = envRevision;
    beam.value.set(r, g, b);
    if (day) knot.value = at;
    work.length = 0;
    if (skyChanged) work.push(this.average);
    work.push(this.resolve);
    void renderer.compute(work);
    for (const buffer of this.uploads.splice(0)) buffer.array = new Uint32Array(0);
  }

  /** Irradiance, and the visible fraction of the sky above the surface. */
  sample(position: Node<'vec3'>, normal: Node<'vec3'>, ambient: Node<'vec3'>): Node<'vec4'> {
    const light = texture3D(this.light);
    return volumeLight({
      light,
      s: light,
      reach: texture3D(this.reach),
      p: this.inverse.mul(vec4(position, 1)).xyz,
      n: this.inverse.mul(vec4(normal, 0)).xyz,
      ambient,
    }).toVec4();
  }
}
