"""Author one enemy soldier: sculpt every part, reduce, unwrap, bake one atlas and export with LODs.

Run: bun tools/blender/soldiers/reference.ts && blender -b --python tools/blender/soldiers/build.py -- vanguard
Original geometry and textures; no external assets or add-ons. Actor metres, Y-up, facing +Z."""
import multiprocessing
import os
import sys
import time
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
from common import active
from loadouts import LOOKS, parts as loadout
from player_arms.sculpt import Nearest
from project import project, soften, spread
from rifle import sockets
from rig import NAMES, OUT, RIG
from texture_maps import finish_image, map_textures
from uniform import body_field, clothed_form

ATLAS_SIZE = 2048
# Triangle share of each level of detail; the runtime picks one by projected size.
LODS = (1., .34, .11)
WEAPON = {'Receiver', 'Handguard', 'Barrel', 'Stock', 'Magazine', 'Optic', 'Lens', 'Furniture', 'Buttplate'}
ARMS = {'SleeveR', 'SleeveL', 'GloveR', 'GloveL'} | WEAPON

name = sys.argv[sys.argv.index('--') + 1]
look = LOOKS[name]
began = time.time()


def report(stage):
    print(f'[soldier] {name}: {stage} at {time.time() - began:.0f}s', flush=True)


# ---- sculpt ------------------------------------------------------------------
JOBS = loadout(name, body_field(look['bulk']), clothed_form(look['bulk']))


def sculpt(index):
    made = JOBS[index]()
    return made if isinstance(made, list) else [made]


workers = min(8, len(os.sched_getaffinity(0)))
with multiprocessing.get_context('fork').Pool(workers) as pool:
    parts = [part for made in pool.map(sculpt, range(len(JOBS)), 1) for part in made]
report(f'{len(parts)} sculpts, {sum(len(p.high.v) for p in parts) / 1e6:.1f}M vertices')

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'


def to_blender(v):
    return np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1).astype(np.float32)


def to_actor(v):
    return np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1).astype(np.float32)


def add_mesh(label, v, f):
    data = bpy.data.meshes.new(label)
    data.vertices.add(len(v))
    data.vertices.foreach_set('co', to_blender(v).ravel())
    data.loops.add(f.size)
    data.loops.foreach_set('vertex_index', f.ravel().astype(np.int32))
    data.polygons.add(len(f))
    data.polygons.foreach_set('loop_start', np.arange(0, f.size, f.shape[1], dtype=np.int32))
    data.update(calc_edges=True)
    data.shade_smooth()
    obj = bpy.data.objects.new(label, data)
    scene.collection.objects.link(obj)
    return obj


def positions(obj):
    co = np.empty(len(obj.data.vertices) * 3, np.float32)
    obj.data.vertices.foreach_get('co', co)
    return to_actor(co.reshape(-1, 3))


def triangles_of(obj):
    f = np.empty(len(obj.data.loops), np.int32)
    obj.data.loops.foreach_get('vertex_index', f)
    return f.reshape(-1, 3)


# ---- runtime geometry --------------------------------------------------------
def decimate(obj, target):
    active(obj)
    triangulate = obj.modifiers.new('Triangles', 'TRIANGULATE')
    bpy.ops.object.modifier_apply(modifier=triangulate.name)
    modifier = obj.modifiers.new('Reduce', 'DECIMATE')
    modifier.ratio, modifier.use_collapse_triangulate = min(1, target / len(obj.data.polygons)), True
    bpy.ops.object.modifier_apply(modifier=modifier.name)


def coarser(full, share):
    """A lighter copy. Pieces shrink one by one, so one that resists cannot use up the triangles of the rest."""
    level = full.copy()
    level.data = full.data.copy()
    scene.collection.objects.link(level)
    # Thin shells pinch into edges of three or more faces, which cannot collapse.
    bm = bmesh.new()
    bm.from_mesh(level.data)
    bmesh.ops.split_edges(bm, edges=[edge for edge in bm.edges if len(edge.link_faces) > 2])
    for vertex in [vertex for vertex in bm.verts if not vertex.is_manifold]:
        bmesh.utils.vert_separate(vertex, [edge for edge in vertex.link_edges if edge.is_boundary])
    bm.to_mesh(level.data)
    bm.free()
    active(level)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.separate(type='LOOSE')
    bpy.ops.object.mode_set(mode='OBJECT')
    pieces = list(bpy.context.selected_objects)
    for piece in pieces:
        decimate(piece, share * len(piece.data.polygons))
    active(level)
    for piece in pieces:
        piece.select_set(True)
    bpy.ops.object.join()
    area, kept = (sum(face.area for face in obj.data.polygons) for obj in (full, level))
    assert kept > .9 * area, f'{share} of the triangles keeps only {kept / area:.0%} of the surface'
    return level


def compact(v, f):
    used, index = np.unique(f, return_inverse=True)
    return v[used], index.reshape(f.shape), used


def reduce(part):
    """Fewer triangles where the sculpt is flat, then without the surface buried under other parts."""
    source = part.source
    # Average out thread and weave relief so it cannot attract triangles.
    obj = add_mesh(part.name, source.smooth(source.v, 1, .5), source.f)
    # Buried surface is cut only afterwards: ragged cut edges would absorb the whole budget.
    shown = 1 if part.hidden is None else 1 - part.hidden[source.f].all(1).mean()
    decimate(obj, part.triangles / max(shown, .3))
    p, t = positions(obj), triangles_of(obj)
    bpy.data.objects.remove(obj, do_unlink=True)
    size = np.linalg.norm(np.ptp(source.v, 0))
    nearest = Nearest(source.v).query(p, max(size, .02))[1]
    if part.hidden is not None:
        p, t, used = compact(p, t[~part.hidden[nearest][t].all(1)])
        nearest = nearest[used]
    return add_mesh(part.name, p, t), p, t, part.weights[nearest], None if part.region is None else part.region[nearest]


def regions(p, t, region):
    """UV region per face: the part's own cut, or the six directions it faces; both smoothed."""
    n = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
    area = np.linalg.norm(n, axis=1)
    if region is None:
        n = n / np.maximum(area, 1e-12)[:, None]
        votes = np.maximum(np.concatenate([n, -n], 1), 0)
    else:
        labels = np.unique(region)
        votes = (region[t][:, :, None] == labels).sum(1).astype(float)
    a, b = np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]).T
    key = np.minimum(a, b).astype(np.int64) * len(p) + np.maximum(a, b)
    order = np.argsort(key, kind='stable')
    same = np.flatnonzero(key[order][1:] == key[order][:-1])
    left, right = order[same] % len(t), order[same + 1] % len(t)
    for _ in range(5):
        hard = np.eye(votes.shape[1])[votes.argmax(1)]
        total = .6 * hard + (.35 * votes if region is None else 0)
        np.add.at(total, left, hard[right] * .45)
        np.add.at(total, right, hard[left] * .45)
        votes = total
    return votes.argmax(1), left, right


def unwrap(obj, label, left, right):
    mesh = obj.data
    v = triangles_of(obj)
    split = label[left] != label[right]
    seams = set()
    for i, j in zip(left[split], right[split]):
        shared = set(v[i].tolist()) & set(v[j].tolist())
        seams.add(tuple(sorted(shared)))
    for edge in mesh.edges:
        edge.use_seam = edge.key in seams
    if not mesh.uv_layers:
        mesh.uv_layers.new(name='Atlas')
    active(obj)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.unwrap(method='ANGLE_BASED', margin=.001)
    bpy.ops.object.mode_set(mode='OBJECT')


def uv_of(mesh):
    uv = np.empty(len(mesh.loops) * 2, np.float32)
    mesh.uv_layers['Atlas'].data.foreach_get('uv', uv)
    return uv.reshape(-1, 2)


def chart(obj, p, t, region):
    """Unwrap at physical scale. Returns the layout and the share of surface squeezed to under half density."""
    label, left, right = regions(p, t, region)
    unwrap(obj, label, left, right)
    uv = uv_of(obj.data).reshape(-1, 3, 2)
    island, joined = np.arange(len(t)), label[left] == label[right]
    while True:
        lowest = np.minimum(island[left], island[right])[joined]
        merged = island.copy()
        np.minimum.at(merged, left[joined], lowest)
        np.minimum.at(merged, right[joined], lowest)
        if (merged == island).all():
            break
        island = merged
    # Edge lengths, unlike areas, stay meaningful for slivers.
    edges = [np.linalg.norm(corners - np.roll(corners, 1, 1), axis=2).sum(1) for corners in (p[t], uv)]
    uv *= (np.bincount(island, edges[0]) / np.maximum(np.bincount(island, edges[1]), 1e-9))[island][:, None, None]
    e, g = uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0]
    flat = np.abs(e[:, 0] * g[:, 1] - e[:, 1] * g[:, 0])
    solid = np.linalg.norm(np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]]), axis=1)
    return uv, solid[flat < solid * .25].sum() / solid.sum()


low, skins = [], []
for part in parts:
    obj, p, t, weights, region = reduce(part)
    uv, squeezed = chart(obj, p, t, region)
    assert squeezed < .3, f'{part.name}: {squeezed:.0%} of the surface lost its texel density'
    obj.data.uv_layers['Atlas'].data.foreach_set('uv', (uv * part.density).ravel())
    low.append(obj)
    skins.append(weights)
report(f'{sum(len(o.data.polygons) for o in low)} triangles reduced and unwrapped')


def join(objects, label):
    active(objects[0])
    for obj in objects:
        obj.select_set(True)
    bpy.ops.object.join()
    objects[0].name = objects[0].data.name = label
    return objects[0]


sizes = [len(o.data.vertices) for o in low]
rest = [positions(o) for o in low]
faces = [triangles_of(o) for o in low]
body = join(low, 'Atlas')
active(body)
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.select_all(action='SELECT')
bpy.ops.uv.pack_islands(rotate=True, rotate_method='ANY', margin_method='FRACTION', margin=.0015, shape_method='CONCAVE')
bpy.ops.object.mode_set(mode='OBJECT')
starts = np.concatenate([[0], np.cumsum([len(f) for f in faces])]) * 3
atlas = [uv_of(body.data)[a:b] for a, b in zip(starts, starts[1:])]
uv = np.concatenate(atlas).reshape(-1, 3, 2)
e, g = uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0]
fill = np.abs(e[:, 0] * g[:, 1] - e[:, 1] * g[:, 0]).sum() / 2
report(f'atlas packed, {fill:.2f} filled')


def assemble(chosen):
    """Positions, triangles, UVs and weights of the chosen parts with their mirrored twins."""
    v, f, uv, w, at = [], [], [], [], 0
    for i in chosen:
        for flip in ((False, True) if mirrored[i] else (False,)):
            p, t, u, skin = rest[i], faces[i], atlas[i].reshape(-1, 3, 2), skins[i]
            if flip:
                swap = [NAMES.index(n[:-1] + 'R') if n.endswith('L') else NAMES.index(n) for n in NAMES]
                turned = np.zeros_like(skin)
                for a, b in enumerate(swap):
                    turned[:, b] += skin[:, a]
                p, t, u, skin = p * np.array([-1, 1, 1], np.float32), t[:, ::-1], u[:, ::-1], turned
            v.append(p)
            f.append(t + at)
            uv.append(u)
            w.append(skin)
            at += len(p)
    return tuple(np.concatenate(x) for x in (v, f, uv, w))


# ---- bake --------------------------------------------------------------------
names, mirrored = [part.name for part in parts], [part.mirrored for part in parts]
# Arms and rifle move, so they never darken the torso, nor it them.
held = [i for i, n in enumerate(names) if n in ARMS]
still = [i for i, n in enumerate(names) if n not in ARMS]
shades = [BVHTree.FromPolygons(v.tolist(), f.tolist(), all_triangles=True) for v, f, _, _ in map(assemble, (still, held))]
mesh = body.data
mesh.calc_tangents(uvmap='Atlas')
frames = {}
for key, width in (('normal', 3), ('tangent', 3), ('bitangent_sign', 1)):
    values = np.empty(len(mesh.loops) * width, np.float32)
    mesh.loops.foreach_get(key, values)
    frames[key] = values.reshape(-1, 3, width)
mesh.free_tangents()
spans = [slice(a // 3, b // 3) for a, b in zip(starts, starts[1:])]


def bake(i):
    at = spans[i]
    return project(parts[i], atlas[i].reshape(-1, 3, 2), rest[i][faces[i]], to_actor(frames['normal'][at].reshape(-1, 3)).reshape(-1, 3, 3),
                   to_actor(frames['tangent'][at].reshape(-1, 3)).reshape(-1, 3, 3), frames['bitangent_sign'][at][..., 0], ATLAS_SIZE, shades[names[i] in ARMS])


with multiprocessing.get_context('fork').Pool(workers) as pool:
    baked = pool.map(bake, sorted(range(len(parts)), key=lambda i: -len(parts[i].high.v)), 1)
texture, filled = np.zeros((ATLAS_SIZE, ATLAS_SIZE, 9), np.float32), np.zeros((ATLAS_SIZE, ATLAS_SIZE), bool)
for x, y, data in baked:
    texture[y, x], filled[y, x] = data, True
del parts, baked
# Openness is traced on every other texel; the packed map keeps exactly those.
half = np.s_[::2, ::2]
packed, chart = np.concatenate([texture[half][..., 8:], texture[half][..., 6:8]], 2), filled[half]
packed[..., 0] = soften(packed[..., 0], chart, 3)
spread(texture, filled, 12)
spread(packed, chart, 6)
maps = {'normal': texture[..., :3], 'color': texture[..., 3:6], 'surface': packed}
report('sculpts projected')


# ---- material, rig and levels of detail ----------------------------------------
images = [finish_image(f'{name}_{kind}', maps[kind], OUT, color=kind == 'color') for kind in ('color', 'surface', 'normal')]
material = bpy.data.materials.new('Soldier')
material.use_nodes = True
material.use_backface_culling = True
channels = map_textures(material, *images)
settings = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
settings.interface.new_socket(name='Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
extra = material.node_tree.nodes.new('ShaderNodeGroup')
extra.node_tree = settings
material.node_tree.links.new(channels['Red'], extra.inputs['Occlusion'])

armature = bpy.data.armatures.new('Runtime bind rig')
rig = bpy.data.objects.new('Soldier', armature)
scene.collection.objects.link(rig)
active(rig)
bpy.ops.object.mode_set(mode='EDIT')
turn = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
for i, bone_name in enumerate(NAMES):
    bone = armature.edit_bones.new(bone_name)
    bone.length = RIG['length'][i]
    bone.matrix = turn @ Matrix([RIG['worldMatrices'][i][k::4] for k in range(4)])
    if RIG['parent'][i] >= 0:
        bone.parent = armature.edit_bones[NAMES[RIG['parent'][i]]]
bpy.ops.object.mode_set(mode='OBJECT')

v, f, uv, weights = assemble(range(len(names)))
full = add_mesh('LOD0', v, f)
full.data.uv_layers.new(name='Atlas').data.foreach_set('uv', uv.astype(np.float32).ravel())
bpy.data.objects.remove(body, do_unlink=True)
top = np.argsort(-weights, 1)[:, :4]
kept = np.take_along_axis(weights, top, 1)
kept[kept < .01] = 0
kept /= kept.sum(1, keepdims=True)
for column, bone_name in enumerate(NAMES):
    group = full.vertex_groups.new(name=bone_name)
    rows, slot = np.nonzero((top == column) & (kept > 0))
    for index, weight in zip(rows.tolist(), kept[rows, slot].tolist()):
        group.add([index], weight, 'REPLACE')
full.data.materials.append(material)
levels = [full]
for i, share in enumerate(LODS[1:], 1):
    levels.append(coarser(full, share))
    levels[-1].name = levels[-1].data.name = f'LOD{i}'
for level in levels:
    level.modifiers.new('Skin', 'ARMATURE').object = rig
    level.parent = rig
for socket_name, point in sockets(look).items():
    empty = bpy.data.objects.new(socket_name, None)
    scene.collection.objects.link(empty)
    empty.location, empty.empty_display_size = Vector(to_blender(point[None])[0]), .012

low_y, high_y = np.concatenate(rest)[:, 1].min(), np.concatenate(rest)[:, 1].max()
assert abs(low_y) < .006 and 1.78 < high_y < 1.87, (low_y, high_y)
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(filepath=str(OUT / f'{name}.glb'), export_format='GLB', use_selection=True, export_animations=False, export_skins=True,
                          export_tangents=True, export_yup=True, export_apply=False, export_influence_nb=4)
report(' / '.join(f'{len(o.data.polygons)}' for o in levels) + f' triangles, {len(full.data.vertices)} vertices')
