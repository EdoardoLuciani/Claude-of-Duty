"""Seeded shared detail atlas, A2 checkering and balanced receiver finish."""
import bpy
import numpy as np

from finish_maps import finish_material, value_noise
from texture_maps import finish_image
from reflectance import BLACK_ANODIZED, BLACK_PHOSPHATE, BLACK_POLYMER, BLACK_RUBBER, BRASS, COPPER, STEEL

def build_materials(output):
    textures=output/'textures'
    rng=np.random.default_rng(556);N=1024
    def field(grid):return value_noise(rng,grid,N)
    cloud=field(12)*.4+field(53)*.4+field(200)*.2;fine=rng.random((N,N)).astype(np.float32)
    height=field(230)*.65+fine*.35
    rough=finish_image('m4_roughness',np.clip(.84+cloud*.11+fine*.04,0,1),textures)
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
    nmap=finish_image('m4_normal',normal*.5+.5,textures)
    def material(name,color,metal=0,roughness=.6,detail=.2,mean=.981):
        return finish_material(name,tuple(channel*mean for channel in color),metal,roughness,(rough,nmap),detail)
    anodized=material('01 | black anodized receiver',BLACK_ANODIZED,0,.44,.08,mean=.982)
    fde=material('02 | RIS II FDE anodizing',(.207,.136,.080),0,.56,.16)
    polymer=material('03 | moulded black furniture',BLACK_POLYMER,0,.80,.55)
    rubber=material('04 | SOPMOD rubber pad',BLACK_RUBBER,0,.92,.9)
    steel=material('05 | phosphate steel',BLACK_PHOSPHATE,0,.56,.16)
    burnished=material('06 | restrained steel wear',STEEL,1,.48,.10)
    magmat=material('07 | aluminum dry film',(.117,.125,.134),0,.67,.18)
    brass=material('08 | brass case',BRASS,1,.35,.10)
    copper=material('09 | copper projectile',COPPER,1,.39,.10)
    marking=material('10 | subdued markings',(.115,.122,.129),0,.72,.05)
    follower=material('11 | olive follower',(.085,.103,.056),0,.78,.3)
    green=(.035,.49,.012)
    paint=bpy.data.materials.new('12 | green sight paint');paint.use_nodes=True;paint.diffuse_color=(*green,1)
    p=paint.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value=(*green,1);p.inputs['Roughness'].default_value=.8
    return {
        'anodized': anodized, 'fde': fde, 'polymer': polymer, 'rubber': rubber,
        'steel': steel, 'burnished': burnished, 'magmat': magmat, 'brass': brass,
        'copper': copper, 'marking': marking, 'follower': follower, 'paint': paint,
    }
