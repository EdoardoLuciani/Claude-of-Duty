"""Build the MCX visual asset from Python, never from a previous .blend/GLB.

blender -b --python-exit-code 1 --python tools/blender/mcx/build.py
Optional: -- --output /absolute/directory --render --quick

See tools/blender/mcx/README.md for the editing/build process.
"""
import argparse
import json
from pathlib import Path
import sys

import bpy

# Blender does not add the --python script's directory to Python's import path.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from mcx.animations import FPS, build_animations, restore_rest, select_clip
from mcx.export import export_asset
from mcx.geometry import build_geometry
from mcx.materials import build_materials
from mcx.hands import RUNTIME_ORIGIN, author_hands, bake_export_actions
from mcx.studio import build_studio
from weapon_kit.bake import Workshop

ROOT = Path(__file__).resolve().parents[3]


def texels(name):
    """Atlas share by how close a part comes to the player's eye."""
    near = {'Rear sight': 2.2, 'VIRTUS upper': 1.3, 'Ambidextrous lower': 1.25, 'Ambidextrous charging': 1.3,
            'Charging latch': 1.3, 'Barrel under': .5, 'Gas system': .4, 'Rubber recoil': .7, 'Foregrip rail': .8,
            'Ejected': .7}
    return next((share for start, share in near.items() if name.startswith(start)), 1)


def build(output, render=False, quick=False):
    output.mkdir(parents=True, exist_ok=True)
    (output / 'textures').mkdir(exist_ok=True)
    if render:
        (output / 'renders').mkdir(exist_ok=True)

    # Ignore startup-file objects, animation state and previous datablock names.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.render.fps = FPS
    scene.world = bpy.data.worlds.new('World')

    shop = Workshop('MCX', output / 'textures', apart=('magazine', 'magazine_spare', 'bolt', 'charging_handle', 'dust_cover',
                    'spent_case', 'IRON_sights', 'IRON_sights_removed', 'MUZZLE_device'), density=texels)
    asset, parts = build_geometry(shop, build_materials(shop))
    shop.run(asset)
    rest, clips = build_animations(parts)
    select_clip(parts, clips, 'Idle')
    controls = author_hands(ROOT,asset,parts,clips)
    parts += controls
    select_clip(parts, clips, 'Idle')
    for obj in controls:
        rest[obj.name] = (obj.location.copy(),obj.rotation_quaternion.copy(),obj.scale.copy())
    cameras = [(name,camera.name) for name,camera in build_studio(quick)]

    scene['clips'] = json.dumps(clips)
    scene['README'] = (
        'Generated MCX preview. Edit tools/blender/mcx/, not this file. '
        'Select matching NLA track names on all rigid parts to preview a clip.'
    )
    for name, info in clips.items():
        for event in info['events']:
            scene.timeline_markers.new(
                name + ' / ' + event['event'], frame=round(event['time'] * FPS)
            )
    select_clip(parts, clips, 'Idle')
    bpy.ops.wm.save_as_mainfile(filepath=str(output / 'mcx-virtus.blend'))

    bake_export_actions(parts, clips)
    restore_rest(parts, rest)
    stats = export_asset(asset, parts, output)
    manifest = {
        'asset': 'MCX VIRTUS .300 BLK',
        'optic': 'removable iron sights',
        'units': 'metres',
        'blender_forward': '+X',
        'gltf_up': '+Y',
        'gltf_forward': '+X',
        'gltf_ejection': '+Z',
        'runtime_origin': RUNTIME_ORIGIN,
        'clips': clips,
        'stats': stats,
        'textures': {
            'resolution': shop.size[0],
            'packed_in_blend': True,
            'embedded_in_glb': True,
        },
        'notes': [
            'Generated from tools/blender/mcx/. Python is the authoring authority.',
            'Reference-backed visual exterior, not manufacturing geometry or licensed SIG art.',
            'Named sockets, mechanisms and wrist/finger controls are Blender-authored; shared arm IK, audio and casing physics are runtime-owned.',
            'Shared review-only arm skins are excluded from the weapon GLB.',
            'Visibility is authored CONSTANT; mechanism and wrist/finger motion use native LINEAR Actions. No GLB rewriting.',
            'One opaque material: colour, normal and packed occlusion/roughness/metalness baked per texel. No integrated glass or suppressor.',
        ],
    }
    (output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    if render:
        scene = bpy.context.scene
        for name,camera in cameras:
            scene.camera = bpy.data.objects[camera]
            scene.render.filepath = str(output/'renders'/(name+'.png'))
            bpy.ops.render.render(write_still=True)
    print('MCX_EXPORT_COMPLETE', json.dumps(stats))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / '.cache/blender/weapons/mcx-virtus')
    parser.add_argument('--render', action='store_true')
    parser.add_argument('--quick', action='store_true', help='Lower optional preview resolution/samples only')
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    args = parser.parse_args(argv)
    build(args.output.resolve(), args.render, args.quick)


if __name__ == '__main__':
    main()
