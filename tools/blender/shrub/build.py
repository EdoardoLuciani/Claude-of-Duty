"""Author and bake the rooted desert shrub (see README.md)."""

import argparse
from itertools import batched
import math
from pathlib import Path
import random
import sys

import bmesh
import bpy
from mathutils import Quaternion, Vector

UP = Vector((0, 0, 1))


def at(angle, radius, z):
    return Vector((math.cos(angle) * radius, math.sin(angle) * radius, z))


def quadratic(points, t):
    a, b, c = points
    s = 1 - t
    return s * s * a + 2 * s * t * b + t * t * c, (2 * s * (b - a) + 2 * t * (c - b)).normalized()


def stems(name, shoots):
    # One tapered sweep per shoot: an order-3 NURBS through three points is the
    # same quadratic the leaves are placed on. A hexagonal profile keeps it light.
    profile_data = bpy.data.curves.new('Stem profile', 'CURVE')
    ring = profile_data.splines.new('POLY')
    ring.points.add(5)
    for i, point in enumerate(ring.points):
        point.co = (*at(i * math.pi / 3, 1, 0).xy, 0, 1)
    ring.use_cyclic_u = True
    profile = bpy.data.objects.new('Stem profile', profile_data)
    data = bpy.data.curves.new(name, 'CURVE')
    data.dimensions = '3D'
    data.resolution_u = 2
    data.bevel_mode = 'OBJECT'
    data.bevel_object = profile
    data.use_fill_caps = False
    for points, radii in shoots:
        spline = data.splines.new('NURBS')
        spline.points.add(len(points) - 1)
        for point, co, radius in zip(spline.points, points, radii):
            point.co = (*co, 1)
            point.radius = radius
        spline.order_u = 3
        spline.use_endpoint_u = True
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bm = bmesh.new()
    bm.from_mesh(mesh)
    # Zero-radius tips collapse to a point.
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-5)
    bm.to_mesh(mesh)
    bm.free()
    return mesh


def leaves(name, cards):
    # Each card maps one leaf of the foliage texture: U runs base to tip, and the
    # card folds slightly along its midrib.
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new('UVMap')
    for base, direction, length, roll in cards:
        side = direction.cross(UP).normalized()
        side.rotate(Quaternion(direction, roll))
        normal = side.cross(direction)
        width = length * 0.7
        start = base - direction * length * 0.08
        rows = []
        for u in (0, 1):
            spine = start + direction * length * u
            rows.append([
                bm.verts.new(spine + side * width * (v - 0.5) + normal * width * 0.12 * (v == 0.5))
                for v in (0, 0.5, 1)
            ])
        for j in range(2):
            face = bm.faces.new((rows[0][j], rows[1][j], rows[1][j + 1], rows[0][j + 1]))
            for loop, coords in zip(face.loops, ((0, j / 2), (1, j / 2), (1, (j + 1) / 2), (0, (j + 1) / 2))):
                loop[uv].uv = coords
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    return mesh


def shrub(seed=1082):
    r = random.Random(seed)
    crown = Vector((0.008, -0.006, 0.09))
    shoots = [([Vector((0, 0, -0.25)), Vector((0, 0, 0.03)), crown], [0.014, 0.012, 0.009])]
    cards = []

    def foliate(points, count, first, size):
        for k in range(count):
            t = first + (1 - first) * k / (count - 1)
            p, tangent = quadratic(points, t)
            outward = Vector((p.x, p.y, 0)).normalized()
            sideways = tangent.cross(UP).normalized() * (1 if k % 2 else -1)
            direction = (tangent * 0.5 + sideways * r.uniform(0.5, 1) + outward * 0.4
                         + UP * r.uniform(0, 0.45)).normalized()
            if k == count - 1:
                direction = (tangent + UP * 0.2).normalized()
            cards.append((p, direction, size * r.uniform(0.8, 1.15), r.uniform(-0.6, 0.6)))

    # Shoots fan out from the crown, curving up; each forks once halfway along.
    for i in range(7):
        a = i * 2.4 + r.uniform(-0.25, 0.25)
        start = crown.lerp(Vector((0, 0, 0.02)), r.uniform(0, 0.5))
        knee = at(a, r.uniform(0.06, 0.11), r.uniform(0.18, 0.26))
        end = at(a + r.uniform(-0.3, 0.3), r.uniform(0.15, 0.25), r.uniform(0.38, 0.54))
        points = [start, knee, end]
        shoots.append((points, [0.008, 0.005, 0]))
        foliate(points, 9, 0.3, 0.1)
        b = a + r.choice((-1, 1)) * r.uniform(0.45, 0.8)
        fork_base, _ = quadratic(points, r.uniform(0.4, 0.55))
        fork = [fork_base, at(b, fork_base.xy.length + 0.06, fork_base.z + 0.08),
                at(b, r.uniform(0.2, 0.28), fork_base.z + r.uniform(0.1, 0.18))]
        shoots.append((fork, [0.004, 0.003, 0]))
        foliate(fork, 5, 0.25, 0.09)
    return stems('Shrub stems', shoots), leaves('Shrub leaves', cards)


def bake(name, mesh, uvs=False):
    mesh.calc_loop_triangles()
    # Metres at 0.1 mm. The (X,Z,-Y) basis preserves winding.
    if uvs:
        # Leaf cards keep per-loop UVs, so export loop corners as vertices.
        layer = mesh.uv_layers.active.data
        loops = sorted({i for tri in mesh.loop_triangles for i in tri.loops})
        index = {loop: n for n, loop in enumerate(loops)}
        corners = [mesh.vertices[mesh.loops[i].vertex_index].co for i in loops]
        uv = [round(c, 3) for i in loops for c in layer[i].uv]
        triangles = [index[i] for tri in mesh.loop_triangles for i in tri.loops]
    else:
        corners = [v.co for v in mesh.vertices]
        triangles = [i for tri in mesh.loop_triangles for i in tri.vertices]
    positions = [round(c, 4) for co in corners for c in (co.x, co.z, -co.y)]

    def rows(values):
        return ''.join('    ' + ', '.join(map(str, row)) + ',\n' for row in batched(values, 12))

    fields = [('positions', positions), *([('uvs', uv)] if uvs else []), ('triangles', triangles)]
    body = ''.join(f'  // oxfmt-ignore\n  {key}: [\n{rows(values)}  ],\n' for key, values in fields)
    return f'export const {name} = {{\n{body}}};\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    stem_mesh, leaf_mesh = shrub()
    args.output.write_text(
        '// Baked by tools/blender/shrub/build.py. Do not edit by hand.\n\n'
        + bake('shrubStemMesh', stem_mesh) + '\n' + bake('shrubLeafMesh', leaf_mesh, uvs=True),
        encoding='utf-8', newline='\n',
    )


if __name__ == '__main__':
    main()
