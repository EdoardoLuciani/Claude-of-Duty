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


def across(v):
    """A unit vector perpendicular to v, horizontal where possible."""
    side = v.cross(UP)
    return (side if side.length > 1e-4 else v.cross(Vector((1, 0, 0)))).normalized()


def radial(tangent, spin):
    """The direction perpendicular to tangent at angle spin around it."""
    u = across(tangent)
    return u * math.cos(spin) + tangent.cross(u) * math.sin(spin)


class Shoot:
    """A swept stem: centreline points with a radius at each, tapering to a point."""

    def __init__(self, points, sides, base_radius=0, radii=None):
        self.points = points
        self.sides = sides
        n = len(points) - 1
        self.radii = radii or [base_radius * (1 - k / n) ** 0.75 for k in range(n + 1)]
        self.lengths = [(b - a).length for a, b in zip(points, points[1:])]

    def sample(self, t):
        """Position, unit tangent and radius at arc-length fraction t."""
        remaining = t * sum(self.lengths)
        for k, length in enumerate(self.lengths):
            if remaining <= length or k == len(self.lengths) - 1:
                f = min(1, remaining / length)
                a, b = self.points[k], self.points[k + 1]
                radius = self.radii[k] + (self.radii[k + 1] - self.radii[k]) * f
                return a.lerp(b, f), (b - a).normalized(), radius
            remaining -= length


def grow(r, start, heading, length, segments, bend, rise=0.08):
    # A gently wandering centreline that keeps turning towards the light.
    points = [start.copy()]
    d = heading.normalized()
    for _ in range(segments):
        d = (d + Vector((r.gauss(0, 1), r.gauss(0, 1), r.gauss(0, 1))) * bend + UP * rise).normalized()
        points.append(points[-1] + d * (length / segments))
    return points


def stems(name, shoots):
    # Sweep each shoot with a polygon profile sized by its point radii. Zero-radius
    # tips collapse to a point; shoots start inside their parent, so bases stay open.
    # A shoot that ends wide (the taproot) is capped so its top is closed.
    bm = bmesh.new()
    for sides, capped in sorted({(s.sides, s.radii[-1] > 0) for s in shoots}):
        profile_data = bpy.data.curves.new(f'Stem profile {sides}', 'CURVE')
        ring = profile_data.splines.new('POLY')
        ring.points.add(sides - 1)
        for i, point in enumerate(ring.points):
            point.co = (*at(i * 2 * math.pi / sides, 1, 0).xy, 0, 1)
        ring.use_cyclic_u = True
        data = bpy.data.curves.new(f'{name} {sides}{" capped" * capped}', 'CURVE')
        data.dimensions = '3D'
        data.bevel_mode = 'OBJECT'
        data.bevel_object = bpy.data.objects.new(f'Stem profile {sides}', profile_data)
        data.use_fill_caps = capped
        for shoot in (s for s in shoots if (s.sides, s.radii[-1] > 0) == (sides, capped)):
            spline = data.splines.new('POLY')
            spline.points.add(len(shoot.points) - 1)
            for point, co, radius in zip(spline.points, shoot.points, shoot.radii):
                point.co = (*co, 1)
                point.radius = radius
        obj = bpy.data.objects.new(data.name, data)
        bpy.context.collection.objects.link(obj)
        evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
        bm.from_mesh(bpy.data.meshes.new_from_object(evaluated))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-5)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    return mesh


def leaves(name, cards):
    # Each card maps one leaf of the foliage texture, U from base to tip. The blade
    # folds up along its midrib and its tip droops.
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new('UVMap')
    for base, direction, length, roll, droop in cards:
        side = across(direction)
        side.rotate(Quaternion(direction, roll))
        normal = side.cross(direction)
        width = length * 0.7
        start = base - direction * length * 0.08
        grid = []
        for u in (0, 1):
            spine = start + direction * length * u - UP * length * droop * u
            grid.append([
                bm.verts.new(spine + side * width * (v - 0.5) + normal * width * 0.16 * (v == 0.5))
                for v in (0, 0.5, 1)
            ])
        for j in range(2):
            quad = ((0, j), (1, j), (1, j + 1), (0, j + 1))
            face = bm.faces.new([grid[a][b] for a, b in quad])
            for loop, (a, b) in zip(face.loops, quad):
                loop[uv].uv = (a, b / 2)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    return mesh


def shrub(seed=1082):
    r = random.Random(seed)
    # A taproot buried below the lowest ground at the placement datums.
    shoots = [Shoot([Vector((0, 0, -0.25)), Vector((0, 0, -0.1)), Vector((0, 0, 0.01))], 6,
                    radii=[0.008, 0.009, 0.012])]
    cards = []

    def foliate(shoot, first, count, size):
        # Spiral phyllotaxis; leaves shrink and close up towards the tip, which
        # ends in a small pair.
        spin = r.uniform(0, math.tau)
        for k in range(count + 2):
            tip = k >= count
            t = 1 if tip else first + (1 - first) * (k / count) ** 0.8
            p, tangent, radius = shoot.sample(t)
            out = radial(tangent, spin)
            spin += 2.4
            lean = math.radians(18 if tip else 55 - 25 * t + r.uniform(-8, 8))
            direction = (tangent * math.cos(lean) + out * math.sin(lean) + UP * 0.15).normalized()
            length = size * (0.55 if tip else 1 - 0.35 * t) * r.uniform(0.85, 1.15)
            droop = 0.25 * (1 - abs(direction.z)) + r.uniform(0, 0.08)
            cards.append((p + out * radius, direction, length, r.uniform(-0.35, 0.35), droop))

    # Slender stems rise from the crown in a vase: an upright centre and an outer
    # ring leaning out. Each carries upward side shoots; leaves gather outside.
    for i in range(5):
        a = i * math.tau / 4 + r.uniform(-0.3, 0.3)
        tilt = r.uniform(0.45, 0.7) if i else 0.12
        main = Shoot(
            grow(r, at(a, 0.004, -0.01), at(a, math.sin(tilt), math.cos(tilt)),
                 r.uniform(0.38, 0.48) if i else 0.4, 5, 0.1, rise=0.06),
            5, r.uniform(0.006, 0.0075),
        )
        shoots.append(main)
        foliate(main, 0.35, 8, 0.1)
        for t in (0.3, 0.5, 0.7)[: 3 if i else 2]:
            t += r.uniform(-0.05, 0.05)
            p, tangent, radius = main.sample(t)
            out = radial(tangent, r.uniform(0, math.tau)) + Vector((p.x, p.y, 0)).normalized()
            heading = tangent + out.normalized() * r.uniform(0.7, 1) + UP * 0.4
            side = Shoot(grow(r, p, heading, r.uniform(0.15, 0.21) * (1.15 - t * 0.5), 3, 0.14),
                         4, radius * 0.7)
            shoots.append(side)
            foliate(side, 0.15, 5, 0.09)
    return stems('Shrub stems', shoots), leaves('Shrub leaves', cards)


def bake(name, mesh, uvs=False):
    mesh.calc_loop_triangles()
    # Metres at 0.1 mm. The (X,Z,-Y) basis preserves winding.
    fields = []
    if uvs:
        # Export loop corners, not shared vertices, so each face of a folded leaf
        # keeps its own normal and the midrib crease stays sharp.
        layer = mesh.uv_layers.active.data
        loops = sorted({i for tri in mesh.loop_triangles for i in tri.loops})
        index = {loop: n for n, loop in enumerate(loops)}
        corners = [mesh.vertices[mesh.loops[i].vertex_index].co for i in loops]
        fields.append(('uvs', [round(c, 3) for i in loops for c in layer[i].uv]))
        triangles = [index[i] for tri in mesh.loop_triangles for i in tri.loops]
    else:
        corners = [v.co for v in mesh.vertices]
        triangles = [i for tri in mesh.loop_triangles for i in tri.vertices]
    positions = [round(c, 4) for co in corners for c in (co.x, co.z, -co.y)]

    def rows(values):
        return ''.join('    ' + ', '.join(map(str, row)) + ',\n' for row in batched(values, 12))

    fields = [('positions', positions), *fields, ('triangles', triangles)]
    body = ''.join(f'  // prettier-ignore\n  {key}: [\n{rows(values)}  ],\n' for key, values in fields)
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
