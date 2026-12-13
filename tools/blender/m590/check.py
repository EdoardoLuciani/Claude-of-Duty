"""Saved editable M590 source checks. Not a runtime/gameplay acceptance claim.
blender -b .cache/blender/weapons/m590/m590.blend --python-exit-code 1 --python tools/blender/m590/check.py
"""
import json
import math
import sys
from collections import Counter
from pathlib import Path
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'tools/blender'))
ref=json.loads((ROOT/'src/weapons/authored/m590/hand-reference.json').read_text())
manifest=json.loads((ROOT/'.cache/blender/weapons/m590/manifest.json').read_text())
scene=bpy.context.scene;rig=bpy.data.objects['M590_RIG'];CI=Matrix(((1,0,0),(0,0,1),(0,-1,0))).to_4x4()
assert scene.unit_settings.system=='METRIC' and scene.unit_settings.scale_length==1 and scene.render.fps==120
assert json.loads(scene['clips'])==manifest['clips']
asset=bpy.data.collections['M590 | authored components'];meshes=[o for o in asset.objects if o.type=='MESH']
review=bpy.data.collections['M590 | authored hands (shared appearance)']
assert len([o for o in review.objects if o.type=='ARMATURE'])==2
assert len([o for o in review.objects if o.type=='MESH'])==10
assert not any(o.type in ('LIGHT','CAMERA','ARMATURE') for o in asset.objects)
assert all(im.packed_file for im in bpy.data.images if im.name.startswith('m590-'))
def pose(name,t=0):
    for o in scene.objects:
        if o.animation_data:
            o.animation_data.action=None
            for track in o.animation_data.nla_tracks:track.mute=track.name!=name
    f=t*120;scene.frame_set(math.floor(f),subframe=f-math.floor(f));bpy.context.view_layer.update()
def rig_transform(o):
    # Compose in rig space to avoid rounding from the animated world round trip.
    transform=Matrix.Identity(4)
    while o!=rig:
        assert o.parent,o.name
        transform=o.matrix_parent_inverse@o.matrix_basis@transform
        o=o.parent
    return transform
def point(o):return CI@rig_transform(o).translation
# Use evaluated rendered triangles, never Boolean-ngon fan approximations.
def geometry(objects):
    vertices=[];faces=[];owners=[];deps=bpy.context.evaluated_depsgraph_get()
    for o in objects:
        ev=o.evaluated_get(deps);data=ev.to_mesh();data.calc_loop_triangles()
        m=CI@rig.matrix_world.inverted()@ev.matrix_world;offset=len(vertices)
        vertices.extend(m@v.co for v in data.vertices);faces.extend(tuple(offset+i for i in f.vertices) for f in data.loop_triangles)
        owners.extend((o.name,f.index) for f in data.loop_triangles)
        ev.to_mesh_clear()
    return vertices,faces,owners
def tree(objects):
    vertices,faces,_=geometry(objects)
    return BVHTree.FromPolygons(vertices,faces,all_triangles=True)
def pick(prefix):return [o for o in meshes if o.name.startswith(prefix)]
def nearest(bvh,p):return bvh.find_nearest(Vector(p))[3]
pose('Idle')
assert rig.location.length<1e-8 and rig.rotation_quaternion.angle<1e-8 and (rig.scale-Vector((1,1,1))).length<1e-8
controls=[o for o in asset.objects if o.type=='EMPTY' and not o.name.startswith(('SOCKET_','DATUM_','MOUNT_'))]
# Manufacturer nominal anchors, checked on evaluated exterior and physical datums.
dim=manifest['dimensions'];assert manifest['reference']['sku']=='50774'
assert abs((point(bpy.data.objects['DATUM_closed_breech'])-point(bpy.data.objects['DATUM_barrel_crown'])).length-18.5*.0254)<1e-6
assert abs((point(bpy.data.objects['DATUM_trigger_face'])-point(bpy.data.objects['DATUM_butt_center'])).length-13.875*.0254)<1e-6
exterior=[];deps=bpy.context.evaluated_depsgraph_get()
for o in meshes:
    if o.parent.name=='shell_insert' or o.name.startswith('12g adapter'):continue
    ev=o.evaluated_get(deps);data=ev.to_mesh();matrix=CI@rig_transform(o)
    exterior.extend((matrix@v.co).z for v in data.vertices);ev.to_mesh_clear()
assert abs(max(exterior)-min(exterior)-39.5*.0254)<.0002,'manufacturer nominal OAL'
print('M590_MANUFACTURER_ANCHORS_OK: SKU50774; OAL',max(exterior)-min(exterior),'barrel469.9mm; LOP352.425mm; local photo estimates not certified CAD')
for o in controls:
    assert o==rig or o.parent==rig,o.name
    assert {t.name for t in o.animation_data.nla_tracks}==set(manifest['clips']),o.name
    for t in o.animation_data.nla_tracks:
        assert len(t.strips)==1 and t.strips[0].action_frame_start==0
        for layer in t.strips[0].action.layers:
            for strip in layer.strips:
                for bag in strip.channelbags:
                    for curve in bag.fcurves:
                        assert all(math.isfinite(v) for key in curve.keyframe_points for v in key.co)
for name,pos in manifest['sockets'].items():
    o=bpy.data.objects['SOCKET_'+name];assert o.parent==rig
    assert (point(o)-Vector(pos)).length<1e-7,name
receiver=tree(pick('590A1 receiver forging'));rear=tree(pick('Ghost ring'))
# Off-centre roof rays catch the former bilateral shoulder breaches: the old
# rectangular subtraction first hit the chamber floor at Y .0275 here.
roof_heights=[]
for x in (-.014,.014):
    for z in (0,.005,.010,.012):
        hit=receiver.ray_cast(Vector((x,.100,z)),Vector((0,-1,0)),.1)[0]
        assert hit is not None and .074<hit.y<.082,('receiver shoulder roof breach',x,z,hit)
        roof_heights.append(hit.y)
# The visible bolt (not just the shorter carrier) reaches this rear zone.
# Preserve the original chamber's transverse clearance below the roof taper.
for side in (-1,1):
    for z in (-.024,-.016,-.008,0,.008):
        hit=receiver.ray_cast(Vector((0,.068,z)),Vector((side,0,0)),.03)[0]
        assert hit is not None and abs(abs(hit.x)-.015)<.0001,('rear bolt chamber clearance',side,z,hit)
print('M590_CLOSED_SHOULDER_ROOF_OK: 8 bilateral exterior rays; minimum roof Y',min(roof_heights),'; 10 original bolt-clearance rays')
front_base=pick('Front sight pedestal')[0]
# A union, not floating intersecting boxes: all raw shroud vertices connect.
adjacency={v.index:set() for v in front_base.data.vertices}
for edge in front_base.data.edges:
    a,b=edge.vertices;adjacency[a].add(b);adjacency[b].add(a)
visited=set();pending=[0]
while pending:
    i=pending.pop()
    if i in visited:continue
    visited.add(i);pending.extend(adjacency[i]-visited)
assert len(visited)==len(adjacency),'connected front base/shroud topology'
front_shroud=tree([front_base]);muzzle_z=manifest['dimensions']['barrelCrown'][2]
barrel=tree(pick('Heavy barrel'))
for x in (-.008,0,.008):
    z=muzzle_z+.033
    underside=front_shroud.ray_cast(Vector((x,.065,z)),Vector((0,1,0)),.025)[0]
    crown=barrel.ray_cast(Vector((x,.100,z)),Vector((0,-1,0)),.03)[0]
    assert underside is not None and crown is not None and underside.y<crown.y,('detached front sight saddle',x)
for side in (-1,1):
    hit=front_shroud.ray_cast(Vector((side*.05,.0845,muzzle_z+.019)),Vector((-side,0,0)),.05)[0]
    assert hit is not None and abs(hit.x)>.0075,('front cheek/base slit',side,hit)
assert len(pick('Ghost ring aperture'))==1 and len(pick('Ghost ring pedestal'))==1, 'single integrated rear sight'
ears=pick('Rear sight protective ear')
assert len(ears)==2 and all(tree([ear]).overlap(receiver) for ear in ears), 'paired ears seated on the receiver'
for detail in ('Elevator shelf','Action release button'):
    assert tree(pick(detail)).overlap(receiver),(detail,'detached from receiver')
assert len(pick('Rear sight elevation head'))==1 and len(pick('Rear sight windage head'))==1, 'modeled sight adjustment heads'
# The grip flutes must be cut into the cap itself, not floating over the tube.
cap=tree(pick('Threaded clean-out cap'));cap_center=Vector((0,.0348,muzzle_z+.022))
def cap_radius(angle):
    radial=Vector((math.cos(angle),math.sin(angle),0))
    hit=cap.ray_cast(cap_center+radial*.025,-radial,.02)[0]
    assert hit is not None,'cap surface missing'
    return (hit-cap_center).length
for i in range(16):
    groove,land=(cap_radius((i+step)*math.tau/16) for step in (0,.5))
    assert land-groove>.0006,('cap flute not recessed into cap',i,land,groove)
for lug in pick('Side Picatinny lug'):
    bvh=tree([lug]);centre=CI@lug.matrix_world@sum((v.co for v in lug.data.vertices),Vector())/len(lug.data.vertices)
    side=1 if centre.x>0 else -1
    neck=bvh.ray_cast(Vector((side*.014,.0355,centre.z)),Vector((side,0,0)),.03)[0]
    head=bvh.ray_cast(Vector((side*.014,.027,centre.z)),Vector((side,0,0)),.03)[0]
    outer=bvh.ray_cast(Vector((side*.05,.0355,centre.z)),Vector((-side,0,0)),.04)[0]
    assert neck is not None and head is not None and outer is not None
    assert abs(neck.x)<.019 and abs(head.x)>.024 and abs(outer.x-.028*side)<.0001,('side rail inward head/neck relief',lug.name,neck,head,outer)
assert len(pick('Side Picatinny lug'))==14,'unchanged seven lugs per side'
print('M590_REFERENCE_DETAILS_OK: connected bilateral front skirts; integrated rear ghost ring/adjusters; 14 inward side-lug necks')
# F1 regression: the metal button must be seated on evaluated receiver/tang support,
# not merely close to its own metadata or a floating bounding box.
safety_objects=pick('Tang safety');ridges=pick('Safety traction ridge')
assert len(safety_objects)==1 and len(ridges)==5,'factory safety components required'
safety=tree(safety_objects);support=tree(pick('590A1 receiver forging')+pick('Rear tang'))
phosphate = bpy.data.materials['01 | parkerized steel']
assert all(o.active_material == phosphate for o in safety_objects+ridges), 'factory phosphate finish on steel safety'
assert phosphate.node_tree.nodes.get('Principled BSDF').inputs['Metallic'].default_value == 0, 'intact phosphate is a dielectric finish'
safety_gaps=[]
for x in (-.003,0,.003):
    for z in (.016,.020,.024,.028,.030):
        underside=safety.ray_cast(Vector((x,.060,z)),Vector((0,1,0)),.035)[0]
        seat=support.ray_cast(Vector((x,.095,z)),Vector((0,-1,0)),.040)[0]
        assert underside is not None and seat is not None,('safety support missing',x,z)
        gap=underside.y-seat.y;safety_gaps.append(gap)
        assert -.0004<gap<.00015,('detached tang safety',x,z,gap)
print('M590_SEATED_METAL_SAFETY_OK: 15 support rays; maximum gap',max(safety_gaps)*1000,'mm')
# R1 paired rays measure the actual two mating surfaces, not a nearest filler.
stock=tree(pick('Conventional synthetic stock'));tang=tree(pick('Rear tang'));seam_gaps=[]
for x,y in ((0,.030),(0,.045),(.012,.045),(-.012,.045),(0,.060)):
    metal=receiver.ray_cast(Vector((x,y,.040)),Vector((0,0,-1)),.04)[0]
    polymer=stock.ray_cast(Vector((x,y,0)),Vector((0,0,1)),.06)[0]
    assert metal is not None and polymer is not None,('receiver/stock mating surface missing',x,y)
    gap=polymer.z-metal.z;seam_gaps.append(gap)
    assert abs(gap)<.0002,('receiver/stock seam gap',x,y,gap)
crown_steps=[]
for x in (-.006,0,.006):
    for z in (.036,.038,.039,.041):
        metal=tang.ray_cast(Vector((x,.1,z)),Vector((0,-1,0)),.1)[0]
        polymer=stock.ray_cast(Vector((x,.1,z)),Vector((0,-1,0)),.1)[0]
        assert metal is not None and polymer is not None,('tang/crown transition missing',x,z)
        step=metal.y-polymer.y;crown_steps.append(step)
        assert -.0005<step<.0005,('proud rear tang/crown step',x,z,step)
print('M590_MATED_JUNCTION_OK: 5 paired seam rays; maximum absolute gap',max(abs(g) for g in seam_gaps)*1000,'mm; 12 local crown pairs; maximum absolute step',max(abs(g) for g in crown_steps)*1000,'mm')
# R2 underside rays lock the slanted flat run and the deliberately creased front.
def wrist_bottom(z):
    hit=stock.ray_cast(Vector((0,-.1,z)),Vector((0,1,0)),.2)[0]
    assert hit is not None,('lower wrist missing',z)
    return hit.y
for z in (.073,.081,.094,.101):
    assert abs(wrist_bottom(z)-(-.040+.3*(z-.068)))<.00015,('lower wrist flat/slanted run',z,wrist_bottom(z))
low=wrist_bottom(.068)
assert abs(low+.040)<.0006,'lower wrist neck-low corner'
assert (low-wrist_bottom(.062))/.006<-1.4 and (wrist_bottom(.073)-low)/.005>.15,'lower wrist deliberate corner'
# R3 retain a curved lower/rear guard return; trigger contact is checked below.
guard=tree(pick('Metal trigger guard'))
for z,y in ((-.022,-.015),(-.005,-.016),(.014,-.012),(.022,-.005)):
    hit=guard.ray_cast(Vector((0,-.04,z)),Vector((0,1,0)),.08)[0]
    assert hit is not None and abs(hit.y-y)<.0003,('guard lower/rear curvature',z,hit)
print('M590_LOCAL_WRIST_GUARD_OK: straight lower wrist, neck-low corner, rounded guard return')
# F3 relief is cut into the rubber, not an added row of protruding boxes.
pad=tree(pick('Rubber buttpad'));y=-.041
z=dim['buttCenter'][2]+.006*(y-dim['buttCenter'][1])/.068-.007
for side in (-1,1):
    cavity=pad.ray_cast(Vector((side*.05,y,z)),Vector((-side,0,0)),.05)[0]
    border=pad.ray_cast(Vector((side*.05,y+.00325,z)),Vector((-side,0,0)),.05)[0]
    assert cavity is not None and border is not None
    assert abs(cavity.x)<.019 and abs(border.x)>.022,('actual recessed buttpad lattice',side,cavity,border)
print('M590_BUTTPAD_LATTICE_OK: recessed diamond cavities and rubber border on both sides')
# F4 closed bolt covers the lower window and genuinely withdraws when opened.
visible=pick('Visible bolt surface')+pick('Visible bolt pin')+pick('Visible extractor relief')
assert len(visible)==3 and all(o.parent.name=='bolt' for o in visible),'visible bolt ownership'
assert tree(visible).ray_cast(Vector((.05,.063,-.132)),Vector((-1,0,0)),.05)[0] is not None
pose('Pump',.144)
assert tree(visible).ray_cast(Vector((.05,.063,-.132)),Vector((-1,0,0)),.05)[0] is None,'visible bolt must clear open port'
pose('Idle')
print('M590_MOVING_VISIBLE_BOLT_OK: closed window surface, open window clearance, bolt ownership')
assert receiver.ray_cast(Vector((.05,.063,-.132)),Vector((-1,0,0)),.05)[0] is None,'real right ejection opening'
assert receiver.ray_cast(Vector((0,-.03,-.068)),Vector((0,1,0)),.075)[0] is None,'real belly loading opening'
assert rear.ray_cast(Vector((0,.096,0)),Vector((0,0,-1)),.130)[0] is None,'unblocked ghost-ring bore'
for x,y in ((.004,0),(-.004,0),(0,.004),(0,-.004)):
    assert rear.ray_cast(Vector((x,.096+y,0)),Vector((0,0,-1)),.130)[0] is None
front=pick('Front sight blade')[0];points=[CI@front.matrix_world@v.co for v in front.data.vertices]
assert abs(max(v.y for v in points)-.096)<1e-7 and abs(min(v.x for v in points)+max(v.x for v in points))<1e-7
# Actual mesh surfaces at contact locations: all four support pads + palmar thumb.
forend_objects=[o for o in meshes if o.parent and o.parent.name=='forend'];support=tree(forend_objects)
for p in ref['sides']['left']['pads']+[ref['sides']['left']['thumbPad']]:
    assert nearest(support,p)<.002,('forend contact',p,nearest(support,p))
grip=tree(pick('Conventional synthetic stock'));trigger=tree(pick('Curved trigger'))
for i,p in enumerate(ref['sides']['right']['pads']):
    bvh=trigger if i==0 else grip
    assert nearest(bvh,p)<.003,('firing contact',i,p,nearest(bvh,p))
assert nearest(grip,ref['sides']['right']['thumbPad'])<.003,'conventional neck/thumb support'
assert nearest(tree(pick('Rubber buttpad')),dim['buttCenter'])<.001,'LOP butt datum is on physical rubber face'
assert nearest(trigger,dim['triggerFace'])<.001,'LOP trigger datum is on physical trigger face'
assert nearest(tree(pick('Bolt face')),dim['closedBreech'])<1e-6,'barrel datum is on closed bolt face'
# Firing-hand regression (#447): selected distal pad contacts used to pass
# while the proximal glove/thumb crossed the stock. Test all evaluated shared
# glove, reinforcement, knuckle, cuff and sleeve triangles, not bone capsules.
# The moving trigger is intentionally a contact surface (index flexes on Pump);
# the stock, receiver/tang and guard are strict, including the relieved neck.
# No raw shared-arm file pin, topology allowlist or penetration exemption.
right_skin=[o for o in review.objects if o.type=='MESH' and o.name.startswith('M590_right_')]
assert len(right_skin)==5
firing_vertices,firing_faces,_=geometry(pick('Conventional synthetic stock')+pick('590A1 receiver forging')+pick('Rear tang')+pick('Metal trigger guard'))
firing_fixed=BVHTree.FromPolygons(firing_vertices,firing_faces,all_triangles=True)
stock_vertices,stock_faces,_=geometry(pick('Conventional synthetic stock'))
stock_edges=Counter((face[i],face[(i+1)%3]) for face in stock_faces for i in range(3))
assert all(count==1 and stock_edges[(b,a)]==1 for (a,b),count in stock_edges.items()),'closed consistently oriented stock'
right_poses=0
for name,clip in manifest['clips'].items():
    for frame in range(math.ceil(clip['duration']*120)+1):
        pose(name,min(frame/120,clip['duration']))
        for skin in right_skin:
            vertices,faces,_=geometry([skin])
            overlaps=BVHTree.FromPolygons(vertices,faces,all_triangles=True).overlap(firing_fixed)
            assert not overlaps,(name,frame,skin.name,'right skin intersects stock/receiver/guard',len(overlaps))
        right_poses+=1
pose('Idle')
print('M590_RIGHT_SKIN_CLEARANCE_OK:',right_poses,'120Hz poses across all seven clips; all five right skins; zero crossings, no exceptions')
# Rigid mechanism sweep in rig-space against the fixed receiver and barrel.
fixed=tree(pick('590A1 receiver forging')+pick('Heavy barrel')+pick('Barrel crown'))
minimum=math.inf;poses=0;seen=set();skin_poses=0
left_glove=[o for o in review.objects if o.type=='MESH' and o.name.startswith('M590_left_')]
for name in ('Pump','Reload_Empty'):
    d=manifest['clips'][name]['duration']
    for frame in range(math.ceil(d*120)+1):
        pose(name,min(frame/120,d));poses+=1
        stroke=(CI.to_3x3()@bpy.data.objects['forend'].location).z
        assert -.000001<=stroke<=.089001
        if name=='Pump' or frame/120<=.22*d or frame/120>=.78*d:
            assert not tree(left_glove).overlap(fixed),(name,frame,'planted shared glove intersects receiver/barrel')
            skin_poses+=1
        state=round(stroke,8)
        if state in seen:continue
        seen.add(state)
        moving=tree(forend_objects)
        assert not moving.overlap(fixed),(name,frame,'pump/receiver/barrel intersection')
        rear_edges=[]
        for o in pick('Factory ribbed slide'):
            matrix=CI@rig_transform(o)
            rear_edges.append(max((matrix@v.co).z for v in o.data.vertices))
        rear_z=max(rear_edges)
        minimum=min(minimum,-.194-rear_z);assert -.194-rear_z>=.0055
# Source wrists and shell paths are rigidly locked during declared contact beats.
max_drift=0
loading_fixed=tree(pick('590A1 receiver forging')+pick('Elevator shelf')+pick('Magazine tube'))
shell_meshes=[o for o in meshes if o.parent and o.parent.name=='shell_insert']
for name in ('Reload_Tactical','Reload_Empty'):
    a,b=ref['contactWindows'][name]['shell'];d=manifest['clips'][name]['duration']
    for frame in range(math.ceil(a*120),math.floor(b*120)+1):
        pose(name,frame/120);poses+=1
        shell=bpy.data.objects['shell_insert'];wrist=bpy.data.objects['hand_L']
        matrix=CI@rig_transform(shell)
        local=Vector(ref['shell']['pos'])-Vector(ref['shell']['hullPosition'])
        expected=matrix@CI.inverted()@local;actual=point(wrist);drift=(actual-expected).length
        max_drift=max(max_drift,drift);assert drift<.00001,(name,frame,drift)
        assert shell.scale.x==1
    # Do not hide interpenetration by shrinking a contact window: sweep every
    # visible hull pose and the actual deformed shared glove during insertion.
    visible_end=(.70 if name=='Reload_Empty' else .84)*d
    for frame in range(math.ceil(a*120),math.floor(visible_end*120)+1):
        pose(name,frame/120)
        assert not tree(shell_meshes).overlap(loading_fixed),(name,frame,'hull intersects loading channel')
    a,b=ref['contactWindows'][name]['thumb']
    for frame in range(math.ceil(a*120),math.floor(b*120)+1):
        pose(name,frame/120)
        matrix=CI@rig_transform(bpy.data.objects['shell_insert'])
        local=Vector(ref['insertion']['pos'])-Vector(ref['shell']['hullPosition'])
        assert (point(bpy.data.objects['hand_L'])-matrix@CI.inverted()@local).length<.00001
    a,b=ref['contactWindows'][name]['insertionClearance']
    glove=[o for o in review.objects if o.type=='MESH' and o.name.startswith('M590_left_')]
    for frame in range(math.ceil(a*120),math.floor(b*120)+1):
        pose(name,frame/120)
        overlaps=tree(glove).overlap(receiver);skin_poses+=1
        assert not overlaps,(name,frame,'actual left glove/sleeve intersects receiver',[o.name for o in glove if tree([o]).overlap(receiver)])
pose('Idle')
# Mount checks append actual shared source optics only after the original
# mechanism/skin gates, so they cannot alter those source selections.
from m590.mounts import check_mounts
check_mounts(manifest,rig_transform,meshes,review,pose,tree,point,CI)
print('M590_SOURCE_OK:',len(meshes),'editable component meshes;',len(controls),'native controls;',poses,'120Hz mechanism/contact poses;',len(seen),'distinct strokes;',skin_poses,'actual deformed glove clearance poses; rear clearance',minimum*1000,'mm; wrist/shell drift',max_drift*1000,'mm')

# Actual shared rail attachment, independent of the optic catalog.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tor_mini.mounts import check_rail_modules
check_rail_modules('m590')

# Dedicated large-bore can; independent of the receiver's optic/rail fit seam.
from m590.muzzle import check_muzzle
check_muzzle(manifest,rig_transform,meshes,review,pose,tree,point,CI)
