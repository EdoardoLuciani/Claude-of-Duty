"""M4-72-inspired game prop. The visible shell is solid and has no working geometry."""
import math
import sys
from pathlib import Path

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import can
from common import ease
from reflectance import STEEL

STEM = 'm4-72'
# Game-art scale: keep the authored M4A1 shot-effect origin at the nose.
LENGTH = .06604
RADIUS = LENGTH * .189
SIDES = 48


def make_shell(root):
    # Photo-derived silhouette, not measured dimensions. The side impressions
    # are shallow relief backed by solid material, and the nose is a blind dimple.
    body_start, body_end = .309, .971
    profile = [(0, .80), (.009, .865), (.021, .883), (.098, .883),
               (.114, .86), (.129, .751), (.144, .714), (.165, .714),
               (.181, .988), (.195, 1), (.219, 1), (.235, .995),
               (.250, .724), (.272, .726), (.289, .741), (.298, .965),
               (body_start, 1), (body_end, 1), (.988, .955), (1, .863)]
    radii = []
    for (y1, r1), (y2, r2) in zip(profile, profile[1:]):
        # Sample the swept impressions; straight collar and bevel spans need only their ends.
        steps = math.ceil((y2-y1)*72) if y1 == body_start else 1
        radii.extend((y1+(y2-y1)*i/steps, r1+(r2-r1)*i/steps) for i in range(steps))
    radii.append(profile[-1])
    angles = [i*math.tau/SIDES for i in range(SIDES)]
    circle = [(math.cos(a), math.sin(a)) for a in angles]
    vertices, faces = [], []

    def ring(y, points):
        start = len(vertices)
        for x, z in points:
            vertices.append((x*RADIUS, y*LENGTH, z*RADIUS))
        if start:
            for j in range(SIDES):
                k = (j+1) % SIDES
                faces.append((start-SIDES+j, start+j, start+k, start-SIDES+k))

    for y, radius in radii:
        points = []
        for x, z in circle:
            q = abs((math.atan2(z, abs(x))-.19)/1.21)
            relief = 0
            if q < 1:
                for center, width, sweep, curve in ((.422, .080, .095, 2),
                                                    (.608, .080, .090, 2),
                                                    (.816, .106, .076, 4)):
                    arc = (1-q**curve)**(1/curve)
                    local = y-center-sweep*q**(2 if curve == 2 else 3.1)
                    extent = width*arc*(1 if local < 0 else .78)
                    if abs(local) < extent:
                        margin = (extent-abs(local))/width
                        relief = max(relief, ease(margin/.69)*.43)
            bottom = -.86 + .075*ease(y/.025) if y < .13 else -.79
            top = .956 if y >= .297 else 1
            surface = radius-relief
            points.append((x*surface, max(bottom, min(top, z))*surface))
        ring(y, points)

    for y, radius in ((1, .34), (1, .304), (.991, .273), (.977, .245), (.975, .105)):
        ring(y, [(radius*x, radius*z) for x, z in circle])
    faces.extend((tuple(range(SIDES)), tuple(reversed(range(len(vertices)-SIDES, len(vertices))))))

    mesh = bpy.data.meshes.new('M4-72 | solid display skin')
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    mat = can.material('M4-72 | matte stainless', STEEL, .43, 1)
    mesh.materials.append(mat)
    obj = bpy.data.objects.new('M4-72 Brake', mesh)
    bpy.context.collection.objects.link(obj)
    obj.parent = root
    # Keep the nose face flat and leave the perimeter highlights rounded.
    for poly in mesh.polygons[:-2]:
        poly.use_smooth = poly.index//SIDES not in (len(radii)-1, len(radii))


root, out = can.begin('ATTACHMENT_m4-72', '.cache/blender/attachments/m4-72')
make_shell(root)
for name, y in (('SOCKET_mount', 0), ('SOCKET_muzzle', LENGTH)):
    node = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(node)
    node.parent = root
    node.location.y = y

bpy.ops.wm.save_as_mainfile(filepath=str(out/f'{STEM}.blend'))
bpy.ops.export_scene.gltf(filepath=str(out/f'{STEM}.glb'), export_format='GLB',
                          export_animations=False, export_yup=True)
