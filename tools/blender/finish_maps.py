"""Seeded value noise, packed finish maps and the finish material shared by weapon and
attachment builds. A seed and name prefix reproduce an asset's PNG bytes exactly."""
import bpy
import numpy as np

from reflectance import srgb_from_linear


def value_noise(rng, grid, n=1024):
    """Smooth n x n value noise over a grid x grid lattice, drawing one rng block."""
    a=rng.random((grid,grid)).astype(np.float32);t=np.arange(n)*grid/n;i=t.astype(int);t=t-i;t=t*t*(3-2*t)
    return ((a[i[:,None]%grid,i[None,:]%grid]*(1-t[:,None])+a[(i[:,None]+1)%grid,i[None,:]%grid]*t[:,None])*(1-t[None,:])
      +(a[i[:,None]%grid,(i[None,:]+1)%grid]*(1-t[:,None])+a[(i[:,None]+1)%grid,(i[None,:]+1)%grid]*t[:,None])*t[None,:])


def finish_material(name,color,metal,roughness,images,detail=.25):
    """Principled finish tinting a shared (surface, roughness-in-green, normal) image set."""
    surface,rough,normal=images
    m=bpy.data.materials.new(name);m.use_nodes=True;m.diffuse_color=(*color,1)
    ns=m.node_tree.nodes;links=m.node_tree.links;shader=ns.get('Principled BSDF');shader.inputs['Base Color'].default_value=(*color,1);shader.inputs['Metallic'].default_value=metal;shader.inputs['Roughness'].default_value=roughness
    tex=ns.new('ShaderNodeTexImage');tex.image=surface;mix=ns.new('ShaderNodeMix');mix.data_type='RGBA';mix.blend_type='MULTIPLY';mix.inputs[0].default_value=1;mix.inputs[7].default_value=(*color,1);links.new(tex.outputs['Color'],mix.inputs[6]);links.new(mix.outputs[2],shader.inputs['Base Color'])
    t=ns.new('ShaderNodeTexImage');t.image=rough;sep=ns.new('ShaderNodeSeparateColor');links.new(t.outputs['Color'],sep.inputs[0]);mul=ns.new('ShaderNodeMath');mul.operation='MULTIPLY';mul.inputs[1].default_value=roughness;links.new(sep.outputs[1],mul.inputs[0]);links.new(mul.outputs[0],shader.inputs['Roughness'])
    t=ns.new('ShaderNodeTexImage');t.image=normal;n=ns.new('ShaderNodeNormalMap');n.inputs['Strength'].default_value=detail;links.new(t.outputs['Color'],n.inputs['Color']);links.new(n.outputs[0],shader.inputs['Normal']);return m


def finish_materials(seed, prefix, out):
    """Write `<prefix>_surface/_roughness/_normal.png` to `out` and return a
    `material(name, color, metal=0, r=.6)` factory over them. Atlas quarters [0, 256) and
    [256, 512) carry moulded stipple and woven-pouch normals; the rest is coated metal."""
    rng=np.random.default_rng(seed);N=1024
    def field(grid):return value_noise(rng,grid,N)
    cloud=field(12)*.4+field(53)*.4+field(200)*.2
    fine=rng.uniform(-1,1,(N,N));yy,xx=np.mgrid[0:N,0:N]
    scratches=((np.sin(xx*.27+yy*.008)> .997)&(fine>.35)).astype(float)
    def image(name,rgb,color=False):
        a=np.ones((N,N,4),dtype=np.float32)
        if rgb.ndim==2:a[:,:,:3]=rgb[:,:,None]
        else:a[:,:,:3]=rgb
        im=bpy.data.images.new(name,width=N,height=N,alpha=True);im.colorspace_settings.name='sRGB' if color else 'Non-Color';im.pixels.foreach_set(a.ravel())
        im.filepath_raw=str(out/(name+'.png'));im.file_format='PNG';im.save();im.pack();return im
    # Reflectance lives in the finish tint. Keep the neutral detail map near
    # one so it does not dim every conductor, including nominally bare metal.
    variation=np.clip(.97+cloud*.025+fine*.01+scratches*.01,0,1)
    albedo=image(f'{prefix}_surface',srgb_from_linear(variation),True)
    rough=image(f'{prefix}_roughness',np.clip(.85+cloud*.09+fine*.06-scratches*.2,0,1))
    grain=np.sin(xx*2.1)*np.sin(yy*1.7)*.08+fine*.07
    normal_pixels=np.stack((.5+grain,.5+np.roll(grain,3,0),np.full_like(grain,1)),axis=2)
    height=field(200)*.00018
    height[:,256:512]=(np.sin(xx[:,256:512]*1.7)*np.sin(yy[:,256:512]*1.7)+1)*.00008
    for x0,x1,span in [(0,256,.075),(256,512,.13)]:
        part=height[:,x0:x1];dx=(np.roll(part,-1,1)-np.roll(part,1,1))/(2*span/(x1-x0));dy=(np.roll(part,-1,0)-np.roll(part,1,0))/(2*span/N)
        vector=np.stack((-dx,-dy,np.ones_like(dx)),axis=2);vector/=np.linalg.norm(vector,axis=2,keepdims=True);normal_pixels[:,x0:x1]=vector*.5+.5
    normal=image(f'{prefix}_normal',normal_pixels)

    return lambda name,color,metal=0,r=.6:finish_material(name,color,metal,r,(albedo,rough,normal))
