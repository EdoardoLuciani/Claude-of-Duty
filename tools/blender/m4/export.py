"""Native export followed by read-only counts and semantic validation."""
import bpy
import glb
from review_hands import without_review_hands
from weapon_kit.bake import join

def export_asset(output, asset, parents, clips):
    OUT=output
    # Keep static assemblies unskinned and genuine mechanisms on their authored
    # controls. Exact iron surfaces remain ordinary meshes, independently probed.
    for parent in parents:
        objects=[o for o in asset.objects if o.type=='MESH' and o.parent==parent]
        if objects:join(objects,parent.name+'_mesh')
    # Actions read the baked curves directly. Keep rest seats invertible while
    # gathering static children; hidden-parent scale must not bake into them.
    bpy.ops.object.select_all(action='DESELECT')
    for o in asset.objects:o.select_set(True)
    with without_review_hands():
        bpy.ops.export_scene.gltf(
            filepath=str(OUT/'m4a1-block-ii.glb'), export_format='GLB',
            use_selection=True, export_animations=True,
            export_animation_mode='ACTIONS', export_merge_animation='NLA_TRACK',
            export_anim_single_armature=False, export_texcoords=True,
            export_tangents=True,
            export_frame_range=False, export_force_sampling=False,
            export_optimize_animation_keep_anim_object=True,
            export_sampling_interpolation_fallback='LINEAR', export_extras=True,
            export_yup=True, export_cameras=False, export_lights=False,
        )
    path=output/'m4a1-block-ii.glb'
    doc,binary=glb.read(path)
    glb.check_clips(doc,binary,clips)
    stats=glb.summary(path,doc)
    assert stats['triangles']<=40000 and stats['primitives']==18 and stats['materials']==1 and stats['images']==3,stats
    return stats
