"""Bakes an asset's detailed twins into one atlas and exports its runtime meshes.

Parts are spread apart for the bake, so no ray reaches a neighbour, then put together again
for a second occlusion pass that also gathers the grime where parts meet. Scene units are
millimetres until export."""
import argparse
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from math import ceil
from pathlib import Path
import sys
import time

import bpy
import numpy as np
from mathutils import Matrix

from common import active
from texture_maps import finish_image, map_textures
from world_props.kit import corner_normals, triangulate
from world_props.mats import show

from .shapes import HIGH, LOW, frame

QUICK = '--quick' in sys.argv    # a coarse draft for shape and colour review
SAMPLES = 1 if QUICK else 2      # shading samples per atlas texel (Cycles jitters sub-texel)
AO_SAMPLES = 8                   # AO rays per sample on the assembled pass (16 total at 2 spp)
GUTTER = 3                       # pixels around each chart of the finished atlas
DUST = .30, .235, .15             # linear reflectance of what settles in the gaps


@dataclass(eq=False)
class Part:
    mesh: object
    matrix: Matrix
    group: str
    share: object
    density: float
    cage: float
    high: list = field(default_factory=list)

    def detail(self, shape, finish, at=(0, 0, 0), rot=(0, 0, 0), base=None):
        """Something only the bake sees: a rivet, a weld, a recess. Placed like its part, or in
        the `base` frame. Copies reuse the first part's texels, so they skip it."""
        if self.high:
            self.high.append((shape(HIGH).moved((base or self.matrix) @ frame(at, rot)), finish))
        return self


class Asset:
    """`size` is the finished atlas in pixels, `scale` turns millimetres into export units."""

    def __init__(self, name, out, size, scale=.001, reach=40, grime=1.):
        self.name, self.out, self.scale = name, Path(out), scale
        self.size = tuple(s // 2 for s in size) if QUICK else size
        self.reach, self.grime = reach, grime
        self.parts, self.frames, self.group = [], [Matrix()], 'body'
        self.normals = {}
        self.began = time.time()

    @contextmanager
    def at(self, at=(0, 0, 0), rot=(0, 0, 0), group=None):
        """Nest a local frame, optionally switching the exported mesh."""
        previous = self.group
        self.frames.append(self.frames[-1] @ frame(at, rot))
        self.group = group or previous
        yield
        self.frames.pop()
        self.group = previous

    def add(self, shape, finish, at=(0, 0, 0), rot=(0, 0, 0), share=None, density=1., cage=None, scale=1):
        """Add a part. Parts with one `share` key bake once, from the first of them. `cage` is how
        far the detailed twin may stand off, by default in proportion to the part's girth."""
        matrix = self.frames[-1] @ frame(at, rot, scale)
        owner = share is None or all(p.share != share for p in self.parts)
        mesh = shape(LOW).moved(matrix)
        cage = cage or max(.8, .06 * np.median(np.ptp(mesh.verts, axis=0)))
        part = Part(mesh, matrix, self.group, share if share is not None else len(self.parts), density, cage)
        if owner:
            part.high.append((shape(HIGH).moved(matrix), finish))
        self.parts.append(part)
        return part

    def report(self, stage):
        print(f'[{self.name}] {stage} at {time.time() - self.began:.0f}s', flush=True)

    # ------------------------------------------------------------------- layout
    def owners(self):
        return [part for part in self.parts if part.high]

    def layout(self):
        """Give every chart a rectangle at one texel density."""
        boxes, keys, spans = {}, [], []
        for part in self.parts:
            for uv, chart in zip(part.mesh.uvs, part.mesh.charts):
                lo, hi = boxes.setdefault((id(part), chart), (np.full(2, np.inf), np.full(2, -np.inf)))
                boxes[id(part), chart] = np.minimum(lo, np.min(uv, 0)), np.maximum(hi, np.max(uv, 0))
        for part in self.owners():
            for chart in dict.fromkeys(part.mesh.charts):
                lo, hi = boxes[id(part), chart]
                keys.append((part.share, chart))
                spans.append((hi - lo) * part.density)
        lo, hi, best = .1, 200, None
        for _ in range(14):
            scale = (lo * hi) ** .5
            sizes = [tuple(max(2, ceil(x * scale)) + 2 * GUTTER for x in span) for span in spans]
            placed = pack(sizes, *self.size) if sum(w * h for w, h in sizes) < self.size[0] * self.size[1] else None
            if placed:
                lo, best = scale, dict(zip(keys, zip(placed, sizes)))
            else:
                hi = scale
        assert best, f'{self.name}: the charts do not fit the atlas'
        fill = sum((w - 2 * GUTTER) * (h - 2 * GUTTER) for _, (w, h) in best.values()) / (self.size[0] * self.size[1])
        self.report(f'{len(keys)} charts at {lo:.2f} px/mm, {fill:.0%} filled')
        self.uvs = {}
        self.px_per_mm = np.zeros((self.size[1], self.size[0], 2), np.float32)
        for part in self.parts:
            out = []
            for uv, chart in zip(part.mesh.uvs, part.mesh.charts):
                (x, y, turn), (w, h) = best[part.share, chart]
                a, b = boxes[id(part), chart]
                t = (np.asarray(uv) - a) / np.maximum(1e-9, b - a)
                if turn:
                    t, w, h = np.stack([1 - t[:, 1], t[:, 0]], 1), h, w
                out.append((np.array((x, y)) + GUTTER + t * (w - 2 * GUTTER, h - 2 * GUTTER)) / self.size)
            self.uvs[id(part)] = out
        for part in self.owners():
            for chart in dict.fromkeys(part.mesh.charts):
                (x, y, turn), (w, h) = best[part.share, chart]
                a, b = boxes[id(part), chart]
                span_u, span_v = (b[1] - a[1], b[0] - a[0]) if turn else (b[0] - a[0], b[1] - a[1])
                pw, ph = (h, w) if turn else (w, h)
                px_u = (pw - 2 * GUTTER) / span_u if span_u > 1e-4 else 0.
                px_v = (ph - 2 * GUTTER) / span_v if span_v > 1e-4 else 0.
                self.px_per_mm[y:y + ph, x:x + pw] = (min(px_u, lo * 10), min(px_v, lo * 10))

    # ------------------------------------------------------------------- meshes
    def low(self, name, parts, offsets=None, push=False):
        """Join runtime parts; `push` inflates them into the ray cage."""
        verts, faces, uvs, normals = [], [], [], []
        for k, part in enumerate(parts):
            m, base = part.mesh, len(verts)
            points = m.verts if offsets is None else m.verts + offsets[k]
            if push:
                out = np.zeros_like(m.verts)
                for f, row in zip(m.faces, self.shading(part, 181)):
                    out[f] = row
                points = points + out * part.cage
            verts += points.tolist()
            for f, row, uv in zip(m.faces, self.shading(part, m.crease), self.uvs[id(part)]):
                local = {v: c for c, v in enumerate(f)}
                for tri in triangulate(m.verts, f):
                    faces.append([base + v for v in tri])
                    uvs += [tuple(uv[local[v]]) for v in tri]
                    normals += [tuple(row[local[v]]) for v in tri]
        data = bpy.data.meshes.new(name)
        data.from_pydata(verts, [], faces, shade_flat=False)
        data.uv_layers.new(name='UVMap').data.foreach_set('uv', np.array(uvs, np.float32).ravel())
        data.normals_split_custom_set(normals)
        return link(name, data)

    def shading(self, part, crease):
        key = (id(part), crease)
        if key not in self.normals:
            self.normals[key] = corner_normals(replace(part.mesh, crease=crease))
        return self.normals[key]

    def detailed(self, parts, offsets):
        """All detailed twins as one object: baking tests every texel against every object."""
        verts, pos, coord, seed, faces, slots, materials = [], [], [], [], [], [], {}
        for k, part in enumerate(parts):
            for j, (m, finish) in enumerate(part.high):
                base = sum(map(len, verts))
                verts.append(m.verts + offsets[k])
                pos.append(m.verts)
                coord.append(m.coord)
                seed.append(np.full(len(m.verts), k * .37 + j * .011 + .1))
                faces += [[base + i for i in f] for f in m.faces]
                slots += [materials.setdefault(finish, len(materials))] * len(m.faces)
        data = bpy.data.meshes.new('high')
        data.from_pydata(np.concatenate(verts).tolist(), [], faces, shade_flat=False)
        for key, value in (('pos', pos), ('coord', coord)):
            data.attributes.new(key, 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', np.concatenate(value).astype(np.float32).ravel())
        data.attributes.new('seed', 'FLOAT', 'POINT').data.foreach_set('value', np.concatenate(seed).astype(np.float32))
        for mat in materials:
            data.materials.append(mat)
        data.polygons.foreach_set('material_index', slots)
        data.set_sharp_from_angle(angle=.62)
        return link('high', data), list(materials)

    # --------------------------------------------------------------------- bake
    def bake(self, apart=()):
        """`apart` lists groups that move away in play, so they never shade the others."""
        self.layout()
        scene = bpy.context.scene
        scene.render.engine, scene.cycles.device = 'CYCLES', 'CPU'
        scene.cycles.use_denoising = False
        scene.world = scene.world or bpy.data.worlds.new('World')
        scene.world.light_settings.distance = self.reach
        owners = self.owners()
        offsets = spread(owners)
        high, finishes = self.detailed(owners, offsets)
        low, cage = self.low('low', owners, offsets), self.low('cage', owners, offsets, True)
        cage.hide_render = True
        self.report(f'{len(high.data.polygons)} detailed faces')
        target = bpy.data.materials.new('target')
        target.use_nodes = True
        node = target.node_tree.nodes.new('ShaderNodeTexImage')
        target.node_tree.nodes.active = node
        low.data.materials.append(target)
        maps = {}
        for key, kind, count in (('lit', 'NORMAL', SAMPLES), ('base', 'EMIT', SAMPLES), ('surface', 'EMIT', 1), ('mask', 'EMIT', SAMPLES)):
            for finish in finishes:
                show(finish, key)
            scene.cycles.samples = count
            active(low)
            high.select_set(True)
            shot = self.shoot(node, kind, use_selected_to_active=True, use_cage=True, cage_object='cage')
            if key == 'lit':
                hit = shot[..., 2] > .53    # a ray slipping between two faces leaves zero, not a normal
            maps[key], filled = shrink(shot, hit)
            self.report(f'{key} baked')
        for obj in (high, cage, low):
            bpy.data.meshes.remove(obj.data)
        scene.cycles.samples = SAMPLES
        # Groups that never shade each other stand out of reach, so one bake covers them all.
        away = {group: np.array((0, 0, 1e4 * (i + 1))) for i, group in enumerate(dict.fromkeys(p.group for p in self.parts if p.group in apart))}
        place = lambda parts: [away.get(p.group, np.zeros(3)) for p in parts]
        copies = [p for p in self.parts if not p.high]
        body = self.low('assembled', owners, place(owners))
        assembled_mat = assembled_material(self.reach)
        assembled_node = assembled_mat.node_tree.nodes['BakeTarget']
        body.data.materials.append(assembled_mat)
        shade = self.low('shade', copies, place(copies)) if copies else None
        active(body)
        assembled = self.shoot(assembled_node, 'EMIT')
        bpy.data.materials.remove(assembled_mat)
        for obj in filter(None, (body, shade)):
            bpy.data.meshes.remove(obj.data)
        self.report('assembled occlusion baked')
        self.compose(maps, assembled, filled)

    def shoot(self, node, kind, **options):
        size = self.size
        image = bpy.data.images.new('shot', *size, float_buffer=True)
        image.colorspace_settings.name = 'Non-Color'
        node.image = image
        bpy.ops.object.bake(type=kind, margin=GUTTER * 3, margin_type='EXTEND', use_clear=True, **options)
        pixels = np.empty(size[0] * size[1] * 4, np.float32)
        image.pixels.foreach_get(pixels)
        bpy.data.images.remove(image)
        return pixels.reshape(size[1], size[0], 4)[..., :3]

    def compose(self, maps, assembled, filled):
        """Combine bevel and height normals, gather dust where assembled parts trap it, and write the three maps."""
        normal, color, (fine, rough, metal) = maps['lit'] * 2 - 1, maps['base'], np.moveaxis(maps['surface'], 2, 0)
        noise, height, amount = np.moveaxis(maps['mask'], 2, 0)
        open_, up = assembled[..., 0], assembled[..., 1]
        normal = np.where(filled[..., None], normal / np.maximum(np.linalg.norm(normal, axis=2), 1e-6)[..., None], (0, 0, 1))
        dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * .5 * self.px_per_mm[..., 0]
        dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * .5 * self.px_per_mm[..., 1]
        bump = np.stack([-dx, -dy, np.ones_like(dx)], 2)
        bump /= np.maximum(np.linalg.norm(bump, axis=2, keepdims=True), 1e-6)
        normal = np.where(filled[..., None], rnm_blend(normal, bump), (0, 0, 1))
        shut = 1 - open_
        settle = np.clip(shut * 1.25 + (1 - fine) * .5 + np.clip(up * 2 - 1, 0, 1) * .3 + (noise - .5) * 2.4, 0, 1.5)
        dirt = np.clip((settle - .42) / .7, 0, 1) * np.clip(amount * self.grime, 0, 1)
        color = color + (np.array(DUST) * (.75 + .5 * noise[..., None]) - color) * dirt[..., None] * .8
        rough = rough + (.92 - rough) * dirt
        metal = metal * (1 - np.clip(dirt * 1.3, 0, 1))
        # Occlusion only dims ambient light, so the tightest gaps also darken the paint.
        color = color * (.62 + .38 * np.clip(open_ * 1.5, 0, 1))[..., None]
        packed = np.stack([np.clip(open_ * (.35 + .65 * fine), 0, 1), rough, metal], 2)
        color[~filled], packed[~filled] = color[filled].mean(0), packed[filled].mean(0)
        self.images = [finish_image(f'{self.name}_{key}', np.clip(value, 0, 1).astype(np.float32), self.out, color=key == 'color')
                       for key, value in (('color', color), ('surface', packed), ('normal', normal * .5 + .5))]

    # ------------------------------------------------------------------- export
    def material(self):
        mat = bpy.data.materials.new(self.name)
        mat.use_nodes = True
        mat.use_backface_culling = True
        channels = map_textures(mat, *self.images)
        settings = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
        settings.interface.new_socket(name='Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
        extra = mat.node_tree.nodes.new('ShaderNodeGroup')
        extra.node_tree = settings
        mat.node_tree.links.new(channels['Red'], extra.inputs['Occlusion'])
        return mat

    def meshes(self, names):
        """One object per group, in export units; `names` maps groups to node names and origins."""
        mat, out = self.material(), {}
        for group, (name, origin) in names.items():
            obj = self.low(name, [p for p in self.parts if p.group == group])
            obj.data.transform(Matrix.Scale(self.scale, 4) @ Matrix.Translation([-c for c in origin]))
            obj.data.materials.append(mat)
            out[group] = obj
            obj.data.calc_loop_triangles()
            self.report(f'{name}: {len(obj.data.loop_triangles)} triangles')
        return out


def link(name, data):
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def assembled_material(reach):
    """Emit assembled ambient occlusion in R and world-up normal in G in one pass."""
    mat = bpy.data.materials.new('assembled_ao')
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()
    out, emit = nodes.new('ShaderNodeOutputMaterial'), nodes.new('ShaderNodeEmission')
    ao = nodes.new('ShaderNodeAmbientOcclusion')
    ao.samples = AO_SAMPLES
    ao.inputs['Distance'].default_value = reach
    geo = nodes.new('ShaderNodeNewGeometry')
    sep = nodes.new('ShaderNodeSeparateXYZ')
    up = nodes.new('ShaderNodeMath')
    up.operation = 'MULTIPLY_ADD'
    up.inputs[1].default_value = .5
    up.inputs[2].default_value = .5
    pack = nodes.new('ShaderNodeCombineXYZ')
    target = nodes.new('ShaderNodeTexImage')
    target.name = 'BakeTarget'
    nodes.active = target
    links.new(geo.outputs['Normal'], sep.inputs[0])
    links.new(sep.outputs['Z'], up.inputs[0])
    links.new(ao.outputs['AO'], pack.inputs[0])
    links.new(up.outputs[0], pack.inputs[1])
    links.new(pack.outputs[0], emit.inputs['Color'])
    links.new(emit.outputs['Emission'], out.inputs['Surface'])
    return mat


def rnm_blend(base, detail):
    """Reoriented normal mapping blend of unit tangent-space normals."""
    t = base.copy()
    t[..., 2] += 1.
    u = detail.copy()
    u[..., :2] *= -1.
    dot = np.sum(t * u, axis=-1, keepdims=True)
    out = t * dot / np.maximum(t[..., 2:3], 1e-6) - u
    return out / np.maximum(np.linalg.norm(out, axis=-1, keepdims=True), 1e-6)


def shrink(pixels, hit):
    """Grow the hit texels across the gutter so misses and seams never bleed dark."""
    weight = hit.astype(np.float32)[..., None]
    total = pixels * weight
    for _ in range(GUTTER * 2):
        total, weight = np.where(weight > 0, total / np.maximum(weight, 1e-6), 0), (weight > 0).astype(np.float32)
        near = [(np.roll(total, d, a), np.roll(weight, d, a)) for a in (0, 1) for d in (1, -1)]
        total = np.where(weight > 0, total, sum(t for t, _ in near))
        weight = np.where(weight > 0, weight, sum(w for _, w in near))
    return np.where(weight > 0, total / np.maximum(weight, 1e-6), 0), weight[..., 0] > 0


def spread(parts):
    """Offsets that lay parts out in rows, too far apart to occlude each other."""
    gap = 60
    x = y = depth = 0
    out = []
    for part in parts:
        points = np.concatenate([m.verts for m, _ in part.high] + [part.mesh.verts])
        lo, hi = points.min(0), points.max(0)
        if x > 3000:
            x, y, depth = 0, y + depth + gap, 0
        out.append(np.array((x - lo[0], y - lo[1], -lo[2])))
        x += hi[0] - lo[0] + gap
        depth = max(depth, hi[1] - lo[1])
    return out


def pack(sizes, width, height):
    """Skyline bottom-left packing: (x, y, turned) per size, or None if it overflows."""
    sky, out = [(0, 0, width)], [None] * len(sizes)
    for i in sorted(range(len(sizes)), key=lambda i: -max(sizes[i])):
        best = None
        for turn in (False, True):
            w, h = sizes[i][::-1] if turn else sizes[i]
            for k, (x, _, _) in enumerate(sky):
                if x + w > width:
                    break
                y, m = 0, k
                while m < len(sky) and sky[m][0] < x + w:
                    y = max(y, sky[m][1])
                    m += 1
                if y + h <= height and (best is None or (y + h, x) < best[0]):
                    best = (y + h, x), x, y, w, h, turn
        if best is None:
            return None
        _, x, y, w, h, turn = best
        out[i] = x, y, turn
        fresh = [(x, y + h, w)]
        for sx, sy, sw in sky:
            if sx < x:
                fresh.append((sx, sy, min(sw, x - sx)))
            if sx + sw > x + w:
                left = max(sx, x + w)
                fresh.append((left, sy, sx + sw - left))
        sky = sorted(fresh)
        merged = [sky[0]]
        for a, b, c in sky[1:]:
            if b == merged[-1][1]:
                merged[-1] = (merged[-1][0], b, merged[-1][2] + c)
            else:
                merged.append((a, b, c))
        sky = merged
    return out


def export(folder, name, objects):
    """Save the editable scene without the bake's leftovers, and the GLB beside it."""
    bpy.data.orphans_purge(do_recursive=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / f'{name}.blend'))
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.export_scene.gltf(filepath=str(folder / f'{name}.glb'), export_format='GLB', use_selection=True, export_animations=False,
                              export_tangents=True, export_yup=True)


def output(default):
    """The recipe's `--output` folder, or its canonical one."""
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=default)
    parser.add_argument('--quick', action='store_true')
    folder = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []).output.resolve()
    folder.mkdir(parents=True, exist_ok=True)
    return folder
