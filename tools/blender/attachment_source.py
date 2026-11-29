"""Built attachment sources for weapon fit checks: one id -> .blend table and loader.
Optics seat on `MOUNT_base`; rigid attachments on `SOCKET_mount`.

Build the attachment first (`bun tools/build-assets.ts`); checks read its editable `.blend`.
"""
import json
from pathlib import Path

import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

import picatinny

ROOT = Path(__file__).resolve().parents[2]
OPTICS = ('railway', 'acog', 'scope', 'exps3')
FOREGRIP_ADAPTER_TOOTH = 'Foregrip rail adapter tooth'
FOREGRIP_ADAPTER_SURFACES = (FOREGRIP_ADAPTER_TOOTH, 'Foregrip rail adapter groove bed')
SOURCES = {
    'railway': 'c-more-railway/railway.blend',
    'acog': 'trijicon-acog/acog.blend',
    'scope': 'schmidt-bender-pm-ii/scope.blend',
    'exps3': 'eotech-exps3-0/exps3-0.blend',
    'laser': 'steiner-tor-mini/tor-mini.blend',
    'tlr_rm1': 'tlr-rm1/tlr-rm1-optimized.blend',
    'srd762ti': 'sig-srd762ti/suppressor.blend',
    'suppressor9mm': 'compact-9mm/suppressor9mm.blend',
    'suppressor338': 'suppressor-338/suppressor338.blend',
    'suppressor12g': '12g-suppressor/suppressor12g.blend',
    'm4_72': 'm4-72/m4-72.blend',
    'afg2': 'afg2/afg2.blend',
    'dd_vertical': 'dd_vertical/dd_vertical.blend',
}
# Rail slots forward of each weapon's `MOUNT_<slot>`, shared with the game's
# src/weapons/rail-slots.ts so checks and runtime seat every attachment alike.
RAIL_SLOTS = json.loads((ROOT/'src/weapons/authored/rail-slots.json').read_text())


def geometry(obj, transform, group=None):
    """Evaluated vertices and triangles, optionally limited to a mating group."""
    evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = evaluated.to_mesh()
    mesh.calc_loop_triangles()
    matrix = transform @ evaluated.matrix_world
    vertices = [matrix @ v.co for v in mesh.vertices]
    if group is None:
        faces = [tuple(t.vertices) for t in mesh.loop_triangles]
    else:
        index = obj.vertex_groups[group].index
        selected = {v.index for v in mesh.vertices if any(g.group == index and g.weight > .5 for g in v.groups)}
        faces = [tuple(t.vertices) for t in mesh.loop_triangles if all(i in selected for i in t.vertices)]
    evaluated.to_mesh_clear()
    assert group is None or faces, (obj.name, group, 'missing authored hardware surfaces')
    return vertices, faces


def tree(vertices, faces):
    return BVHTree.FromPolygons(vertices, faces, all_triangles=True)


def bounds(objects, transform):
    corners = []
    for obj in objects:
        matrix = transform @ obj.matrix_world
        corners.extend(matrix @ Vector(p) for p in obj.bound_box)
    return corners


def surface(objects, transform):
    """BVH of the evaluated meshes' rendered triangles in `transform` space (e.g. the
    inverted rig matrix). Triangles, not polygon fans, keep concave ngons open."""
    vertices, faces = [], []
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for obj in objects:
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        mesh.calc_loop_triangles()
        matrix = transform @ evaluated.matrix_world
        offset = len(vertices)
        vertices.extend(matrix @ v.co for v in mesh.vertices)
        faces.extend(tuple(offset + i for i in t.vertices) for t in mesh.loop_triangles)
        evaluated.to_mesh_clear()
    assert vertices, 'missing fit surfaces'
    return tree(vertices, faces)


def named(objects, name):
    """The loaded object with this base name (Blender suffixes repeated loads)."""
    return next(o for o in objects if o.name.split('.')[0] == name)


def load(id, names=None):
    """Append a built attachment's objects (only `names`, if given) to the scene.
    Returns (objects, datum), where the datum is its weapon-mount base."""
    path = ROOT/'.cache/blender/attachments'/SOURCES[id]
    assert path.exists(), f'Build {id} before weapon fit checks: {path}'
    with bpy.data.libraries.load(str(path), link=False) as (source, loaded):
        loaded.objects = [n for n in source.objects if names is None or n in names]
    objects = [o for o in loaded.objects if o is not None]
    roots = [o for o in objects if o.name.startswith('ATTACHMENT_')]
    if names is None and roots:
        # Keep the exported asset only, not bake donors or review props beside it.
        objects = [roots[0], *roots[0].children_recursive]
    for obj in objects:
        bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.update()
    return objects, named(objects, 'MOUNT_base' if id in OPTICS else 'SOCKET_mount')


def rail_offset(weapon, id):
    """The attachment datum's offset along its weapon mount: whole rail grooves, plus any
    lug float (the locating rib seated toward the forward face of its groove)."""
    slot = RAIL_SLOTS.get(weapon, {}).get(id, 0)
    if isinstance(slot, dict):
        return Vector((0, slot['grooves']*picatinny.PITCH + slot['lugFloat'], 0))
    return Vector((0, slot*picatinny.PITCH, 0))


def seat(id, mount, names=None, weapon=None):
    """Load an attachment and parent it under a weapon mount with its datum on the
    weapon's rail slot for it, so it follows the mount through posed clips.
    Returns its objects and wrapper."""
    objects, datum = load(id, names)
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
