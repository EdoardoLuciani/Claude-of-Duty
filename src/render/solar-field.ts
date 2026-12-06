import { Fn, bool, globalId, texture, textureLoad, textureStore, uniform, wgslFn } from 'three/tsl';
import {
  HalfFloatType,
  StorageTexture,
  type ComputeNode,
  type DataTexture,
  type Node,
} from 'three/webgpu';

import type { TransferField } from '../core/sky-transfer-format.ts';
import {
  CONTROLS,
  AMPLITUDE,
  solarPhase,
  fieldSites,
  HEAD,
  HIDDEN,
  INPUT,
  LAYER,
  spatialInput,
  type SolarField,
} from '../core/solar-field.ts';
import { WIDTH, height, plane, halfPlane, address, transferTexel } from './sky-transfer-plane.ts';

const affine = wgslFn(
  `fn fieldAffine(id:u32, group:u32, stride:u32, src:texture_2d<f32>, weights:texture_2d<f32>, at:u32, inputs:u32, groups:u32, relu:bool)->vec4f {
  let base=at+group;
  var sum=textureLoad(weights,transferAddress(base+inputs*groups),0);
  for(var k=0u;k<inputs;k+=4u){
    let x=textureLoad(src,transferAddress((k/4u)*stride+id),0);
    for(var c=0u;c<4u;c++){sum+=x[c]*textureLoad(weights,transferAddress(base+(k+c)*groups),0);}
  }
  return select(sum,max(sum,vec4f(0)),relu);
}`,
  [address]
);
const evaluate = wgslFn(
  `fn solarResponse(id:u32, stride:u32, controls:texture_2d<f32>, left:u32, u:f32)->f32 {
  if(u<0.0){return 0.0;}
  let right=left+1u;
  let a=textureLoad(controls,transferAddress((left/4u)*stride+id),0)[left%4u];
  let b=textureLoad(controls,transferAddress((right/4u)*stride+id),0)[right%4u];
  let r=max(0.0,mix(a,b,u));return r*r;
}`,
  [address]
);
function activations(n: number, channels: number): StorageTexture {
  const t = new StorageTexture(WIDTH, (height(n) * channels) / 4);
  t.type = HalfFloatType;
  t.generateMipmaps = false;
  return t;
}
/** Condition the spatial network once per map. Only the continuous time head
 * runs on a lighting update. Materials still sample the usual lit atlas. */
export class SolarFieldAtlas {
  readonly controls;
  private readonly stride;
  private readonly left = uniform(0, 'uint');
  private readonly u = uniform(-1);
  constructor(n: number) {
    this.stride = WIDTH * height(n);
    this.controls = activations(n, CONTROLS);
    this.controls.name = 'Solar field temporal amplitudes';
  }
  stage(t: TransferField & SolarField): { kernels: ComputeNode[]; dispose(): void } {
    const n = t.keys.length,
      sites = fieldSites(t),
      x = new Float32Array(INPUT),
      features = halfPlane((this.stride * INPUT) / 4);
    for (let i = 0; i < n; i++) {
      spatialInput(sites, i, t.grid, x);
      for (let k = 0; k < INPUT; k++) features[4 * ((k >> 2) * this.stride + i) + (k & 3)] = x[k];
    }
    const data = halfPlane(t.network.length / 4);
    data.set(t.network);
    const weights = plane(data),
      inputs = plane(features),
      a = activations(n, HIDDEN),
      b = activations(n, HIDDEN);
    const layer = (
      src: DataTexture | StorageTexture,
      out: StorageTexture,
      at: number,
      ni: number,
      no: number,
      relu: boolean
    ): ComputeNode => {
      const kernel = Fn((): void => {
        const id = globalId.x,
          group = globalId.y;
        const hidden = affine({
          id,
          group,
          stride: this.stride,
          src: texture(src),
          weights: texture(weights),
          at: at / 4,
          inputs: ni,
          groups: no / 4,
          relu: bool(relu),
        }).toVec4();
        const outValue = relu
          ? hidden
          : hidden.mul(
              textureLoad(
                texture(inputs),
                transferTexel({ i: id.add((AMPLITUDE >> 2) * this.stride) }).toIVec2()
              )
                .z // AMPLITUDE is the third channel of this texel.
                .mul(0.5)
            );
        textureStore(out, transferTexel({ i: group.mul(this.stride).add(id) }).toIVec2(), outValue);
      })()
        .computeKernel([64])
        .setName('Condition solar field');
      kernel.dispatchSize = [Math.ceil(n / 64), no / 4, 1];
      return kernel;
    };
    const kernels = [
      layer(inputs, a, 0, INPUT, HIDDEN, true),
      layer(a, b, LAYER, HIDDEN, HIDDEN, true),
      layer(b, this.controls, HEAD, HIDDEN, CONTROLS, false),
    ];
    return {
      kernels,
      dispose(): void {
        for (const k of kernels) k.dispose();
        for (const tex of [inputs, weights, a, b]) tex.dispose();
      },
    };
  }
  select(hour: number, hours: Float32Array): void {
    const t = solarPhase(hour, hours);
    const left = Math.max(0, Math.min(CONTROLS - 2, Math.floor(t)));
    this.left.value = left;
    this.u.value = t < 0 || t > CONTROLS - 1 ? -1 : t - left;
  }
  sample(id: Node<'uint'>): Node<'float'> {
    return evaluate({
      id,
      stride: this.stride,
      controls: texture(this.controls),
      left: this.left,
      u: this.u,
    }).toFloat();
  }
  dispose(): void {
    this.controls.dispose();
  }
}
