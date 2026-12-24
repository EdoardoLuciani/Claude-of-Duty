"""Check the editable visual, including its game-space envelope and UV finish."""

import bpy
import math
from mathutils import Vector

objects = {obj.name: obj for obj in bpy.context.scene.objects}
assert sorted(objects) == ['MESH_grenade', 'MESH_pin'], 'the pin leaves with the left hand'


def bounds(obj):
    return [Vector(tuple(pick(v[i] for v in obj.bound_box) for i in range(3))) for pick in (min, max)]


lo, hi = bounds(objects['MESH_grenade'])
assert -.048 < lo.z < -.044 and .078 < hi.z < .083, 'foot and top silhouette'
assert -.048 < lo.y < -.045 and .045 < hi.y < .048, 'body sits on the palm centreline'
lo, hi = bounds(objects['MESH_pin'])
assert lo.x < -.019 and .057 < hi.x < .063, 'pin crosses the fuze; ring clears it'

triangles = 0
for obj in objects.values():
    assert obj.type == 'MESH' and not obj.animation_data
    assert obj.matrix_world.is_identity, 'body centre and axes are the instance pivot'
    mesh = obj.data
    mesh.calc_loop_triangles()
    triangles += len(mesh.loop_triangles)
    assert len(mesh.materials) == 1 and mesh.materials[0].use_backface_culling
    assert sorted((node.image.name, bool(node.image.packed_file))
                  for node in mesh.materials[0].node_tree.nodes if node.type == 'TEX_IMAGE') == [
        ('M67_color', True), ('M67_normal', True), ('M67_surface', True),
    ]
    assert all(all(math.isfinite(value) and 0 < value < 1 for value in loop.uv)
               for loop in mesh.uv_layers.active.data), 'finite, padded atlas coordinates'
assert len({obj.data.materials[0] for obj in objects.values()}) == 1, 'one shared finish'
assert triangles <= 6500, 'triangle budget'
print(f'M67 OK: {triangles} triangles; one material, three packed maps')
