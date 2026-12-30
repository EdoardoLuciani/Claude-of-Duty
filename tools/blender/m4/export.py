"""Native export followed by read-only counts and semantic validation."""
import glb
from weapon_kit.bake import join
from weapon_kit.export import export_glb

def export_asset(output, asset, parents, clips):
    # Keep static assemblies unskinned and genuine mechanisms on their authored
    # controls. Exact iron surfaces remain ordinary meshes, independently probed.
    for parent in parents:
        objects=[o for o in asset.objects if o.type=='MESH' and o.parent==parent]
        if objects:join(objects,parent.name+'_mesh')
    # Actions read the baked curves directly. Keep rest seats invertible while
    # gathering static children; hidden-parent scale must not bake into them.
    path=output/'m4a1-block-ii.glb'
    export_glb(path,asset)
    doc,binary=glb.read(path)
    glb.check_clips(doc,binary,clips)
    stats=glb.summary(path,doc)
    assert stats['triangles']<=40000 and stats['primitives']==18 and stats['materials']==1 and stats['images']==3,stats
    return stats
