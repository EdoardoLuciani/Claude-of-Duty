"""Small Blender helpers shared by recipes."""
import math

import bpy


def active(obj):
    """Select only `obj` and make it active, as `bpy.ops` object operators expect."""
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def fcurves(action):
    for layer in action.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                yield from bag.fcurves


def select_clip(name, time=0):
    """Play only the NLA tracks of clip `name`, or none for `None`, `time` seconds in."""
    scene = bpy.context.scene
    for obj in scene.objects:
        if obj.animation_data:
            obj.animation_data.action = None
            for track in obj.animation_data.nla_tracks:
                track.mute = track.name != name
    frame = time * scene.render.fps
    scene.frame_set(math.floor(frame), subframe=frame % 1)
    bpy.context.view_layer.update()


def sweep(name, clip):
    """Pose the scene at 120 Hz through clip `name`, and at its exact end, yielding each time in seconds."""
    for sample in range(math.ceil(clip['duration'] * 120) + 1):
        time = min(sample / 120, clip['duration'])
        select_clip(name, time)
        yield time


def ease(t):
    """Smoothstep over [0, 1], clamped."""
    t = max(0, min(1, t))
    return t*t*(3-2*t)
