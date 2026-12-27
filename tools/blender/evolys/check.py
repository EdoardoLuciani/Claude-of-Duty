"""Independent saved-source geometry/animation/export checks, no regeneration.
blender -b .cache/blender/weapons/fn-evolys-762/fn-evolys-762.blend --python-exit-code 1 --python tools/blender/evolys/check.py
"""
import json
import math
import sys
from pathlib import Path
import bpy
from mathutils import Matrix, Vector, Quaternion
ROOT=Path(__file__).resolve().parents[3];OUT=ROOT/'.cache/blender/weapons/fn-evolys-762'
sys.path.insert(0,str(ROOT/'tools/blender'))
import attachment_source
from evolys.geometry import LOWER_RAIL, RAIL_TOP
manifest=json.loads((OUT/'manifest.json').read_text());scene=bpy.context.scene
C=Matrix(((1,0,0),(0,0,-1),(0,1,0)));CI=C.inverted()
asset=bpy.data.collections['EVOLYS | authored components']
def parts(parent):
    found=[o for o in asset.objects if o.type=='MESH' and o.parent.name==parent]
    assert found,(parent,'has no meshes');return found

def sample(name,time):
    for o in bpy.data.objects:
        if o.animation_data:
            o.animation_data.action=None
            for t in o.animation_data.nla_tracks:t.mute=t.name!=name
    scene.frame_set(int(time*120),subframe=time*120-int(time*120));bpy.context.view_layer.update()

sample('Idle',0);triangles=0
for o in asset.objects:
    if o.type!='MESH':continue
    assert len(o.data.vertices)>0 and len(o.data.polygons)>0,o.name
    assert o.data.uv_layers,o.name+' missing UVs'
    assert all(math.isfinite(x) for v in o.data.vertices for x in v.co),o.name
    o.data.calc_loop_triangles();unseen=o.data.attributes.get('unseen')
    triangles+=sum(not(unseen and unseen.data[t.polygon_index].value) for t in o.data.loop_triangles)
assert triangles==manifest['stats']['triangles'],(triangles,manifest['stats'])
for name in ('EVOLYS_color','EVOLYS_surface','EVOLYS_normal'):
    im=bpy.data.images[name];assert im.packed_file and tuple(im.size)==(2048,2048)
# Measure mesh boundaries, not just constants repeated in the manifest.
def points(objects):return [CI@(o.matrix_world@v.co) for o in objects for v in o.data.vertices]
def game_tree(objects):return attachment_source.surface(objects,CI.to_4x4())
all_points=points(o for o in asset.objects if o.type=='MESH' and o.parent.name not in ('pouch_spare','belt_rig'))
zlo=min(p.z for p in all_points);zhi=max(p.z for p in all_points)
assert abs((zhi-zlo)-.948)<.002,('948 mm retracted envelope',zhi-zlo)
# The 406 mm barrel must have actual rings at both measurement planes; the
# separate muzzle device is deliberately excluded from this length convention.
hg=parts('handguard');ps=points(hg)
for z in (manifest['dimensions']['barrelFace'],manifest['dimensions']['barrelCrown']):
    near=[p for p in ps if abs(p.z-z)<.00025 and abs(p.y-.075)<.009 and abs(p.x)<.009]
    assert len(near)>=8,('barrel endpoint not in geometry',z,len(near))
assert abs(manifest['dimensions']['barrelFace']-manifest['dimensions']['barrelCrown']-.406)<1e-8
# Cross-sections expose actual full-depth triangular vents; no dark decals.
import picatinny
bvh=game_tree(hg)
for z,y in [(-354,102),(-306,102),(-258,102),(-379,98),(-331,98),(-282,98)]:
    hit=bvh.ray_cast(Vector((-.06,y*.001,z*.001)),Vector((1,0,0)),.12);assert hit[0] is None,('closed handguard opening',z)
# Receiver stays below the rail; the separately removable irons own the axis.
rail_top=RAIL_TOP*.001
assert max(p.y for p in points(parts('receiver')))<=rail_top+1e-6,'receiver intrudes above the rail contact plane'
# The rear carrier/tube closes the upper pad joint and cheek-to-web seam.
stock_bvh=game_tree(parts('stock'))
for z,y in [(355.7,81.5),(348.7,65),(306.7,58.5),(291.7,58.5),(251.7,56),(232,62)]:
    assert stock_bvh.ray_cast(Vector((-.06,y*.001,z*.001)),Vector((1,0,0)),.12)[0] is not None,('daylight gap in stock carrier',z,y)
# The aim datum is the real rear bore and front post.
sight=CI@bpy.data.objects['SOCKET_sight'].matrix_world.translation
front=CI@bpy.data.objects['SOCKET_front_post'].matrix_world.translation
assert abs(sight.x)<1e-6 and abs(front.x)<1e-6 and abs(front.y-sight.y)<1e-6
assert abs(sight.y-rail_top-.026)<.000002
irons=parts('IRON_sights')
assert not any(o.name.startswith('ATTACHMENT_') or o.name=='optic' for o in asset.objects)
assert not any(m.name=='glass' for o in asset.objects if o.type=='MESH' for m in o.data.materials if m)
ps=points(irons)
for z in (sight.z,front.z):
    assert any(abs(p.y-rail_top)<1e-6 and abs(p.z-z)<.012 for p in ps),'iron foot floats above rail'
rear_tree=attachment_source.surface(irons)
for x,y in [(0,0),(.001,0),(-.001,0),(0,.001),(0,-.001)]:
    assert rear_tree.ray_cast(C@Vector((x,sight.y+y,sight.z+.01)),C@Vector((0,0,-1)),.02)[0] is None,'blocked rear aperture'
assert rear_tree.ray_cast(C@Vector((.0013,sight.y,sight.z+.01)),C@Vector((0,0,-1)),.02)[0] is not None,'missing aperture rim'
# Solid centreline through the support/ring overlap, below the clear bore.
for y in (rail_top+.0205,rail_top+.0215,rail_top+.0225):
    assert rear_tree.ray_cast(C@Vector((0,y,sight.z+.01)),C@Vector((0,0,-1)),.02)[0] is not None,'daylight between aperture and pedestal'
assert rear_tree.ray_cast(C@Vector((0,front.y+.0001,front.z+.01)),C@Vector((0,0,-1)),.02)[0] is None,'front tip above axis'
assert rear_tree.ray_cast(C@Vector((0,front.y-.0002,front.z+.01)),C@Vector((0,0,-1)),.02)[0] is not None,'front post below aim datum'
mount=bpy.data.objects['MOUNT_optic']
assert mount.parent==bpy.data.objects['EVOLYS_RIG']
mp=CI@mount.matrix_world.translation
assert abs(mp.x)<1e-6 and abs(mp.y-rail_top)<1e-6 and abs(mp.z-(.105-30*.01005+6*picatinny.PITCH))<1e-6
assert Vector(mount.rotation_euler).length<1e-6,'optic mount orientation'
# Rear seating plane at the barrel crown, distinct from the base hider exit.
muzzle_mount=bpy.data.objects['MOUNT_muzzle']
muzzle=CI@muzzle_mount.matrix_world.translation
assert muzzle_mount.parent==bpy.data.objects['EVOLYS_RIG']
assert (muzzle-Vector((0,.075,manifest['dimensions']['barrelCrown']))).length<1e-6
assert (CI@muzzle_mount.matrix_world.to_3x3()@Vector((0,1,0))-Vector((0,0,-1))).length<1e-6
assert (muzzle_mount.matrix_world.to_scale()-Vector((1,1,1))).length<1e-6
parts('MUZZLE_device');sleeve=parts('MUZZLE_device_removed')
rail=bpy.data.objects['MOUNT_rail']
foregrip=bpy.data.objects['MOUNT_foregrip']
assert rail.parent==foregrip.parent==bpy.data.objects['handguard']
normal=CI@rail.matrix_world.to_3x3()@Vector((0,0,1))
assert (normal-Vector((-1,0,0))).length<1e-6,'side rail must face inward from the right'
lower_y=LOWER_RAIL*.001
assert (CI@rail.matrix_world.translation).x>0,'rail modules must sit to the right'
assert (CI@foregrip.matrix_world.translation-Vector((0,lower_y,-.363725))).length<1e-6
normal=CI@foregrip.matrix_world.to_3x3()@Vector((0,0,1))
assert (normal-Vector((0,1,0))).length<1e-6
# Actual underside teeth and the recoil-key slot, not just a floating mount datum.
for a,b in picatinny.lands(-.392,-.2224,-.363725):
    z=(a+b)/2
    hit=bvh.ray_cast(Vector((0,lower_y-.01,z)),Vector((0,1,0)),.02)[0]
    assert hit is not None and abs(hit.y-lower_y)<1e-6,'missing lower rail tooth'
for x in (-.00265,.00265):
    for z in (-.363725-.0021,-.363725+.0021):
        hit=bvh.ray_cast(Vector((x,lower_y-.01,z)),Vector((0,1,0)),.02)[0]
        assert hit is not None and abs(hit.y-(lower_y+picatinny.SLOT_DEPTH))<1e-6,'recoil key is not over a supported rail slot'
belt=bpy.data.objects['belt_rig'];sample('Fire',0)
start=belt.pose.bones['belt_3'].matrix.translation.copy();sample('Fire',.060)
end=belt.pose.bones['belt_3'].matrix.translation.copy();assert abs((end-start).length-.0127)<.0002
# Actual deformed belt triangles must not cross the lid, cloth, receiver,
# fixed feed guides or closed cover at any sampled firing phase.
for k in range(13):
    sample('Fire',manifest['clips']['Fire']['duration']*k/12)
    skin_bvh=attachment_source.surface([bpy.data.objects['belt_mesh']])
    for name in ('receiver','feed_cover','pouch'):
        collisions=skin_bvh.overlap(attachment_source.surface(parts(name)))
        assert not collisions,('belt penetrates solid mesh',name,k,len(collisions))
    # The hidden lower rounds stay inside the pouch footprint, not beside it.
    for i in (6,7):
        p=CI@(belt.matrix_world@belt.pose.bones['belt_'+str(i)].matrix.translation)
        assert -.070<p.x<-.048 and -.02<p.y<.035,('belt misses pouch exit',i,k,tuple(p))
# Exported mechanisms, wrists and shared preview skins select matching tracks.
clips=json.loads(scene['clips']);assert set(clips)=={'Idle','Fire','Last_Shot','Reload_Tactical','Reload_Empty','Inspect','Draw','Holster'}
for name,info in clips.items():
    for k in range(25):
        sample(name,info['duration']*k/24)
        for side,prefix in [('left','L'),('right','R')]:
            control=bpy.data.objects['hand_'+prefix]
            assert all(math.isfinite(v) for v in control.matrix_world.translation)
            arm=bpy.data.objects['EVOLYS_arm_'+side]
            wrist=arm.matrix_world@arm.pose.bones['hand'].matrix
            # Original arm bind hand origin is the wrist; the DCC skin bake
            # follows the same control within interpolation/sampling error.
            assert (wrist.translation-control.matrix_world.translation).length<.006,(name,side,k)
    for o in asset.objects:
        if o.animation_data:assert any(t.name==name for t in o.animation_data.nla_tracks),(o.name,name)
for name in ('Reload_Tactical','Reload_Empty'):
    sample(name,clips[name]['duration']);assert abs(bpy.data.objects['feed_cover'].rotation_quaternion.angle)<.0001
# The calibrated hands ride the parts they carry, every finger control held:
# the left cups each pouch, the right hooks the charging handle through its stroke.
calibration=json.loads((ROOT/'src/weapons/authored/fn-evolys-762/hand-reference.json').read_text())
for name,expected_parts in (('Reload_Tactical',['pouch','pouch_spare']),('Reload_Empty',['pouch','pouch_spare','charging_handle'])):
    assert [window[2] for window in clips[name]['contactWindows']]==expected_parts,(name,'carries')
for clip,(first,last,part,contact,side) in ((name,window) for name in ('Reload_Tactical','Reload_Empty') for window in clips[name]['contactWindows']):
    prefix='L' if side=='left' else 'R'
    wrist=bpy.data.objects['hand_'+prefix];carried=bpy.data.objects[part];q=calibration[contact]['quaternion']
    grip=Matrix.LocRotScale(C@Vector(calibration[contact]['pos']),(C@Quaternion((q[3],*q[:3])).to_matrix()@CI).to_quaternion(),None)
    fingers=[o for o in asset.objects if o.name.startswith((prefix+'_finger',prefix+'_thumb'))];held=None;packed=None
    # Pouches and handle all rest at the rig origin.
    for frame in range(math.ceil(first*120),math.floor(last*120)+1):
        sample(clip,frame/120)
        expected=Matrix.LocRotScale(carried.location,carried.rotation_quaternion.normalized(),None)@grip
        assert (wrist.location-expected.translation).length<1e-5,(clip,contact,frame,'hand leaves the part it carries')
        assert abs(wrist.rotation_quaternion.normalized().dot(expected.to_quaternion()))>1-1e-6,(clip,contact,frame,'wrist turns off the part')
        now=[o.rotation_quaternion.copy() for o in fingers];held=held or now
        for rotation,start in zip(now,held):
            assert (rotation-start).magnitude<1e-5,(clip,contact,frame,'grip changes mid-carry')
        if part=='pouch_spare':
            rounds=[carried.matrix_world.inverted()@belt.matrix_world@bone.matrix for bone in belt.pose.bones];packed=packed or rounds
            for now,start in zip(rounds,packed):
                assert (now.translation-start.translation).length<1e-5 and abs(now.to_quaternion().dot(start.to_quaternion()))>1-1e-6,(clip,frame,'fresh belt slides in its pouch')
print('EVOLYS_CARRY_CONTACT_OK: both pouches and the charging handle move with a held hand')
# Load the actual shared authoring products, never proxy boxes. These immutable
# trees stay in weapon-rig space while each moving surface follows its clip.
sample('Idle',0)
rig=bpy.data.objects['EVOLYS_RIG']
def rig_tree(objects):
    return attachment_source.surface(objects,rig.matrix_world.inverted())
fixed_irons=rig_tree(irons);rail_tree=rig_tree(parts('receiver'));attachments={}
bpy.data.objects['MUZZLE_device_removed'].hide_viewport=False
bpy.context.view_layer.update()
for attachment_id,seat in [*((id,mount) for id in attachment_source.OPTICS),('srd762ti',muzzle_mount),('laser',rail)]:
    objects=attachment_source.seat(attachment_id,seat,'evolys')
    meshes=[o for o in objects if o.type=='MESH']
    attachments[attachment_id]=rig_tree(meshes)
    if attachment_id in attachment_source.OPTICS:
        # Clamps straddle the rail-contact plane; test actual rail/foot surfaces.
        assert attachments[attachment_id].overlap(rail_tree),(attachment_id,'no rail contact')
        clash=bool(attachments[attachment_id].overlap(fixed_irons))
        assert clash==(attachment_id=='scope'),(attachment_id,'update evidence-based opticClashes',clash)
    if attachment_id=='srd762ti':
        exit=attachment_source.named(objects,'SOCKET_muzzle')
        position=CI@(rig.matrix_world.inverted()@exit.matrix_world).translation
        assert (position-(muzzle+Vector((0,0,-.236)))).length<1e-6,'mounted can exit'
        can=attachments[attachment_id]
        for obj in (*hg,*parts('receiver'),*sleeve,*irons):
            assert not can.overlap(rig_tree([obj])),(obj.name,'suppressor hits fixed surface')
        # 7.8 mm gauge clears the actual adapter and unchanged shared endcap.
        adapter_tree=rig_tree(sleeve)
        for i in range(33):
            angle=i*math.tau/32;radius=.0039 if i<32 else 0
            origin=C@(position+Vector((radius*math.cos(angle),radius*math.sin(angle),-.001)))
            for tree in (can,adapter_tree):
                assert tree.ray_cast(origin,C@Vector((0,0,1)),.237)[0] is None,'blocked mounted bore'
    for obj in objects:bpy.data.objects.remove(obj,do_unlink=True)
for other in (*attachment_source.OPTICS,'laser'):
    assert not attachments['srd762ti'].overlap(attachments[other]),(other,'suppressor slot collision')
# Check all clips on the native 120 Hz lattice, including exact endpoints.
# The stock is rigid (there is no authored fold clip). Preserve its geometry;
# cover/charging/belt and BOTH actual deformed shared review arms are swept.
poses=0;free_poses=0
pouch_surfaces={n:parts(n) for n in ('pouch','pouch_spare')}
moving={n:parts(n) for n in ('feed_cover','charging_handle','stock','belt_rig')}
hands=[o for o in scene.objects if o.type=='MESH' and o.name.startswith('EVOLYS_') and 'ARMATURE' in {m.type for m in o.modifiers}]
assert hands,'missing actual shared review hands'
# A collision-free attachment is not enough if the support hold floats or enters the pouch.
guard_tree=rig_tree(hg);pouch_tree=rig_tree(parts('pouch'))
for obj in hands:
    if not obj.name.startswith('EVOLYS_left_'):continue
    assert not rig_tree([obj]).overlap(pouch_tree),(obj.name,'support hold crosses pouch')
    if not obj.name.endswith('_Glove'):continue
    evaluated=obj.evaluated_get(bpy.context.evaluated_depsgraph_get());mesh=evaluated.to_mesh()
    try:
        inverse=rig.matrix_world.inverted()
        for finger in range(4):
            ids=[v.index for v in obj.data.vertices if any(g.weight>.5 and obj.vertex_groups[g.group].name==f'finger_{finger}_2' for g in v.groups)]
            gap=min(guard_tree.find_nearest(inverse@evaluated.matrix_world@mesh.vertices[i].co)[3] for i in ids)
            assert gap<.0045,(finger,gap,'support fingertip floats off handguard')
    finally:evaluated.to_mesh_clear()
print('EVOLYS_SUPPORT_HOLD_OK: actual distal glove contact and no Idle pouch intersection')
# Verify the deformed firing glove, not just the control positions. The three
# wrapping pads stay against the grip; the index releases before straightening.
right_glove=bpy.data.objects['EVOLYS_right_Glove']
finger_vertices=[[] for _ in range(4)];pads=[[] for _ in range(4)]
for vertex in right_glove.data.vertices:
    for weight in vertex.groups:
        bone=right_glove.vertex_groups[weight.group].name
        if weight.weight<=.5 or not bone.startswith('finger_'):continue
        finger=int(bone.split('_')[1]);finger_vertices[finger].append(vertex.index)
        if bone==f'finger_{finger}_2':pads[finger].append(vertex.index)
blade=parts('trigger')
for name,fractions,contact in (
    ('Idle',(0,),'trigger'),('Fire',(0,.12,.30,.53,.73,1),'trigger'),
    ('Last_Shot',(.12,.53,.73),'trigger'),
    ('Reload_Tactical',(.40,),'indexed'),('Reload_Empty',(.40,),'indexed'),
    ('Reload_Tactical',(.02,.04,.06,.96,.97,.98),None),
    ('Reload_Empty',(.02,.04,.06,.96,.97,.98),None),
    ('Draw',(.40,.515,.65),None),('Holster',(.35,.475,.62),None),
):
    for f in fractions:
        sample(name,f*clips[name]['duration'])
        receiver=rig_tree(parts('receiver'));trigger_tree=rig_tree(blade)
        evaluated=right_glove.evaluated_get(bpy.context.evaluated_depsgraph_get())
        transform=rig.matrix_world.inverted()@evaluated.matrix_world
        vertices=evaluated.data.vertices
        for finger,indices in enumerate(finger_vertices):
            surface=trigger_tree if finger==0 and contact=='trigger' else receiver
            gap=min(surface.find_nearest(transform@vertices[i].co)[3] for i in pads[finger])
            if finger or contact=='trigger':assert gap<.0015,(name,f,finger,'firing pad lost contact',gap)
            if finger==0 and contact=='indexed':
                assert gap<.007 and min(trigger_tree.find_nearest(transform@vertices[i].co)[3]
                                       for i in pads[finger])>.02,(name,f,'index not clear of the trigger')
            for i in indices:
                point=transform@vertices[i].co
                for tree in (receiver,trigger_tree):
                    assert attachment_source.outside_by(tree,point)>-.001,(name,f,finger,'firing finger crosses solid geometry')
print('EVOLYS_FIRING_HOLD_OK: fitted finger pads, trigger travel and indexed transitions')
for name,info in clips.items():
    for frame in range(math.ceil(info['duration']*120)+1):
        time=min(frame/120,info['duration']);sample(name,time);poses+=1
        # Exclude intentional pouch grips and inherited early feed-approach contact.
        free_hand=name in ('Draw','Holster','Inspect') or (name.startswith('Reload_') and (time<=.10*info['duration'] or time>=.90*info['duration']))
        pouch_trees=[]
        if free_hand:
            free_poses+=1
            pouch_trees=[(n,rig_tree(objects)) for n,objects in pouch_surfaces.items() if min(bpy.data.objects[n].matrix_world.to_scale())>.5]
        for part,objects in [*moving.items(),*((o.name,[o]) for o in hands)]:
            tree=rig_tree(objects)
            if part not in moving:
                for pouch_name,target in pouch_trees:
                    assert not tree.overlap(target),(name,frame,part,pouch_name,'free hand crosses visible pouch')
            for attachment_id,target in attachments.items():
                assert not tree.overlap(target),(name,frame,part,attachment_id,'attachment collision')
            assert not tree.overlap(fixed_irons),(name,frame,part,'iron collision')
print('EVOLYS_FREE_HAND_CLEARANCE_OK:',free_poses,'native free-motion poses; both hands against visible pouch instances')
print(f'EVOLYS_ATTACHMENT_CLEARANCE_OK: {poses} native poses, railway/acog with irons, scope with irons removed, SRD762Ti and TOR Mini; cover, charging, stock, belt and both deformed hands; bipod N/A (not authored), sprint uses the same rigid mount')
print('EVOLYS_CHECK_OK: mesh envelope, barrel, vents, packed maps, aligned removable irons, closed stock joints, one-pitch native feed, belt/solid clearance, enclosed tail and synchronized DCC wrists/skins')

# Actual shared rail attachment, independent of the optic catalog.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from rail_modules import check_rail_modules
check_rail_modules('evolys')
