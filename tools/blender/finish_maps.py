"""Seeded value noise, packed finish maps and the material wiring shared by asset builds. A seed and name prefix reproduce an asset's PNG bytes exactly."""
import bpy
import numpy as np

from reflectance import srgb_from_linear


def value_noise(rng, grid, n=1024):
    """Smooth n x n value noise over a grid x grid lattice, drawing one rng block."""
    a=rng.random((grid,grid)).astype(np.float32);t=np.arange(n)*grid/n;i=t.astype(int);t=t-i;t=t*t*(3-2*t)
    return ((a[i[:,None]%grid,i[None,:]%grid]*(1-t[:,None])+a[(i[:,None]+1)%grid,i[None,:]%grid]*t[:,None])*(1-t[None,:])
      +(a[i[:,None]%grid,(i[None,:]+1)%grid]*(1-t[:,None])+a[(i[:,None]+1)%grid,(i[None,:]+1)%grid]*t[:,None])*t[None,:])


def finish_image(name, rgb, directory=None, *, color=False):
    """Pack a linear grayscale, RGB or four-channel data tile; only color images are sRGB encoded."""
    height, width = rgb.shape[:2]
    channels = rgb.shape[2] if rgb.ndim == 3 else 3
    image = bpy.data.images.new(name, width=width, height=height, alpha=channels == 4)
    if channels == 4:
        image.alpha_mode = 'CHANNEL_PACKED'
    image.colorspace_settings.name = 'sRGB' if color else 'Non-Color'
    values = srgb_from_linear(rgb) if color else rgb
    pixels = np.ones((height, width, 4), dtype=np.float32)
    pixels[:, :, :channels] = values if values.ndim == 3 else values[:, :, None]
    image.pixels.foreach_set(pixels.ravel())
    if directory is not None:
        image.filepath_raw = str(directory / (name + '.png'))
        image.file_format = 'PNG'
        image.save()
    image.pack()
    return image


def map_textures(material, base, orm, normal=None):
    """Drive the Principled shader with a color map, a packed occlusion/roughness/metalness map
    and an optional tangent normal map. Returns the packed map's split channels."""
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = nodes['Principled BSDF']

    def texture(image):
        node = nodes.new('ShaderNodeTexImage')
        node.image = image
        return node.outputs['Color']

    links.new(texture(base), shader.inputs['Base Color'])
    split = nodes.new('ShaderNodeSeparateColor')
    links.new(texture(orm), split.inputs['Color'])
    links.new(split.outputs['Green'], shader.inputs['Roughness'])
    links.new(split.outputs['Blue'], shader.inputs['Metallic'])
    if normal:
        relief = nodes.new('ShaderNodeNormalMap')
        links.new(texture(normal), relief.inputs['Color'])
        links.new(relief.outputs['Normal'], shader.inputs['Normal'])
    return split.outputs


def finish_material(name,color,metal,roughness,images,detail=.25):
    """Principled reflectance with shared (roughness-in-green, normal) detail."""
    rough,normal=images
    m=bpy.data.materials.new(name);m.use_nodes=True;m.diffuse_color=(*color,1)
    ns=m.node_tree.nodes;links=m.node_tree.links;shader=ns.get('Principled BSDF');shader.inputs['Base Color'].default_value=(*color,1);shader.inputs['Metallic'].default_value=metal;shader.inputs['Roughness'].default_value=roughness
    t=ns.new('ShaderNodeTexImage');t.image=rough;sep=ns.new('ShaderNodeSeparateColor');links.new(t.outputs['Color'],sep.inputs[0]);mul=ns.new('ShaderNodeMath');mul.operation='MULTIPLY';mul.inputs[1].default_value=roughness;links.new(sep.outputs[1],mul.inputs[0]);links.new(mul.outputs[0],shader.inputs['Roughness'])
    t=ns.new('ShaderNodeTexImage');t.image=normal;n=ns.new('ShaderNodeNormalMap');n.inputs['Strength'].default_value=detail;links.new(t.outputs['Color'],n.inputs['Color']);links.new(n.outputs[0],shader.inputs['Normal']);return m


def finish_materials(seed, prefix, out):
    """Write `<prefix>_roughness/_normal.png` to `out` and return a
    `material(name, color, metal=0, r=.6)` factory over them. Atlas quarters [0, 256) and
    [256, 512) carry moulded stipple and woven-pouch normals; the rest is coated metal."""
    rng=np.random.default_rng(seed);N=1024
    def field(grid):return value_noise(rng,grid,N)
    cloud=field(12)*.4+field(53)*.4+field(200)*.2
    fine=rng.uniform(-1,1,(N,N));yy,xx=np.mgrid[0:N,0:N]
    scratches=((np.sin(xx*.27+yy*.008)> .997)&(fine>.35)).astype(float)
    rough=finish_image(f'{prefix}_roughness',np.clip(.85+cloud*.09+fine*.06-scratches*.2,0,1),out)
    grain=np.sin(xx*2.1)*np.sin(yy*1.7)*.08+fine*.07
    normal_pixels=np.stack((.5+grain,.5+np.roll(grain,3,0),np.full_like(grain,1)),axis=2)
    height=field(200)*.00018
    height[:,256:512]=(np.sin(xx[:,256:512]*1.7)*np.sin(yy[:,256:512]*1.7)+1)*.00008
    for x0,x1,span in [(0,256,.075),(256,512,.13)]:
        part=height[:,x0:x1];dx=(np.roll(part,-1,1)-np.roll(part,1,1))/(2*span/(x1-x0));dy=(np.roll(part,-1,0)-np.roll(part,1,0))/(2*span/N)
        vector=np.stack((-dx,-dy,np.ones_like(dx)),axis=2);vector/=np.linalg.norm(vector,axis=2,keepdims=True);normal_pixels[:,x0:x1]=vector*.5+.5
    normal=finish_image(f'{prefix}_normal',normal_pixels,out)

    # Mean linear reflectance of the former neutral map, now a finish factor.
    return lambda name,color,metal=0,r=.6:finish_material(
        name,tuple(channel*.983 for channel in color),metal,r,(rough,normal))
