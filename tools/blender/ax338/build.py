"""Early AX338 game art from Python; Blender 5.3.1.
blender -b -t 4 --python-exit-code 1 --python tools/blender/ax338/build.py
Optional: -- --output /absolute/directory --render --quick
Declared read-only calibration/review inputs and edit map: asset README.md.
"""
import argparse
import json
import math
import sys
from pathlib import Path
import bpy
import numpy as np
from mathutils import Matrix, Vector

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import glb
from review_hands import without_review_hands
from ax338.actions import author_actions
from ax338.geometry import BORE, BUTT, CROWN, FACE, FRONT_SIGHT, GRIP_ROWS, KNOB, LOWER_RAIL, MUZZLE, PAD_BACK, RAIL_TOP, REAR_SIGHT, SIDE_RAIL, SIGHT_Y, SLOT_ONE, TRIGGER, build_geometry
from sampled_actions import prepare_export_actions
from reflectance import STEEL
from weapon_kit.bake import Workshop, join, spares
from weapon_kit.detail import Detail
from weapon_kit.finishes import BLACK, CUT, NYLON, bright as polished, cartridge, coated, moulded, rubber as rubbered, sight as matte
from weapon_kit.solids import C

EARTH = (.195, .125, .042)
PORT, CROWN_GAS = (22, 80, 78), (0, 866, 75)    # soot sources in asset millimetres
FINISHES = {
    'earth': lambda inks: moulded(EARTH, .58, grain=.45, wear=.2, dust=.3, inks=inks),
    'black': lambda inks: coated(BLACK, .46, dust=.14, inks=inks, knocks=[((0, 130, -4), 34, .5)]),
    'polymer': lambda inks: moulded(NYLON, .60, inks=inks),
    'steel': lambda inks: coated((.0155, .0163, .0172), .47, STEEL, grain=.6, bare=.28, thin=1.6, dust=.14,
                                 inks=inks, soot=[(PORT, 30, .3), (CROWN_GAS, 60, .7)]),
    'magazine': lambda inks: coated(BLACK, .42, STEEL, scuff=.5, grain=.4, bare=.28, thin=1.6, dust=.14, edge=.3, inks=inks,
                                    knocks=[((0, 125, -41), 26, .6), ((0, 25, -41), 26, .6)]),
    'sight': lambda inks: matte(),
    'bright': lambda inks: polished((.21, .208, .205), .32, inks=inks, soot=[(PORT, 24, .3)]),
    'rubber': lambda inks: rubbered(),
    'brass': lambda inks: cartridge(),
}


TEXELS = {'Rear aperture': 2.4, 'Front sight': .8, 'Steel flat': 1.35, 'Bolt ': 1.35, 'Cocking': 1.3, 'Safety': 1.3, 'Cheekpiece': 1.2, 'Dark Earth': 1.1, 'Action tang': 1.2,
          '27 inch': .55, 'Octagonal': .9, 'Butt spacer': .7, 'Rubber butt': .7, 'Rear support': .7, 'Foregrip rail': .6, 'Chassis spine': .3, 'Hinge': 1}


def detail(d):
    """What only the bake sees; millimetres like the shapes."""
    mm = lambda *points: [tuple(v * .001 for v in p) for p in points]
    at = lambda *point: mm(point)[0]
    line = lambda name, side, off, a, b, width, depth, **more: d.slot(name, side, off * .001, *mm(a, b), width * .001, depth, **more)
    pin = lambda name, side, off, point, r, kind='pin', **more: d.pin(name, side, off * .001, at(*point), r, kind, **more)
    action, stock, housing, insert = 'Steel flat-bottom action', 'Dark Earth stockside', 'Grip housing', 'Grip rubber insert'
    # Drive recesses, centred on each head's own outer face.
    drives = {'Chassis screw': (2.4, 'hex'), 'Grip screw': (2.4, 'hex'), 'Cheek lock': (2.6, 'hex')}
    for name, part in d.parts.items():
        if drive := drives.get(name.split('.')[0]):
            low, high = (Vector(pick(axis) for axis in zip(*(C.inverted() @ (part.matrix_world @ v.co) for v in part.data.vertices))) for pick in (min, max))
            side, middle = 1 if high.x > 0 else -1, (low + high) / 2
            d.screw(name, (high.x if side > 0 else low.x, middle.y, middle.z), (side, 0, 0), *drive)
    d.screw('Cheek lock', at(23.6, 48.5, 225), (1, 0, 0), 10, 'slot')
    for side in (-1, 1):
        start = -152 if side < 0 else -140
        d.text(action, 'ACCURACY INTERNATIONAL', side, .0205, at(start - 40 * (side > 0) + 4, 79), .0021, 'sans', color=CUT, depth=-1.5)
        d.text(action, 'AX338  .338 LM', side, .0205, at(start - 40 * (side > 0) + 4, 74.6), .0021, 'sans', color=CUT, depth=-1.5)
        pin(action, side, 20.5, (-134, 80), 1.6)
        pin(action, side, 20.5, (-188, 63), 2, 'hex')
        # Moulded blanks, the stock's hand channel, and the parting line of its foot.
        for z, r in ((248.5, 4), (202, 5)):
            d.stamp(stock, at(side * 21, 43, z), (side, 0, 0), (0, 1, 0), [(r * math.cos(a * math.tau / 32), r * math.sin(a * math.tau / 32)) for a in range(32)], .5, raised=True, round=.3)
        d.stamp(housing, at(side * 19.6, 43, 80), (side, 0, 0), (0, 1, 0), [(5 * math.cos(a * math.tau / 32), 5 * math.sin(a * math.tau / 32)) for a in range(32)], .5, raised=True, round=.3)
        line(stock, side, 21, (201, 20.5), (264, 20.5), 20, 1.3, round=.95)
        line(stock, side, 21, (284, -55.6), (330, -55.6), .8, .5)
        # Slits that let the grip insert flex.
        for i, (y, z) in enumerate(((-4, 96), (-19, 104.5), (-34, 113), (-50, 120))):
            line(insert, side, 17, (z - 13, y - 1), (z + 6, y + 1.2), 1.7, 1.5, round=.5)
        # Magazine: one pressed rib up each wall, and the cheekpiece's two halves.
        line('Magazine steel body', side, 17, (-94.5, 40), (-94.5, -28), 4.4, 1.2, round=.5)
        line('Cheekpiece', side, 21.6, (179, 82), (318, 82), .8, .6)
        line('Tube carrier', side, 22, (-152, 57.4), (-277, 57.4), .7, .35)
    d.bands('Bolt head', at(0, BORE, -119.5), 11, 1.2, .6, count=2, pitch=3.6)
    d.rows('Safety catch', at(15.4, 75, 30), (1, 0, 0), (0, 1, 0), 6, 2.0, (.9, 7), .5, step=(0, 0, 1))
    d.bands('Bolt knob', at(*KNOB), 11.8, 1.0, .5, axis=(1, 0, 0))
    # The brake clamps onto the barrel; its nose is threaded for a suppressor.
    d.screw('Brake clamp', at(13.8, 63.6, -820), (1, 0, 0), 3.4, 'hex')
    d.slot('Brake clamp', 1, .0138, at(-834, 69.4), at(-805, 69.4), .0011, .9)
    d.bands('Factory brake', at(0, BORE, -889.6), 10.8, .6, .4, count=8, pitch=1.5)
    d.flutes('Rear support pad', at(0, -89.6, 295.5), 14.6, 24, (1.6, 9), .8, axis=(0, 1, 0))
    d.bands('Rear support stem', at(0, -78, 295.5), 5.4, .7, .4, count=6, pitch=1.6, axis=(0, 1, 0))
    d.bands('Cheek riser screw', at(0, 68, 231.5), 2.8, .6, .35, count=8, pitch=1.5, axis=(0, 1, 0))
    # Each rib gap follows the pad's hollow back.
    for y in range(-46, 50, 6):
        z = float(np.interp(-y, [-p[1] for p in PAD_BACK], [p[0] for p in PAD_BACK]))
        d.rows('Rubber butt pad', at(0, y, z), (0, 0, 1), (0, 1, 0), 1, 0, (38, 2.2), 1.4, round=.5)
    d.rows('Magazine latch', at(0, -12, -16.6), (0, .27, 1), (0, 1, -.27), 7, 2.0, (8, .9), .5, step=(0, 1, -.27))
    for z in (-171, -263):
        d.screw('Tan forend cover', at(0, 16 + 11.4 * (-z - 145) / 137, z), (0, -1, 0), 4.6, 'hex')


def build(output,render=False,quick=False):
    OUT=output
    OUT.mkdir(parents=True,exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene;scene.render.fps=120;scene.unit_settings.system='METRIC'
    asset=bpy.data.collections.new('AX338 | authored components');scene.collection.children.link(asset)
    def xyz(v):return C@Vector(v)
    def empty(name,loc=(0,0,0),parent=None):
        """A pivot or socket at a millimetre position."""
        o=bpy.data.objects.new(name,None);asset.objects.link(o);o.location=xyz(loc)*.001;o.parent=parent;o.empty_display_size=.01;bpy.context.view_layer.update();return o
    rig=empty('AX338_RIG')
    pivots={'bolt':(0,BORE,0),'trigger':TRIGGER}
    rigid={name:empty(name,pivots.get(name,(0,0,0)),rig) for name in ('receiver','handguard','stock','IRON_sights','MUZZLE_device','MUZZLE_device_removed','bolt','trigger','magazine','magazine_spare')}
    body,hg,stock,irons,muzzle_device,muzzle_adapter,bolt,trigger,mag,spare=rigid.values()
    mag_rounds=empty('magazine_round',parent=mag);spare_rounds=empty('magazine_spare_round',parent=spare)
    shop=Workshop('AX338',OUT/'textures',apart=('magazine','magazine_spare','magazine_round','magazine_spare_round','bolt','IRON_sights','MUZZLE_device','MUZZLE_device_removed'),density=TEXELS)
    mats={name:shop.finish(name,make) for name,make in FINISHES.items()}
    mounts={'MOUNT_foregrip':empty('MOUNT_foregrip',(0,LOWER_RAIL,-386),hg),'MOUNT_rail':empty('MOUNT_rail',(SIDE_RAIL,BORE,-455),rig)}
    # The laser hangs below its seat: +Z points into this side rail.
    mounts['MOUNT_rail'].rotation_euler.y=-math.pi/2;bpy.context.view_layer.update()
    build_geometry(asset,{**rigid,**mounts,'magazine_round':mag_rounds},mats)
    # The replacement is the same magazine.
    spares(asset,{mag:spare,mag_rounds:spare_rounds})
    for name,pos in [('SOCKET_muzzle',(0,BORE,MUZZLE)),('SOCKET_ejection',(27,80,-80)),('SOCKET_sight',(0,SIGHT_Y,REAR_SIGHT)),('SOCKET_magazine',(0,60,-79)),
                     ('MOUNT_optic',(0,RAIL_TOP,SLOT_ONE)),('MOUNT_muzzle',(0,BORE,CROWN))]:empty(name,pos,rig)

    detail(Detail(shop,asset,xyz,(1,0,0),(0,0,1),(0,1,0)))
    shop.run(asset)
    # Keep editable component meshes in the source. Runtime consolidation does not
    # export review arms, and never changes the source file after this save.
    clips,controls=author_actions(ROOT,asset,rig,[rig,bolt,trigger,mag,spare],mag,spare,bolt,trigger)
    for o in bpy.data.objects:
        if o.animation_data:
            o.animation_data.action=None
            for t in o.animation_data.nla_tracks:t.mute=t.name!='Idle'
    scene.frame_set(0);bpy.context.view_layer.update()
    scene.world=bpy.data.worlds.new('AX338 studio');scene.world.use_nodes=True;scene.world.node_tree.nodes['Background'].inputs[0].default_value=(.24,.27,.32,1);scene.world.node_tree.nodes['Background'].inputs[1].default_value=.45
    for name,loc,power,size in [('key',(1.2,1.7,.7),180,2),('fill',(-1,.8,-.6),110,2),('rim',(0,.4,-1.2),140,1.5)]:
        d=bpy.data.lights.new(name,'AREA');d.energy=power;d.shape='DISK';d.size=size;o=bpy.data.objects.new(name,d);scene.collection.objects.link(o);o.location=xyz(loc);o.rotation_euler=(xyz((0,.04,-.245))-o.location).to_track_quat('-Z','Y').to_euler()
    for name,direction in [('hero',(1,.35,1)),('left',(-1,0,0)),('right',(1,0,0)),('top',(0,1,.02))]:
        d=bpy.data.cameras.new(name);o=bpy.data.objects.new(name,d);scene.collection.objects.link(o)
        center=xyz((0,.035,-.245));rotation=xyz(direction).to_track_quat('Z','Y');o.rotation_euler=rotation.to_euler();o.location=center+rotation@Vector((0,0,2));d.type='ORTHO';d.ortho_scale=1.40
        if name=='hero':scene.camera=o
    scene.render.engine='BLENDER_EEVEE';scene.eevee.taa_render_samples=12 if quick else 48;scene.eevee.use_raytracing=False
    scene.render.resolution_x=800 if quick else 1600;scene.render.resolution_y=450 if quick else 900;scene.render.resolution_percentage=100;scene.render.film_transparent=True;scene.view_settings.view_transform='AgX'
    scene['clips']=json.dumps(clips)
    bpy.data.texts.new('START HERE').write('EARLY AX338 / REMOVABLE RAIL IRONS / GENERATED REVIEW PREVIEW\nEdit tools/blender/ax338/, not this product.\nNot a scan or manufacturer CAD. Read-only inputs, edit map and fidelity limits: asset README.md.\nNine weapon/wrist/finger NLA clips; shared review skins are not exported.\nSelect matching NLA tracks on all controls and review arms. 120 fps.\nGeometry remains separate editable components; runtime export joins copies.\nRegeneration overwrites manual edits; no saved-weapon input or automatic hand refit.\n')
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'ax338.blend'),compress=True)
    if render:
        (OUT/'renders').mkdir(exist_ok=True)
        for camera in [o for o in scene.objects if o.type=='CAMERA']:
            scene.camera=camera;scene.render.filepath=str(OUT/'renders'/(camera.name+'.png'));bpy.ops.render.render(write_still=True)
    for o in bpy.data.objects:
        if o.animation_data:
            for t in o.animation_data.nla_tracks:t.mute=True
    scene.frame_set(0);mag.scale=(1,1,1);spare.scale=(1,1,1);bpy.context.view_layer.update()
    # Geometry-derived component envelopes survive material consolidation. Using
    # one steel primitive's AABB would fill empty space between body/ribs/feed lips.
    contact_boxes=[];inverse=mag.matrix_world.inverted()
    for o in asset.objects:
        if o.type!='MESH' or o.parent!=mag:continue
        points=[C.inverted()@(inverse@(o.matrix_world@v.co)) for v in o.data.vertices]
        contact_boxes.append({'part':o.name,'min':[round(min(p[i] for p in points),8) for i in range(3)],'max':[round(max(p[i] for p in points),8) for i in range(3)]})
    # Consolidation operates after source save and only on runtime geometry.
    for parent in (body,hg,stock,irons,muzzle_device,muzzle_adapter,bolt,trigger,mag,spare,mag_rounds,spare_rounds):
        join([o for o in asset.objects if o.type=='MESH' and o.parent==parent],parent.name+'_mesh')
    prepare_export_actions([rig,bolt,trigger,mag,spare]+controls,clips,step_constant=True)
    # Retain ordinary per-parent meshes: only bolt/trigger move independently.
    # Removable irons and magazines retain independent assembly ownership.
    bpy.ops.object.select_all(action='DESELECT')
    for o in asset.objects:o.select_set(True)
    bpy.context.view_layer.objects.active=rig
    with without_review_hands():
        bpy.ops.export_scene.gltf(filepath=str(OUT/'ax338.glb'),export_format='GLB',use_selection=True,export_animations=True,export_animation_mode='ACTIONS',export_merge_animation='NLA_TRACK',export_frame_range=False,export_force_sampling=False,export_optimize_animation_keep_anim_object=True,export_sampling_interpolation_fallback='LINEAR',export_tangents=True,export_extras=True,export_yup=True,export_cameras=False,export_lights=False)
    doc,binary=glb.read(OUT/'ax338.glb');glb.check_clips(doc,binary,clips)
    stats=glb.summary(OUT/'ax338.glb',doc)
    manifest={'asset':'Early AX338 / Dark Earth furniture / factory brake / removable rail irons / no optional attachments','units':'metres','clips':clips,'stats':stats,'textureResolution':shop.size[0],'contactGeometry':{'magazine':contact_boxes,'pistolGripSections':[[round(v*.001,6) for v in (y,(back+front)/2,half,(back-front)/2)] for y,back,front,half in GRIP_ROWS]},'dimensions':{'barrel':.6858,'overall':1.250,'barrelFace':FACE*.001,'barrelCrown':CROWN*.001,'muzzle':MUZZLE*.001,'butt':BUTT*.001,'ironSightRadius':(REAR_SIGHT-FRONT_SIGHT)*.001,'ironSightHeight':SIGHT_Y*.001,'magazineHeight':.0998},'source':'tools/blender/ax338/build.py + tools/blender/ax338/geometry.py + tools/blender/ax338/actions.py; calibration stage: tools/blender/ax338/hand-reference.ts'}
    (OUT/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    assert stats['triangles']<40000 and stats['primitives']==12 and stats['materials']==1 and stats['images']==3,stats
    print('AX338 export:',json.dumps(stats))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,default=ROOT/'.cache/blender/weapons/ax338')
    parser.add_argument('--render',action='store_true')
    parser.add_argument('--quick',action='store_true',help='Only reduce preview resolution/samples')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    build(args.output.resolve(),args.render,args.quick)


if __name__=='__main__':
    main()
