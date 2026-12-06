import { Fn, globalId, ivec2, ivec3, texture, textureLoad, textureStore, vec4 } from 'three/tsl';
import { HalfFloatType, Storage3DTexture, type Node, type StorageTexture } from 'three/webgpu';

import type { TransferField } from '../core/sky-transfer-format.ts';
import { SCATTER_BINS } from '../core/sky-transfer-grid.ts';
import type { airGrid } from './sky-transfer-air-grid.ts';
import { transferTexel } from './sky-transfer-plane.ts';

/** Filtered upper/lower air lobes + point-sampled surface irradiance in one binding. */
export class TransferVolume {
  readonly atlas;
  readonly origin;
  readonly depth;
  readonly kernel;
  readonly copy;
  private ids;
  constructor(
    t: TransferField,
    field: StorageTexture,
    sectors: StorageTexture,
    grid: ReturnType<typeof airGrid>,
    basis: Node<'vec4'>,
    sun: Node<'vec3'>
  ) {
    const { ids, w, h, d, origin } = grid;
    this.origin = origin;
    this.depth = d;
    this.ids = ids;
    this.atlas = new Storage3DTexture(w, h * 2, d + Math.ceil(t.keys.length / (w * h * 2)));
    this.atlas.type = HalfFloatType;
    const atlas = this.atlas;
    // Surface rows share the same sampled binding as the air slabs: PBR world
    // materials already use the guaranteed per-stage texture budget on WebGPU.
    const lighting = (a: Node<'ivec2'>): Node<'vec3'> =>
      textureLoad(texture(field), a).rgb.add(
        sun.mul(
          textureLoad(texture(field), a.add(ivec2(1, 0)))
            .dot(basis)
            .max(0)
        )
      );
    this.copy = Fn((): void => {
      const i = globalId.x,
        k = i.mul(2),
        a = transferTexel({ i: k }).toIVec2(),
        p = ivec3(
          i.mod(w).toInt(),
          i
            .div(w)
            .mod(2 * h)
            .toInt(),
          i
            .div(w * h * 2)
            .toInt()
            .add(d)
        );
      textureStore(atlas, p, vec4(lighting(a), 1));
    })()
      .compute(t.keys.length)
      .setName('Combine surface irradiance');
    this.kernel = Fn((): void => {
      const i = globalId.x,
        x = i.mod(w).toInt(),
        y = i.div(w).mod(h).toInt(),
        z = i.div(w * h).toInt();
      const entry = textureLoad(texture(ids), transferTexel({ i }).toIVec2()).toUVec4();
      const fk = entry.x.toFloat().max(1).toUint().sub(1).mul(2),
        ck = entry.y.toFloat().max(1).toUint().sub(1).mul(2);
      const fa = transferTexel({ i: fk }).toIVec2(),
        ca = transferTexel({ i: ck }).toIVec2();
      const fSky = vec4(lighting(fa), entry.z.bitAnd(255).toFloat().div(255)),
        cSky = vec4(lighting(ca), entry.w.toFloat().div(255));
      const floor = entry.x.notEqual(0),
        ceil = entry.y.notEqual(0),
        rho = entry.z.shiftRight(8).toFloat().div(255);
      const open = vec4(textureLoad(texture(sectors), ivec2(SCATTER_BINS, 0)).rgb, 1);
      const up = floor.select(fSky, ceil.select(cSky, open)),
        down = ceil.select(cSky, vec4(up.rgb.mul(rho), 0));
      textureStore(atlas, ivec3(x, y, z), up);
      textureStore(atlas, ivec3(x, y.add(h), z), down);
    })()
      .compute(w * h * d)
      .setName('Resolve air irradiance');
  }
  dispose(): void {
    this.copy.dispose();
    this.kernel.dispose();
    this.atlas.dispose();
    this.ids.dispose();
  }
}
export const volumeShader = `fn chartVolume(air:texture_3d<f32>,s:sampler,chart:texture_2d<u32>,offset:u32,p:vec3f,origin:vec3f,depth:u32,n:vec3f,ambient:vec3f)->vec4f {
 let dims=textureDimensions(air);let size=vec3u(dims.x,dims.y/2u,depth);
 let q=p-origin;let c=clamp(q,vec3f(0),vec3f(size-1u));let base=vec3u(floor(c));
 let at=(base.z*size.y+base.y)*size.x+base.x;
 let stride=textureDimensions(chart).x;
 let word=offset+at/4u;
 let guard=textureLoad(chart,vec2u(word%stride,word/stride),0)[at%4u];
 let blend=.5+.5*n.y;var sky:vec4f;
 if((guard&0x80000000u)==0u){
   let uv=(c+.5)/vec3f(dims);
   sky=mix(textureSampleLevel(air,s,uv+vec3f(0,.5,0),0),textureSampleLevel(air,s,uv,0),blend);
 }else{
   let f=fract(c);var sum=vec4f(0);var mass=0.0;
   for(var k=0u;k<8u;k++){
     let corner=vec3u(k&1u,(k>>1u)&1u,k>>2u);let upper=corner!=vec3u(0);
     let b=select(1-f,f,upper);let w=b.x*b.y*b.z;if(w==0.0){continue;}
     let site=base+corner;let i=(site.z*size.y+site.y)*size.x+site.x;
     let j=offset+i/4u;let g=textureLoad(chart,vec2u(j%stride,j/stride),0)[i%4u];
     let shifts=vec3u(5,15,25)-5u*corner;
     let limit=vec3f(vec3u(31)-((vec3u(g)>>shifts)&vec3u(31)))/30.0;
     // Renormalize on this side of the sheet. A soft distance penalty avoids
     // switching to outdoor ambient if every corner of a thin gap is clipped.
     let over=abs(f-vec3f(corner))-limit;
     let weight=w*exp2(-min(100.0,200.0*max(0.0,max(over.x,max(over.y,over.z)))));
     let up=textureLoad(air,site,0);let down=textureLoad(air,site+vec3u(0,size.y,0),0);
     sum+=weight*mix(down,up,blend);mass+=weight;
   }
   sky=sum/mass;
 }
 return mix(sky,vec4f(ambient,1),smoothstep(0,1,length(c-q)));
}`;
