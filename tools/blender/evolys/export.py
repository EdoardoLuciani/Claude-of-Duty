"""Weapon-local runtime curves."""
import math
import bpy


def prepare_export_actions(asset, clips):
    """Preserve the historical 120 Hz NLA lattice in native Actions curves.

    The preview has already been saved. Its sparse Bezier poses stay editable.
    Runtime used integer frames through ceil(end), with that held final sample
    timestamped at the exact clip end. Visibility uses the same lattice.
    """
    scene=bpy.context.scene
    objects=[o for o in asset.objects if o.animation_data]
    for o in objects:
        o.rotation_mode='QUATERNION'
        o.animation_data.action=None
        o.animation_data.use_nla=False
        for track in o.animation_data.nla_tracks:track.mute=True
    bpy.context.view_layer.update()
    for o in objects:
        for track in o.animation_data.nla_tracks:
            strip=track.strips[0]
            action=strip.action.copy();strip.action=action
            end=clips[track.name]['frames'][1]
            frames=list(range(math.ceil(end)+1))
            for layer in action.layers:
                for action_strip in layer.strips:
                    for bag in action_strip.channelbags:
                        # NLA exported explicit reset channels on every control.
                        targets=[('',o)]
                        if o.type=='ARMATURE':
                            targets += [(pb.path_from_id()+'.',pb) for pb in o.pose.bones]
                        for prefix,target in targets:
                            for path in ('location','rotation_quaternion','scale'):
                                data_path=prefix+path
                                if not any(c.data_path==data_path for c in bag.fcurves):
                                    for i,value in enumerate(getattr(target,path)):
                                        curve=bag.fcurves.new(data_path,index=i)
                                        curve.keyframe_points.insert(0,value)
                        groups=dict.fromkeys(curve.data_path for curve in bag.fcurves)
                        for path in groups:
                            curves=sorted((c for c in bag.fcurves if c.data_path==path),key=lambda c:c.array_index)
                            values=[[c.evaluate(frame) for c in curves] for frame in frames]
                            # Match the stock sampled exporter's existing constant-
                            # channel reduction, including endpoint STEP values.
                            constant=all(max(row[i] for row in values)-min(row[i] for row in values)<.0001 for i in range(len(curves)))
                            indices=[0,len(frames)-1] if constant else range(len(frames))
                            for i,curve in enumerate(curves):
                                curve.keyframe_points.clear();curve.keyframe_points.add(len(indices))
                                curve.keyframe_points.foreach_set('co',[v for index in indices for v in (min(frames[index],end),values[index][i])])
                                for point in curve.keyframe_points:point.interpolation='CONSTANT' if constant or path.endswith('scale') else 'LINEAR'
                                curve.update()
            strip.action_frame_end=end;strip.frame_end=end
        o.scale=(1,1,1)
        if o.type=='ARMATURE':
            for pb in o.pose.bones:pb.matrix_basis.identity()
    scene.frame_set(0);bpy.context.view_layer.update()
