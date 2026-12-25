"""Check the cosmetic foregrip fits on the baked game weapons; never export a fit.

Every clip is sampled once at 120 Hz in weapon-rig space, with both grips seated and the left
arm posed the way src/weapons/foregrip-fit.ts makes the game pose it."""
import argparse
import copy
import json
import math
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Quaternion, Vector
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import attachment_source
import picatinny
from attachment_source import FOREGRIP_ADAPTER_SURFACES, bounds, geometry, tree
from m4.actions import C, set_hand_pose
from m4.animations import select_clip
from mcx.hands import C as MCX_BASIS
from mpx.actions import C as MPX_BASIS
from review_hands import author_review_hands, eq
from tor_mini.mounts import MODULES as RAIL_MODULES, PROFILES

# Hand basis, underside rail parts (teeth first) and catalog muzzle props.
WEAPONS = {
    'm4': (C, ('RIS II bottom tooth',), ('srd762ti', 'm4_72')),
    'm590': (C, ('Bottom Picatinny lug',), ('suppressor12g', 'm4_72')),
    'evolys': (C, FOREGRIP_ADAPTER_SURFACES, ('srd762ti', 'm4_72')),
    'mcx': (MCX_BASIS, FOREGRIP_ADAPTER_SURFACES, ('srd762ti', 'm4_72')),
    'mpx': (MPX_BASIS, FOREGRIP_ADAPTER_SURFACES, ('srd762ti', 'm4_72')),
    'ax338': (C, FOREGRIP_ADAPTER_SURFACES, ('suppressor338', 'm4_72')),
}
MOVING = {'bolt', 'bolt_head', 'charging_handle', 'trigger', 'dust_cover', 'mag_release', 'magazine',
          'magazine_spare', 'spent_case', 'shell_insert', 'feed_cover', 'pouch', 'pouch_spare', 'belt_rig',
          'bolt_release', 'magazine_catch', 'stock', 'stock_hinge'}
PALM_AND_PADS = ('hand', 'thumb_1', *(f'finger_{i}_2' for i in range(4)))
CAPTURE_CLIPS = ('Idle', 'Pump', 'Bolt_Cycle')
SAMPLE_HZ = 120
STILL = 1e-6    # metres: matrix round trips through a moving rig jitter below this
# Shared with the game: src/weapons/foregrip-fit.ts reads the same authored data.
DATA = attachment_source.ROOT / 'src/weapons/authored/foregrips'
TRANSITIONS = json.loads((DATA / 'transitions.json').read_text())
FITS = json.loads((DATA / 'fit-review.json').read_text())


def frames(scene, clip):
    # Sample at a common rate even when a scene stores keys at a lower FPS.
    duration = clip['duration']
    for sample in range(math.ceil(duration * SAMPLE_HZ) + 1):
        yield min(sample / SAMPLE_HZ, duration) * scene.render.fps


def seek(scene, frame):
    scene.frame_set(math.floor(frame), subframe=frame % 1)


def parents(obj):
    while obj.parent:
        obj = obj.parent
        yield obj


class Body:
    """Shown meshes as one search tree in rig space, rebuilt only after they move."""

    def __init__(self, objects):
        self.objects = [o for o in objects if o.type == 'MESH']
        assert self.objects, 'missing fit surfaces'
        self.deforms = any(o.modifiers for o in self.objects)
        self.state = self.tree = None

    def pose(self, inverse):
        shown = [o for o in self.objects if all(min(p.scale) > .5 for p in parents(o))]
        if not shown:
            self.state = self.tree = None
            return self
        mesh = geometry(shown, inverse) if self.deforms else None
        state = mesh[0] if mesh else np.array([inverse @ o.matrix_world for o in shown])
        if self.state is None or state.shape != self.state.shape or np.abs(state - self.state).max() > STILL:
            self.state, self.tree = state, tree(*(mesh or geometry(shown, inverse)))
        return self

    def hits(self, other):
        return bool(self.tree and other.tree and self.tree.overlap(other.tree))


def smoothstep(value, start, end):
    t = min(1, max(0, (value - start) / (end - start)))
    return t * t * (3 - 2 * t)


def release_progress(time, timing):
    """0 or less while the hand holds the grip, 1 or more once it follows the stock clip."""
    if not timing:
        return 0
    start, clear, resume, seated = timing
    return (time - start) / (clear - start) if time < resume else (seated - time) / (seated - resume)


def draft_arm(label, name, clip, fit, motion, controls, rig, carrier, home, basis):
    """Mirror the game: hold the grip, or unzip it locally and arc outboard to stock motion."""
    scene = bpy.context.scene
    wrist, joints = controls['wrist'], list(controls.values())
    timing = motion['clips'].get(name)
    # A hold only moves with a sliding carrier; one pose then stands for the whole clip.
    moves = timing or carrier.animation_data
    samples = []
    for frame in frames(scene, clip) if moves else [0]:
        seek(scene, frame)
        slide = (rig.matrix_world.inverted() @ carrier.matrix_world).translation - home
        samples.append((frame, slide, wrist.location.copy(), [o.rotation_quaternion.copy() for o in joints]))
    for obj in joints:
        for track in obj.animation_data.nla_tracks:
            track.mute = True
        obj.animation_data.action = bpy.data.actions.new(f'{label} | {obj.name}')

    def hand(pose):
        x, y, z, w = fit['quaternion']
        set_hand_pose(controls, fit['position'], Quaternion((w, x, y, z)), pose, basis=basis)
        return [obj.rotation_quaternion.copy() for obj in joints]

    loose = copy.deepcopy(fit['pose'])
    loose['fingers'] = [[angle * motion['openFingers'] for angle in digit] for digit in loose['fingers']]
    loose['thumb'][1] *= motion['openThumbTip']
    opened, held = hand(loose), hand(fit['pose'])
    rest = wrist.location.copy()
    peel, bow = basis @ Vector(motion['peelOffset']), basis @ Vector(motion['bow'])
    peel_rotation = (basis @ eq(motion['peelRotation']).to_matrix() @ basis.inverted()).to_quaternion()
    phase, cap = motion['peelPhase'], motion['returnLeadCap']
    for frame, slide, stock, rotations in samples:
        time = frame / scene.render.fps
        progress = release_progress(time, timing)
        open_by, away = smoothstep(progress, 0, phase), smoothstep(progress, phase, 1)
        lead = motion.get('returnLead', {}).get(name, 0) if timing and time >= timing[2] else 0
        arc = 4 * away * (1 - away)
        boost = arc * lead * away**16
        wrist.location = (rest + slide + peel * open_by).lerp(stock, away) + bow * (arc + cap * boost / (cap + boost))
        wrist.keyframe_insert('location', frame=frame)
        for obj, close, slack, stock_q in zip(joints, held, opened, rotations):
            released = Quaternion().slerp(peel_rotation, open_by) @ close if obj == wrist else close.slerp(slack, open_by)
            obj.rotation_quaternion = released.slerp(stock_q, away)
            obj.keyframe_insert('rotation_quaternion', frame=frame)
    arm = author_review_hands(attachment_source.ROOT, rig, {'left': controls}, [], {name: clip}, basis=basis, label=label,
                              frame_step=scene.render.fps / SAMPLE_HZ if moves else max(1, clip['frames'][1]))
    for obj in joints:
        action, obj.animation_data.action = obj.animation_data.action, None
        bpy.data.actions.remove(action)
    return arm


def contact_patches(glove):
    """Vertices of the palm and finger pads, by their strongest bone."""
    # Half-angle flex bones only round a bend; the joint they sit on divides the regions.
    patches = {name: [] for name in PALM_AND_PADS}
    names = [group.name for group in glove.vertex_groups]
    for vertex in glove.data.vertices:
        weights = {names[g.group]: g.weight for g in vertex.groups if not names[g.group].endswith('_flex')}
        if (name := max(weights, key=weights.get, default=None)) in patches:
            patches[name].append(vertex.index)
    assert all(patches.values()), 'glove is missing a palm or pad region'
    return patches.values()


def patch_gap(glove, patches, inverse, grip):
    """How far the worst palm or pad region stays off the grip."""
    # Armature deformation preserves the glove's vertex indices.
    points = geometry([glove], inverse)[0]
    return max(min(grip.tree.find_nearest(points[i])[3] for i in patch) for patch in patches)


def capture(path, view, shown, hidden):
    scene = bpy.context.scene
    for obj in hidden:
        obj.hide_render = obj not in shown
    if not (camera := bpy.data.objects.get('Foregrip review')):
        camera = bpy.data.objects.new('Foregrip review', bpy.data.cameras.new('Foregrip review'))
        scene.collection.objects.link(camera)
        camera.data.type, camera.data.ortho_scale = 'ORTHO', .30
        scene.camera = camera
        scene.render.engine = 'BLENDER_WORKBENCH'
        scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = 960, 640, 100
        scene.render.film_transparent = False
        scene.view_settings.view_transform, scene.view_settings.exposure = 'Standard', .9
        shading = scene.display.shading
        shading.light, shading.color_type, shading.show_cavity, shading.cavity_type = 'STUDIO', 'OBJECT', True, 'BOTH'
        shading.background_type, shading.background_color = 'VIEWPORT', (.16, .16, .16)
    for side, offset in [('left', (-.9, -.08, -.11)), ('right', (.88, -.12, -.28))]:
        direction = view.to_3x3() @ Vector(offset)
        camera.location = view.translation + direction
        camera.rotation_euler = (-direction).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = f'{path}-{side}.png'
        bpy.ops.render.render(write_still=True)


def main(weapon, renders):
    scene = bpy.context.scene
    basis, rail_parts, muzzle_props = WEAPONS[weapon]
    rig_name, collection, *_ = PROFILES[weapon]
    label = rig_name.removesuffix('_RIG')
    rig, datum = bpy.data.objects[rig_name], bpy.data.objects['MOUNT_foregrip']
    carrier = datum.parent
    parts = list(bpy.data.collections[collection].objects)
    stock_arms = list(bpy.data.collections[f'{label} | authored hands (shared appearance)'].objects)
    left_skin = [o for o in stock_arms if o.name.startswith(f'{label}_left_')]
    controls = {'wrist': bpy.data.objects['hand_L'],
                **{o.name[2:]: o for o in parts if o.name.startswith(('L_finger_', 'L_thumb_'))}}
    clips = json.loads(scene['clips'])
    fits = {id: {**FITS[fit['poseFrom']][id], **fit} if 'poseFrom' in fit else fit for id, fit in FITS[weapon].items()}
    motions = {id: {**TRANSITIONS[id], **TRANSITIONS[id]['weapons'][weapon]} for id in fits}
    for id, fit in fits.items():
        assert sorted([*fit['clips'], *motions[id]['clips']]) == sorted(clips), (id, 'each clip needs one hold or transition')
        for name, (start, clear, resume, seated) in motions[id]['clips'].items():
            assert 0 <= start < clear <= resume < seated <= clips[name]['duration'], (id, name, 'invalid release timing')
        bends = [*(angle for digit in fit['pose']['fingers'] for angle in digit), *fit['pose']['thumb']]
        assert min(bends) > -.3, (id, 'joint bends backwards', min(bends))

    select_clip(parts, stock_arms, clips, 'Idle')
    seat = lambda id, socket: attachment_source.seat(id, bpy.data.objects[socket], weapon)
    sockets = {**dict.fromkeys(RAIL_MODULES, 'MOUNT_rail'), **dict.fromkeys(attachment_source.OPTICS, 'MOUNT_optic'),
               **dict.fromkeys(muzzle_props, 'MOUNT_muzzle')}
    mounted = {id: seat(id, socket) for id, socket in sockets.items()}
    grips = {id: seat(id, 'MOUNT_foregrip') for id in fits}
    emitters = [attachment_source.named(mounted[id], socket) for id in RAIL_MODULES for socket in RAIL_MODULES[id][2]]

    meshes = [o for o in parts if o.type == 'MESH']
    moving = [o for o in meshes if any(p.name in MOVING for p in parents(o))]
    teeth = [o for o in meshes if o.name.startswith(rail_parts[0])]
    solids = {'weapon': Body(o for o in meshes if o not in moving and o not in teeth), 'mechanism': Body(moving),
              **{id: Body(objects) for id, objects in mounted.items()}}
    rail, firing_arm = Body(teeth), Body(o for o in stock_arms if o not in left_skin)
    grip_bodies = {id: Body(objects) for id, objects in grips.items()}

    rig_inverse, rail_inverse = rig.matrix_world.inverted(), datum.matrix_world.inverted()
    home = (rig_inverse @ carrier.matrix_world).translation
    rail.pose(rig_inverse)
    along = [p.y for p in bounds([o for o in meshes if o.name.startswith(rail_parts)], rail_inverse)]
    for id, body in grip_bodies.items():
        corners = bounds(body.objects, rail_inverse)
        assert max(p.z for p in corners) < picatinny.SLOT_DEPTH, (id, 'crown reaches the groove bed')
        assert all(min(along) <= p.y <= max(along) for p in corners), (id, 'grip overhangs the rail')
        assert body.pose(rig_inverse).hits(rail), (id, 'floating above the bottom rail')

    for obj in left_skin:
        obj.hide_viewport = obj.hide_render = True    # replaced by the drafts
    if renders:
        renders.mkdir(parents=True, exist_ok=True)
        for studio in bpy.data.collections:
            studio.hide_render |= studio.name.startswith('STUDIO')
        for obj in meshes:
            obj.color = (.26, .21, .15, 1) if obj.parent == carrier else (.09, .10, .11, 1)
        for body in (*solids.values(), *grip_bodies.values()):
            for obj in body.objects:
                if obj not in meshes:
                    obj.color = (.045, .05, .055, 1)

    for name, clip in clips.items():
        arms, gloves, gaps = {}, {}, dict.fromkeys(fits, 0)
        for id, fit in fits.items():
            select_clip(parts, stock_arms, clips, name)
            arms[id] = draft_arm(f'{id}-{name}', name, clip, fit, motions[id], controls, rig, carrier, home, basis)
            glove = next(o for o in arms[id] if o.type == 'MESH' and 'Glove' in o.name)
            gloves[id] = glove, contact_patches(glove)
        select_clip(parts, [*stock_arms, *(o for arm in arms.values() for o in arm)], clips, name)
        skins = {id: Body(arm) for id, arm in arms.items()}
        for frame in frames(scene, clip):
            seek(scene, frame)
            inverse = rig.matrix_world.inverted()
            for body in (*solids.values(), rail, firing_arm):
                body.pose(inverse)
            rays = [inverse @ o.matrix_world for o in emitters]
            for id, grip in grip_bodies.items():
                at, skin, was = (id, name, frame), skins[id], skins[id].tree
                grip.pose(inverse)
                skin.pose(inverse)
                progress = release_progress(frame / scene.render.fps, motions[id]['clips'].get(name))
                for what, solid in solids.items():
                    assert not grip.hits(solid), (*at, 'grip intersects', what)
                    # Stock mid-clip motion deliberately touches the receiver, controls and magazine or shell.
                    if progress < 1 or what in mounted:
                        assert not skin.hits(solid), (*at, 'draft skin intersects', what)
                for ray in rays:
                    assert grip.tree.ray_cast(ray.translation, (ray.to_3x3() @ Vector((0, 1, 0))).normalized(), 1)[0] is None, (*at, 'blocked emitter')
                assert not skin.hits(grip), (*at, 'draft skin intersects foregrip')
                assert not firing_arm.hits(grip), (*at, 'firing arm intersects foregrip')
                if progress < 1:
                    assert not skin.hits(rail), (*at, 'draft skin intersects rail')
                    assert not skin.hits(firing_arm), (*at, 'support arm intersects firing arm')
                if progress <= 0 and skin.tree is not was:
                    gaps[id] = max(gaps[id], patch_gap(*gloves[id], inverse, grip))
        for id, gap in gaps.items():
            assert gap < .003, (id, name, 'draft palm or pad is off the grip', gap)
            motion = 'transition' if name in motions[id]['clips'] else 'hold'
            print(f'{weapon} / {id} / {name}: {motion} clears weapon and attachments; palm/pad gap ≤ {gap*1000:.2f} mm', flush=True)
        if renders and name in CAPTURE_CLIPS:
            seek(scene, 0 if name == 'Idle' else .32 * clip['duration'] * scene.render.fps)
            extras = [o for objects in (*mounted.values(), *grips.values(), *arms.values()) for o in objects]
            for obj in (*firing_arm.objects, *(o for skin in skins.values() for o in skin.objects)):
                obj.color = (.17, .20, .15, 1) if 'Sleeve' in obj.name else (.12, .16, .19, 1)
            for id in fits:
                view = datum.matrix_world @ Matrix.Translation(attachment_source.rail_offset(weapon, id) + Vector((0, 0, -.045)))
                capture(renders / f'{id}-{name.lower()}', view, {*mounted['laser'], *grips[id], *arms[id]}, extras)
        for arm in arms.values():
            collection = arm[0].users_collection[0]
            bpy.data.batch_remove(arm)
            bpy.data.collections.remove(collection)
    print('FOREGRIP_FIT_OK:', weapon, flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('weapon', choices=WEAPONS)
    parser.add_argument('--renders', type=Path, help='Optional Blender captures of the held grips.')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    main(args.weapon, args.renders.resolve() if args.renders else None)
