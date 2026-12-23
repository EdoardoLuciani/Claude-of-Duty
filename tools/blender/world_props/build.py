"""Build the world prop library (see README.md).

    blender -b --python build.py -- OUT.json   low-poly meshes for the world compiler
    blender -b --python build.py               shared texture atlas as a carrier GLB
"""
import json
from math import ceil
from pathlib import Path
import sys
import time

HERE = Path(__file__).resolve().parent
ATLAS = HERE.parents[2] / '.cache/blender/props/world-props/world-props.glb'
sys.path.insert(0, str(HERE))

import bpy
import numpy as np

import kit

WIDTH, HEIGHT = 4096, 2048
GUTTER = 3


# --------------------------------------------------------------------- atlas layout
def owner(chart):
    return chart[0] if isinstance(chart, tuple) else chart


def chart_boxes(part):
    boxes = {}
    for uv, chart in zip(part.mesh.uvs, map(owner, part.mesh.charts)):
        lo, hi = boxes.setdefault(chart, (np.full(2, np.inf), np.full(2, -np.inf)))
        boxes[chart] = (np.minimum(lo, np.min(uv, 0)), np.maximum(hi, np.max(uv, 0)))
    return boxes


def pack(sizes):
    """Skyline bottom-left packing; returns (x, y, rotated) per size, or None if it overflows."""
    order = sorted(range(len(sizes)), key=lambda i: -max(sizes[i]))
    sky = [(0, 0, WIDTH)]
    out = [None] * len(sizes)
    for i in order:
        best = None
        for turn in (False, True):
            w, h = sizes[i][::-1] if turn else sizes[i]
            for k, (x, _, _) in enumerate(sky):
                if x + w > WIDTH:
                    break
                y, m, reach = 0, k, x + w
                while m < len(sky) and sky[m][0] < reach:
                    y = max(y, sky[m][1])
                    m += 1
                if y + h <= HEIGHT and (best is None or (y + h, x) < best[0]):
                    best = ((y + h, x), x, y, w, h, turn)
        if best is None:
            return None
        _, x, y, w, h, turn = best
        out[i] = (x, y, turn)
        fresh = []
        for sx, sy, sw in sky:
            if sx + sw <= x or sx >= x + w:
                fresh.append((sx, sy, sw))
                continue
            if sx < x:
                fresh.append((sx, sy, x - sx))
            if sx + sw > x + w:
                fresh.append((x + w, sy, sx + sw - x - w))
        fresh.append((x, y + h, w))
        fresh.sort()
        sky = [fresh[0]]
        for seg in fresh[1:]:
            px, py, pw = sky[-1]
            if seg[1] == py and px + pw == seg[0]:
                sky[-1] = (px, py, pw + seg[2])
            else:
                sky.append(seg)
    return out


def undersides(part, floor):
    """Charts that only ever face the ground."""
    up = {}
    for face, chart in zip(part.mesh.faces, part.mesh.charts):
        p = part.mesh.verts[face]
        n = kit.newell(p)
        hidden = n[2] < -.9 * np.linalg.norm(n) and p[:, 2].max() < floor + .03
        up[owner(chart)] = up.get(owner(chart), True) and hidden
    return {chart for chart, hidden in up.items() if hidden}


def layout(library):
    """Give every distinct chart a rectangle at one common texel density."""
    charts = {}
    for prop in library:
        if prop.raw:
            continue
        floor = min(part.mesh.verts[:, 2].min() for part in prop.parts)
        for part in prop.parts:
            low = undersides(part, floor)
            for chart, (lo, hi) in chart_boxes(part).items():
                charts.setdefault((part.share, chart), (hi - lo) * part.density * prop.density
                                  * (.2 if chart in low else 1))
    keys, spans = list(charts), list(charts.values())
    lo, hi, best = 50, 2000, None
    while hi - lo > 2:
        scale = (lo + hi) / 2
        sizes = [(max(4, ceil(w * scale)) + 2 * GUTTER, max(4, ceil(h * scale)) + 2 * GUTTER)
                 for w, h in spans]
        placed = pack(sizes) if sum(w * h for w, h in sizes) < WIDTH * HEIGHT else None
        if placed:
            lo, best = scale, dict(zip(keys, zip(placed, sizes)))
        else:
            hi = scale
    area = sum((w - 2 * GUTTER) * (h - 2 * GUTTER) for _, (w, h) in best.values())
    print(f'[world_props] {len(keys)} charts at {lo:.0f} px/m, '
          f'{area / WIDTH / HEIGHT:.0%} of {WIDTH}x{HEIGHT}')
    return best


def atlas_uvs(part, slots):
    """Corner UVs of one part inside its atlas slots; reused parts normalise to the first."""
    boxes, out = chart_boxes(part), []
    for uv, chart in zip(part.mesh.uvs, map(owner, part.mesh.charts)):
        (x, y, turn), (w, h) = slots[part.share, chart]
        lo, hi = boxes[chart]
        t = (np.asarray(uv, float) - lo) / np.maximum(1e-9, hi - lo)
        px = np.array([x + GUTTER, y + GUTTER]) + (
            np.stack([1 - t[:, 1], t[:, 0]], 1) * (h - 2 * GUTTER, w - 2 * GUTTER) if turn
            else t * (w - 2 * GUTTER, h - 2 * GUTTER))
        out.append(px / (WIDTH, HEIGHT))
    return out


# ----------------------------------------------------------------------- geometry
def corners(prop, slots):
    """Triangle corners (position, normal, uv) of a prop in Blender axes."""
    for part in prop.parts:
        mesh = part.mesh
        normals = kit.corner_normals(mesh)
        uvs = mesh.uvs if prop.raw else atlas_uvs(part, slots)
        for face, n, uv in zip(mesh.faces, normals, uvs):
            local = {v: k for k, v in enumerate(face)}
            for tri in kit.triangulate(mesh.verts, face):
                yield [(mesh.verts[v], n[local[v]], uv[local[v]]) for v in tri]


def export_geometry(library, slots):
    """Indexed three.js-space (x, z, -y) buffers with welded corners and top-left UVs."""
    out = {}
    for prop in library:
        index, positions, normals, uvs, colors, triangles = {}, [], [], [], [], []
        for tri in corners(prop, slots):
            for p, n, uv in tri:
                row = (*(round(float(c), 4) + 0. for c in (p[0], p[2], -p[1])),
                       *(round(float(c), 3) + 0. for c in (n[0], n[2], -n[1])),
                       round(float(uv[0]), 5), round(1 - float(uv[1]), 5))
                if row not in index:
                    index[row] = len(index)
                    positions += row[:3]
                    normals += row[3:6]
                    uvs += row[6:]
                    if prop.masks:
                        colors += [round(float(c), 3) for c in prop.masks(p, n)]
                triangles.append(index[row])
        out[prop.name] = dict(positions=positions, normals=normals, uvs=uvs, triangles=triangles,
                              **({'colors': colors} if colors else {}))
    return out


# --------------------------------------------------------------------------- bake
def high_objects(props, offsets, collection, groups=3):
    """Join the high parts into a few meshes. Baking tests every texel against every object,
    so one object per part takes hours; interleaving neighbours still gives each part its own
    edges, because the bevel shader only sees surfaces of the same object."""
    parts = [(prop, high) for prop in props for high in prop.high]
    objects = []
    for group in range(groups):
        verts, faces, coords, seeds, smooths, slots, materials = [], [], [], [], [], [], {}
        for prop, (points, polygons, coord, mat, smooth, extra) in parts[group::groups]:
            base = len(verts)
            verts += [tuple(v) for v in np.asarray(points) + offsets[prop.name]]
            coords += [tuple(c) for c in coord]
            seeds += [extra['seed']] * len(points)
            faces += [[base + i for i in f] for f in polygons]
            smooths += [smooth] * len(polygons)
            slots += [materials.setdefault(mat, len(materials))] * len(polygons)
        mesh = bpy.data.meshes.new('high')
        mesh.from_pydata(verts, [], faces)
        mesh.attributes.new('coord', 'FLOAT_VECTOR', 'POINT').data.foreach_set(
            'vector', np.array(coords, np.float32).ravel())
        mesh.attributes.new('seed', 'FLOAT', 'POINT').data.foreach_set('value', seeds)
        for mat in materials:
            mesh.materials.append(mat)
        mesh.polygons.foreach_set('material_index', slots)
        mesh.set_sharp_from_angle(angle=.7)
        mesh.polygons.foreach_set('use_smooth', smooths)
        obj = bpy.data.objects.new('high', mesh)
        collection.objects.link(obj)
        objects.append(obj)
    return objects


def grid(library):
    """Spread props far enough apart that they never occlude each other."""
    x = y = depth = 0
    offsets = {}
    for prop in library:
        verts = np.concatenate([part.mesh.verts for part in prop.parts])
        lo, hi = verts.min(0), verts.max(0)
        if x > 24:
            x, y, depth = 0, y + depth + 1, 0
        # Keep each base on z = 0: ground dust reads the world height.
        offsets[prop.name] = np.array((x - lo[0], y - lo[1], -min(0, lo[2])))
        x += hi[0] - lo[0] + 1
        depth = max(depth, hi[1] - lo[1])
    return offsets


def low_object(library, slots, offsets, name, collection, push=0):
    """Join the parts that own atlas charts; `push` inflates them into the ray cage."""
    verts, faces, uvs, normals, owned = [], [], [], [], set()
    for prop in library:
        if prop.raw:
            continue
        for part in prop.parts:
            if part.share in owned:
                continue
            owned.add(part.share)
            mesh, base = part.mesh, len(verts)
            n = kit.corner_normals(kit.Mesh(mesh.verts, mesh.faces, [], [], 181))
            outward = np.zeros_like(mesh.verts)
            for face, row in zip(mesh.faces, n):
                outward[face] = row
            verts += [tuple(v) for v in mesh.verts + offsets[prop.name]
                      + outward * push * prop.cage]
            split, chart = kit.corner_normals(mesh), atlas_uvs(part, slots)
            for face, row, uv, source in zip(mesh.faces, split, chart, mesh.charts):
                if isinstance(source, tuple):
                    continue
                local = {v: k for k, v in enumerate(face)}
                for tri in kit.triangulate(mesh.verts, face):
                    faces.append([base + v for v in tri])
                    uvs += [tuple(uv[local[v]]) for v in tri]
                    normals += [tuple(row[local[v]]) for v in tri]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.uv_layers.new(name='UVMap').data.foreach_set('uv', np.array(uvs, np.float32).ravel())
    mesh.normals_split_custom_set(normals)
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)
    return obj


def bake_atlas(library, slots, samples=4):
    from mats import show
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device, scene.cycles.samples = 'CPU', samples
    scene.cycles.use_denoising = False
    offsets, root = grid(library), scene.collection
    highs = high_objects([prop for prop in library if not prop.raw], offsets, root)
    low = low_object(library, slots, offsets, 'props', root)
    cage = low_object(library, slots, offsets, 'cage', root, 1)
    cage.hide_render = True
    mat = bpy.data.materials.new('props')
    mat.use_nodes = True
    low.data.materials.append(mat)
    target = mat.node_tree.nodes.new('ShaderNodeTexImage')
    mat.node_tree.nodes.active = target
    for obj in bpy.context.selected_objects:
        obj.select_set(False)
    for obj in (*highs, low):
        obj.select_set(True)
    bpy.context.view_layer.objects.active = low
    images = {}
    used = {slot.material for o in highs for slot in o.material_slots}
    for name, kind, which in (('normal', 'NORMAL', 'lit'), ('base', 'EMIT', 'base'),
                              ('orm', 'EMIT', 'orm')):
        for m in used:
            show(m, which)
        image = bpy.data.images.new(name, WIDTH, HEIGHT)
        image.colorspace_settings.name = 'sRGB' if name == 'base' else 'Non-Color'
        target.image = images[name] = image
        started = time.time()
        bpy.ops.object.bake(type=kind, use_selected_to_active=True, use_cage=True,
                            cage_object='cage', normal_g='NEG_Y', margin=GUTTER * 2, margin_type='EXTEND')
        print(f'[world_props] {name} baked in {time.time() - started:.0f}s', flush=True)
    for obj in (*highs, cage):
        bpy.data.objects.remove(obj)
    return low, mat, images


def carrier(low, mat, images, path):
    """A one-triangle GLB whose material carries the three maps through the model cook. The
    normal map is Y-down to match top-left UVs without a tangent attribute."""
    tree = mat.node_tree
    tree.nodes.clear()
    out, bsdf = tree.nodes.new('ShaderNodeOutputMaterial'), tree.nodes.new('ShaderNodeBsdfPrincipled')
    tree.links.new(bsdf.outputs[0], out.inputs[0])
    tex = {}
    for name, image in images.items():
        image.pack()
        tex[name] = tree.nodes.new('ShaderNodeTexImage')
        tex[name].image = image
    split = tree.nodes.new('ShaderNodeSeparateColor')
    bump = tree.nodes.new('ShaderNodeNormalMap')
    tree.links.new(tex['base'].outputs[0], bsdf.inputs['Base Color'])
    tree.links.new(tex['orm'].outputs[0], split.inputs[0])
    tree.links.new(split.outputs['Green'], bsdf.inputs['Roughness'])
    tree.links.new(split.outputs['Blue'], bsdf.inputs['Metallic'])
    tree.links.new(tex['normal'].outputs[0], bump.inputs['Color'])
    tree.links.new(bump.outputs[0], bsdf.inputs['Normal'])
    mesh = bpy.data.meshes.new('carrier')
    mesh.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
    mesh.uv_layers.new(name='UVMap').data.foreach_set('uv', (0, 0, 1, 0, 0, 1))
    low.data = mesh
    mesh.materials.append(mat)
    bpy.ops.wm.save_as_mainfile(filepath=str(path.with_suffix('.blend')))
    bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', export_yup=True)


def main():
    out = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    bpy.ops.wm.read_factory_settings(use_empty=True)
    import props  # its shared materials must outlive the reset above
    library = props.library()
    slots = layout(library)
    if out:
        Path(out[0]).write_text(json.dumps(export_geometry(library, slots), separators=(',', ':')))
        return
    ATLAS.parent.mkdir(parents=True, exist_ok=True)
    carrier(*bake_atlas(library, slots), ATLAS)


if __name__ == '__main__':
    main()
