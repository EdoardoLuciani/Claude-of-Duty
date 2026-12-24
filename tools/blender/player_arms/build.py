"""Author the first-person arms: sculpt, retopologise, skin, bake and export.
Run: blender -b --python tools/blender/player_arms/build.py [-- --render]
Metres. Helpers accept game coordinates (+Y dorsal, -Z fingers), left hand.
Original geometry and textures; no external assets or add-ons.
"""
import hashlib
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import detail
import glove
import sleeve
from common import active
from drape import tube_faces
from poses import author_poses
from reflectance import srgb_from_linear
from rig import build_rig, skin_weights, xyz
from sculpt import Surface, smoothstep

ROOT = HERE.parents[2]
OUT = ROOT / '.cache/blender/player/arms'
OUT.mkdir(parents=True, exist_ok=True)
GLOVE_QUADS, GLOVE_END, CUFF_DENSITY = 7000, .050, .6
COLOR_SIZE = NORMAL_SIZE = 2048
SURFACE_SIZE = 1024

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
scene.render.fps = 60
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.world = bpy.data.worlds.new('Review')


def to_blender(v):
    return np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1).astype(np.float32)


def to_game(v):
    return np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1).astype(np.float32)


def add_mesh(name, v, f, colors=None):
    data, f = bpy.data.meshes.new(name), np.asarray(f, np.int32)
    data.vertices.add(len(v))
    data.vertices.foreach_set('co', to_blender(v).ravel())
    data.loops.add(f.size)
    data.loops.foreach_set('vertex_index', f.ravel())
    data.polygons.add(len(f))
    data.polygons.foreach_set('loop_start', np.arange(0, f.size, f.shape[1], dtype=np.int32))
    data.update(calc_edges=True)
    data.shade_smooth()
    for key, value in (colors or {}).items():
        rgba = np.ones((len(v), 4), np.float32)
        rgba[:, :3] = value
        data.attributes.new(key, 'FLOAT_COLOR', 'POINT').data.foreach_set('color', rgba.ravel())
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    return obj


def positions(obj):
    co = np.empty(len(obj.data.vertices) * 3, np.float32)
    obj.data.vertices.foreach_get('co', co)
    return to_game(co.reshape(-1, 3))


# ---- glove ---------------------------------------------------------------------
form = glove.anatomy(.0006)
fine, glove_maps = glove.dress(form)
glove_high = add_mesh('Glove_high', fine.v, fine.f, glove_maps)
# Base vertices keep their index through subdivision, so this is the dressed form without thread.
dressed = Surface(fine.v[:len(form.v)], form.f)
dressed.v = dressed.smooth(dressed.v, 2, .5)
del fine


def retopologise(surface):
    """Even quads that follow the digits, seated back on the dressed form."""
    obj = add_mesh('Glove', surface.v, surface.f)
    active(obj)
    # QuadriFlow needs a manifold solid and rejects sub-millimetre edges, so work in millimetres.
    solid = obj.modifiers.new('Solid', 'REMESH')
    solid.mode, solid.voxel_size = 'VOXEL', .0009
    bpy.ops.object.modifier_apply(modifier=solid.name)
    obj.data.transform(Matrix.Scale(1000, 4))
    # It occasionally gives up on, or shatters, a mesh that another seed handles.
    solid = obj.data
    for seed in range(4, 12):
        obj.data = solid.copy()
        if bpy.ops.object.quadriflow_remesh(mode='FACES', target_faces=GLOVE_QUADS, seed=seed) == {'FINISHED'} \
                and len(obj.data.polygons) < GLOVE_QUADS * 1.4:
            break
    else:
        raise RuntimeError('Glove retopology failed')
    obj.data.transform(Matrix.Scale(.001, 4))
    cut = bmesh.new()
    cut.from_mesh(obj.data)
    bmesh.ops.delete(cut, geom=[f for f in cut.faces if -f.calc_center_median().y > GLOVE_END], context='FACES')
    cut.to_mesh(obj.data)
    cut.free()
    tree = BVHTree.FromPolygons(to_blender(surface.v).tolist(), surface.f.tolist())
    for _ in range(3):
        for vertex in obj.data.vertices:
            vertex.co = tree.find_nearest(vertex.co)[0]
        relax = obj.modifiers.new('Relax', 'SMOOTH')
        relax.factor, relax.iterations = .35, 1
        bpy.ops.object.modifier_apply(modifier=relax.name)
    for vertex in obj.data.vertices:
        vertex.co = tree.find_nearest(vertex.co)[0]
    obj.data.shade_smooth()
    return obj


glove_low = retopologise(dressed)


def unwrap_glove(obj):
    """Two pattern pieces, cut like a real glove along the sides of the hand and fingers."""
    p = positions(obj)
    thumb = smoothstep(.030, .052, p[:, 0]) * smoothstep(-.105, -.090, p[:, 2])
    above = p[:, 1] + .0055 + .0035 * thumb
    active(obj)
    faces = np.array([np.mean([above[i] for i in poly.vertices]) > 0 for poly in obj.data.polygons])
    cuff = np.array([np.mean([p[i, 2] for i in poly.vertices]) > -.002 for poly in obj.data.polygons])
    # Majority filter: single-face teeth on the cut would break up the islands.
    neighbours = [[] for _ in faces]
    owner = {}
    for poly in obj.data.polygons:
        for key in poly.edge_keys:
            if key in owner:
                neighbours[poly.index].append(owner[key])
                neighbours[owner[key]].append(poly.index)
            else:
                owner[key] = poly.index
    for _ in range(4):
        faces = np.array([(sum(faces[j] for j in n) + .5 * faces[i]) / (len(n) + .5) > .5 for i, n in enumerate(neighbours)])
    sides = {}
    for poly in obj.data.polygons:
        for key in poly.edge_keys:
            sides.setdefault(key, []).append(faces[poly.index] + 2 * cuff[poly.index])
    for edge in obj.data.edges:
        side = sides[edge.key]
        edge.use_seam = len(side) == 2 and bool(side[0] != side[1])
    obj.data.uv_layers.new(name='Atlas')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.unwrap(method='MINIMUM_STRETCH', iterations=80, margin=.004)
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode='OBJECT')
    # The sleeve hides most of the cuff, so it can live on fewer texels.
    layer = obj.data.uv_layers['Atlas'].data
    for poly in obj.data.polygons:
        if cuff[poly.index]:
            for loop in poly.loop_indices:
                layer[loop].uv *= CUFF_DENSITY
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, rotate_method='ANY', margin=.006, shape_method='CONCAVE')
    bpy.ops.object.mode_set(mode='OBJECT')
    return cuff


glove_cuff = unwrap_glove(glove_low)

# ---- sleeve ----------------------------------------------------------------------
cloth, shape, hem, sleeve_maps = sleeve.dress()
sleeve_high = add_mesh('Sleeve_high', cloth.v, cloth.f, sleeve_maps)


def sleeve_mesh():
    """Regular rings picked from the draped grid: dense where folds and the elbow need them."""
    columns = 48
    v = cloth.v.reshape(*shape, 3)
    station = v[hem:, :, 2].mean(1)
    spacing = np.interp(station, [.034, .10, .20, .33, .42, .64], [.0042, .0056, .0062, .0062, .0095, .0125])
    travel = np.concatenate([[0], np.cumsum(np.diff(station) / spacing[1:])])
    count = int(round(travel[-1]))
    rows = np.searchsorted(travel, np.linspace(0, travel[-1], count + 1)).clip(0, len(station) - 1)
    rows = np.concatenate([[0, hem // 2, hem * 3 // 4], hem + rows])
    pick = np.arange(columns) * shape[1] // columns
    # Average a small footprint so rings sit in the middle of thread and seam relief.
    footprint = np.mean([np.roll(v, s, 1) for s in (-6, -3, 0, 3, 6)], 0)
    grid = footprint[rows][:, pick]
    obj = add_mesh('Sleeve', grid.reshape(-1, 3), tube_faces(len(rows), columns))
    # Atlas: forearm gets most of the sheet; the rarely seen upper arm half density.
    layer, micro = obj.data.uv_layers.new(name='Atlas'), obj.data.uv_layers.new(name='Detail')
    split = 3 + int(np.searchsorted(station[rows[3:] - hem], .322))
    pad = .004
    along = np.concatenate([[-.026, -.006, -.003], station[rows[3:] - hem] - station[0]])
    cut = columns // 2
    for poly in obj.data.polygons:
        row = poly.index // columns
        column = (poly.index % columns - cut) % columns
        for loop in poly.loop_indices:
            index = obj.data.loops[loop].vertex_index
            i, j = divmod(index, columns)
            u = ((j - cut) % columns if (j - cut) % columns >= column else columns) / columns
            if row < 2:
                a = (pad + .636 + u * (1 - 2 * pad - .636), .93 + .062 * (i / 2))
            elif row < split:
                a = (pad + u * (.632 - 2 * pad), pad + (along[i] - along[2]) / (along[split] - along[2]) * (1 - 2 * pad))
            else:
                a = (.636 + u * (1 - pad - .636), pad + (along[i] - along[split]) / (along[-1] - along[split]) * (.918 - pad))
            layer.data[loop].uv = a
            micro.data[loop].uv = (u * 14, along[i] * 1.04 / detail.TILE)
    return obj


sleeve_low = sleeve_mesh()

# Glove detail coordinates follow its atlas at physical scale.
mesh = glove_low.data
source, micro = mesh.uv_layers['Atlas'], mesh.uv_layers.new(name='Detail')
uv = np.empty(len(mesh.loops) * 2, np.float32)
source.data.foreach_get('uv', uv)
uv = uv.reshape(-1, 2)
area = np.array([abs(sum(uv[a][0] * uv[b][1] - uv[b][0] * uv[a][1] for a, b in zip(p.loop_indices, [*p.loop_indices[1:], p.loop_indices[0]]))) / 2
                 for p in mesh.polygons])
scale = math.sqrt(sum(p.area for p in mesh.polygons if not glove_cuff[p.index]) / area[~glove_cuff].sum())
print(f'[arms] glove atlas fill {area.sum():.3f}, {COLOR_SIZE / scale / 1000:.2f} texels/mm')
for poly in mesh.polygons:
    size = scale / (CUFF_DENSITY if glove_cuff[poly.index] else 1) / detail.TILE
    for loop in poly.loop_indices:
        micro.data[loop].uv = uv[loop] * size


# ---- bake ------------------------------------------------------------------------
def emission(name, attribute=None):
    """Bake source: a stored vertex colour, or short-range occlusion from the real geometry."""
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    nodes.clear()
    out, emit = nodes.new('ShaderNodeOutputMaterial'), nodes.new('ShaderNodeEmission')
    if attribute:
        value = nodes.new('ShaderNodeAttribute')
        value.attribute_name = attribute
    else:
        value = nodes.new('ShaderNodeAmbientOcclusion')
        value.samples = 16
        value.inputs['Distance'].default_value = .014
    links.new(value.outputs['Color'], emit.inputs['Color'])
    links.new(emit.outputs['Emission'], out.inputs['Surface'])
    return material


sources = {'color': emission('Bake_color', 'color'), 'surface': emission('Bake_surface', 'surface'), 'occlusion': emission('Bake_occlusion')}


def bake(low, high, kind, size, samples, reach):
    image = bpy.data.images.new(f'{low.name}_{kind}', size, size, alpha=True, float_buffer=True)
    image.colorspace_settings.name = 'Non-Color'
    target = bpy.data.materials.new('Bake_target')
    target.use_nodes = True
    node = target.node_tree.nodes.new('ShaderNodeTexImage')
    node.image = image
    target.node_tree.nodes.active = node
    low.data.materials.clear()
    low.data.materials.append(target)
    if kind != 'normal':
        high.data.materials.clear()
        high.data.materials.append(sources[kind])
    scene.cycles.samples = samples
    bpy.ops.object.select_all(action='DESELECT')
    high.select_set(True)
    low.select_set(True)
    bpy.context.view_layer.objects.active = low
    bpy.ops.object.bake(type='NORMAL' if kind == 'normal' else 'EMIT', use_selected_to_active=True, cage_extrusion=reach,
                        max_ray_distance=reach * 3.5, margin=12, margin_type='EXTEND', normal_space='TANGENT')
    pixels = np.empty(size * size * 4, np.float32)
    image.pixels.foreach_get(pixels)
    bpy.data.images.remove(image)
    low.data.materials.clear()
    bpy.data.materials.remove(target)
    return pixels.reshape(size, size, 4)[..., :3]


def save(name, pixels, color=False):
    size, channels = pixels.shape[0], pixels.shape[2]
    image = bpy.data.images.new(name, size, size, alpha=channels == 4)
    if not color:
        image.colorspace_settings.name = 'Non-Color'
    image.alpha_mode = 'CHANNEL_PACKED'
    rgba = np.ones((size, size, 4), np.float32)
    rgba[..., :channels] = srgb_from_linear(np.clip(pixels, 0, 1)) if color else pixels
    image.pixels.foreach_set(rgba.ravel())
    image.filepath_raw = str(OUT / f'{name}.png')
    image.file_format = 'PNG'
    image.save()
    image.pack()
    return image


# Two sculpts at once cost Cycles over 10 GB, so the other surface only shades with its low mesh.
glove_high.hide_render = sleeve_high.hide_render = True
tiles = detail.layers()
images = {}
for low, high in ((glove_low, glove_high), (sleeve_low, sleeve_high)):
    high.hide_render = False
    name = low.name
    # Neighbouring fingers are 1.5 mm apart; sleeve folds run deeper than that.
    reach = .0014 if low is glove_low else .0045
    normal = bake(low, high, 'normal', NORMAL_SIZE, 1, reach)
    color = bake(low, high, 'color', COLOR_SIZE, 4, reach)
    surface = bake(low, high, 'surface', SURFACE_SIZE, 16, reach)
    occlusion = bake(low, high, 'occlusion', SURFACE_SIZE, 12, reach)
    packed = np.stack([occlusion[..., 0], surface[..., 0], surface[..., 1]], -1)
    images[name] = {'color': save(name + '_color', color, True), 'normal': save(name + '_normal', normal),
                    'surface': save(name + '_surface', packed), 'detail': save(name + '_detail', tiles[name])}
    high.hide_render = True
for obj in (glove_high, sleeve_high):
    data = obj.data
    bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.meshes.remove(data)


# ---- materials -------------------------------------------------------------------
def material(name):
    """One layer of the runtime texture arrays. The coat slot carries fabric micro-relief."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    shader = nodes['Principled BSDF']
    mat.use_backface_culling = True
    # Fibre and tanned hide, IOR ~1.47.
    shader.inputs['Specular IOR Level'].default_value = .46
    shader.inputs['Coat Weight'].default_value = .001

    def texture(kind, layer):
        coordinates, node = nodes.new('ShaderNodeUVMap'), nodes.new('ShaderNodeTexImage')
        coordinates.uv_map, node.image = layer, images[name][kind]
        links.new(coordinates.outputs['UV'], node.inputs['Vector'])
        return node.outputs['Color']

    def normal(kind, layer, socket):
        node = nodes.new('ShaderNodeNormalMap')
        node.uv_map = layer
        links.new(texture(kind, layer), node.inputs['Color'])
        links.new(node.outputs['Normal'], shader.inputs[socket])
    links.new(texture('color', 'Atlas'), shader.inputs['Base Color'])
    normal('normal', 'Atlas', 'Normal')
    normal('detail', 'Detail', 'Coat Normal')
    split = nodes.new('ShaderNodeSeparateColor')
    links.new(texture('surface', 'Atlas'), split.inputs['Color'])
    links.new(split.outputs['Green'], shader.inputs['Roughness'])
    # Blue selects the detail layer; the runtime never reads it as metalness.
    metal = nodes.new('ShaderNodeMath')
    metal.operation = 'MULTIPLY'
    metal.inputs[1].default_value = 0
    links.new(split.outputs['Blue'], metal.inputs[0])
    links.new(metal.outputs['Value'], shader.inputs['Metallic'])
    group = bpy.data.node_groups.get('glTF Material Output')
    if not group:
        group = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
        group.interface.new_socket(name='Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
    extra = nodes.new('ShaderNodeGroup')
    extra.node_tree = group
    links.new(split.outputs['Red'], extra.inputs['Occlusion'])
    return mat


# ---- skin ------------------------------------------------------------------------
rig, bones = build_rig()
meshes = [glove_low, sleeve_low]
for obj in meshes:
    obj.data.materials.append(material(obj.name))
    p = positions(obj)
    quads = np.array([poly.vertices[:] if len(poly.vertices) == 4 else [*poly.vertices[:], poly.vertices[0]] for poly in obj.data.polygons])
    topology = Surface(p, quads)
    weights = skin_weights(p, bones, lambda w: topology.smooth(w, 4 if obj is glove_low else 0, .5))
    for column, name in enumerate(bones):
        group = obj.vertex_groups.new(name=name)
        for index in np.nonzero(weights[:, column])[0]:
            group.add([int(index)], float(weights[index, column]), 'REPLACE')
    modifier = obj.modifiers.new('Deform with player controls', 'ARMATURE')
    modifier.object = rig
    obj.parent = rig

poses = author_poses(rig, ROOT / 'src/weapons/hand-poses.ts')

text = bpy.data.texts.new('START HERE')
text.write('PLAYER ARMS\nGlove and sleeve skins, metres, left hand; the engine mirrors the right.\n'
           'Pose_* NLA tracks: enable ONE track to review a hand pose at frames 10-40.\n'
           'Weapon root trajectories/IK are game-owned.\nGenerated by tools/blender/player_arms/build.py.\n')
bpy.ops.object.select_all(action='DESELECT')
for obj in [rig, *meshes]:
    obj.select_set(True)
bpy.context.view_layer.objects.active = rig
for track in rig.animation_data.nla_tracks:
    track.mute = False
bpy.ops.export_scene.gltf(filepath=str(OUT / 'arms.glb'), export_format='GLB', use_selection=True, export_animations=True,
                          export_animation_mode='NLA_TRACKS', export_skins=True, export_tangents=True, export_yup=True,
                          export_apply=False, export_extras=True)
for track in rig.animation_data.nla_tracks:
    track.mute = True


# ---- review scene ----------------------------------------------------------------
def aim(obj, target):
    obj.rotation_euler = (Vector(xyz(target)) - obj.location).to_track_quat('-Z', 'Y').to_euler()


bpy.ops.object.camera_add(location=xyz((.4, .85, .35)))
scene.camera = bpy.context.object
scene.camera.data.type, scene.camera.data.ortho_scale = 'ORTHO', .9
aim(scene.camera, (0, 0, .22))
for name, at, power, size in [('Key', (.3, .5, -.2), 20, .35), ('Fill', (-.4, .2, .25), 8, .6), ('Rim', (.2, -.25, .5), 22, .4)]:
    bpy.ops.object.light_add(type='AREA', location=xyz(at))
    light = bpy.context.object
    light.name, light.data.energy, light.data.size = name, power, size
    aim(light, (0, 0, .2))
scene.render.resolution_x, scene.render.resolution_y = 1600, 1100
scene.cycles.samples = 48
scene.frame_end = 52
bpy.ops.wm.save_as_mainfile(filepath=str(OUT / 'player-arms.blend'))
manifest = {
    'generator': 'tools/blender/player_arms/build.py', 'export': '.cache/blender/player/arms/arms.glb', 'units': 'metres',
    'vertices': sum(len(o.data.vertices) for o in meshes),
    'triangles': sum(len(p.vertices) - 2 for o in meshes for p in o.data.polygons), 'bones': bones, 'poses': poses,
    'sha256': {str(p.relative_to(ROOT)): hashlib.sha256(p.read_bytes()).hexdigest()
               for p in [*sorted(HERE.glob('*.py')), HERE / 'pose-reference.json', OUT / 'arms.glb', ROOT / 'src/weapons/hand-poses.ts']}}
(OUT / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
print(f"[arms] {manifest['vertices']} vertices, {manifest['triangles']} triangles")
if '--render' in sys.argv:
    scene.render.filepath = str(OUT / 'overview.png')
    bpy.ops.render.render(write_still=True)
