"""P320-only low surfaces; high geometry remains an editable bake source."""
import math
import bpy

# Shallow details are baked onto their host instead of overlapping it at runtime.
BAKE_ONLY = ('Mark |', 'Magazine release | ribs', 'Takedown lever | traction',
             'Slide catch | serration', 'SIGLITE |')


def active(obj):
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def build_surfaces(asset, sources):
    groups = {}
    for source in sources:
        groups.setdefault(source.parent, []).append(source)
    surfaces = []
    for parent, high in groups.items():
        low = []
        for source in high:
            if source.name.startswith(BAKE_ONLY):
                continue
            obj = source.copy()
            obj.data = source.data.copy()
            obj.name = source.name + ' | low'
            asset.objects.link(obj)
            active(obj)
            # Remove coplanar tessellation first; retain actual openings and the
            # continuous molded silhouette, then reduce curved bevel segments.
            dissolve = obj.modifiers.new('Coplanar cleanup', 'DECIMATE')
            dissolve.decimate_type = 'DISSOLVE'
            dissolve.angle_limit = math.radians(0.5)
            dissolve.delimit = {'NORMAL', 'MATERIAL'}
            bpy.ops.object.modifier_apply(modifier=dissolve.name)
            # Collapsing this narrow helical ribbon grows its crest beyond
            # the authored radius and into the booster's receiving sleeve.
            if not source.name.startswith('Barrel | external muzzle thread'):
                reduce = obj.modifiers.new('Baked bevel reduction', 'DECIMATE')
                reduce.ratio = 0.32
                bpy.ops.object.modifier_apply(modifier=reduce.name)
            if source.name.startswith('Slide | chamfered Nitron shell'):
                # Collapse changes the adjacent face areas. Rebuild the normals
                # so slivers from the openings don't pull on the broad flats.
                normals = obj.modifiers.new('Machined slide normals', 'WEIGHTED_NORMAL')
                normals.keep_sharp = True
                bpy.ops.object.modifier_apply(modifier=normals.name)
            low.append(obj)
        active(low[0])
        for obj in low:
            obj.select_set(True)
        if len(low) > 1:
            bpy.ops.object.join()
        surface = bpy.context.object
        surface.name = parent.name + '_surface'
        # Stable triangles before UVs/baking, not a different export tessellation.
        triangulate = surface.modifiers.new('Bake topology', 'TRIANGULATE')
        bpy.ops.object.modifier_apply(modifier=triangulate.name)
        surfaces.append((surface, high))
    active(surfaces[0][0])
    for surface, _ in surfaces:
        surface.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(75), island_margin=.012)
    bpy.ops.object.mode_set(mode='OBJECT')
    emphasize_marks(surfaces)
    return surfaces


def emphasize_marks(surfaces):
    """Preserve the wordmark and sub-millimetre SIGLITE insets in the atlas."""
    from mathutils.bvhtree import BVHTree
    for surface, sources in surfaces:
        mesh = surface.data
        uv = mesh.uv_layers.active.data
        roots = list(range(len(mesh.polygons)))
        def root(index):
            while roots[index] != index:
                roots[index] = roots[roots[index]]
                index = roots[index]
            return index
        edges = {}
        for face in mesh.polygons:
            loops = list(face.loop_indices)
            for i, loop in enumerate(loops):
                following = loops[(i + 1) % len(loops)]
                ends = sorted((mesh.loops[j].vertex_index,
                    round(uv[j].uv.x, 6), round(uv[j].uv.y, 6)) for j in (loop, following))
                key = tuple(ends)
                if key in edges:
                    roots[root(face.index)] = root(edges[key])
                else:
                    edges[key] = face.index
        tree = BVHTree.FromPolygons([surface.matrix_world @ v.co for v in mesh.vertices],
                                   [tuple(p.vertices) for p in mesh.polygons], all_triangles=True)
        priority = {}
        for source in sources:
            if not source.name.startswith(('Mark |', 'SIGLITE |')):
                continue
            factor = 8 if source.name.startswith('SIGLITE |') else 4
            for vertex in source.data.vertices:
                _, _, face, distance = tree.find_nearest(source.matrix_world @ vertex.co)
                if face is not None and distance < .004:
                    island = root(face)
                    priority[island] = max(priority.get(island, 1), factor)
        for face in mesh.polygons:
            factor = priority.get(root(face.index), 1)
            for loop in face.loop_indices:
                uv[loop].uv *= factor
    active(surfaces[0][0])
    for surface, _ in surfaces:
        surface.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, shape_method='AABB', margin_method='FRACTION', margin=4/1024)
    bpy.ops.object.mode_set(mode='OBJECT')


def bake_mesh(asset, groups, coords, name):
    # One bake call per map. Move corresponding donor/target groups together
    # so projection cannot hit an adjacent moving part or muzzle state.
    basis = coords.matrix_world.inverted()
    parts = []
    for i, group in enumerate(groups, 1):
        for source in group:
            obj = source.copy()
            obj.data = source.data.copy()
            asset.objects.link(obj)
            obj.parent = None
            world = source.matrix_world.copy()
            rest = basis @ world
            attr = obj.data.attributes.new('_p320_bake_position', 'FLOAT_VECTOR', 'POINT')
            attr.data.foreach_set('vector', [v for point in obj.data.vertices for v in rest @ point.co])
            world.translation.x += i * .3
            obj.matrix_world = world
            parts.append(obj)
    meshes = {obj.data for obj in parts}
    active(parts[0])
    for obj in parts[1:]:
        obj.select_set(True)
    bpy.ops.object.join()
    joined = bpy.context.object
    joined.name = name
    for mesh in meshes:
        if mesh.users == 0:
            bpy.data.meshes.remove(mesh)
    return joined


def stash_sources(sources):
    collection = bpy.data.collections.new('P320 | high bake source (not exported)')
    bpy.context.scene.collection.children.link(collection)
    for obj in sources:
        for owner in list(obj.users_collection):
            owner.objects.unlink(obj)
        collection.objects.link(obj)
        obj.hide_set(True)
    # Keep source controls evaluated for action editing and source/skin checks.
    collection.hide_render = True
