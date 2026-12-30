"""Build the MCX visual asset from Python, never from a previous .blend/GLB.

blender -b --python-exit-code 1 --python tools/blender/mcx/build.py
Optional: -- --output /absolute/directory --quick

See tools/blender/mcx/README.md for the editing/build process.
"""
import json
from pathlib import Path
import sys

import bpy

# Blender does not add the --python script's directory to Python's import path.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import glb
from common import select_clip
from mcx.animations import FPS, build_animations, restore_rest
from mcx.export import export_asset
from mcx.geometry import build_geometry
from mcx.materials import build_materials
from mcx.hands import RUNTIME_ORIGIN, author_hands, bake_export_actions
from prop_kit.bake import output
from weapon_kit.bake import Workshop

ROOT = Path(__file__).resolve().parents[3]


TEXELS = {'Rear sight': 2.2, 'VIRTUS upper': 1.3, 'Ambidextrous lower': 1.25, 'Ambidextrous charging': 1.3,
          'Charging latch': 1.3, 'Barrel under': .5, 'Gas system': .4, 'Rubber recoil': .7, 'Foregrip rail': .8,
          'Stock upper spine': 1.8, 'Ejected': .7}


def build(out):
    # Ignore startup-file objects, animation state and previous datablock names.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.render.fps = FPS

    shop = Workshop('MCX', out / 'textures', apart=('magazine', 'magazine_spare', 'bolt', 'charging_handle', 'dust_cover',
                    'spent_case', 'IRON_sights', 'IRON_sights_removed', 'MUZZLE_device'), density=TEXELS)
    asset, parts = build_geometry(shop, build_materials(shop))
    shop.run(asset)
    rest, clips = build_animations(parts)
    select_clip('Idle')
    controls = author_hands(ROOT,asset,parts,clips)
    parts += controls
    select_clip('Idle')
    for obj in controls:
        rest[obj.name] = (obj.location.copy(),obj.rotation_quaternion.copy(),obj.scale.copy())

    scene['clips'] = json.dumps(clips)
    scene['README'] = (
        'Generated MCX preview. Edit tools/blender/mcx/, not this file. '
        'Select matching NLA track names on all rigid parts to preview a clip.'
    )
    bpy.ops.wm.save_as_mainfile(filepath=str(out / 'mcx-virtus.blend'))

    bake_export_actions(parts, clips)
    restore_rest(parts, rest)
    export_asset(asset, parts, out)
    glb.check_clips(*glb.read(out / 'mcx-virtus.glb'), clips)
    manifest = {'runtime_origin': RUNTIME_ORIGIN, 'clips': clips, 'measured': glb.measure(out / 'mcx-virtus.glb')}
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print('MCX_EXPORT_COMPLETE')


if __name__ == '__main__':
    build(output(ROOT / '.cache/blender/weapons/mcx-virtus'))
