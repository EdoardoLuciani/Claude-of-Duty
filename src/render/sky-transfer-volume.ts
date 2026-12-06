/** Uncharted trim and props lie in the air between sheets. Reconstruct the
 * two vertical irradiance lobes from the floor below and ceiling above.
 * A lateral face may not borrow a column through its supporting wall. */
export const volumeShader = `fn chartVolume(chart:texture_2d<u32>,field:texture_2d<f32>,p:vec3f,n:vec3f,basis:vec4f,sun:vec3f,ambient:vec3f)->vec4f {
  let grid=p.xz*2.0;let origin=vec2i(floor(grid));let f=fract(grid);
  let up=0.5*(1+n.y);var sum=vec4f(0);var weight=0.0;
  for(var j=0;j<4;j++){
    let corner=vec2i(j&1,j>>1);let coord=(origin+corner)*2;
    let b=select(1-f,f,corner!=vec2i(0));let w=b.x*b.y;
    if(w<=0.0 || dot(vec2f(coord)*0.25-p.xz,n.xz) < -0.01){continue;}
    var lobes:array<vec4f,2>;var found:array<bool,2>;var rho=0.0;
    for(var side=0;side<2;side++){
      let dir=2*side-1;
      for(var d=0;d<6;d++){
        let layer=i32(floor(p.y+0.5))+dir*d;
        var atCoord=coord;var entry=chartFind(chart,2+side,layer,atCoord);
        if(entry.y==0u){atCoord=4*vec2i(round(vec2f(coord)*0.25));entry=chartFind(chart,2+side,layer,atCoord);}
        if(entry.y==0u || !chartSupports(entry.w,p.xz-vec2f(atCoord)*0.25)){continue;}
        let z=f32(layer)+f32(i32(entry.z<<16u)>>16u)/32767.0;
        if((z-p.y)*f32(dir) < -0.012){continue;}
        let i=2u*(entry.y-1u);let width=textureDimensions(field).x;let at=vec2u(i%width,i/width);
        let E=textureLoad(field,at,0).rgb+sun*max(0.0,dot(textureLoad(field,at+vec2u(1,0),0),basis));
        lobes[side]=vec4f(E,f32(entry.w&255u)/255.0);found[side]=true;
        if(side==0){rho=f32((entry.w>>8u)&255u)/255.0;}break;
      }
    }
    if(!found[0]&&!found[1]){continue;}
    if(!found[1]){lobes[1]=vec4f(rho*lobes[0].rgb,0);}
    if(!found[0]){lobes[0]=lobes[1];}
    sum+=w*mix(lobes[1],lobes[0],up);weight+=w;
  }
  if(weight>0.0001){return sum/weight;}return vec4f(ambient,1);
}`;
