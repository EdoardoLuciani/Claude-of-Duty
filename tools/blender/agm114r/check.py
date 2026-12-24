"""Check the editable missile: published AGM-114R envelope, origin, closed shells and budget."""

import bmesh
import bpy
from mathutils import Vector

missile, = bpy.context.scene.objects
assert missile.name == 'MESH_missile' and missile.matrix_world.is_identity
low, high = (Vector(pick(v[i] for v in missile.bound_box) for i in range(3)) for pick in (min, max))
# Blender -Y is runtime +Z: the nose is the origin, the body trails behind it.
assert abs(low.y) < 1e-4 and abs(high.y - 1.63) < 1e-3, '64 in long, nose at the origin'
body = [v.co for v in missile.data.vertices if 1.605 < v.co.y < 1.625]
assert abs(max(v.x for v in body) - .0889) < 1e-3, '7 in body diameter'
tips = max(Vector((v.co.x, v.co.z)).length for v in missile.data.vertices)
assert abs(2*tips - .33) < 1e-3, '13 in wing span'

mesh = missile.data
mesh.calc_loop_triangles()
assert len(mesh.materials) == 1 and mesh.materials[0].use_backface_culling
assert sorted((node.image.name, tuple(node.image.size), bool(node.image.packed_file))
              for node in mesh.materials[0].node_tree.nodes if node.type == 'TEX_IMAGE') == [
    ('AGM114R_Color', (1024, 512), True), ('AGM114R_Surface', (1024, 512), True)]
assert all(0 < value < 1 for loop in mesh.uv_layers.active.data for value in loop.uv), 'padded atlas'
bm = bmesh.new()
bm.from_mesh(mesh)
assert all(edge.is_manifold and edge.is_contiguous for edge in bm.edges), 'closed oriented shells'
assert bm.calc_volume(signed=True) > 0, 'outward normals'
bm.free()
triangles = len(mesh.loop_triangles)
assert triangles <= 3400, f'authoring budget: {triangles}'
print(f'AGM-114R OK: {triangles} triangles')
