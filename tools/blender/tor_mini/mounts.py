"""Sample every mounted rail module (TOR Mini, TLR RM 1) in an existing editable weapon scene.

Called by weapon checks; may also run independently to distinguish module fit
from pre-existing weapon/hand certificates. Sampling is not continuous clearance
or browser/runtime-hand acceptance. No proxy attachment boxes or GLB rewriting.
"""
from collections import namedtuple
import json
import math
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import attachment_source
from attachment_source import bounds, geometry, surface, tree

# Only mating rail surfaces may contact the clamp, inside the local seat patch.
PROFILES = {
    'm4': ('M4_RIG', 'M4A1 | authored components', 'handguard', ('RIS II 1 tooth',)),
    'p320': ('P320_RIG', 'P320 | high bake source (not exported)', 'frame', ('Frame |',)),
    'evolys': ('EVOLYS_RIG', 'EVOLYS | authored components', 'handguard', ('handguard_mesh',)),
    'm590': ('M590_RIG', 'M590 | authored components', 'receiver', ('Laser rail adapter tooth',)),
    'ax338': ('AX338_RIG', 'AX338 | authored components', 'AX338_RIG', ('Laser rail adapter tooth',)),
    'mcx': ('MCX_RIG', 'MCX VIRTUS | authored components', 'receiver', ('Laser rail adapter tooth',)),
    'mpx': ('MPX_RIG', 'MPX | editable exterior components', 'receiver', ('Laser rail adapter tooth',)),
}
# Rail modules: loaded names (None loads the exported asset), body mesh and emitter sockets.
MODULES = {
    'laser': (('ATTACHMENT_tor_mini', 'TOR_MINI_body', 'SOCKET_mount', 'SOCKET_laser'), 'TOR_MINI_body',
              ('SOCKET_laser',)),
    'tlr_rm1': (None, 'TLR_RM1_optimized', ('SOCKET_laser', 'SOCKET_flashlight')),
}
# How far behind a module's seat its clamp may mate with the rail; the P320 frame rail is
# one long molded mesh, so its mating triangles reach farther back.
REAR_CONTACT = {'p320': -.060}
# A module seated on the weapon's rail, in mount space.
Seated = namedtuple('Seated', 'vertices faces body emissions low high along')
FOREGRIP_GUARDS = {
    'mcx': 'Hollow octagonal VIRTUS handguard',
    'mpx': 'Hollow five-slot M-LOK handguard',
    'ax338': 'Octagonal slotted forend',
}


def underside_rail(weapon, guard, weapon_meshes, inverse):
    """Check fixed seating, then return the targets for the shared clip sweep."""
    parent = bpy.data.objects['MOUNT_foregrip'].parent
    backing = bpy.data.objects['Foregrip rail adapter backing']
    rails = [o for o in weapon_meshes if o.name.startswith(attachment_source.FOREGRIP_ADAPTER_SURFACES)]
    assert rails and all(o.parent == parent == guard.parent for o in [*rails, backing]), (weapon, 'underside rail must travel with the guard')
    backing_tree, rails_tree = surface([backing], inverse), surface(rails, inverse)
    assert backing_tree.overlap(surface([guard], inverse)), (weapon, 'floating underside backing')
    assert backing_tree.overlap(rails_tree), (weapon, 'rail detached from backing')
    low, high = extent(bounds([backing, *rails], inverse))
    return (backing_tree, rails_tree), low, high


def extent(points):
    return [[reduce(p[i] for p in points) for i in range(3)] for reduce in (min, max)]


def overlaps_bounds(points, low, high):
    return all(max(p[i] for p in points) >= low[i] and min(p[i] for p in points) <= high[i] for i in range(3))


def check_rail_modules(weapon):
    """Sweep every rail module on its seat through all clips in one pass."""
    rig_name, collection, parent, seats = PROFILES[weapon]
    scene = bpy.context.scene
    rig = bpy.data.objects[rig_name]
    mount = bpy.data.objects['MOUNT_rail']
    if weapon == 'p320':
        assert mount.parent_type == 'BONE' and mount.parent_bone == parent
    else:
        assert mount.parent.name == parent, (weapon, 'wrong animated rail parent')
    inverse = mount.matrix_world.inverted()
    weapon_meshes = [o for o in bpy.data.collections[collection].objects if o.type == 'MESH']
    hands = [o for o in scene.objects if o.type == 'MESH' and any(
        'authored hands' in c.name or 'review hands' in c.name for c in o.users_collection)]
    assert hands, (weapon, 'missing deformed review hands')
    # EVOLYS joins the actual support parts into its handguard; the authored
    # vertex group preserves their identity without treating the whole guard as new.
    hardware_sources = []
    mating_faces = None
    if weapon == 'evolys':
        guard = bpy.data.objects['handguard_mesh']
        hardware_sources = [(guard, 'LASER_mount_hardware')]
        _, faces = geometry(guard, inverse, 'LASER_mating_rail')
        mating_faces = set(faces)
    elif weapon in ('mpx','mcx','m590'):
        hardware_sources = [(o, None) for o in weapon_meshes if o.name.startswith('Laser rail ')]
        assert hardware_sources, (weapon, 'missing laser support hardware')
    hardware_vertices, hardware_faces = [], []
    for obj, group in hardware_sources:
        points, triangles = geometry(obj, inverse, group)
        offset = len(hardware_vertices)
        hardware_vertices.extend(points)
        hardware_faces.extend(tuple(offset + i for i in triangle) for triangle in triangles)
    hardware = tree(hardware_vertices, hardware_faces) if hardware_faces else None
    forward = Vector((0, 1, 0))
    modules, seated = {}, []
    for module, (names, body_name, sockets) in MODULES.items():
        objects = attachment_source.seat(module, mount, names, weapon=weapon)
        seated.extend(objects)
        vertices, faces = geometry(attachment_source.named(objects, body_name), inverse)
        emissions = [inverse @ attachment_source.named(objects, socket).matrix_world.translation for socket in sockets]
        low, high = extent(vertices)
        # Rail mating faces near the seated clamp, and at least along the module's own length.
        y = attachment_source.rail_offset(weapon, module).y
        along = (min(REAR_CONTACT.get(weapon, -.030) + y, low[1]), max(.035 + y, high[1]))
        # Broad phase: the module and its forward emission corridors.
        high[1] = max(high[1], *(e.y + 1 for e in emissions))
        modules[module] = Seated(vertices, faces, tree(vertices, faces), emissions, low, high, along)
    # Reuse the laser's evaluated hand/mechanism sweep for the fixed underside rail.
    foregrip = ()
    if weapon in FOREGRIP_GUARDS:
        guard = bpy.data.objects[FOREGRIP_GUARDS[weapon]]
        foregrip, grip_low, grip_high = underside_rail(weapon, guard, weapon_meshes, inverse)
        moving = set(hands) | {o for o in weapon_meshes if o.parent and o.parent not in (rig, guard.parent) and o.parent.animation_data}
    if weapon == 'mcx':
        sight = inverse @ bpy.data.objects['SOCKET_sight'].matrix_world.translation
        sight_direction = (inverse.to_3x3() @ rig.matrix_world.to_3x3() @ Vector((1,0,0))).normalized()
        for module, seated_module in modules.items():
            assert seated_module.body.ray_cast(sight,sight_direction,1)[0] is None, (module, 'blocks the MCX ACOG sight line')
    # Independent optics share the same authored contact frame. Integrated
    # MCX/MPX optics and suppressors are already part of weapon_meshes.
    optics = []
    optic_objects = []
    if weapon not in ('mcx', 'mpx', 'p320'):
        for optic in attachment_source.OPTICS:
            objects = attachment_source.seat(optic, bpy.data.objects['MOUNT_optic'], weapon=weapon)
            optics.extend(o for o in objects if o.type == 'MESH')
            optic_objects.extend(objects)
    clips = json.loads(scene['clips'])
    count = 0
    contact = dict.fromkeys(modules, False)
    try:
        for name, clip in clips.items():
            # All clips, including pump/bolt/slide motion and reload hands,
            # use a 120 Hz sweep plus exact fractional endpoints.
            rate = 120
            duration = clip['duration']
            for o in scene.objects:
                if o.animation_data:
                    o.animation_data.action = None
                    for track in o.animation_data.nla_tracks:
                        track.mute = track.name != name
            for sample in range(math.ceil(duration * rate) + 1):
                frame = min(sample / rate, duration) * scene.render.fps
                scene.frame_set(math.floor(frame), subframe=frame % 1)
                bpy.context.view_layer.update()
                inverse = mount.matrix_world.inverted()
                # Source +Y forward must remain weapon-forward, even during pump/slide travel.
                direction = (rig.matrix_world.inverted().to_3x3() @ mount.matrix_world.to_3x3() @ forward).normalized()
                expected = Vector((1, 0, 0)) if weapon in ('mcx', 'mpx') else Vector((0, 1, 0))
                assert (direction - expected).length < 1e-6, (weapon, name, sample, 'emitter direction')
                for obj in weapon_meshes + hands + optics:
                    if min(obj.scale) < .001:
                        continue  # authored STEP-hidden transfer parts
                    evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
                    corners = bounds([evaluated], inverse)
                    # Broad phase covers both the real module and its forward
                    # emission corridor; only overlapping surfaces need a BVH.
                    check_hardware = hardware is not None and obj in hands
                    near = [(module, m) for module, m in modules.items()
                            if check_hardware or overlaps_bounds(corners, m.low, m.high)]
                    check_foregrip = foregrip and obj in moving and overlaps_bounds(corners, grip_low, grip_high)
                    if not near and not check_foregrip:
                        continue
                    points, triangles = geometry(obj, inverse)
                    target = tree(points, triangles)
                    if check_foregrip:
                        assert not any(rail.overlap(target) for rail in foregrip), (weapon, name, sample, obj.name, 'underside rail intersects stock animation')
                    if check_hardware:
                        assert not hardware.overlap(target), (weapon, name, sample, obj.name, 'laser support hardware intersects hand')
                    for module, m in near:
                        for emission in m.emissions:
                            assert target.ray_cast(emission, forward, 1.0)[0] is None, (weapon, module, name, sample, obj.name, 'blocked emitter')
                        for _, weapon_face in m.body.overlap(target):
                            # Rail teeth/clamp mating only: never exempt the hand,
                            # adapter web, whole forend, or an entire frame mesh.
                            patch = [points[i] for i in triangles[weapon_face]]
                            mating = obj.name.startswith(seats) and (
                                mating_faces is None or triangles[weapon_face] in mating_faces) and all(
                                abs(p.x) <= .015 and m.along[0] <= p.y <= m.along[1] and -.0006 <= p.z <= .015 for p in patch)
                            assert mating, (weapon, module, name, sample, obj.name, 'module intersection', [tuple(p) for p in patch])
                            contact[module] = True
                count += 1
        if weapon == 'ax338':
            # There is no fold clip: mirror the existing separate physical
            # hinge sweep, without inventing an animation or touching hands.
            for o in scene.objects:
                if o.animation_data:
                    for track in o.animation_data.nla_tracks:
                        track.mute = track.name != 'Idle'
            scene.frame_set(0)
            inverse = rig.matrix_world.inverted()
            mounted = {module: tree([inverse @ mount.matrix_world @ p for p in m.vertices], m.faces)
                       for module, m in modules.items()}
            pivot = Vector((-.019, -.1165, .0445))
            for angle in range(181):
                rotation = Matrix.Translation(pivot) @ Matrix.Rotation(-math.radians(angle), 4, 'Z') @ Matrix.Translation(-pivot)
                for obj in bpy.data.objects['stock'].children_recursive:
                    if obj.type == 'MESH':
                        points, triangles = geometry(obj, inverse @ rotation)
                        stock = tree(points, triangles)
                        for module, body in mounted.items():
                            assert not body.overlap(stock), (weapon, module, angle, obj.name, 'fold hits rail module')
        for module, touched in contact.items():
            assert touched, (weapon, module, 'no actual rail/clamp contact')
    finally:
        for obj in seated + optic_objects:
            bpy.data.objects.remove(obj, do_unlink=True)
        for o in scene.objects:
            if o.animation_data:
                for track in o.animation_data.nla_tracks:
                    track.mute = track.name != 'Idle'
        scene.frame_set(0)
    print('RAIL_MODULES_OK:', weapon, ', '.join(modules), count, 'sampled poses; actual rail contact, emitter rays, weapon/mechanisms and', len(hands), 'review-hand meshes; runtime/visual review separate')
    if foregrip:
        print('UNDERSIDE_RAIL_OK:', weapon, count, 'sampled stock poses')


if __name__ == '__main__':
    check_rail_modules(sys.argv[sys.argv.index('--') + 1])
