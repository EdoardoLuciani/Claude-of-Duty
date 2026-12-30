"""Build M4 source preview and runtime products from an empty scene.

blender -b -t 2 --python-exit-code 1 --python tools/blender/m4/build.py -- --quick
See tools/blender/m4/README.md. No previous weapon blend or GLB is an input.
"""
import json
from pathlib import Path
import sys
import bpy

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import glb
from common import select_clip
from m4.actions import author_actions
from sampled_actions import prepare_export_actions
from m4.export import export_asset
from m4.geometry import build_geometry
from m4.materials import build_materials
from prop_kit.bake import output
from weapon_kit.bake import Workshop

ROOT = Path(__file__).resolve().parents[3]


TEXELS = {'Colt lower': 1.9, 'Colt upper': 1.2, 'MaTech open': 3, 'MaTech aperture stalk': 2.5, 'MaTech': 1.5, 'Upper receiver': 1.2, 'Charging handle stem': .4,
          'Charging': 1.3, 'Selector': 1.4, 'RIS II structural': .35, 'RIS II': .9, 'USGI': .8, 'FH556RC': .8, 'Forward barrel': .6, 'SOCOM': .4, 'M203': .4,
          'SOPMOD rubber': .7, 'Buffer extension': .4, 'Bolt carrier': .7, 'Chamber': .6, 'Low-profile': .7, 'LMT rear brace': .6}


def build(out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.render.fps = 120

    shop = Workshop('M4A1', out / 'textures', apart=('magazine', 'magazine_spare', 'magazine_round', 'magazine_spare_round',
                    'bolt', 'bolt_head', 'charging_handle', 'dust_cover', 'spent_case', 'IRON_sights', 'IRON_sights_removed',
                    'MUZZLE_device', 'MUZZLE_device_removed'), density=TEXELS)
    asset, parts, parents = build_geometry(shop, build_materials(shop))
    shop.run(asset)
    clips, controls = author_actions(ROOT, asset, parts)
    scene['clips'] = json.dumps(clips)
    notes = bpy.data.texts.new('START HERE')
    notes.write(
        'M4A1 BLOCK II / REMOVABLE IRONS / GAME ART\n'
        'Generated preview. Edit tools/blender/m4/, not this file.\n'
        'Reference-backed visual reconstruction; not manufacturing geometry.\n'
        'Eight synchronized weapon/wrist/finger actions and shared review arm skins.\n'
        '120 fps; select the same NLA clip on all rig controls/arms.\n'
        'Packed original PBR maps. See adjacent README.md for limitations.\n'
    )
    select_clip('Idle')
    bpy.ops.object.select_all(action='DESELECT')
    rig = parts[0]
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.wm.save_as_mainfile(filepath=str(out / 'm4a1-block-ii.blend'))
    prepare_export_actions([*parts, *controls], clips)
    stats = export_asset(out, asset, parents, clips)
    manifest = {
        'asset': 'M4A1 Block II | RIS II FSP / MaTech / FH556RC / LMT SOPMOD',
        'units': 'metres', 'clips': clips, 'stats': stats, 'measured': glb.measure(out / 'm4a1-block-ii.glb'), 'textureResolution': 2048,
        'source': 'tools/blender/m4/build.py + tools/blender/m4/ + hand-reference.json',
        'notes': [
            'Generated from Python; blend, GLB, maps and manifest are products.',
            'Visual reconstruction, not manufacturing geometry or a scan.',
            'See README.md for unknown datums and the FH556RC unit conflict.',
            'Weapon/wrist/finger trajectories are Blender-authored; shared runtime skins/IK and existing reactive recoil remain.',
            'Native Actions export: 120 Hz LINEAR motion, STEP visibility, exact clip endpoints; no GLB rewriting.',
        ],
    }
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print('M4_EXPORT_COMPLETE', json.dumps(stats))


if __name__ == '__main__':
    build(output(ROOT / '.cache/blender/weapons/m4a1-block-ii'))
