"""One unmodified Blender glTF export of the baked parts."""
import bpy
from review_hands import without_review_hands
from mathutils import Vector

from common import active
from weapon_kit.bake import join

def consolidate_mechanics(asset, parts):
    """One rigid-influence skin; detachable magazines/casing stay independent.

    Keep the original animated empties as runtime contacts/sockets. Bones copy
    their native sparse/60 Hz Actions, not constraints or exporter sampling.
    """
    rig = parts[0]
    parents = [bpy.data.objects[name] for name in (
        'receiver', 'bolt', 'charging_handle', 'trigger', 'dust_cover', 'bolt_release',
    )]
    data = bpy.data.armatures.new('MCX mechanics')
    armature = bpy.data.objects.new('MCX_mechanics', data)
    asset.objects.link(armature)
    armature.parent = rig
    active(armature)
    bpy.ops.object.mode_set(mode='EDIT')
    for parent in parents:
        bone = data.edit_bones.new('MECH_' + parent.name)
        bone.head = parent.location
        bone.tail = parent.location + Vector((0, .01, 0))
    bpy.ops.object.mode_set(mode='OBJECT')
    for bone in armature.pose.bones:
        bone.rotation_mode = 'XYZ'

    # The rest bone basis is identity, so subtract only its rest translation.
    clip_names = [track.name for track in rig.animation_data.nla_tracks]
    armature.animation_data_create()
    for name in clip_names:
        action = bpy.data.actions.new(name + ' | mechanics')
        armature.animation_data.action = action
        slot = action.slots.new(id_type='OBJECT', name=armature.name)
        armature.animation_data.action_slot = slot
        layer = action.layers.new('Mechanics')
        bag = layer.strips.new(type='KEYFRAME').channelbag(slot, ensure=True)
        for parent in parents:
            if not parent.animation_data:
                continue
            source = next(track for track in parent.animation_data.nla_tracks if track.name == name).strips[0].action
            for source_layer in source.layers:
                for strip in source_layer.strips:
                    for source_bag in strip.channelbags:
                        for curve in source_bag.fcurves:
                            path = 'pose.bones["MECH_' + parent.name + '"].' + curve.data_path
                            target = bag.fcurves.new(data_path=path, index=curve.array_index)
                            for key in curve.keyframe_points:
                                offset = parent.location[curve.array_index] if curve.data_path == 'location' else 0
                                point = target.keyframe_points.insert(key.co.x, key.co.y - offset, options={'FAST'})
                                point.interpolation = key.interpolation
                            target.update()
        track = armature.animation_data.nla_tracks.new()
        track.name = name
        track.strips.new(name, 0, action).extrapolation = 'NOTHING'
        track.mute = True
        armature.animation_data.action = None

    meshes = []
    for parent in parents:
        mesh = bpy.data.objects[parent.name + '_mesh']
        group = mesh.vertex_groups.new(name='MECH_' + parent.name)
        group.add(list(range(len(mesh.data.vertices))), 1, 'REPLACE')
        world = mesh.matrix_world.copy()
        mesh.parent = armature
        mesh.matrix_world = world
        meshes.append(mesh)
    active(meshes[0])
    for mesh in meshes:
        mesh.select_set(True)
    bpy.ops.object.join()
    mesh = bpy.context.object
    mesh.name = 'receiver_mesh'
    modifier = mesh.modifiers.new('Rigid mechanical skin', 'ARMATURE')
    modifier.object = armature


def export_asset(asset, parts, output):
    """Consume the in-memory export copy; the source must already be saved.

    Parts must be in their rest pose, with all NLA tracks muted. Actions mode
    reads the authored curves, not a blended/evaluated NLA scene snapshot.
    """
    # Keep the source stock grouped for editing, but export it as receiver geometry.
    receiver = bpy.data.objects['receiver']
    stock = bpy.data.objects['stock_assembly']
    for obj in stock.children:
        world = obj.matrix_world.copy()
        obj.parent = receiver
        obj.matrix_world = world
    bpy.data.objects.remove(stock, do_unlink=True)

    # One mesh per rigid parent. Explicit ordering fixes the active join object.
    for parent in [receiver, *parts[1:]]:
        meshes = sorted(
            (obj for obj in asset.objects if obj.type == 'MESH' and obj.parent == parent),
            key=lambda item: item.name,
        )
        if meshes:
            join(meshes, parent.name + '_mesh')

    consolidate_mechanics(asset, parts)

    bpy.ops.object.select_all(action='DESELECT')
    for obj in asset.objects:
        obj.select_set(True)
    with without_review_hands():
        bpy.ops.export_scene.gltf(
            filepath=str(output / 'mcx-virtus.glb'),
            export_format='GLB',
            use_selection=True,
            export_animations=True,
            export_animation_mode='ACTIONS',
            export_merge_animation='NLA_TRACK',
            export_anim_single_armature=False,
            export_force_sampling=False,
            export_frame_range=False,
            export_optimize_animation_keep_anim_object=True,
            export_extras=True,
            export_tangents=True,
            export_yup=True,
            export_materials='EXPORT',
            export_cameras=False,
            export_lights=False,
        )

    stats = {'triangles': 0, 'vertices': 0, 'meshes': 0, 'material_slots': 0}
    for obj in asset.objects:
        if obj.type == 'MESH':
            obj.data.calc_loop_triangles()
            stats['triangles'] += len(obj.data.loop_triangles)
            stats['vertices'] += len(obj.data.vertices)
            stats['meshes'] += 1
            stats['material_slots'] += len(obj.data.materials)
    return stats
