"""Source-first FN EVOLYS 7.62 game art. Blender 5.3.1; no old weapon inputs.
blender -b -t 2 --python-exit-code 1 --python tools/blender/evolys/build.py
Optional: -- --output /absolute/directory --render --quick
Reference/photo-inferred datums and regeneration caveats: asset README.md.
"""
import argparse
import json
import math
import sys
from pathlib import Path
import bpy
from mathutils import Matrix, Vector

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import glb
import picatinny
from prop_kit.finishes import cloth
from prop_kit.shapes import circle
from reflectance import STEEL
from review_hands import without_review_hands
from evolys.actions import author_actions
from evolys.export import prepare_export_actions
from evolys.geometry import C, CROWN, FACE, FEED, HINGE, LOWER_RAIL, MUZZLE, RAIL_TOP, SLOT_ONE, STOCK, build_geometry
from weapon_kit.bake import Workshop, join, spares
from weapon_kit.detail import Detail
from weapon_kit.shapes import eased
from weapon_kit.finishes import NYLON, bright as polished, cartridge, coated, copper as jacket, moulded, phosphate, rubber as rubbered, sight as matte

# FN's own studio photograph is paler than show-floor ones; this sits between them.
TAN, EARTH, CANVAS = (.248, .179, .098), (.165, .118, .070), (.170, .122, .064)
NICKEL, WHITE = (.128, .124, .113), (.62, .62, .58)
PORT, MOUTH, CROWN_GAS = (24, 97, 62), (-40, 100, 85), (0, 575, 75)    # soot sources in asset millimetres
FINISHES = {
    'tan': lambda inks: coated(TAN, .50, grain=.4, thin=1.2, dust=.22, inks=inks, soot=[(PORT, 26, .35), (MOUTH, 36, .3)],
                               knocks=[((0, 400, 130), 30, .4)]),
    'black': lambda inks: moulded(NYLON, .60, inks=inks),
    'steel': lambda inks: phosphate(.48, .7, [(CROWN_GAS, 46, .7)], inks),
    'sight': lambda inks: matte(),
    'bright': lambda inks: polished((.46, .455, .45), .30, inks=inks, soot=[(PORT, 26, .4)]),
    'rubber': lambda inks: rubbered(),
    'canvas': lambda inks: cloth(CANVAS, 3.4, .35),
    'webbing': lambda inks: cloth(tuple(c * .55 for c in CANVAS), 2.8, .25, 'webbing'),
    'brass': lambda inks: cartridge(),
    'copper': lambda inks: jacket(),
    'earth': lambda inks: moulded(EARTH, .56, inks=inks),
    'nickel': lambda inks: coated(NICKEL, .38, STEEL, grain=.4, thin=1.2, dust=.14, inks=inks),
}


TEXELS = {'Rear aperture': 2.6, 'Rear plate': 1.9, 'Receiver body': 1.25, 'Feed cover': 1.3, 'Cover': 1.3, 'Rail tooth': 1.15, '406 mm': .5,
          'Pouch fabric': .6, 'Pouch': .7, 'Butt': .7, 'Stock': .7, 'Cheek': .8, 'Foregrip rail': .7, 'Under rail': .5,
          'Short stroke': .4, 'Feed': .6, 'Port dark': .3, 'Window dark': .3, 'Belt': .8, 'Disintegrating': .7, 'Link': .6}


def detail(d):
    """What only the bake sees; millimetres like the shapes."""
    mm = lambda *points: [tuple(v * .001 for v in p) for p in points]
    receiver, web = 'Receiver body', 'Stock frame'
    line = lambda name, side, off, a, b, width, depth, **more: d.slot(name, side, off * .001, *mm(a, b), width * .001, depth, **more)
    wall = lambda name, side, off, points, depth, **more: d.wall(name, side, off * .001, mm(*points), depth, **more)
    pin = lambda name, side, off, point, r, kind, **more: d.pin(name, side, off * .001, mm(point)[0], r, kind, **more)
    at = lambda *point: mm(point)[0]
    # Socket heads.
    parts = lambda name: sorted(key for key in d.parts if key.split('.')[0] == name)
    for names, side, off, spots in (
            ('Cross bolt', -1, 25.8, [(-27, 64), (78, 64)]), ('Hinge lug screw', -1, 29.6, [(-193.5, 60)]), ('Hinge lug bolt', -1, 27.2, [(-217, 97.5)]),
            ('Window screw', 1, 28, [(-106, 107.3), (-56.5, 107.3)]), ('Rail screw', 1, 26.6, [(82, 96), (14, 96), (-52, 96), (-120, 96)]),
            ('Side mount screw', 1, 29, [(z, y) for z in (-72.5, -132.5) for y in (22, 37)])):
        for name, spot in zip(parts(names), spots, strict=True):
            d.screw(name, at(side * off, spot[1], spot[0]), (side, 0, 0), 1.9, 'torx')
    for z in (-28, -42):
        pin('Case deflector', 1, 31.5, (z, 62.6), 2.4, 'torx')
    # Receiver: the blind disc, the parting lines of the side plate and the maker's marks.
    disc = [(-29 + 8.6 * math.cos(a), 104 + 8.6 * math.sin(a)) for a in (math.tau * i / 40 for i in range(40))]
    wall(receiver, -1, 21, disc, .6, raised=True, round=.3)
    line(receiver, -1, 21, (-230, 116.6), (-61, 116.6), .8, .4)
    line(receiver, -1, 21, (-49, 116.6), (81, 116.6), .8, .4)
    line(receiver, 1, 21, (-112, 116.6), (103, 116.6), .8, .4)
    line(receiver, 1, 21, (-40, 98), (103, 98), .7, .35)
    for i, label in enumerate(('FN HERSTAL BELGIUM', 'FN EVOLYS', 'Cal. 7.62x51', 'SN 7004182')):
        d.text(receiver, label, -1, .021, at(-7, 113 - i * 4.7), .0027, 'sans', color=WHITE, depth=-.5)
    d.roundel(receiver, 'FN', -1, .021, at(43, 103.4), .0066, color=WHITE, depth=-.5)
    d.pin('Folding handle land', 1, .0265, at(-209, 99), 1.5, 'pin')
    for z in (-182, -198):
        d.screw('Handle stop shelf', at(31, 71.5, z), (0, -1, 0), 1.6, 'pin')
    line('Belt cradle', -1, 48, (-150, 34), (-150, 50), 1, .4)
    # Safe, single and automatic marks round each selector.
    for side in (-1, 1):
        for i, label in enumerate('S1A'):
            a = math.radians(-135 + 45 * i)
            d.text('Lower trigger module', label, side, .0198, at(20 + 13 * math.cos(a), 30 + 13 * math.sin(a)), .0024, 'sans', align='CENTER', depth=-.5)
        d.screw('Selector drum' if side < 0 else 'Selector drum.001', at(side * 28.6, 32, 20), (side, 0, 0), 2.2, 'pin')
        line('Lower trigger module', side, 19.8, (-26, 13.2), (60, 13.2), .8, .4)
        # Grip: a moulded side panel and a ribbed backstrap.
        panel = eased([(33, -22), (46, -15.5), (52.5, -17), (80, -66), (79, -72), (62, -77.5), (56, -76), (34, -28)], 3, True)
        wall('Sculpted grip', side, 17.2, panel, .5, round=.3)
        # Handguard skin and M-LOK lead-ins.
        line('Truss handguard', side, 15.8, (-374, 34.2), (-233, 34.2), .9, .4)
        line('Hand cover pad' if side < 0 else 'Hand cover pad.001', side, 27.6, (-340, 47), (-257, 47), 1.0, .4)
        # Stock: strut channels, the riser's parting line and the lever pins.
        s = STOCK
        line(web, side, 11.5, (232 + s, 30), (294 + s, -11), 4.2, 1.0, round=.5)
        line('Stock carrier', side, 19.5, (224 + s, 70), (264 + s, 70), 3.4, .7, round=.4)
        line('Cheek riser', side, 22.4, (182 + s, 74.6), (305 + s, 74.6), .7, .35)
        pin('Stock lever', side, 8, (225.6 + s, 51.6), 2.2, 'torx')
        pin('Stock lever', side, 8, (242 + s, 50.6), 2.0, 'pin')
        pin('Stock latch housing', side, 13, (173 + s, 48), 1.2, 'pin')
    d.rows('Sculpted grip', at(0, -43, 72.3), (0, .52, .855), (0, -.855, .52), 27, 2.1, (18, .9), .6, step=(0, -.855, .52))
    d.rows('Stock latch housing', at(0, 35.6, 213 + STOCK), (0, -.82, -.58), (0, -.58, .82), 9, 2.2, (18, 1.1), .6, step=(0, -.58, .82))
    d.rows('Butt pad', at(0, 32, 322.3 + STOCK), (0, 0, 1), (0, 1, 0), 20, 4.8, (25, 1.6), .9, step=(0, 1, 0), round=.4)
    # Feed cover: the lift-out belt gate and the moulded flank step.
    gate = [(-112, 66), (-112, 78.5), (-108.5, 82), (-74.5, 82), (-71, 78.5), (-71, 66)]
    for a, b in zip(gate, gate[1:]):
        line('Feed cover', -1, 47.6, a, b, .9, .6)
    d.rows('Cover latch housing', at(-43.5, 107, -48), (0, 1, 0), (1, 0, 0), 5, 2.2, (4, 1), .4)
    # Barrel group and turned controls.
    d.screw('Regulator knob', at(0, 45.5, -443.5), (0, 0, -1), 3.4, 'slot')
    for z, count in ((-568, 3), (-544, 5)):
        d.bands('Flash hider', at(0, 75, z), 9.9, 1.3, .6, count=count, pitch=2.9)
    d.flutes('Flash hider', at(0, 75, -528), 11.2, 6, (8.4, 7.5), .7)
    d.flutes('Receiver castle nut', at(0, 75, 125), 15.2, 6, (4, 5), .8)
    d.bands('Gas block', at(0, 75, -408), 12.4, .8, .4)
    d.bands('Charging pull knob', at(60, 84.5, -172), 9, .9, .5, count=2, pitch=2.6, axis=(1, 0, 0))
    d.screw('Charging slider', at(27.4, 84.2, -140), (1, 0, 0), 1.6, 'pin')
    d.screw('Charging slider', at(27.4, 84.2, -122.5), (1, 0, 0), 2.6, 'slot')
    d.rows('Curved trigger', at(0, -8, -30.2), (0, .5, -.86), (0, .86, .5), 3, 1.6, (.6, 13), .3)
    for name in ('Iron hinge drum', 'Iron hinge drum.001', 'Iron hinge drum.002', 'Iron hinge drum.003'):
        side = 1 if d.parts[name].data.vertices[0].co.x > 0 else -1
        z = 74.85 + 2.4 if name in ('Iron hinge drum', 'Iron hinge drum.001') else -357.3 - 2.4
        d.screw(name, at(side * 11, 138.82, z), (side, 0, 0), 3, 'hex')
    # Pouch: buttons onto the lid's frame, a zip round the base.
    for z, face in ((FEED - 40, -1), (FEED + 44, 1)):
        for x, y in ((-62, -9), (-22, -9), (15, -9), (40, -23.5), (66, -44)):
            d.stamp('Pouch fabric body', at(x, y, z), (0, 0, face), (0, 1, 0), circle(4.2, 20), .8, raised=True, finish='black', round=.5)
        d.rows('Pouch zip', at(0, -98, z + face * 1.2), (0, 0, face), (0, 1, 0), 66, 2.2, (1.2, 3.6), .5, raised=True)
    for z in (-132, -75):
        wall('Pouch fabric body', -1, 77.2, [(z + 4.2 * math.cos(a), -9 + 4.2 * math.sin(a)) for a in (math.tau * i / 20 for i in range(20))], .8, raised=True, finish='black', round=.4)
    d.rows('Pouch zip', at(-78.6, -98, -103.5), (-1, 0, 0), (0, 1, 0), 32, 2.2, (1.2, 3.6), .5, raised=True)


def build(output, render=False, quick=False):
    OUT=output
    OUT.mkdir(parents=True,exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene;scene.render.fps=120;scene.unit_settings.system='METRIC'
    def xyz(v):return C@Vector(v)
    asset=bpy.data.collections.new('EVOLYS | authored components');scene.collection.children.link(asset)
    def active(o):
        bpy.ops.object.select_all(action='DESELECT');o.select_set(True);bpy.context.view_layer.objects.active=o

    def empty(name,loc=(0,0,0),parent=None):
        """A pivot or socket at a millimetre position."""
        o=bpy.data.objects.new(name,None);asset.objects.link(o);o.location=xyz(loc)*.001;o.parent=parent;o.empty_display_size=.01;bpy.context.view_layer.update();return o
    rig=empty('EVOLYS_RIG')
    pivots={'feed_cover':HINGE,'trigger':(0,3,-20)}
    rigid={name:empty(name,pivots.get(name,(0,0,0)),rig) for name in ('receiver','handguard','stock','IRON_sights','MUZZLE_device','MUZZLE_device_removed',
                                                                     'feed_cover','charging_handle','bolt','trigger','pouch','pouch_spare')}
    body,hg,stock,irons,device,adapter,cover,charging,bolt,trigger,pouch,spare=rigid.values()
    adapter.hide_render=True;adapter.hide_viewport=True
    data=bpy.data.armatures.new('Belt bones');belt=bpy.data.objects.new('belt_rig',data);asset.objects.link(belt);belt.parent=rig
    shop=Workshop('EVOLYS',OUT/'textures',apart=('feed_cover','charging_handle','bolt','pouch','pouch_spare','belt_rig','IRON_sights','MUZZLE_device','MUZZLE_device_removed'),density=TEXELS)
    mats={name:shop.finish(name,make) for name,make in FINISHES.items()}
    round_parts,tab=build_geometry(asset,{**rigid,'belt_rig':belt},mats)
    sight_y,rear_z,front_z=RAIL_TOP+26,105-3*10.05,105-46*10.05
    empty('SOCKET_front_post',(0,sight_y,front_z),rig)
    # Rearward whole-groove seat; optics supply their own riser/base and sight.
    empty('MOUNT_optic',(0,RAIL_TOP,SLOT_ONE+6000*picatinny.PITCH),rig)
    # Shared rail modules: grips underneath, lights and lasers on the charging side.
    empty('MOUNT_foregrip',(0,LOWER_RAIL,-363.725),hg)
    empty('MOUNT_rail',(34,LOWER_RAIL+65,-373.725),hg).rotation_euler.y=-math.pi/2
    empty('MOUNT_muzzle',(0,75,CROWN),rig)
    # The replacement is the same pouch.
    spares(asset,{pouch:spare})
    # Eight rigidly weighted rounds and links in one skinned mesh.
    # Each Fire clip translates each bone by one 12.7 mm pitch along the feed curve.
    active(belt);bpy.ops.object.mode_set(mode='EDIT')
    def belt_pos(index):
        # Arc-length parameterized: diagonal entry, smooth 25 mm-radius turn,
        # then vertical through the real lid slot. Exactly one pitch per shot;
        # the hidden lower tail must not continue off the pouch's left edge.
        distance=index*.0127;diagonal=3*.0127;radius=.025;arc=radius*math.pi/4
        if distance<=diagonal:
            return (-.025-distance*2**-.5,.073-distance*2**-.5,FEED*.001)
        x=-.025-diagonal*2**-.5;y=.073-diagonal*2**-.5
        angle=min((distance-diagonal)/radius,math.pi/4)
        x-=radius*(math.cos(math.pi/4-angle)-math.cos(math.pi/4))
        y-=radius*(math.sin(math.pi/4)-math.sin(math.pi/4-angle))
        if distance>diagonal+arc:y-=distance-diagonal-arc
        return (x,y,FEED*.001)
    for i in range(8):
        b=data.edit_bones.new('belt_'+str(i));b.head=xyz(belt_pos(i));b.tail=b.head+Vector((0,.012,0));b.use_deform=True
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.context.view_layer.update()
    # Every round shares the first one's meshes, so they also share their bake.
    x0,y0,z0=belt_pos(0)
    belt_meshes=[];home={o:o.location.copy() for o in round_parts};home[tab]=Vector()
    for i,bone in enumerate(data.bones):
        x,y,z=belt_pos(i);direction=(Vector(belt_pos(i+.01))-Vector((x,y,z))).normalized()
        for template,loc in [(part,(x-x0,y-y0,z-z0)) for part in round_parts]+[(tab,(x+direction.x*.006,y+direction.y*.006,z+.005))]:
            o=template
            if i:
                o=template.copy();asset.objects.link(o)
            o.location=home[template]+xyz(loc)
            if template==tab:o.rotation_euler=(C@Matrix.Rotation(math.atan2(direction.y,direction.x),3,'Z')@C.inverted()).to_euler()
            belt_meshes.append((o,bone.name))
    detail(Detail(shop,asset,xyz,(1,0,0),(0,0,1),(0,1,0)))
    shop.run(asset)
    for o,bone_name in belt_meshes:
        o.data=o.data.copy()
        o.vertex_groups.new(name=bone_name).add(list(range(len(o.data.vertices))),1,'REPLACE')
    belt_mesh=join([o for o,_ in belt_meshes],'belt_mesh')
    mod=belt_mesh.modifiers.new('Rigid linked belt','ARMATURE');mod.object=belt
    for name,pos,parent in [('SOCKET_muzzle',(0,75,MUZZLE),rig),('SOCKET_ejection',(31,62,-97),rig),('SOCKET_sight',(0,sight_y,rear_z),rig),('SOCKET_pouch',(0,-50,FEED+2),rig)]:empty(name,pos,parent)
    bpy.context.view_layer.update()
    clips=author_actions(ROOT,asset,rig,[rig,cover,charging,bolt,trigger,pouch,spare],belt,belt_pos)
    for o in bpy.data.objects:
        if o.animation_data:
            o.animation_data.action=None
            for track in o.animation_data.nla_tracks:track.mute=track.name!='Idle'
    scene.frame_set(0);bpy.context.view_layer.update()
    # Studio lights/cameras are saved for editable source review, never exported.
    scene.world=bpy.data.worlds.new('EVOLYS studio');scene.world.use_nodes=True;scene.world.node_tree.nodes['Background'].inputs[0].default_value=(.24,.27,.32,1);scene.world.node_tree.nodes['Background'].inputs[1].default_value=.45
    for name,loc,power,size in [('key',(1.2,1.7,.7),180,2),('fill',(-1,.8,-.6),110,2),('rim',(0,.4,-1.2),140,1.5)]:
        d=bpy.data.lights.new(name,'AREA');d.energy=power;d.shape='DISK';d.size=size;o=bpy.data.objects.new(name,d);scene.collection.objects.link(o);o.location=xyz(loc);o.rotation_euler=(xyz((0,.04,-.1))-o.location).to_track_quat('-Z','Y').to_euler()
    for name,direction in [('hero',(1,.35,1)),('left',(-1,.03,0)),('right',(1,.03,0)),('top',(0,1,.02)),('feed_detail',(-1,.3,.4))]:
        d=bpy.data.cameras.new(name);o=bpy.data.objects.new(name,d);scene.collection.objects.link(o)
        center=xyz((0,.035,-.10));rotation=xyz(direction).to_track_quat('Z','Y');o.rotation_euler=rotation.to_euler();o.location=center+rotation@Vector((0,0,2))
        d.type='ORTHO';d.ortho_scale=1.12
        if name=='hero':scene.camera=o
    scene.render.engine='BLENDER_EEVEE';scene.eevee.taa_render_samples=48;scene.eevee.use_raytracing=False
    scene.render.resolution_x=1600;scene.render.resolution_y=900;scene.render.resolution_percentage=50 if quick else 100
    if quick:scene.eevee.taa_render_samples=12
    scene.render.film_transparent=True;scene.view_settings.view_transform='AgX'
    scene['clips']=json.dumps(clips)
    notes=bpy.data.texts.new('START HERE');notes.write('FN EVOLYS 7.62 / CURRENT STOCK / REMOVABLE IRONS / NO BIPOD\nOriginal game art, not a scan or certified CAD. Reference/photo caveats are in README.md.\nEight weapon/wrist/finger clips at 120 fps; belt_rig is a single batched skinned linked belt.\nShared review skins are not exported. Runtime ammunition controls belt-tail visibility.\nPacked original PBR maps. Select matching NLA tracks on every control and arm for review.\nGenerated preview: edit tools/blender/evolys/geometry.py, build.py and export.py; calibration and shared review arms are read-only inputs. Regeneration overwrites manual edits.\n')
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'fn-evolys-762.blend'))
    if render:
        (OUT/'renders').mkdir(exist_ok=True)
        for name in ('hero','left','right','top','feed_detail'):
            scene.camera=bpy.data.objects[name];scene.render.filepath=str(OUT/'renders'/(name+'.png'));bpy.ops.render.render(write_still=True)
    # Save the editable original actions first; prepare only the in-memory runtime copy.
    prepare_export_actions(asset, clips)
    # One mesh per assembly sharing a rigid transform, preserving all hinge nodes.
    for parent in (stock,irons,device,adapter,cover,charging,bolt,trigger,pouch,spare):
        join([o for o in asset.objects if o.type=='MESH' and o.parent==parent],parent.name+'_mesh')
    # The receiver and handguard never move against the rig, so they share one draw.
    join([o for o in asset.objects if o.type=='MESH' and o.parent in (body,hg)],'static_surfaces').parent=rig
    adapter.hide_viewport=False
    bpy.ops.object.select_all(action='DESELECT')
    for o in asset.objects:o.select_set(True)
    bpy.context.view_layer.objects.active=rig
    with without_review_hands():
        bpy.ops.export_scene.gltf(filepath=str(OUT/'fn-evolys-762.glb'),export_format='GLB',use_selection=True,export_animations=True,export_animation_mode='ACTIONS',export_anim_single_armature=False,export_merge_animation='NLA_TRACK',export_frame_range=False,export_force_sampling=False,export_optimize_animation_keep_anim_object=True,export_sampling_interpolation_fallback='LINEAR',export_tangents=True,export_extras=True,export_yup=True,export_cameras=False,export_lights=False)
    doc,binary=glb.read(OUT/'fn-evolys-762.glb');glb.check_clips(doc,binary,clips)
    stats=glb.summary(OUT/'fn-evolys-762.glb',doc)
    manifest={'asset':'FN EVOLYS 7.62 / revised stock / removable rail irons / 100-round pouch / no optic / no bipod','units':'metres','clips':clips,'stats':stats,'textureResolution':shop.size[0],'belt':{'rounds':8,'pitch':.0127,'fireDuration':60/700,'rig':'belt_rig'},'dimensions':{'barrel':.406,'retractedOverall':.948,'barrelFace':FACE*.001,'barrelCrown':CROWN*.001,'muzzle':MUZZLE*.001},'source':'tools/blender/evolys/build.py + tools/blender/evolys/geometry.py + tools/blender/evolys/export.py + tools/blender/evolys/actions.py + tools/blender/evolys/hand-reference.ts'}
    (OUT/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    assert stats['triangles']<36000 and stats['primitives']==12 and stats['materials']==1 and stats['images']==3,stats
    print('EVOLYS export:',json.dumps(stats))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,default=ROOT/'.cache/blender/weapons/fn-evolys-762')
    parser.add_argument('--render',action='store_true')
    parser.add_argument('--quick',action='store_true',help='Reduce preview resolution/samples only')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    build(args.output.resolve(),args.render,args.quick)


if __name__=='__main__':
    main()
