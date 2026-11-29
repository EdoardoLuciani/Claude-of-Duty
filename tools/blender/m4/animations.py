"""Existing poses plus native 120 Hz Actions export curves, with STEP visibility."""
import math
import bpy
from m4.actions import author_actions

FPS = 120


def build_animations(root, asset, parts):
    rig, bolt, head, handle, trigger, cover, release, mag, spare, case, _, _ = parts
    clips, controls, hands = author_actions(
        root, asset, rig, parts, mag, spare, bolt, head, handle,
        trigger, cover, release, case,
    )
    return clips, parts + controls, hands


def select_clip(parts, hands, clips, name, frame=0):
    scene = bpy.context.scene
    for obj in parts + hands:
        if obj.animation_data:
            for track in obj.animation_data.nla_tracks:
                track.mute = track.name != name
    scene.frame_start = 0
    scene.frame_end = math.ceil(clips[name]['frames'][1])
    scene.frame_set(frame)
