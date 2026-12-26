"""Check the editable missile: published AGM-114R envelope, origin, finish and budget."""

import bpy
from mathutils import Vector

missile, = bpy.context.scene.objects
assert missile.name == 'MESH_missile' and missile.matrix_world.is_identity
mesh = missile.data
low, high = (Vector(pick(v[i] for v in missile.bound_box) for i in range(3)) for pick in (min, max))
# Blender -Y is runtime +Z: the nose is the origin, the body trails behind it.
assert abs(low.y) < 1e-4 and abs(high.y - 1.63) < 1e-3, '64 in long, nose at the origin'
body = [Vector((v.co.x, v.co.z)).length for v in mesh.vertices if 1.583 < v.co.y < 1.585]
assert abs(max(body) - .0889) < 1e-3, '7 in body diameter'
tips = max(Vector((v.co.x, v.co.z)).length for v in mesh.vertices)
assert abs(2*tips - .33) < 2e-3, '13 in wing span'
assert high.z > .125 > -low.z, 'the umbilical lug faces the rail'

assert len(mesh.materials) == 1 and mesh.materials[0].use_backface_culling
assert sorted((node.image.name, bool(node.image.packed_file))
              for node in mesh.materials[0].node_tree.nodes if node.type == 'TEX_IMAGE') == [
    ('AGM114R_color', True), ('AGM114R_normal', True), ('AGM114R_surface', True)]
assert all(0 < value < 1 for loop in mesh.uv_layers.active.data for value in loop.uv), 'padded atlas'
mesh.calc_loop_triangles()
triangles = len(mesh.loop_triangles)
assert triangles <= 2500, f'authoring budget: {triangles}'
print(f'AGM-114R OK: {triangles} triangles')
