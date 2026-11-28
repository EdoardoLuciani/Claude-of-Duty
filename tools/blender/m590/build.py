"""Manufacturer-reference 590A1 SKU50774 exterior. Game metres, -Z forward.
blender -b --threads 4 --python-exit-code 1 --python tools/blender/m590/build.py
Optional -- --output /absolute/scratch/directory --render --quick. No runtime dependency.
"""
import argparse
import json
import math
from pathlib import Path
import struct
import sys
import bpy
import numpy as np
from mathutils import Vector, Matrix
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import picatinny
from marking_font import apply as marking_font
from review_hands import without_review_hands
from m590.actions import author_actions
ROOT=Path(__file__).resolve().parents[3]
from m590.export_actions import prepare_export_actions, validate_export
from m590.skin import build_mechanical_skin
from m590.finishes import consolidate_finishes

def build(output, render=False, quick=False):
    OUT=output
    OUT.mkdir(parents=True,exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene;scene.unit_settings.system='METRIC';scene.unit_settings.scale_length=1;scene.render.fps=120
    asset=bpy.data.collections.new('M590 | authored components');scene.collection.children.link(asset)
    studio=bpy.data.collections.new('STUDIO | excluded from export');scene.collection.children.link(studio)
    C=Matrix(((1,0,0),(0,0,-1),(0,1,0)))
    def xyz(v):return C@Vector(v)
    def active(o):
        bpy.ops.object.select_all(action='DESELECT');o.select_set(True);bpy.context.view_layer.objects.active=o
    def empty(name,loc=(0,0,0),parent=None):
        o=bpy.data.objects.new(name,None);asset.objects.link(o);o.parent=parent;o.location=xyz(loc);o.empty_display_size=.008;return o
    # Factory SKU50774: manufacturer nominal anchors, not old game-art scale.
    OAL=39.5*.0254;BARREL=18.5*.0254;LOP=13.875*.0254
    trigger_patch=Vector((0,.010,-.006));butt_y=-.0456
    butt_z=trigger_patch.z+math.sqrt(LOP**2-(butt_y-trigger_patch.y)**2)
    butt_heel=butt_z+.006;muzzle_z=butt_heel-OAL;breech_z=muzzle_z+BARREL
    rig=empty('M590_RIG');body=empty('receiver',parent=rig)
    forend=empty('forend',parent=rig);bolt=empty('bolt',(0,.068,breech_z+.024),rig)
    trigger=empty('trigger',(0,.022,-.002),rig);shell=empty('shell_insert',parent=rig)
    empty('DATUM_closed_breech',(0,.068,breech_z),rig)
    empty('DATUM_barrel_crown',(0,.068,muzzle_z),rig)
    empty('DATUM_trigger_face',trigger_patch,rig)
    empty('DATUM_butt_center',(0,butt_y,butt_z),rig)
    bpy.context.view_layer.update()
    # Three original packed 1K maps. Materials share maps; metalness stays binary.
    rng=np.random.default_rng(590);N=1024
    noise=rng.random((N,N)).astype(np.float32)
    def image(name,rgb,color=False):
        im=bpy.data.images.new(name,width=N,height=N,alpha=False)
        im.colorspace_settings.name='sRGB' if color else 'Non-Color'
        a=np.ones((N,N,4),dtype=np.float32);a[:,:,:3]=rgb;im.pixels.foreach_set(a.ravel());im.pack();return im
    albedo=image('m590-surface',np.repeat((.87+noise*.10)[:,:,None],3,axis=2),True)
    rough=image('m590-roughness',np.repeat((.85+noise*.12)[:,:,None],3,axis=2))
    h=(noise+np.roll(noise,1,0)+np.roll(noise,1,1))/3
    dx=(np.roll(h,-1,1)-np.roll(h,1,1))*.18;dy=(np.roll(h,-1,0)-np.roll(h,1,0))*.18
    normal=np.dstack((-dx,-dy,np.ones_like(dx)));normal/=np.linalg.norm(normal,axis=2,keepdims=True)
    nmap=image('m590-normal',normal*.5+.5)
    def material(name,color,metal,roughness):
        m=bpy.data.materials.new(name);m.use_nodes=True;m.diffuse_color=(*color,1)
        n,l=m.node_tree.nodes,m.node_tree.links;p=n.get('Principled BSDF')
        p.inputs['Base Color'].default_value=(*color,1);p.inputs['Metallic'].default_value=metal;p.inputs['Roughness'].default_value=roughness
        t=n.new('ShaderNodeTexImage');t.image=albedo
        mix=n.new('ShaderNodeMix');mix.data_type='RGBA';mix.blend_type='MULTIPLY';mix.inputs[0].default_value=1;mix.inputs[7].default_value=(*color,1)
        l.new(t.outputs[0],mix.inputs[6]);l.new(mix.outputs[2],p.inputs['Base Color'])
        t=n.new('ShaderNodeTexImage');t.image=rough;s=n.new('ShaderNodeSeparateColor');l.new(t.outputs[0],s.inputs[0])
        mul=n.new('ShaderNodeMath');mul.operation='MULTIPLY';mul.inputs[1].default_value=roughness;l.new(s.outputs[1],mul.inputs[0]);l.new(mul.outputs[0],p.inputs['Roughness'])
        t=n.new('ShaderNodeTexImage');t.image=nmap;nm=n.new('ShaderNodeNormalMap');nm.inputs['Strength'].default_value=.25;l.new(t.outputs[0],nm.inputs['Color']);l.new(nm.outputs[0],p.inputs['Normal']);return m
    steel=material('01 | parkerized steel',(.027,.031,.035),1,.72)
    receiver_finish=material('07 | anodized aluminium',(.022,.024,.027),1,.80)
    polymer=material('02 | moulded black polymer',(.026,.031,.035),0,.79)
    rubber=material('03 | textured rubber',(.016,.020,.024),0,.91)
    wear=material('04 | burnished steel',(.16,.18,.20),1,.48)
    brass=material('05 | brass shell head',(.48,.29,.09),1,.36)
    red=material('06 | red hull',(.28,.032,.019),0,.62)
    def smooth_rows(rows,closed=False):
        # Catmull-Rom only for the photographed stock/guard contours; no global subdivision.
        result=[];n=len(rows)
        for i in range(n if closed else n-1):
            a=rows[(i-1)%n] if closed else rows[max(0,i-1)]
            b=rows[i];c=rows[(i+1)%n];d=rows[(i+2)%n] if closed else rows[min(n-1,i+2)]
            for step in range(4):
                u=step/4
                result.append(tuple(.5*(2*b[k]+(-a[k]+c[k])*u+(2*a[k]-5*b[k]+4*c[k]-d[k])*u*u+(-a[k]+3*b[k]-3*c[k]+d[k])*u*u*u) for k in range(len(b))))
        if not closed:result.append(rows[-1])
        return result
    def finish(o,name,mat=steel,parent=body,bevel=.0006,rounded=False):
        o.name=name
        for collection in list(o.users_collection):collection.objects.unlink(o)
        asset.objects.link(o)
        if mat:o.data.materials.append(mat)
        if parent:o.parent=parent;o.matrix_parent_inverse=parent.matrix_world.inverted()
        if rounded:
            for face in o.data.polygons:face.use_smooth=len(face.vertices)==4
        if bevel:
            b=o.modifiers.new('Selective edge radius','BEVEL');b.width=bevel;b.segments=4 if rounded else 2;b.harden_normals=True
            b=o.modifiers.new('Weighted corner normals','WEIGHTED_NORMAL');b.keep_sharp=True
        return o

    def box(name,loc,dims,mat=steel,parent=body,bevel=.0006):
        bpy.ops.mesh.primitive_cube_add(size=1,location=xyz(loc));o=bpy.context.object;o.dimensions=(dims[0],dims[2],dims[1]);bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
        return finish(o,name,mat,parent,bevel)
    def mesh(name,verts,faces,mat=steel,parent=body,bevel=.0006,rounded=False):
        d=bpy.data.meshes.new(name);d.from_pydata([xyz(v) for v in verts],[],faces);d.update();o=bpy.data.objects.new(name,d);asset.objects.link(o)
        active(o);bpy.ops.object.mode_set(mode='EDIT');bpy.ops.mesh.select_all(action='SELECT');bpy.ops.mesh.normals_make_consistent(inside=False);bpy.ops.object.mode_set(mode='OBJECT')
        return finish(o,name,mat,parent,bevel,rounded)
    def loft(name,rings,mat=steel,parent=body,bevel=.0006,rounded=True):
        n=len(rings[0]);faces=[tuple(range(n-1,-1,-1)),tuple(range((len(rings)-1)*n,len(rings)*n))]
        faces += [(j*n+i,j*n+(i+1)%n,(j+1)*n+(i+1)%n,(j+1)*n+i) for j in range(len(rings)-1) for i in range(n)]
        return mesh(name,[v for ring in rings for v in ring],faces,mat,parent,bevel,rounded)
    def profile(name,points,width,mat=steel,parent=body,bevel=.0006,x=0,rounded=False):
        return loft(name,[[(x+s*width/2,y,z) for z,y in points] for s in (-1,1)],mat,parent,bevel,rounded)
    def cyl(name,loc,r,depth,mat=steel,parent=body,axis='X',sides=32,bevel=.00015):
        bpy.ops.mesh.primitive_cylinder_add(vertices=sides,radius=r,depth=depth,location=xyz(loc));o=bpy.context.object
        o.rotation_mode='QUATERNION';o.rotation_quaternion=Vector((0,0,1)).rotation_difference(xyz({'X':(1,0,0),'Y':(0,1,0),'Z':(0,0,1)}[axis]))
        bpy.ops.object.transform_apply(location=False,rotation=True,scale=False)
        o=finish(o,name,mat,parent,bevel,True)
        if bevel:o.modifiers['Selective edge radius'].segments=2
        return o
    def cut(o,cutter,bake_cutter=False):
        if bake_cutter:
            active(cutter)
            for mod in list(cutter.modifiers):bpy.ops.object.modifier_apply(modifier=mod.name)
        active(o);m=o.modifiers.new('Authored opening','BOOLEAN');m.object=cutter;m.operation='DIFFERENCE'
        while list(o.modifiers).index(m)>0:bpy.ops.object.modifier_move_up(modifier=m.name)
        bpy.ops.object.modifier_apply(modifier=m.name);bpy.data.objects.remove(cutter,do_unlink=True)
    def tube(name,loc,r,inner,depth,mat=steel,parent=body,axis='Z',sides=48):
        o=cyl(name,loc,r,depth,mat,parent,axis,sides)
        cut(o,cyl('CUT',loc,inner,depth+.004,None,None,axis,sides,0));return o
    # Hollow receiver, not a dark decal masquerading as the two service openings.
    section=[(-.019,.022),(.019,.022),(.020,.065),(.0185,.076),(.013,.083),(0,.085),(-.013,.083),(-.0185,.076),(-.020,.065)]
    def rear_seam_z(y):return .014+(y-.022)*.204
    rear_section=[(x,y-max(0,y-.065)/.020*.009) for x,y in section]
    receiver=loft('590A1 receiver forging',[[(x,y-max(0,y-.065)/.020*drop,rear_seam_z(y-max(0,y-.065)/.020*drop) if z==.025 else z) for x,y in section] for z,drop in ((.025,.009),(.012,.006),(-.005,.002),(-.025,0),(-.194,0))],receiver_finish,bevel=.0012,rounded=True)
    # Rear shoulders slope below the old rectangular chamber. Taper only its
    # roof above the rearward visible-bolt surface; do not grow the exterior.
    cut(receiver,loft('CUT receiver chamber',[
        [(-.015,.0275,z),(.015,.0275,z),(.015,.070,z),(width,top,z),(-width,top,z),(-.015,.070,z)]
        for z,width,top in ((-.1885,.015,.0775),(-.025,.015,.0775),(-.005,.012,.074),(.0105,.010,.071))
    ],None,None,0,False))
    cut(receiver,box('CUT ejection window',(.019,.063,-.132),(.016,.024,.075),None,None,.005),True)
    cut(receiver,box('CUT loading opening',(0,.024,-.068),(.023,.016,.080),None,None,0))
    cut(receiver,cyl('CUT loading-to-tube channel',(0,.0348,-.152),.0096,.170,None,None,'Z',48,0))
    for x in (-.0132,.0132):cut(receiver,box('CUT action bar channel',(x,.040,-.190),(.0034,.006,.018),None,None,0))
    # Seat the metal button on the crown's actual rear slope, continuing onto the tang.
    # Keep the button's support through Z .032; only the exposed continuation tapers.
    profile('Rear tang',[(.021,.058),(.033,.058),(.033,.07415),(.025,.076),(.021,.07692)],.029,bevel=.0004)
    safety_top=lambda z:.076+(.025-z)*(.003/.013)
    from mathutils.bvhtree import BVHTree
    bpy.context.view_layer.update()
    verts=[];faces=[]
    for o in (receiver,bpy.data.objects['Rear tang']):
        ev=o.evaluated_get(bpy.context.evaluated_depsgraph_get());data=ev.to_mesh();data.calc_loop_triangles();offset=len(verts)
        verts.extend(C.inverted().to_4x4()@ev.matrix_world@v.co for v in data.vertices)
        faces.extend(tuple(offset+i for i in f.vertices) for f in data.loop_triangles);ev.to_mesh_clear()
    seat=BVHTree.FromPolygons(verts,faces,all_triangles=True);safety_rings=[]
    for i in range(19):
        z=.014+i*.001
        bottom=[(x,seat.ray_cast(Vector((x,.095,z)),Vector((0,-1,0)),.04)[0].y-.0001,z) for x in (-.005,0,.005)]
        safety_rings.append(bottom+[(x,y+.0027,z) for x,y,z in reversed(bottom)])
    loft('Tang safety',safety_rings,steel,bevel=.00015,rounded=True)
    for z in (.017,.020,.023,.026,.029):
        profile('Safety traction ridge',[(z-.0004,safety_top(z-.0004)+.0025),(z+.0004,safety_top(z+.0004)+.0025),(z+.0004,safety_top(z+.0004)+.0031),(z-.0004,safety_top(z-.0004)+.0031)],.009,steel,bevel=.0001)
    for z,y in ((-.017,.045),(-.027,.032)):
        cyl('Trigger plate cross pin',(0,y,z),.0024,.040,wear,axis='X')
    box('Action release button',(-.019,.019,.004),(.004,.008,.014),polymer)
    # Original editable rollmark, no downloaded decals.
    d=bpy.data.curves.new('M590A1 rollmark','FONT');d.body='590A1  12 GA';d.size=.0026;d.extrude=.000025
    d.resolution_u=2;marking_font(d,'stamp')
    y=.061
    (x0,y0),(x1,y1)=section[1:3]
    slope=(x1-x0)/(y1-y0);wall=x0+(y-y0)*slope
    o=bpy.data.objects.new('M590A1 left rollmark',d);asset.objects.link(o);o.location=xyz((-wall,y,-.033))
    rise=Vector((-slope,1,0)).normalized();out=Vector((-1,-slope,0)).normalized()
    o.rotation_euler=Matrix((xyz((0,0,1)),xyz(rise),xyz(out))).transposed().to_euler()
    o.data.materials.append(wear);o.parent=body
    active(o);bpy.ops.object.convert(target='MESH')
    # Physical cavity surfaces remain open; elevator is above the belly mouth.
    box('Elevator shelf',(0,.075,-.068),(.031,.002,.055),steel,bevel=.0003)
    box('Bolt carrier',(0,.068,breech_z+.024),(.020,.019,.048),wear,bolt,.001)
    # The broad visible bolt face closes the window and retreats with the bolt, not the receiver.
    box('Visible bolt surface',(.014,.061,-.132),(.003,.014,.073),wear,bolt,.0025)
    cyl('Visible bolt pin',(.0158,.068,-.133),.0016,.0008,steel,bolt,axis='X',sides=24)
    box('Visible extractor relief',(.0158,.061,-.155),(.0007,.002,.018),steel,bolt,.0003)
    cyl('Bolt face',(0,.068,breech_z+.002),.0092,.004,wear,bolt,axis='Z')
    # Nominal barrel is closed-breech to muzzle; exposed portion starts at receiver nose.
    barrel_radius=.0129
    tube('Heavy barrel',(0,.068,(muzzle_z+breech_z)/2),barrel_radius,.0093,BARREL)
    tube('Barrel crown',(0,.068,muzzle_z+.002),barrel_radius,.0093,.004)
    # Permanent 12g adapter: sleeve overlaps the barrel, with an open bore and
    # a forward contact face for the future suppressor (not a suppressor itself).
    tube('12g adapter collar',(0,.068,muzzle_z+.004),.0155,.01305,.008,sides=32)
    tube('12g adapter nose',(0,.068,muzzle_z-.006),.0145,.0093,.012,sides=32)
    tube('Magazine tube',(0,.0348,(-.175+muzzle_z+.012)/2),.013,.0095,-muzzle_z-.012-.175)
    cap_z=muzzle_z+.022
    cap=cyl('Threaded clean-out cap',(0,.0348,cap_z),.0142,.020,steel,axis='Z')
    for i in range(16):
        a=i*math.tau/16
        flute=cyl('CUT cap flute',(.0144*math.cos(a),.0348+.0144*math.sin(a),cap_z),.0011,.013,None,None,'Z',12,0)
        cut(cap,flute)
    box('Barrel lug',(0,.052,muzzle_z+.100),(.020,.030,.024),bevel=.002)
    cyl('Barrel lug screw',(0,.052,muzzle_z+.100),.003,.025,steel,axis='X')
    # AIMPRO-style integrated rail/rear sight, not a bridge over the factory ring.
    # Reference: jerkingthetrigger.com/2013/10/29/aimpro-tactical-ghost-ring-rail/
    # Scout-style game-art extension for the PM II, not AIMPRO manufacturer CAD.
    # Keep receiver screw seats and fixed ghost-ring ears; cantilever grows forward.
    rail_front=-.2572076;rail_top=.091;base_top=.0865
    base_rings=[[(x,y,rail_front) for x,y in (
        (-picatinny.NECK_HALF,.083),(0,.083),(picatinny.NECK_HALF,.083),
        (picatinny.NECK_HALF,base_top),(0,base_top),(-picatinny.NECK_HALF,base_top))]]
    for z in (-.190,-.040):
        bottom=[(x,seat.ray_cast(Vector((x,.100,z)),Vector((0,-1,0)),.03)[0].y-.00005,z) for x in (-picatinny.NECK_HALF,0,picatinny.NECK_HALF)]
        base_rings.append(bottom+[(x,base_top,z) for x,_,_ in reversed(bottom)])
    rail_base=loft('Optic rail receiver base',base_rings,receiver_finish,bevel=.0001,rounded=False)
    for name, outline, spans in [
        ('Optic rail groove bed',picatinny.section(rail_top,base_top,slot=True),[(rail_front,-.0805478)]),
        ('Optic Picatinny lug',picatinny.section(rail_top,base_top),picatinny.lands(rail_front,-.0805478,-.168)),
    ]:
        for a,b in spans:
            loft(name,[[(x,y,z) for x,y in outline] for z in (a,b)],receiver_finish,bevel=0,rounded=False)
    for z in (-.174,-.144,-.104,-.075):
        cut(rail_base,cyl('CUT rail screw pocket',(0,.086,z),.0028,.008,None,None,'Y',12,0))
        cut(receiver,cyl('CUT receiver tapped seat',(0,.084,z),.0015,.004,None,None,'Y',12,0))
        head=cyl('Optic rail mounting screw',(0,.0857,z),.0026,.0016,steel,axis='Y',sides=16,bevel=.0001)
        head.modifiers['Selective edge radius'].segments=1
        cyl('Optic rail screw shank',(0,.0835,z),.0014,.003,steel,axis='Y',sides=8,bevel=0)
        cut(head,box('CUT rail screw drive',(0,.0865,z),(.0036,.0006,.00065),None,None,0))
    rail_base.modifiers['Selective edge radius'].segments=1
    box('Ghost ring pedestal',(0,.0877,-.058),(.012,.0024,.026),steel,bevel=.0004)
    tube('Ghost ring aperture',(0,.096,-.058),.0075,.0048,.0055,axis='Z')
    cyl('Rear sight elevation head',(0,.089,-.067),.0026,.0012,steel,axis='Y',sides=24)
    cyl('Rear sight windage head',(.0063,.0885,-.058),.0015,.001,steel,axis='X',sides=24)
    for x in (-.010,.010):
        # The toes straddle the center rail and seat directly on the receiver crown.
        profile('Rear sight protective ear',[(-.079,.0815),(-.079,.094),(-.064,.104),(-.060,.106),(-.045,.106),(-.040,.101),(-.040,.0815)],.0025,steel,x=x,bevel=.0004)
    # Connected low skirts/base from owner 08:20-25, retaining both protective
    # cheeks and the central blade. Exact transverse spacing remains inferred.
    saddle=[]
    for i in range(-4,5):
        x=i*.0095/4;seat_y=.068+math.sqrt(barrel_radius**2-x**2)-.00025
        saddle.append([(x,y,muzzle_z+z) for z,y in ((.060,seat_y),(.009,seat_y),(.010,.084),
                                                   (.027,.084),(.029,.090),(.039,.090))])
    front_base=loft('Front sight pedestal',saddle,bevel=.0005,rounded=False)
    box('Front sight blade',(0,.088,muzzle_z+.020),(.0026,.016,.0032),wear,bevel=.00015)
    for x in (-.008,.008):
        cheek=profile('Front sight protective cheek',[(muzzle_z+.055,.081),(muzzle_z+.011,.081),(muzzle_z+.011,.087),(muzzle_z+.014,.090),(muzzle_z+.017,.095),(muzzle_z+.0175,.098),(muzzle_z+.019,.0995),(muzzle_z+.021,.100),(muzzle_z+.024,.0995),(muzzle_z+.027,.098),(muzzle_z+.033,.094),(muzzle_z+.040,.089)],.0025,x=x,bevel=0)
        active(front_base);m=front_base.modifiers.new('Connected protective shroud','BOOLEAN');m.object=cheek;m.operation='UNION'
        while list(front_base.modifiers).index(m)>0:bpy.ops.object.modifier_move_up(modifier=m.name)
        bpy.ops.object.modifier_apply(modifier=m.name);bpy.data.objects.remove(cheek,do_unlink=True)
    laser_z=-.575  # Full fixture clears the cap fluting, ahead of pump travel.
    mounts={
        'optic':{'pos':[0,rail_top,-.168],'rot':[0,0,0],'parent':'receiver'},
        'muzzle':{'pos':[0,.068,muzzle_z-.012],'rot':[0,0,0],'parent':'receiver'},
        'rail':{'pos':[0,.009,laser_z],'rot':[0,0,0],'parent':'receiver'},
    }
    for name,data in mounts.items():
        mount=empty('MOUNT_'+name,data['pos'],body)
        mount.rotation_euler=(C@Matrix.Rotation(data['rot'][2],3,'Z')@C.inverted()).to_euler()
    # Fixed magazine-tube clamps, ahead of the pump and behind the clean-out
    # cap. The short underside rail never follows the moving forend.
    # Keep the rear clamp just forward of the barrel lug as well.
    for z in (laser_z+.003,laser_z-.015):
        tube('Laser rail tube clamp',(0,.0348,z),.016,.01295,.008,steel,sides=24)
        cyl('Laser rail clamp screw',(.015,.0348,z),.002,.004,steel,axis='X',sides=24)
    box('Laser rail adapter web',(0,.0165,laser_z),(.014,.009,.055),steel)
    bpy.context.view_layer.update()
    picatinny.build_rail('Laser rail adapter',bpy.data.objects['MOUNT_rail'].matrix_world@Matrix.Rotation(math.pi,4,'Y'),-.0226,.0226,steel,body,asset)
    # Fixed conventional stock, neck/comb/toe loft; no pistol grip or adjustable tube.
    guard=profile('Metal trigger guard',smooth_rows([(-.050,.022),(-.027,.022),(.014,.022),(.023,.017),(.025,.006),(.022,-.005),(.014,-.012),(-.005,-.016),(-.022,-.015),(-.035,-.011),(-.042,-.003),(-.044,.005)],True),.010,bevel=.0006)
    cut(guard,profile('CUT trigger window',smooth_rows([(-.040,.018),(-.022,.019),(.011,.019),(.018,.015),(.019,.006),(.016,-.003),(.009,-.009),(-.005,-.0125),(-.021,-.0115),(-.030,-.008),(-.036,-.002),(-.039,.005)],True),.028,None,None,0),True)
    profile('Curved trigger',smooth_rows([(-.002,.022),(-.005,.017),(-.006,.010),(-.008,.005),(-.012,.001),(-.015,-.0005),(-.012,.000),(-.009,.0015),(-.005,.005),(-.003,.011),(.001,.022)],True),.0045,wear,trigger,.00015)
    stock_rings=[]
    # Explicit crest, shallow comb valley and narrower wrist termination, traced from the unwarped photo.
    # 0.10 mm inward lower-wrist relief removes the coarse-glove neck contact;
    # shared hands/calibration stay unchanged, with no tessellation exemption.
    stock_profile=[(.025,.076,.022,.040),(.042,.065,.005,.032),(.057,.053,-.021,.033),(.068,.044,-.040,.034),(.081,.0365,-.0360,.035),(.094,.038,-.0321,.037),(.108,.041,-.028,.039),(.126,.039,-.028,.043),(.180,.035,-.046,.046),(.240,.031,-.072,.047),(.310,.027,-.103,.048)]
    # First ring follows the actual receiver polygon AND its angled mating plane.
    # Preserve its corners; do not bridge the old gap with an added filler or stock offset.
    seam_ring=[]
    for i,(x,y) in enumerate(rear_section):
        nx,ny=rear_section[(i+1)%len(rear_section)]
        for step in range(4):
            u=step/4;px=x+(nx-x)*u;py=y+(ny-y)*u
            seam_ring.append((px,py,rear_seam_z(py)))
    stock_angles=[math.atan2(x,y-.049) for x,y,z in seam_ring]
    stock_rings.append(seam_ring)
    for z,top,bottom,width in smooth_rows(stock_profile)[1:]:
        # Only the local lower wrist is piecewise straight: a deliberate corner at
        # the neck low point and slanted flat run, not Catmull-Rom through that corner.
        if .057<=z<=.126:
            for a,b in zip(stock_profile,stock_profile[1:]):
                if a[0]<=z<=b[0]:
                    bottom=a[2]+(b[2]-a[2])*(z-a[0])/(b[0]-a[0]);break
        centre=(top+bottom)/2;radius=(top-bottom)/2
        stock_rings.append([(width/2*math.sin(a),centre+radius*math.copysign(abs(math.cos(a))**.65,math.cos(a)),z) for a in stock_angles])
    def butt_ring(offset,angles=None):
        if angles is None:angles=[i*math.tau/24 for i in range(24)]
        return [(.025*math.copysign(abs(math.sin(a))**.45,math.sin(a)),butt_y+.068*math.cos(a),butt_z+.006*math.cos(a)+offset) for a in angles]
    stock_rings.append(butt_ring(-.025,stock_angles))
    stock=loft('Conventional synthetic stock',stock_rings,polymer,bevel=.001,rounded=True)
    # The exposed tang continuation follows the evaluated crown transversely as
    # well as longitudinally; a flat full-width metal slab leaves proud shoulders.
    bpy.context.view_layer.update()
    ev=stock.evaluated_get(bpy.context.evaluated_depsgraph_get());data=ev.to_mesh();data.calc_loop_triangles()
    crown=BVHTree.FromPolygons([C.inverted().to_4x4()@ev.matrix_world@v.co for v in data.vertices],[tuple(f.vertices) for f in data.loop_triangles],all_triangles=True);ev.to_mesh_clear()
    tang_rings=[]
    for z,width in ((.033,.029),(.036,.024),(.039,.018),(.042,.010)):
        top=[];bottom=[]
        for i in range(9):
            x=width*(i/8-.5)
            y=.07415 if z==.033 else crown.ray_cast(Vector((x,.1,z)),Vector((0,-1,0)),.1)[0].y-.0001
            top.append((x,y,z));bottom.append((x,.058 if z==.033 else y-.002,z))
        tang_rings.append(bottom+list(reversed(top)))
    loft('Rear tang crown continuation',tang_rings,steel,bevel=.0001,rounded=True)
    pad=loft('Rubber buttpad',[butt_ring(-.025),butt_ring(0)],rubber,bevel=.0005,rounded=True)
    # Disjoint diamond prisms cut the recessed lattice in one pass, leaving the rubber border intact.
    diamond_faces=[(3,2,1,0),(4,5,6,7)]+[(i,(i+1)%4,4+(i+1)%4,4+i) for i in range(4)]
    verts=[];faces=[]
    for side in (-1,1):
        for row in range(2):
            for i in range(19):
                y=-.106+i*.0065+row*.00325
                z=butt_z+.006*(y-butt_y)/.068-.007-row*.010
                faces.extend(tuple(len(verts)+j for j in face) for face in diamond_faces)
                verts.extend((side*.027+dx,y+dy,z+dz) for dx in (-.0085,.0085)
                             for dy,dz in ((0,-.0056),(.0028,0),(0,.0056),(-.0028,0)))
    cut(pad,mesh('CUT buttpad lattice',verts,faces,None,None,0))
    cyl('Stock sling stud',(0,-.081,.255),.0025,.009,steel,axis='Y')
    tube('Stock sling eye',(0,-.087,.255),.004,.0025,.003,steel,axis='X',sides=24)
    # Factory full bottom / twin short side Picatinny rails and ribbed tri-rail forend.
    slide=loft('Factory ribbed slide',[[(r*math.cos(a),.0348+r*math.sin(a),z) for a in [i*math.tau/48 for i in range(48)]] for z,r in [(-.505,.0185),(-.500,.021),(-.493,.0225),(-.310,.0225),(-.299,.0215),(-.293,.020),(-.289,.0185)]],polymer,forend,bevel=.0007)
    cut(slide,cyl('CUT slide bore',(0,.0348,-.394),.014,.216,None,None,'Z',48,0))
    for i in range(14):
        rib=tube('Forend grip rib',(0,.0348,-.301-i*.009),.0245,.0215,.005,polymer,forend)
        rib.modifiers['Selective edge radius'].width=.0012;rib.modifiers['Selective edge radius'].segments=3
    for x in (-.0132,.0132):box('Twin action bar',(x,.040,-.290),(.0024,.004,.280),steel,forend,.0005)
    profile('Bottom rail spine',[(-.500,.014),(-.494,.009),(-.301,.009),(-.294,.014),(-.294,.018),(-.500,.018)],picatinny.NECK_HALF*2,polymer,forend,.0003)
    crown,groove=.004,-.298
    empty('MOUNT_foregrip',(0,crown,groove),forend)
    for a,b in picatinny.lands(-.500,-.294,groove):
        loft('Bottom Picatinny lug',[[(x,crown-y,z) for x,y in picatinny.section()] for z in (a,b)],polymer,forend,0)
    for x in (-.023,.023):
        profile('Side rail transition',[(-.501,.032),(-.497,.024),(-.425,.024),(-.420,.032),(-.424,.046),(-.495,.046)],.004,polymer,forend,.0012,x=x)
        for i in range(7):
            z=-.428-i*picatinny.PITCH
            side=1 if x>0 else -1
            loft('Side Picatinny lug',[[(side*(.028+depth),.0355+across,z+dz)
                for across,depth in picatinny.section(bottom=-.010)]
                for dz in (-picatinny.LAND/2,picatinny.LAND/2)],polymer,forend,0,False)
    # Crown/barrel clearance remains a genuine open scallop throughout the stroke.
    for o in list(asset.objects):
        if o.type=='MESH' and (o.name.startswith('Factory ribbed slide') or o.name.startswith('Forend grip rib')):
            cut(o,cyl('CUT pump barrel clearance',(0,.068,-.394),.0136,.290,None,None,'Z',48,0))
    # Insertion hull is a base datum with body extending 70mm forward (-Z).
    cyl('Red shell hull',(0,0,-.041),.00906,.058,red,shell,axis='Z',sides=32)
    cyl('Brass shell head',(0,0,-.006),.010,.012,brass,shell,axis='Z')
    cyl('Shell rim',(0,0,-.001),.01105,.002,brass,shell,axis='Z')
    cyl('Shell primer',(0,0,.0001),.0026,.0002,wear,shell,axis='Z',sides=16)
    sockets={'muzzle':[0,.068,muzzle_z-.012],'ejection':[.0205,.063,-.132],'sight':[0,.096,-.058],
             'loading':[0,.024,-.068],'chamber':[0,.068,breech_z]}
    for name,pos in sockets.items():empty('SOCKET_'+name,pos,rig)
    def surface_uv(o):
        # Deterministic planar UVs; no randomized island packer or primitive UVs.
        for layer in list(o.data.uv_layers):o.data.uv_layers.remove(layer)
        uv=o.data.uv_layers.new(name='Surface UV')
        for face in o.data.polygons:
            axis=max(range(3),key=lambda i:abs(face.normal[i]));axes=[i for i in range(3) if i!=axis]
            for loop in face.loop_indices:
                v=o.data.vertices[o.data.loops[loop].vertex_index].co
                uv.data[loop].uv=(v[axes[0]]*8,v[axes[1]]*8)
    for o in list(asset.objects):
        if o.type=='MESH':surface_uv(o)
    clips,controls=author_actions(ROOT,asset,rig,[rig,body,forend,bolt,trigger,shell],forend,bolt,trigger,shell)
    scene['clips']=json.dumps(clips);scene['basis']='game (x,y,z) -> Blender (x,-z,y); export_yup=True'
    scene.frame_start=0;scene.frame_end=360

    def pose(name,t=0):
        for o in scene.objects:
            if o.animation_data:
                o.animation_data.action=None
                for track in o.animation_data.nla_tracks:track.mute=track.name!=name
        f=t*120;scene.frame_set(math.floor(f),subframe=f-math.floor(f));bpy.context.view_layer.update()
    def aim(o,target):o.rotation_euler=(Vector(target)-o.location).to_track_quat('-Z','Y').to_euler()
    def camera(name,loc,target,scale):
        d=bpy.data.cameras.new(name);d.type='ORTHO';d.ortho_scale=scale
        o=bpy.data.objects.new(name,d);studio.objects.link(o);o.location=xyz(loc);aim(o,xyz(target));return o
    cams={
        'hero':camera('hero',(.65,.40,.95),(0,.025,-.13),1.25),
        'left':camera('left',(-1.5,.03,-.14),(0,.03,-.14),1.12),
        'right':camera('right',(1.5,.03,-.14),(0,.03,-.14),1.12),
        'loading':camera('loading',(-.32,-.35,.22),(0,.03,-.04),.38),
        'hands':camera('hands',(-.40,.25,.14),(0,.00,-.20),.85),
        'sights':camera('sights',(0,.096,.14),(0,.096,muzzle_z),.070),
    }
    for name,pos,power,color,size in [('Key',(-.3,.7,-.1),80,(1,.92,.83),.8),('Fill',(.4,.3,.2),50,(.82,.9,1),.6),('Rim',(.1,.3,-.6),65,(1,1,1),.5)]:
        d=bpy.data.lights.new(name,'AREA');d.energy=power;d.color=color;d.size=size
        o=bpy.data.objects.new(name,d);studio.objects.link(o);o.location=xyz(pos);aim(o,xyz((0,.03,-.12)))
    scene.world=bpy.data.worlds.new('World')
    scene.world.color=(.12,.12,.12)
    # Preserve the original preview's effective node background after factory reset.
    scene.world.use_nodes=True
    background=scene.world.node_tree.nodes.get('Background')
    background.inputs['Color'].default_value=(0.05087608844041824,)*3+(1,)
    background.inputs['Strength'].default_value=1
    scene.render.engine='BLENDER_EEVEE';scene.eevee.taa_render_samples=32
    scene.render.resolution_x=1600;scene.render.resolution_y=900;scene.render.resolution_percentage=100
    scene.render.image_settings.file_format='PNG';scene.render.film_transparent=False;scene.view_settings.view_transform='AgX';scene.view_settings.exposure=-1.8
    if quick:
        scene.render.resolution_percentage=50;scene.eevee.taa_render_samples=8
    scene.camera=cams['hero'];pose('Idle')
    notes=bpy.data.texts.new('M590_README');notes.write('GENERATED PREVIEW: edit tools/blender/m590/; rebuild from Python, not this blend.\nFactory590A1 SKU50774 exterior reconstruction, metres. Manufacturer nominal OAL1003.3mm / barrel469.9mm / LOP352.425mm; local profiles remain photo estimates. Native seven NLA actions.\nSelect matching NLA tracks on all objects; review skins excluded from GLB.89mm stroke is provisional, not certified factory travel.\nRuntime owns reactive recoil and live casing pools; this asset has no Fire action or spent case.\n')
    bpy.context.preferences.filepaths.save_version=0
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'m590.blend'),compress=True)
    if render:
        render_dir=OUT/'renders'
        render_dir.mkdir(parents=True,exist_ok=True)
        hc=bpy.data.collections['M590 | authored hands (shared appearance)'];hc.hide_render=True
        for name,cam in cams.items():
            scene.camera=cam;scene.render.filepath=str(render_dir/(name+'.png'));bpy.ops.render.render(write_still=True)
        hc.hide_render=False;scene.camera=cams['hands']
        inspect_samples=[phase*clips['Inspect']['duration'] for phase in (.23,.48,.71)]
        for name,times in {'Pump':[0,.144,.2475,.369,.45],'Reload_Tactical':[0,.187,.32,.451,.462,.55],
                           'Reload_Empty':[.209,.418,.57,.646,.665,.741,.836,.8835,.95],'Inspect':inspect_samples}.items():
            for t in times:
                pose(name,t);scene.render.filepath=str(render_dir/f'{name}-{t:.4f}.png');bpy.ops.render.render(write_still=True)
    # Restore identity/scale-one parents before copying, including the hidden hull.
    for o in scene.objects:
        if o.animation_data:
            for track in o.animation_data.nla_tracks:track.mute=True
    scene.frame_set(0)
    for o in [rig,body,forend,shell]:o.location=(0,0,0);o.rotation_quaternion=(1,0,0,0);o.scale=(1,1,1)
    bolt.location=xyz((0,.068,breech_z+.024));trigger.location=xyz((0,.022,-.002))
    bpy.context.view_layer.update()
    export=bpy.data.collections.new('EXPORT | evaluated copies');scene.collection.children.link(export)
    copies={}
    for o in list(asset.objects):
        clone=o.copy()
        if o.data:clone.data=o.data.copy()
        export.objects.link(clone);clone.parent=None;clone.matrix_world=o.matrix_world.copy();copies[o]=clone
    for source,clone in copies.items():
        if source.parent:
            world=clone.matrix_world.copy();clone.parent=copies[source.parent];clone.matrix_world=world
    for clone in list(export.objects):
        if clone.type!='MESH':continue
        active(clone)
        for mod in list(clone.modifiers):
            # Retain full editable radii above; two segments suffice for these
            # sub-millimetre rubber/rib edges in the evaluated runtime copy.
            if mod.type=='BEVEL' and clone.name.startswith(('Rubber buttpad','Forend grip rib')):
                mod.segments=2
            if mod.type=='BEVEL' and clone.name.startswith(('Optic Picatinny lug','Optic rail receiver foot')):
                mod.segments=1
            bpy.ops.object.modifier_apply(modifier=mod.name)
        surface_uv(clone)
    consolidate_finishes(list(export.objects), rough, OUT)
    for parent in sorted({o.parent for o in export.objects if o.type=='MESH'},key=lambda o:o.name):
        group=[o for o in export.objects if o.type=='MESH' and o.parent==parent]
        active(group[0])
        for o in group:o.select_set(True)
        if len(group)>1:bpy.ops.object.join()
        joined=bpy.context.object;joined.name=parent.name.replace('.001','')+'_mesh'
        materials=list(joined.data.materials);unique=[];remap={}
        for i,m in enumerate(materials):
            if m not in unique:unique.append(m)
            remap[i]=unique.index(m)
        indices=[remap[p.material_index] for p in joined.data.polygons];joined.data.materials.clear()
        for m in unique:joined.data.materials.append(m)
        for polygon,i in zip(joined.data.polygons,indices):polygon.material_index=i
    for source,clone in copies.items():
        if source.type=='EMPTY':source.name='SOURCE_'+source.name;clone.name=source.name.removeprefix('SOURCE_')
    prepare_export_actions(copies, clips)
    build_mechanical_skin(export, [copies[o] for o in (body,forend,bolt,trigger)], clips)
    bpy.ops.object.select_all(action='DESELECT')
    for o in export.objects:o.select_set(True)
    bpy.context.view_layer.objects.active=copies[rig]
    with without_review_hands():
        bpy.ops.export_scene.gltf(filepath=str(OUT/'m590.glb'),export_format='GLB',use_selection=True,
            export_animations=True,export_animation_mode='ACTIONS',export_merge_animation='NLA_TRACK',export_frame_range=False,
            export_force_sampling=False,export_optimize_animation_keep_anim_object=True,
            export_sampling_interpolation_fallback='LINEAR',export_extras=True,export_yup=True,export_cameras=False,export_lights=False)
    raw=(OUT/'m590.glb').read_bytes();length,kind=struct.unpack_from('<II',raw,12);assert kind==0x4e4f534a
    j=json.loads(raw[20:20+length])
    validate_export(j, raw[28+length:], clips)
    triangles=sum(j['accessors'][p['indices']]['count']//3 for n in j['nodes'] if 'mesh' in n for p in j['meshes'][n['mesh']]['primitives'])
    stats={'triangleInstances':triangles,'primitives':sum(len(m['primitives']) for m in j['meshes']),
           'materials':len(j['materials']),'images':len(j['images']),'bytes':len(raw)}
    assert triangles<80000 and stats['primitives']==2 and stats['materials']==1 and stats['images']==3 and len(raw)<=12*1024*1024,stats
    pose('Idle')
    vertices=[C.inverted().to_4x4()@rig.matrix_world.inverted()@o.matrix_world@v.co for o in asset.objects if o.type=='MESH' and o.parent!=shell for v in o.data.vertices]
    bounds=[[min(v[i] for v in vertices) for i in range(3)],[max(v[i] for v in vertices) for i in range(3)]]
    ref=json.loads((ROOT/'src/weapons/authored/m590/hand-reference.json').read_text())
    manifest={'asset':'Mossberg 590A1 Tactical SKU50774 base / 18.5-inch / 6+1 / AIMPRO-style integrated sight rail / fixed synthetic stock / tri-rail',
        'status':'Provisional runtime review prototype; strict 1:1 and final human visual/gameplay approval pending',
        'units':'metres','blenderForward':'+Y','blenderUp':'+Z','runtimeBasis':'-Z forward / +Y up / +X right; no adapter basis transform',
        'source':'tools/blender/m590/build.py + tools/blender/m590/ + tools/blender/m590/actions.py + tools/blender/m590/hand-reference.ts','stats':stats,'clips':clips,
        'aliases':{'pump':'Pump','reloadTac':'Reload_Tactical','reloadEmpty':'Reload_Empty','inspect':'Inspect','draw':'Draw','holster':'Holster'},
        'textures':{'resolution':1024,'packed':True,'embedded':True,'method':'UV0 original albedo/normal; UV1 padded scalar finish atlas; exact linear vertex colours; no photographic inputs'},
        'dimensions':{'sourceBounds':bounds,'caseLength':.07,'rimRadius':.01105,'barrelLength':BARREL,'exposedBarrelLength':-.194-muzzle_z,'overallLength':OAL,'lengthOfPull':LOP,'nominalBarrelInches':18.5,
                      'triggerFace':list(trigger_patch),'buttCenter':[0,butt_y,butt_z],'closedBreech':[0,.068,breech_z],'barrelCrown':[0,.068,muzzle_z]},
        'reference':{'manufacturer':'O.F. Mossberg & Sons','model':'590A1 Tactical','sku':'50774','year':2016,'stock':'fixed black synthetic, no positions',
                     'specification':'https://resources.mossberg.com/hubfs/press_releases/Mossberg-Introduces-7-Shot-Versions-of-590A1-and-590-PR-1-4-2016-FINAL.pdf',
                     'photoCatalog':'https://resources.mossberg.com/hubfs/eBook_PDF/Mossberg-2016-NewProducts.pdf','photoPage':2,'photoSide':'right/ejection'},
        'sockets':sockets,'mounts':mounts,
        'ejectionDirection':[.84,.42,.28],'mechanism':{'stroke':ref['pump']['stroke'],'boltRest':[0,.068,breech_z+.024],'triggerPivot':[0,.022,-.002],'triggerPull':-.28},
        'shell':{'caseLen':.07,'rimR':.01105},'fxClass':'shotgun','opticGlass':None,'contactWindows':ref['contactWindows'],
        'notes':['Manufacturer nominal barrel/OAL/LOP anchors; local exterior profile estimates from catalog photograph, not manufacturing CAD.',
                 'No exported arms, spent case, optic, baked shot recoil, or gameplay balance changes.',
                 'shell_insert is not a detachable magazine; adapter owns visibility from authored scale.',
                 'Low receiver rail with integrated rear ghost ring; no removable irons.',
                 '12g adapter remains permanent under the suppressor fit (suppressor12g can); TOR Mini uses a fixed forward magazine-tube clamp rail.',
                 'SOCKET_muzzle emits at the adapter exit/MOUNT_muzzle; DATUM_barrel_crown preserves the original factory barrel measurement.']}
    (OUT/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    print('M590_EXPORT_STATS',json.dumps(stats))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,default=ROOT/'.cache/blender/weapons/m590')
    parser.add_argument('--render',action='store_true')
    parser.add_argument('--quick',action='store_true',help='Preview resolution/samples only')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    build(args.output.resolve(),args.render,args.quick)


if __name__=='__main__':
    main()
