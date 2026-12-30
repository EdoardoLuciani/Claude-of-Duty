"""The glTF export every gun shares."""
import bpy

from review_hands import without_review_hands


def export_glb(path, asset):
    """Export `asset`'s objects and native clips. Actions are not resampled: that would turn STEP visibility LINEAR."""
    with without_review_hands():
        bpy.ops.object.select_all(action='DESELECT')
        for obj in asset.objects:
            obj.select_set(True)
        bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', use_selection=True, export_extras=True, export_tangents=True,
                                  export_merge_animation='NLA_TRACK', export_anim_single_armature=False,
                                  export_force_sampling=False, export_optimize_animation_keep_anim_object=True)
