"""Motion shared by the magazine-fed reload recipes."""
import math

import bpy
from mathutils import Matrix, Vector


def free_fall(rig, axis, well, centre, spin, first, last):
    """Rig-space matrices of a magazine released at frame `first`: down the well along
    `axis`, then tumbling free of the gun about `centre` at `spin` radians a second."""
    scene = bpy.context.scene
    leaves = math.sqrt(2 * well / 9.81)
    start = speed = None
    for frame in range(first, last + 1):
        scene.frame_set(frame)
        body = rig.matrix_basis.copy()
        time = (frame - first) / scene.render.fps
        if time < leaves:
            yield frame, Matrix.Translation(axis * (.5 * 9.81 * time * time))
            continue
        if start is None:
            start = body @ Matrix.Translation(axis * well)
            speed = body.to_3x3() @ axis * (9.81 * leaves)
        time -= leaves
        drop = Matrix.Translation(speed * time - Vector((0, 0, .5 * 9.81 * time * time)))
        turn = Matrix.Translation(centre) @ Matrix.Rotation(spin * time, 4, 'X') @ Matrix.Translation(-centre)
        yield frame, body.inverted() @ drop @ start @ turn


def steady_wrists(wrists):
    """Curves blend by component: opposite signs would turn a wrist the long way round."""
    for wrist in wrists:
        curves = [curve for layer in wrist.animation_data.action.layers for strip in layer.strips
                  for bag in strip.channelbags for curve in bag.fcurves if curve.data_path == 'rotation_quaternion']
        keys = list(zip(*(curve.keyframe_points for curve in curves)))
        for before, after in zip(keys, keys[1:]):
            if sum(a.co.y * b.co.y for a, b in zip(before, after)) < 0:
                for point in after:
                    point.co.y *= -1
        for curve in curves:
            curve.update()


def check_carries(clip, windows):
    """The left hand holds each carried part rigidly, in every frame of its window."""
    scene = bpy.context.scene
    for obj in scene.objects:
        if obj.animation_data:
            obj.animation_data.action = None
            for track in obj.animation_data.nla_tracks:
                track.mute = track.name != clip
    wrist = bpy.data.objects['hand_L']
    for first, last, part in windows:
        carried, held = bpy.data.objects[part], None
        for frame in range(math.ceil(first * scene.render.fps - .001), math.floor(last * scene.render.fps + .001) + 1):
            scene.frame_set(frame)
            if min(carried.scale) < .5:
                continue
            grip = carried.matrix_world.inverted() @ wrist.matrix_world
            held = held or grip
            assert (grip.translation - held.translation).length < 1e-4, (clip, frame, part, 'hand leaves the part it carries')
            assert abs(grip.to_quaternion().dot(held.to_quaternion())) > 1 - 1e-6, (clip, frame, part, 'wrist turns off the part')
    print('CARRY_OK:', clip, [window[2] for window in windows])
