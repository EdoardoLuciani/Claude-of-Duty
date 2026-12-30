"""Check the fitted M4-72 game prop on an editable weapon, through its clips."""
import json
import sys
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import attachment_source
from common import select_clip
from rail_modules import PROFILES, frames, overlaps_bounds, seek

# The open editable weapon is the one whose rig is in the scene.
host, = (id for id, (rig, *_) in PROFILES.items() if rig in bpy.data.objects)
scene = bpy.context.scene
mount = bpy.data.objects['MOUNT_muzzle']
hidden_parts = set()
if host != 'm590':  # The M-590 keeps its permanent front assembly.
    hidden_parts.update(bpy.data.objects['MUZZLE_device'].children_recursive)
    assert hidden_parts, 'empty stock muzzle assembly'
    adapter = bpy.data.objects.get('MUZZLE_device_removed')
    if adapter is not None:
        hidden_parts.update(adapter.children_recursive)
weapon = [o for o in bpy.data.collections[PROFILES[host][1]].objects
          if o.type == 'MESH' and o not in hidden_parts]
hands = [o for o in scene.objects if o.type == 'MESH' and
         any('authored hands' in c.name for c in o.users_collection)]
assert weapon and hands
forward = Vector((0, 1, 0))


select_clip('Idle')
objects = attachment_source.seat('m4_72', mount, host)
brake_exit = attachment_source.named(objects, 'SOCKET_muzzle')
shell, = [o for o in objects if o.type == 'MESH']
inverse = mount.matrix_world.inverted()
points, faces = attachment_source.geometry([shell], inverse)
surface = attachment_source.tree(points, faces)
low, high = points.min(0), points.max(0)
assert (inverse @ brake_exit.matrix_world.translation - Vector((0, high[1], 0))).length < 1e-6
assert (inverse.to_3x3() @ brake_exit.matrix_world.to_3x3() @ forward - forward).length < 1e-6
for sight in (bpy.data.objects['SOCKET_sight'], bpy.data.objects.get('SOCKET_front_post')):
    if sight is not None:
        origin = inverse @ sight.matrix_world.translation
        assert surface.ray_cast(origin, forward, 1)[0] is None, ('blocked sight', sight.name)

count = 0
for name, clip in json.loads(scene['clips']).items():
    select_clip(name)
    for frame in frames(scene, clip):
        seek(scene, frame)
        inverse = mount.matrix_world.inverted()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        for obj in weapon + hands:
            if min(obj.scale) < .001:
                continue  # authored STEP-hidden parts
            corners = attachment_source.bounds([obj.evaluated_get(depsgraph)], inverse)
            # A barrel ending at the seating plane may touch the rear rim, but not cross it.
            if max(p.y for p in corners) <= low[1]+1e-6 or not overlaps_bounds(corners, low, high):
                continue
            target = attachment_source.surface([obj], inverse)
            assert not surface.overlap(target), (name, frame, obj.name, 'intersects brake')
        count += 1
print('M4_72_FIT_OK:', host, count,
      '120 Hz poses, aligned prop exit, clear sightline and no body/hand intersections')
