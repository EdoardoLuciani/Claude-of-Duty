"""Build the static AGM-114R missile. Stations are metres aft of the nose; +Y is the rail side."""

import argparse
from math import cos, pi, sin, sqrt, tau
from pathlib import Path
import sys

import bmesh
import bpy

sys.path[:0] = [str(path) for path in Path(__file__).resolve().parents[:2]]
from finish import BASE, CANARD, DOME, LENGTH, SHOE, WING, body_uv, make_material, patch_uv

ROOT = Path(__file__).resolve().parents[3]
MESH = 'MESH_missile'
SIDES = 40
RADIUS = .089  # 7 in body
SPAN = .165  # half of the 13 in wing span
DOME_BASE, DOME_RADIUS = .044, .0530
GROOVES = (.335, .545, .790, 1.500)


def groove(station):
    return [(station-.0022, RADIUS), (station-.0012, RADIUS-.0018),
            (station+.0012, RADIUS-.0018), (station+.0022, RADIUS)]


HULL = [(DOME_BASE, DOME_RADIUS), (.047, .0560), (.080, .0652), (.115, .0724), (.145, .0772),
        (.180, .0817), (.220, .0851), (.265, .0875), (.305, .0887),
        *(point for station in GROOVES for point in groove(station)),
        (LENGTH-.008, RADIUS), (LENGTH, RADIUS-.004)]
# The motor nozzle is recessed: lip, divergent cone and throat plug.
NOZZLE = [(LENGTH, RADIUS-.004), (LENGTH, .036), (LENGTH-.003, .033), (LENGTH-.060, .017)]


class Model:
    def __init__(self):
        self.vertices, self.faces, self.uvs = [], [], []

    def add(self, points, faces, uvs):
        offset = len(self.vertices)
        self.vertices.extend(points)
        self.faces.extend(tuple(i+offset for i in face) for face in faces)
        self.uvs.extend(uvs)

    def lathe(self, profile, uv, cap=None):
        """Turn (station, radius) stations; `uv(station, radius, turn)` maps each corner.
        `cap` closes one end: (ring index, station of its centre)."""
        # Turn 0 is the underside, so the seam faces away from the rail.
        points = [(r*sin(i*tau/SIDES), -r*cos(i*tau/SIDES), -s) for s, r in profile for i in range(SIDES)]
        faces, uvs = [], []
        for j in range(len(profile)-1):
            for i in range(SIDES):
                corners = ((j, i), (j, i+1), (j+1, i+1), (j+1, i))
                faces.append(tuple(k*SIDES + n % SIDES for k, n in corners))
                uvs.append([uv(*profile[k], n/SIDES) for k, n in corners])
        if cap is not None:
            ring, centre = cap
            points.append((0, 0, -centre))
            for i in range(SIDES):
                faces.append((ring*SIDES+i, ring*SIDES+(i+1) % SIDES, len(points)-1))
                uvs.append([uv(*profile[ring], i/SIDES), uv(*profile[ring], (i+1)/SIDES),
                            uv(centre, 0, 0)])
        self.add(points, faces, uvs)

    def fin(self, outline, turn, origin, start, thickness):
        """Bevelled plate from a clockwise (station, radius) outline, standing off the hull."""
        centre = [sum(v)/len(outline) for v in zip(*outline)]
        bevel = .006
        inner = [tuple(v + max(-bevel, min(bevel, c-v)) for v, c in zip(point, centre)) for point in outline]
        n = len(outline)
        out, across = (sin(turn), -cos(turn)), (cos(turn), sin(turn))
        points = [(r*out[0]+t*across[0], r*out[1]+t*across[1], -s) for t, ring in (
            (-thickness/2, inner), (-.0006, outline), (.0006, outline), (thickness/2, inner)) for s, r in ring]
        flat = [patch_uv(origin, s-start, r-RADIUS+.004) for ring in (inner, outline, outline, inner)
                for s, r in ring]
        faces = [tuple(range(n)), tuple(reversed(range(3*n, 4*n)))]
        faces += [(k*n+i, k*n+(i+1) % n, (k+1)*n+(i+1) % n, (k+1)*n+i) for k in range(3) for i in range(n)]
        self.add(points, faces, [[flat[i] for i in face] for face in faces])

    def block(self, start, end, low, high, half_width):
        """Launch-shoe step, chamfer-free: aluminium on every side."""
        points = [(x, y, -s) for s in (start, end) for x, y in (
            (-half_width, low), (half_width, low), (half_width, high), (-half_width, high))]
        faces = [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]
        self.add(points, faces, [[patch_uv(SHOE, (-points[i][2]-start) + points[i][1]*.1,
                                           points[i][0]) for i in face] for face in faces])


def disc_uv(origin):
    def uv(_station, radius, turn):
        return patch_uv(origin, radius*sin(turn*tau), -radius*cos(turn*tau))
    return uv


def make_missile():
    model = Model()
    # A spherical cap that meets the housing at its rim.
    ball = (DOME_BASE**2 + DOME_RADIUS**2)/(2*DOME_BASE)
    cap = [(ball-sqrt(ball**2-r**2), r) for r in (DOME_RADIUS*sin(k*pi/10) for k in range(1, 6))]
    model.lathe(cap, lambda _s, r, turn: patch_uv(
        DOME, r/DOME_RADIUS*.095*sin(turn*tau), -r/DOME_RADIUS*.095*cos(turn*tau)), cap=(0, 0))
    model.lathe(HULL, lambda s, _r, turn: body_uv(s, turn))
    model.lathe(NOZZLE, disc_uv(BASE), cap=(len(NOZZLE)-1, LENGTH-.060))
    root = RADIUS-.004
    for turn in (tau/8*k for k in (1, 3, 5, 7)):
        model.fin([(1.125, root), (1.255, SPAN), (1.500, SPAN), (1.500, root)], turn, WING, 1.125, .0060)
        model.fin([(1.504, root), (1.504, SPAN), (1.578, SPAN), (1.603, SPAN-.018), (1.603, root)],
                  turn, WING, 1.125, .0050)
        model.fin([(.325, root), (.358, .128), (.448, .128), (.448, root)], turn, CANARD, .325, .0050)
    for start, end in ((.795, .880), (1.440, 1.496)):
        model.block(start, end, RADIUS-.006, RADIUS+.007, .015)
        model.block(start, end, RADIUS+.007, RADIUS+.013, .026)
    return model


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT/'.cache/blender/weapons/agm114r')
    args = parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    model = make_missile()
    mesh = bpy.data.meshes.new(MESH)
    # Blender Z-up -> native glTF Y-up; the nose is the origin and leads along +Z.
    mesh.from_pydata([(x, -z, y) for x, y, z in model.vertices], [], model.faces)
    layer = mesh.uv_layers.new(name='Finish').data
    for polygon, uvs in zip(mesh.polygons, model.uvs, strict=True):
        for i, uv in zip(polygon.loop_indices, uvs, strict=True):
            layer[i].uv = uv
    bm = bmesh.new()
    bm.from_mesh(mesh)
    # Join the dome, hull and aft face into one shell so their seams shade smoothly.
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    mesh.shade_smooth()
    mesh.set_sharp_from_angle(angle=pi/6)
    mesh.materials.append(make_material())
    missile = bpy.data.objects.new(MESH, mesh)
    bpy.context.collection.objects.link(missile)
    missile.select_set(True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output/'agm114r.blend'))
    bpy.ops.export_scene.gltf(filepath=str(output/'agm114r.glb'), export_format='GLB',
                              use_selection=True, export_animations=False)


if __name__ == '__main__':
    main()
