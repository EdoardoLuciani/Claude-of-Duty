"""Loads built attachments for weapon fit checks.
Optics seat on `MOUNT_base`; rigid attachments on `SOCKET_mount`.

Build the attachment first (`bun tools/build-assets.ts`); checks read its editable `.blend`.
"""
import json
from pathlib import Path

import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
import numpy as np

import picatinny

ROOT = Path(__file__).resolve().parents[2]
OPTICS = ('railway', 'acog', 'scope', 'exps3')
LASER_ADAPTER_SURFACES = ('Laser rail adapter tooth', 'Laser rail adapter groove bed')
FOREGRIP_ADAPTER_SURFACES = ('Foregrip rail adapter tooth', 'Foregrip rail adapter groove bed')
# Whole grooves forward of each weapon's `MOUNT_<slot>`, shared with the game's
# src/weapons/rail-slots.ts so checks and runtime seat every attachment alike.
RAIL_SLOTS = json.loads((ROOT/'src/weapons/authored/rail-slots.json').read_text())


def geometry(objects, transform):
    """Evaluated vertices and triangles of `objects` as two arrays, in `transform` space."""
    vertices, faces, base = [], [], 0
    for obj in objects:
        evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
        mesh = evaluated.to_mesh()
        mesh.calc_loop_triangles()
        points = np.empty((len(mesh.vertices), 3), np.float32)
        triangles = np.empty((len(mesh.loop_triangles), 3), np.int32)
        mesh.vertices.foreach_get('co', points.ravel())
        mesh.loop_triangles.foreach_get('vertices', triangles.ravel())
        evaluated.to_mesh_clear()
        matrix = np.array(transform @ evaluated.matrix_world)
        vertices.append(points @ matrix[:3, :3].T + matrix[:3, 3])
        faces.append(triangles + base)
        base += len(points)
    assert base, 'missing fit surfaces'
    return np.concatenate(vertices), np.concatenate(faces)


def tree(vertices, faces):
    return BVHTree.FromPolygons(vertices.tolist(), faces.tolist(), all_triangles=True)


def outside_by(surface, point):
    """Distance from `point` to a surface's outer side, negative inside. On a sharp edge the nearest
    face alone can look away from a point outside, so every face meeting there gets a say."""
    hit, normal, _, _ = surface.find_nearest(point)
    return max((point - hit).dot(n) for n in (normal, *(n for _, n, _, _ in surface.find_nearest_range(hit, 1e-6))))


def bounds(objects, transform):
    corners = []
    for obj in objects:
        matrix = transform @ obj.matrix_world
        corners.extend(matrix @ Vector(p) for p in obj.bound_box)
    return corners


def surface(objects, transform=Matrix.Identity(4)):
    """BVH of the evaluated meshes' rendered triangles in `transform` space (e.g. the
    inverted rig matrix). Triangles, not polygon fans, keep concave ngons open."""
    return tree(*geometry(objects, transform))


def named(objects, name):
    """The loaded object with this base name (Blender suffixes repeated loads)."""
    return next(o for o in objects if o.name.split('.')[0] == name)


def load(id):
    """Append a built attachment's objects to the scene.
    Returns (objects, datum), where the datum is its weapon-mount base."""
    path = ROOT/'.cache/blender/attachments'/id/f'{id}.blend'
    assert path.exists(), f'Build {id} before weapon fit checks: {path}'
    with bpy.data.libraries.load(str(path), link=False) as (source, loaded):
        loaded.objects = list(source.objects)
    objects = [o for o in loaded.objects if o is not None]
    root = next(o for o in objects if o.name.startswith('ATTACHMENT_'))
    # Keep the exported asset only, not bake donors beside it.
    objects = [root, *root.children_recursive]
    for obj in objects:
        bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.update()
    return objects, named(objects, 'MOUNT_base' if id in OPTICS else 'SOCKET_mount')


def rail_offset(weapon, id):
    """The attachment datum's offset along its weapon mount: whole rail grooves."""
    return Vector((0, RAIL_SLOTS.get(weapon, {}).get(id, 0)*picatinny.PITCH, 0))


def seat(id, mount, weapon):
    """Load an attachment and parent it under a weapon mount with its datum on the
    weapon's rail slot for it, so it follows the mount through posed clips.
    Returns its objects and wrapper."""
    objects, datum = load(id)
    offset = rail_offset(weapon, id)
    wrapper = bpy.data.objects.new(f'fit check | {id}', None)
    bpy.context.scene.collection.objects.link(wrapper)
    wrapper.parent = mount
    wrapper.matrix_basis = Matrix.Translation(offset) @ datum.matrix_world.inverted()
    for obj in objects:
        if obj.parent is None:
            obj.parent = wrapper
    bpy.context.view_layer.update()
    seated = datum.matrix_world.translation-mount.matrix_world @ offset
    assert seated.length < 1e-7, (id, 'datum off its selected rail slot')
    return [wrapper, *objects]
