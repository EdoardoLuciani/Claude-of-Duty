"""Exact MCX exterior primitives."""
import math
import bpy
from weapon_kit.shapes import chamfered

def create_primitives(asset, body, materials):
    anodized = materials['anodized']
    steel = materials['steel']
    coating = materials['coating']

    def move_to(obj, collection=asset):
        for c in list(obj.users_collection):
            c.objects.unlink(obj)
        collection.objects.link(obj)
        return obj


    def active(obj):
        bpy.ops.object.select_all(action='DESELECT')
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj


    def finish(obj, name, mat, parent=body, bevel=.0006):
        obj.name = name
        move_to(obj)
        if mat:
            obj.data.materials.append(mat)
        # Shapes are authored in asset coordinates; keep world pose under each pivot.
        if parent:
            obj.parent = parent
            obj.matrix_parent_inverse = parent.matrix_world.inverted()
        if bevel:
            mod = obj.modifiers.new('Machined edge radius', 'BEVEL')
            # Sub-millimetre machined chamfers need one segment; the large
            # rounded forging/grip transitions override this below.
            mod.width = bevel; mod.segments = 1
            mod = obj.modifiers.new('Weighted corner normals', 'WEIGHTED_NORMAL')
            mod.keep_sharp = True; mod.weight = 40
        return obj


    def box(name, loc, dims, mat=anodized, parent=body, bevel=.0006):
        bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
        obj = bpy.context.object
        obj.dimensions = dims
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        return finish(obj, name, mat, parent, bevel)


    def profile(name, points, width, mat=anodized, parent=body, bevel=.0008, y=0, rounded=False):
        # Outline extrusions are two-ring lofts; ordinary plates remain flat-shaded.
        rings = [[(x, y+s*width/2, z) for x, z in points] for s in (-1, 1)]
        return loft(name, rings, mat, parent, bevel, rounded)


    def loft(name, rings, mat, parent=body, bevel=.001, rounded=True):
        # Explicit cross-sections: continuous shoulders, not raised plate overlays.
        n = len(rings[0])
        verts = [point for ring in rings for point in ring]
        faces = [tuple(range(n-1, -1, -1)), tuple(range((len(rings)-1)*n, len(rings)*n))]
        faces += [(j*n+i, j*n+(i+1)%n, (j+1)*n+(i+1)%n, (j+1)*n+i)
                  for j in range(len(rings)-1) for i in range(n)]
        mesh = bpy.data.meshes.new(name); mesh.from_pydata(verts, [], faces); mesh.update()
        obj = bpy.data.objects.new(name, mesh); asset.objects.link(obj)
        active(obj); bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.mesh.normals_make_consistent(inside=False); bpy.ops.object.mode_set(mode='OBJECT')
        for polygon in mesh.polygons: polygon.use_smooth = rounded and len(polygon.vertices) == 4
        finish(obj, name, mat, parent, bevel)
        if bevel and rounded:
            mod = obj.modifiers.get('Machined edge radius')
            mod.segments = 4; mod.harden_normals = True
        return obj


    def plate(name, points, width, chamfer, mat=anodized, parent=body, y=0, bevel=.0004):
        """A side outline cut from flat stock, its whole rim broken at 45 degrees."""
        rings = [[(x, y+across, z) for x, z in outline] for across, outline in chamfered(points, width, chamfer)]
        return loft(name, rings, mat, parent, bevel, rounded=False)


    def turned(name, x, y, stations, mat, parent=body, sides=24):
        """A lathed part standing on Z, from (radius, height) stations."""
        obj = loft(name, [[(x+r*math.cos(i*math.tau/sides), y+r*math.sin(i*math.tau/sides), z) for i in range(sides)]
                          for r, z in stations], mat, parent, bevel=0)
        obj.data.set_sharp_from_angle(angle=math.radians(30))
        return obj


    def cylinder(name, loc, radius, depth, mat=steel, axis='X', parent=body, vertices=24, bevel=.00035):
        bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=loc)
        obj = bpy.context.object
        if axis == 'X': obj.rotation_euler[1] = math.pi/2
        if axis == 'Y': obj.rotation_euler[0] = math.pi/2
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
        for p in obj.data.polygons: p.use_smooth = len(p.vertices) == 4
        return finish(obj, name, mat, parent, bevel)


    def ellipsoid(name, loc, radii, mat, parent, segments=20, rings=10):
        # Explicit latitude rings keep face order stable across Blender processes.
        # The generated preview and exporter receive the same ordinary mesh.
        vertices = [(0, 0, radii[2])]
        for ring in range(1, rings):
            latitude = math.pi * ring / rings
            for column in range(segments):
                longitude = math.tau * column / segments
                vertices.append((
                    radii[0] * math.sin(latitude) * math.cos(longitude),
                    radii[1] * math.sin(latitude) * math.sin(longitude),
                    radii[2] * math.cos(latitude),
                ))
        bottom = len(vertices)
        vertices.append((0, 0, -radii[2]))
        faces = [(0, 1 + column, 1 + (column + 1) % segments)
                 for column in range(segments)]
        for ring in range(rings - 2):
            start = 1 + ring * segments
            for column in range(segments):
                a = start + column
                b = start + (column + 1) % segments
                faces.append((a, a + segments, b + segments, b))
        last = 1 + (rings - 2) * segments
        faces.extend((last + column, bottom, last + (column + 1) % segments)
                     for column in range(segments))
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(vertices, [], faces)
        mesh.update()
        obj = bpy.data.objects.new(name, mesh)
        asset.objects.link(obj)
        obj.location = loc
        return finish(obj, name, mat, parent, bevel=0)

    def cut(obj, cutter):
        active(obj)
        mod = obj.modifiers.new('Actual opening', 'BOOLEAN')
        mod.operation = 'DIFFERENCE'; mod.solver = 'EXACT'; mod.object = cutter
        # Apply boolean before the bevel, so opening rims also catch light.
        bpy.ops.object.modifier_move_up(modifier=mod.name)
        if len(obj.modifiers) > 1: bpy.ops.object.modifier_move_up(modifier=mod.name)
        bpy.ops.object.modifier_apply(modifier=mod.name)
        bpy.data.objects.remove(cutter, do_unlink=True)


    def opening(obj, loc, dims, radius=.0018):
        cutter = box('CUT', loc, dims, None, None, 0)
        mod = cutter.modifiers.new('Rounded slot', 'BEVEL'); mod.width = radius; mod.segments = 4
        active(cutter); bpy.ops.object.modifier_apply(modifier=mod.name)
        cut(obj, cutter)


    def relief(obj, side, points, wall, depth):
        """Sink a side-view outline into a wall standing `wall` from the centre, with 45-degree edges."""
        floor = chamfered(points, 1, depth)[0][1]
        cut(obj, loft('CUT', [[(x, side*y, z) for x, z in outline] for y, outline in
                              [(wall+.004, points), (wall, points), (wall-depth, floor)]], None, None, 0, False))


    def tube(name, loc, radius, inner, length, mat=steel, parent=body):
        obj = cylinder(name, loc, radius, length, mat, parent=parent, vertices=48)
        cut(obj, cylinder('CUT', loc, inner, length+.005, None, parent=None, vertices=48, bevel=0))
        return obj


    return active, finish, box, profile, plate, turned, loft, cylinder, ellipsoid, cut, opening, relief, tube
