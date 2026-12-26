"""Unmodified stock Actions export of the atlas-backed mechanical skin."""
import bpy
import glb
from review_hands import without_review_hands


def sample_controls(asset):
    """Native 60 Hz Actions, without force-sampling STEP bone scales to LINEAR.

    The editable sparse control actions were already saved. Sample the same
    lattice as the previous P320 exporter, then let stock Actions export both
    these controls and the mechanical bone actions without post-export repair.
    """
    scene = bpy.context.scene
    objects = [obj for obj in asset.objects if obj.type == 'EMPTY' and obj.animation_data
               and obj.animation_data.nla_tracks]
    tracks = {obj: {track.name: track for track in obj.animation_data.nla_tracks}
              for obj in objects}
    paths = {}
    for obj in objects:
        paths[obj] = {}
        for name, track in tracks[obj].items():
            action = track.strips[0].action
            paths[obj][name] = {curve.data_path for layer in action.layers for strip in layer.strips
                               for bag in strip.channelbags for curve in bag.fcurves}
    samples = {}
    for name in tracks[objects[0]]:
        end = int(tracks[objects[0]][name].strips[0].action_frame_end)
        for obj in objects:
            obj.animation_data.action = None
            for track in obj.animation_data.nla_tracks:
                track.mute = track.name != name
        samples[name] = []
        for frame in range(end + 1):
            scene.frame_set(frame)
            samples[name].append([(obj.location.copy(),
                (obj.rotation_quaternion if obj.rotation_mode == 'QUATERNION' else obj.rotation_euler).copy(),
                obj.scale.copy()) for obj in objects])
    for name, frames in samples.items():
        for index, obj in enumerate(objects):
            action = bpy.data.actions.new(name + ' | sampled ' + obj.name)
            obj.animation_data.use_nla = False
            obj.animation_data.action = action
            rotation = 'rotation_quaternion' if obj.rotation_mode == 'QUATERNION' else 'rotation_euler'
            for frame, values in enumerate(frames):
                obj.location, q, obj.scale = values[index]
                setattr(obj, rotation, q)
                for path in sorted(paths[obj][name]):
                    obj.keyframe_insert(path, frame=frame)
            for layer in action.layers:
                for strip in layer.strips:
                    for bag in strip.channelbags:
                        for curve in bag.fcurves:
                            for key in curve.keyframe_points:
                                key.interpolation = 'CONSTANT' if curve.data_path == 'scale' else 'LINEAR'
            strip = tracks[obj][name].strips[0]
            strip.action = action
            strip.action_slot = action.slots[0]
            obj.animation_data.action = None
            obj.animation_data.use_nla = True
            tracks[obj][name].mute = True
    for obj in objects:
        tracks[obj]['Idle'].mute = False
    scene.frame_set(0)
    bpy.context.view_layer.update()


def export_asset(asset, clips, output):
    with without_review_hands():
        sample_controls(asset)
        bpy.ops.object.select_all(action='DESELECT')
        for obj in asset.objects:
            obj.select_set(True)
        bpy.ops.export_scene.gltf(
            filepath=str(output / 'p320-full-size.glb'), export_format='GLB', use_selection=True,
            export_animations=True, export_animation_mode='ACTIONS', export_merge_animation='NLA_TRACK',
            export_anim_single_armature=False,
            export_frame_range=False, export_force_sampling=False,
            export_optimize_animation_keep_anim_object=True,
            export_sampling_interpolation_fallback='LINEAR', export_tangents=True, export_extras=True, export_yup=True,
            export_materials='EXPORT', export_cameras=False, export_lights=False,
        )
    # Read-only validation; never repair the GLB, textures or animation samplers.
    path = output / 'p320-full-size.glb'
    doc, binary = glb.read(path)
    glb.check_clips(doc, binary, clips)
    nodes = {node['name']: index for index, node in enumerate(doc['nodes']) if 'name' in node}
    for mount, part in [('MOUNT_muzzle', 'barrel'), ('MOUNT_rail', 'frame')]:
        assert nodes[mount] in doc['nodes'][nodes[part]].get('children', []), (mount, 'lost moving bone parent')
    stats = glb.summary(path, doc)
    assert stats['primitives'] == 3 and stats['materials'] == 1 and stats['images'] == 4, stats
    for name in ('MUZZLE_device', 'MUZZLE_device_removed'):
        assert nodes[name] in doc['nodes'][nodes['barrel']].get('children', []), name
    assert stats['triangles'] < 18_000, stats
    return stats
