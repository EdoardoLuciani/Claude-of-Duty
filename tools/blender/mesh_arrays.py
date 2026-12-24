"""Meshes to and from NumPy arrays. Arrays are Y-up metres; Blender is Z-up."""
import bpy
import numpy as np


def to_blender(v):
    return np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1).astype(np.float32)


def from_blender(v):
    return np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1).astype(np.float32)


def add_mesh(name, v, f, colors=None):
    data, f = bpy.data.meshes.new(name), np.asarray(f, np.int32)
    data.vertices.add(len(v))
    data.vertices.foreach_set('co', to_blender(v).ravel())
    data.loops.add(f.size)
    data.loops.foreach_set('vertex_index', f.ravel())
    data.polygons.add(len(f))
    data.polygons.foreach_set('loop_start', np.arange(0, f.size, f.shape[1], dtype=np.int32))
    data.update(calc_edges=True)
    data.shade_smooth()
    for key, value in (colors or {}).items():
        rgba = np.ones((len(v), 4), np.float32)
        rgba[:, :value.shape[1]] = value
        data.attributes.new(key, 'FLOAT_COLOR', 'POINT').data.foreach_set('color', rgba.ravel())
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def positions(obj):
    co = np.empty(len(obj.data.vertices) * 3, np.float32)
    obj.data.vertices.foreach_get('co', co)
    return from_blender(co.reshape(-1, 3))
