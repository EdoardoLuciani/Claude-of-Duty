import {
  Fn,
  If,
  Return,
  globalId,
  storage,
  storageTexture,
  texture,
  uniform,
  wgsl,
  wgslFn,
} from 'three/tsl';
import {
  Matrix4,
  StorageArrayTexture,
  StorageBufferAttribute,
  UnsignedByteType,
  Vector4,
  type Renderer,
  type Node,
} from 'three/webgpu';

import { BEND, TILES } from '../core/sky-transfer-bounce.ts';
import type { TransferField } from '../core/sky-transfer-format.ts';
import { WIDTH, height, transferTexel } from './sky-transfer-plane.ts';

const powers = wgslFn(`fn powers(prev:u32,word:u32,next:u32,w:mat4x4f,odd:vec4f)->vec4f {
  let centres=vec3u(prev,word,next);
  let f=vec3f(centres & vec3u(63))/63.0;
  let root=f*(${1 + BEND}-${BEND}*f); let c=root.y; let l=root.x-c; let r=root.z-c;
  let hidden=max(l*w[0]+r*w[1],vec4f(0)); let slope=(r-l)/16.0;
  let m=dot(hidden,w[2])+2*slope; let p=dot(hidden,w[3])+slope; let q=dot(hidden,odd)+slope;
  let s=max(vec4f(0),c+vec4f(-m-p,-m+p,m-q,m+q));
  let base=floor(255.0*min(s*s,vec4f(1))+0.5);
  let z=(vec4u(word)>>vec4u(6,12,18,24)) & vec4u(63);
  let mag=vec4f(z>>vec4u(1))/31.0; let delta=floor(255.0*mag*mag+0.5);
  return (base+select(delta,-delta,(z & vec4u(1))!=vec4u(0)))/255.0;
}`);
const slope = wgsl(`fn clockSlope(x:f32,y:f32,w:vec2f)->f32 {
  if(x*y<=0.0 || w.x==0.0){return 0.0;}
  return x*y/dot(w,vec2f(y,x));
}`);
const sampleDay = wgslFn(
  `fn sampleDay(day:texture_2d_array<f32>,at:vec2i,left:i32,basis:vec4f,w:vec4f)->f32 {
 let t=left/4; let a=textureLoad(day,at,t,0); var s=a;
 switch(left%4){
 case 0:{s=vec4f(textureLoad(day,at,max(0,t-1),0).w,a.xyz);}
 case 2:{s=vec4f(a.yzw,textureLoad(day,at,min(${TILES - 1},t+1),0).x);}
 case 3:{s=vec4f(a.zw,textureLoad(day,at,min(${TILES - 1},t+1),0).xy);}
 default:{}
 }
 let d=s.z-s.y;
 return max(0.0,dot(vec4f(s.y,s.z,clockSlope(s.y-s.x,d,w.xy),clockSlope(d,s.w-s.z,w.zw)),basis));
}`,
  [slope]
);
export class BounceAtlas {
  private readonly day;
  constructor(t: TransferField, renderer: Renderer) {
    const n = t.keys.length;
    this.day = new StorageArrayTexture(WIDTH, height(n), TILES);
    this.day.name = 'World solar day';
    this.day.type = UnsignedByteType;
    this.day.generateMipmaps = false;
    const data = new StorageBufferAttribute(t.codes, 1),
      words = storage(data, 'uint', t.codes.length).toReadOnly();
    const w = uniform(new Matrix4().fromArray(t.weights)),
      odd = uniform(new Vector4().fromArray(t.weights, 16));
    const kernel = Fn((): void => {
      const id = globalId.x,
        tile = globalId.y,
        index = id.mul(TILES).add(tile);
      If(id.greaterThanEqual(n), (): void => {
        Return();
      });
      const value = powers({
        prev: words.element(tile.equal(0).select(index, index.sub(1))),
        word: words.element(index),
        next: words.element(tile.equal(TILES - 1).select(index, index.add(1))),
        w,
        odd,
      }).toVec4();
      storageTexture(this.day)
        .depth(tile)
        .store(transferTexel({ i: id }), value);
    })()
      .computeKernel([8, 8])
      .setName('Expand world solar day');
    kernel.dispatchSize = [Math.ceil(n / 8), TILES / 8, 1];
    // The renderer is initialized before world load. Submission retains GPU
    // inputs for this pass; neither the kernel nor its buffer stays on the map.
    try {
      void renderer.compute(kernel);
    } finally {
      kernel.dispose();
      data.dispose();
    }
  }
  sample(
    at: Node<'ivec2'>,
    left: Node<'int'>,
    basis: Node<'vec4'>,
    w: Node<'vec4'>
  ): Node<'float'> {
    return sampleDay({ day: texture(this.day), at, left, basis, w }).toFloat();
  }
  dispose(): void {
    this.day.dispose();
  }
}
