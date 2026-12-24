"""Small Blender helpers shared by recipes."""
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


def ease(t):
    """Smoothstep over [0, 1], clamped."""
    t = max(0, min(1, t))
    return t*t*(3-2*t)
