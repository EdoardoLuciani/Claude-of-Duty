"""Build standalone ACOG from source, never a generated weapon blend/GLB."""
import math
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parents[3]
ID = 'acog'
OUT = ROOT / '.cache/blender/attachments/trijicon-acog'
OUT.mkdir(parents=True, exist_ok=True)
(OUT / 'textures').mkdir(exist_ok=True)
sys.path.insert(0, str(ROOT / 'tools/blender'))
from acog.geometry import build_acog
from acog.materials import build_materials

# One repeat per 10 cm, independent of component bounds or packing order.
SURFACE_TILE_METRES = 0.10


def surface_uvs(obj):
    """Project each face onto its dominant world-space plane in the rest pose.

    These are repeating surface-detail maps, not a unique painted atlas. There
    are no islands to pack. The same rule is applied to the editable source and
    to final evaluated faces, so modifier interpolation cannot perturb export UVs.
    """
    mesh = obj.data
    for layer in list(mesh.uv_layers):
        mesh.uv_layers.remove(layer)
    uv = mesh.uv_layers.new(name='SurfaceUV')
    normal_matrix = obj.matrix_world.to_3x3().inverted().transposed()
    for face in mesh.polygons:
        normal = normal_matrix @ face.normal
        axis = max(range(3), key=lambda index: abs(normal[index]))
        u, v = ((1, 2), (2, 0), (0, 1))[axis]
        sign = -1 if normal[axis] < 0 else 1
        for loop_index in face.loop_indices:
            vertex = mesh.vertices[mesh.loops[loop_index].vertex_index]
            position = obj.matrix_world @ vertex.co
            uv.data[loop_index].uv = (
                sign * position[u] / SURFACE_TILE_METRES,
                position[v] / SURFACE_TILE_METRES,
            )


def prepare_surfaces(asset):
    bpy.context.view_layer.update()
    for obj in asset.objects:
        if obj.type == 'MESH':
            surface_uvs(obj)


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
asset = bpy.data.collections.new('ACOG | authored components')
scene.collection.children.link(asset)
rig = bpy.data.objects.new('ACOG_source', None)
asset.objects.link(rig)
build_acog(asset, rig, build_materials(OUT))
prepare_surfaces(asset)
objects = [o for o in asset.objects if o.type in ('MESH', 'FONT')]
# Convert MCX's +X-forward Blender frame to the same -Z-forward game frame as
# the other weapons. The standalone rail-contact datum becomes identity.
mount = Vector((-.081, 0, .046))
rotation = Matrix.Rotation(math.pi / 2, 4, 'Z')
transform = rotation @ Matrix.Translation(-mount) @ rig.matrix_world.inverted()
sight = transform @ Vector((-.149, 0, .087))
# Evaluate modifiers before discarding construction helpers; keep the original packed
# surface maps and UVs, with no animation, skin or weapon-only resource retained.
depsgraph = bpy.context.evaluated_depsgraph_get()
root = bpy.data.objects.new(ID.upper(), None)
scene.collection.objects.link(root)
meshes = []
for source in objects:
    data = bpy.data.meshes.new_from_object(source.evaluated_get(depsgraph))
    data.transform(transform @ source.matrix_world)
    obj = bpy.data.objects.new(source.name + ' | attachment', data)
    scene.collection.objects.link(obj)
    obj.parent = root
    meshes.append(obj)
for obj in list(scene.objects):
    if obj != root and obj not in meshes:
        bpy.data.objects.remove(obj, do_unlink=True)
for name, position in [('MOUNT_base', Vector((0, 0, 0))),
                       ('SOCKET_sight', sight)]:
    obj = bpy.data.objects.new(name, None)
    scene.collection.objects.link(obj)
    obj.parent = root
    obj.location = position
# Thin coated glass is an explicit readability exception, not transmission.
for obj in meshes:
    for material in obj.data.materials:
        if material and material.name.startswith('11 |'):
            shader = material.node_tree.nodes.get('Principled BSDF')
            shader.inputs['Transmission Weight'].default_value = 0
            shader.inputs['Alpha'].default_value = .1
            material.surface_render_method = 'DITHERED'
bpy.context.view_layer.update()
bpy.ops.wm.save_as_mainfile(filepath=str(OUT / (ID + '.blend')), compress=True)
# Batch the rigid runtime assembly by finish; source stays independently editable.
bpy.ops.object.select_all(action='DESELECT')
for obj in meshes:
    obj.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
bpy.ops.object.join()
bpy.context.object.name = ID + '_mesh'
bpy.ops.export_scene.gltf(filepath=str(OUT / (ID + '.glb')), export_format='GLB',
                          export_animations=False, export_extras=True, export_yup=True,
                          export_cameras=False, export_lights=False)
