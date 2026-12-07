"""Seeded shared detail atlas, A2 checkering and balanced receiver finish."""
import bpy
import numpy as np

from finish_maps import finish_material, value_noise
from reflectance import BRASS, COPPER, STEEL, srgb_from_linear

def build_materials(output):
    OUT=output
    # Deterministic microstructure: three shared maps and one receiver albedo.
    # No duplicate arm maps.
    rng=np.random.default_rng(556);N=1024
    def field(grid):return value_noise(rng,grid,N)
    def image(name,values,color=False):
        im=bpy.data.images.new(name,width=N,height=N,alpha=False);im.colorspace_settings.name='sRGB' if color else 'Non-Color'
        pixels=np.ones((N,N,4),dtype=np.float32);pixels[:,:,:3]=values if values.ndim==3 else values[:,:,None]
        im.pixels.foreach_set(pixels.ravel());im.filepath_raw=str(OUT/'textures'/f'{name}.png');im.file_format='PNG';im.save();im.pack();im.filepath='//textures/'+name+'.png';return im
    cloud=field(12)*.4+field(53)*.4+field(200)*.2;fine=rng.random((N,N)).astype(np.float32)
    height=field(230)*.65+fine*.35
    variation=.963+cloud*.026+fine*.010
    albedo=image('m4_surface',srgb_from_linear(variation),True)
    rough=image('m4_roughness',np.clip(.84+cloud*.11+fine*.04,0,1))
    dx=(np.roll(height,-1,1)-np.roll(height,1,1))*.3;dy=(np.roll(height,-1,0)-np.roll(height,1,0))*.3
    normal=np.dstack((-dx,-dy,np.ones_like(dx)));normal/=np.linalg.norm(normal,axis=2,keepdims=True)
    # A2 side checkering is original baked microgeometry, not nine raised bars.
    # Reserve the left half of the shared normal atlas for its diamond panel.
    u=np.arange(N//2)[None,:]/(N//2);v=np.arange(N)[:,None]/N
    pyramid=np.maximum(0,1-(abs((u*36)%1-.5)*2+abs((v*48)%1-.5)*2))
    mask=np.clip(np.minimum(np.minimum((u-.05)*12,(.95-u)*12),np.minimum((v-.04)*12,(.96-v)*12)),0,1)
    h=pyramid*mask*.00018
    gx=(np.roll(h,-1,1)-np.roll(h,1,1))/(2*.048/(N//2));gy=(np.roll(h,-1,0)-np.roll(h,1,0))/(2*.063/N)
    patch=np.dstack((-gx,-gy,np.ones_like(gx)));patch/=np.linalg.norm(patch,axis=2,keepdims=True);normal[:,:N//2]=patch
    nmap=image('m4_normal',normal*.5+.5)
    # Keep the smoother receiver's variation and its mean in linear light.
    receiver_mean=variation.mean()
    receiver_albedo=image('m4_receiver_surface',srgb_from_linear(receiver_mean+(variation-receiver_mean)*.25),True)
    def material(name,color,metal=0,roughness=.6,detail=.2,surface=albedo):
        return finish_material(name,color,metal,roughness,(surface,rough,nmap),detail)
    anodized=material('01 | black anodized receiver',(.034,.037,.041),0,.44,.08,receiver_albedo)
    fde=material('02 | RIS II FDE anodizing',(.207,.136,.080),0,.56,.16)
    polymer=material('03 | moulded black furniture',(.040,.044,.048),0,.80,.55)
    rubber=material('04 | SOPMOD rubber pad',(.036,.039,.042),0,.92,.9)
    steel=material('05 | phosphate steel',(.044,.049,.055),0,.56,.16)
    burnished=material('06 | restrained steel wear',STEEL,1,.48,.10)
    magmat=material('07 | aluminum dry film',(.117,.125,.134),0,.67,.18)
    brass=material('08 | brass case',BRASS,1,.35,.10)
    copper=material('09 | copper projectile',COPPER,1,.39,.10)
    marking=material('10 | subdued markings',(.115,.122,.129),0,.72,.05)
    follower=material('11 | olive follower',(.085,.103,.056),0,.78,.3)
    # High-chroma diffuse pigment. No phosphorescent additive or light source.
    green=(.035,.49,.012)
    paint=bpy.data.materials.new('12 | green sight paint');paint.use_nodes=True;paint.diffuse_color=(*green,1)
    p=paint.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value=(*green,1);p.inputs['Roughness'].default_value=.8
    return {
        'anodized': anodized, 'fde': fde, 'polymer': polymer, 'rubber': rubber,
        'steel': steel, 'burnished': burnished, 'magmat': magmat, 'brass': brass,
        'copper': copper, 'marking': marking, 'follower': follower, 'paint': paint,
    }
