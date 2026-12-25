"""M4 named assemblies, twin-only detail and sockets."""
import math
import bpy
from mathutils import Vector, Matrix
import picatinny
from weapon_kit.detail import Detail
from weapon_kit.finishes import CUT

WHITE = (.42,.42,.40)

def detail(d, bore, gas, guard_rear, guard_front):
    """Everything only the bake sees, in game coordinates. Markings follow photographs of a Colt M4A1 lower
    and the RIS II FSP rail; the serial is invented."""
    lower, upper = 'Colt lower forging', 'Colt upper forging'
    d.roundel(lower,'C',-1,.0200,(-.080,.0400),.0040,color=CUT)
    for label,y,cap in [('PROPERTY',.0332,.0021),('OF U.S. GOVT.',.0299,.0015),('M4A1 CARBINE',.0271,.0015),('CAL 5.56 MM.',.0243,.0015),('W556182',.0208,.0018)]:
        d.text(lower,label,-1,.0200,(-.080,y),cap,align='CENTER',color=CUT,depth=-1.6)
    d.matrix_code(lower,-1,.0199,(-.0525,.0190),.0050,CUT)
    for label,y in [('COLT DEFENSE',.0545),('HARTFORD, CONN.',.0521),('U.S.A.',.0497)]:
        d.text(lower,label,-1,.0176,(.0040,y),.0012,align='CENTER',color=CUT,depth=-1.2)
    for word,at in [('SAFE',(.050,.0540)),('SEMI',(.029,.0555)),('AUTO',(.0165,.0520))]:
        d.text(lower,word,-1,.018,at,.0015,color=CUT,depth=-1.2)
    # The property office's lasered label.
    for label,y in [('CAGE 13629',.0385),('PART# 12972700',.0362),('SERIAL# W556182',.0339)]:
        d.text(lower,label,1,.0199,(-.0590,y),.0013,'sans',color=WHITE,depth=-.3)
    d.matrix_code(lower,1,.0199,(-.0885,.0362),.0056,WHITE)
    d.text('USGI formed aluminum body','11 14',-1,.0123,(-.079,-.052),.0022,'sans',color=CUT,depth=-1.2)
    for side in (-1,1):
        # The well's flared lip and the step the catch sits behind.
        d.slot(lower,side,.0199,(-.0975,.0178),(-.0400,.0074),.0011,.6,round=.35)
        if side==-1:d.slot(lower,side,.0199,(-.0610,.0560),(-.0610,.0125),.0010,.5,round=.3)
        for point in [(.0065,.0405),(-.0125,.0470)]:d.pin(lower,side,.0175,point,2.0)
        d.pin(lower,side,.0178,(.041,.0335),1.3)
    # Forge marks and the relieved pocket the dust cover folds into.
    d.text(upper,'C  AF',1,.0180,(-.103,.066),.0030,depth=1.4)
    d.wall(upper,1,.0179,[(-.090,.0590),(-.090,.0645),(-.014,.0645),(-.014,.0590)],.5,round=.3)
    d.rows(lower,(0,.027,-.0995),(0,-.1,-1),(0,1,0),6,3.0,(16,1.5),.7,step=(0,1,0))
    # Every second groove bed carries its slot code; the four rails count together from the receiver.
    d.slot_numbers('Upper receiver rail web',-.136,.055,-.067,bore+.0286,WHITE,'T',first=0)
    for name,letter,out,height in [('top','T',(0,1,0),.0286),('bottom','B',(0,-1,0),.02855),('-1','L',(-1,0,0),.028321),('1','R',(1,0,0),.028321)]:
        d.slot_numbers(f'RIS II {name} web',guard_front,guard_rear,-.250,height,WHITE,letter,
                       (lambda z:abs(z-gas)<.034) if name=='top' else None,first=16,out=out,centre=(0,bore,0))
    # Furniture: lightening pockets and a ribbed pad.
    for side in (-1,1):
        d.wall('LMT structural web',side,.009,[(.186,.018),(.234,.018),(.234,-.012),(.214,-.002)],1.4,round=.5)
    d.rows('SOPMOD rubber buttpad',(0,.029,.284),(0,0,1),(0,1,0),25,4.8,(80,2.1),1.5,step=(0,1,0),round=.4)
    d.rows('LMT adjustment lever',(0,-.0005,.2085),(0,-.6,.8),(0,.8,.6),5,1.9,(24,.8),.5,step=(0,.8,.6))
    # Turned grooves: labyrinth seals, barrel shoulder, castle nut and carrier.
    fh=guard_front-.0402
    d.bands('FH556RC suppressor bearing',(0,bore,fh),11.9,1.0,.6,count=5,pitch=2.4)
    d.flutes('FH556RC mounting shank',(0,bore,fh+.017),11.4,12,(2.2,9),.7)
    d.bands('Forward barrel',(0,bore,guard_front-.012),8.3,.8,.35,count=2,pitch=6)
    d.bands('Bolt carrier',(0,bore,-.030),12.3,1.2,.4,count=3,pitch=9)
    d.flutes('Buffer extension',(0,bore,.088),14.55,10,(1.4,10),.5)
    d.rows('Charging T bow',(0,.0985,.0785),(0,0,1),(0,1,0),24,2.1,(.9,6),.5)
    d.rows('MaTech ranging wedge',(.0101,.1165,.017),(1,0,0),(0,1,0),6,2.6,(.5,3.2),.35)
    d.text('MaTech ranging wedge','3 4 5 6',-1,.0101,(.010,.1165),.0016,color=WHITE,depth=-.4)
    for side in (-1,1):
        d.pin('MaTech rail base',side,.0166,(.032,.109),2.6,'slot')
        d.pin('MaTech rail base',side,.0166,(.012,.109),2.6,'slot')
    d.rows('Curved trigger',(0,.018,-.0012),(0,.1,-1),(0,1,.1),3,1.8,(.6,18),.3)
    d.screw('A2 gas boss',(0,bore-.0132,gas+.012),(0,-1,0),2.4)


def build_geometry(shop, materials):
    scene=bpy.context.scene
    asset=bpy.data.collections.new('M4A1 | authored components');scene.collection.children.link(asset)
    anodized=materials['anodized']
    fde=materials['fde']
    polymer=materials['polymer']
    rubber=materials['rubber']
    steel=materials['steel']
    burnished=materials['burnished']
    magmat=materials['magmat']
    brass=materials['brass']
    copper=materials['copper']
    follower=materials['follower']
    paint=materials['paint']
    C=Matrix(((1,0,0),(0,0,-1),(0,1,0)))
    def xyz(v):return C@Vector(v)
    def active(o):
        bpy.ops.object.select_all(action='DESELECT');o.select_set(True);bpy.context.view_layer.objects.active=o

    def empty(name,loc=(0,0,0),parent=None):
        o=bpy.data.objects.new(name,None);asset.objects.link(o);o.parent=parent;o.location=xyz(loc);o.empty_display_size=.008;return o
    rig=empty('M4_RIG');body=empty('receiver',parent=rig)
    guard_root=empty('handguard',parent=body);stock_root=empty('stock',parent=body)
    irons_root=empty('IRON_sights',parent=body);low_block=empty('IRON_sights_removed',parent=body)
    mag=empty('magazine',parent=rig);spare=empty('magazine_spare',parent=rig)
    bolt=empty('bolt',parent=rig);head=empty('bolt_head',(0,.075,-.1015),bolt);handle=empty('charging_handle',parent=rig)
    trigger=empty('trigger',(0,.0455,-.0055),rig)
    cover=empty('dust_cover',(.020,.066,-.052),rig)
    release=empty('mag_release',(.020,.0505,-.0295),rig)
    case=empty('spent_case',parent=rig)
    round_live=empty('magazine_round',parent=mag);round_spare=empty('magazine_spare_round',parent=spare)
    bpy.context.view_layer.update()

    def finish(o,name,mat=anodized,parent=body,bevel=.0006,rounded=False):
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

    def box(name,loc,dims,mat=anodized,parent=body,bevel=.0006):
        bpy.ops.mesh.primitive_cube_add(size=1,location=xyz(loc));o=bpy.context.object;o.dimensions=(dims[0],dims[2],dims[1]);bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
        return finish(o,name,mat,parent,bevel)
    def mesh(name,verts,faces,mat=anodized,parent=body,bevel=.0006,rounded=False):
        d=bpy.data.meshes.new(name);d.from_pydata([xyz(v) for v in verts],[],faces);d.update();o=bpy.data.objects.new(name,d);asset.objects.link(o)
        active(o);bpy.ops.object.mode_set(mode='EDIT');bpy.ops.mesh.select_all(action='SELECT');bpy.ops.mesh.normals_make_consistent(inside=False);bpy.ops.object.mode_set(mode='OBJECT')
        return finish(o,name,mat,parent,bevel,rounded)
    def loft(name,rings,mat=anodized,parent=body,bevel=.0006,rounded=True):
        n=len(rings[0]);faces=[tuple(range(n-1,-1,-1)),tuple(range((len(rings)-1)*n,len(rings)*n))]
        faces += [(j*n+i,j*n+(i+1)%n,(j+1)*n+(i+1)%n,(j+1)*n+i) for j in range(len(rings)-1) for i in range(n)]
        return mesh(name,[v for ring in rings for v in ring],faces,mat,parent,bevel,rounded)
    def profile(name,points,width,mat=anodized,parent=body,bevel=.0006,x=0,rounded=False):
        return loft(name,[[(x+s*width/2,y,z) for z,y in points] for s in (-1,1)],mat,parent,bevel,rounded)
    def cyl(name,loc,r,depth,mat=steel,parent=body,axis='X',sides=32,bevel=.00015):
        bpy.ops.mesh.primitive_cylinder_add(vertices=sides,radius=r,depth=depth,location=xyz(loc));o=bpy.context.object
        o.rotation_mode='QUATERNION';o.rotation_quaternion=Vector((0,0,1)).rotation_difference(xyz({'X':(1,0,0),'Y':(0,1,0),'Z':(0,0,1)}[axis]))
        bpy.ops.object.transform_apply(location=False,rotation=True,scale=False)
        o=finish(o,name,mat,parent,bevel,True)
        # A 0.15 mm cylinder edge needs one chamfer, not two curved strips.
        # Keep the separately validated aiming post's exact original surface.
        if bevel:o.modifiers['Selective edge radius'].segments=2 if name=='Front sight post' else 1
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

    def forging(name,sections,mat=anodized):
        rings=[]
        for z,bottom,top,w in sections:
            r=min(.005,(top-bottom)/4)
            xy=[(-w*.48,top),(w*.48,top),(w*.85,top-r*.5),(w,top-r*1.5),(w,bottom+r),(w*.84,bottom),(-w*.84,bottom),(-w,bottom+r),(-w,top-r*1.5),(-w*.85,top-r*.5)]
            if name=='Colt upper forging':
                # Rounded upper wall and narrow rail neck seen in Colt end/oblique
                # views; retain the seam, rail datum and internal moving channels.
                xy=[(-w*.84,bottom),(w*.84,bottom),(w,bottom+.003),(w,.075)]
                xy += [(w*math.cos(a),.075+w*math.sin(a)) for a in [i*math.pi/18 for i in range(1,7)]]
                xy += [(w*.47,top),(-w*.47,top)]
                xy += [(w*math.cos(a),.075+w*math.sin(a)) for a in [i*math.pi/18 for i in range(12,19)]]
                xy += [(-w,bottom+.003)]
            rings.append([(x,y,z) for x,y in xy])
        return loft(name,rings,mat,bevel=.001)

    # Integrated varying-depth forgings, hollow port/barrel channel and lower well.
    upper=forging('Colt upper forging',[(.063,.0555,.098,.018),(.042,.0555,.098,.018),(.018,.0555,.098,.0176),(-.025,.0555,.098,.0178),(-.090,.0555,.098,.0182),(-.120,.0555,.098,.0178),(-.136,.0555,.096,.017)])
    cut(upper,cyl('CUT',(0,.075,-.035),.0129,.210,None,None,'Z',48,0))
    # The gas key/charging channel is not a solid roof intersecting moving parts.
    cut(upper,box('CUT',(0,.09065,-.035),(.0142,.0103,.212),None,None,0))
    port=box('CUT',(.018,.078,-.052),(.021,.020,.073),None,None,.001)
    cut(upper,port,bake_cutter=True)
    # The lower forging rounds in below the front pin, with an angled well lip.
    lower=forging('Colt lower forging',[(.073,.049,.0575,.014),(.063,.033,.0575,.0148),(.046,.027,.0575,.016),
        (.035,.020,.0575,.017),(.008,.014,.0575,.0173),(-.026,.015,.0575,.0175),
        (-.037,.002,.0575,.0192),(-.049,.005,.0575,.0198),(-.084,.010,.0575,.020),
        (-.098,.014,.0575,.0195),(-.100,.035,.0575,.018),(-.112,.045,.0575,.018)])
    # Two segments render the 1 mm edge radius identically at a fraction of the cost.
    lower.modifiers['Selective edge radius'].segments=2
    well=box('CUT',(0,.022,-.068),(.0262,.090,.061),None,None,.0012)
    cut(lower,well,bake_cutter=True)
    # The Colt window has rounded shoulders above the GI guard's straight bar.
    opening=profile('CUT',[(-.035,-.018),(-.035,.012),(-.034,.017),(-.031,.021),
        (-.026,.024),(.001,.024),(.008,.022),(.013,.018),(.016,.012),(.015,.004),
        (.012,-.018)],.080,None,None,.0012,rounded=True)
    cut(lower,opening,bake_cutter=True)
    profile('GI trigger guard',[(-.040,.013),(-.039,.002),(-.037,-.003),(-.032,-.008),
        (.010,-.008),(.016,-.004),(.019,.002),(.020,.011),(.016,.011),(.015,.004),
        (.012,-.001),(.008,-.005),(-.030,-.005),(-.032,-.003),(-.034,.001),
        (-.035,.006),(-.037,.013)],.0138,steel,bevel=.00045,rounded=True)
    for z in (-.041,.018):
        box('GI guard mounting ear',(0,.014,z),(.030,.009,.006),anodized,bevel=.0008)
        cyl('GI guard retaining pin',(0,.0115,z),.0012,.031,steel,axis='X',sides=20)
    for z in (-.106,.048):cyl('Takedown pin',(0,.049,z),.00315,.040,steel,axis='X',sides=24)
    # Colt reference: a broad sloped deflector, then an outward/rearward assist.
    # Cross-sections taper the casting into the upper, not a thin detached plate.
    loft('Brass deflector',[
        [(x,y,z) for z,y in points] for x,points in [
            (.0158,[(-.011,.069),(-.010,.088),(.010,.085),(.014,.066)]),
            (.0300,[(-.007,.070),(-.007,.083),(.006,.080),(.009,.068)])]],
        anodized,bevel=.0012,rounded=True)
    def assist_cylinder(name,start,end,r,mat):
        a,b=Vector(start),Vector(end);direction=(b-a).normalized()
        o=cyl(name,(a+b)/2,r,(b-a).length,mat,axis='Z')
        o.rotation_quaternion=xyz((0,0,1)).rotation_difference(xyz(direction))
    assist_start=Vector((.012,.079,.011));assist_end=Vector((.029,.079,.046))
    assist_axis=(assist_end-assist_start).normalized()
    assist_cylinder('Forward assist housing',assist_start,assist_end,.0063,anodized)
    assist_cylinder('Forward assist paddle',assist_end,assist_end+assist_axis*.005,.0064,steel)
    for i in range(4):
        o=box('Forward assist traction',assist_end+assist_axis*.0052+Vector((0,(i-1.5)*.0014,0)),(.009,.0006,.0005),steel,bevel=.0001)
        o.rotation_quaternion=xyz((0,0,1)).rotation_difference(xyz(assist_axis));o.rotation_mode='QUATERNION'
    profile('Bolt catch paddle',[(-.018,.053),(-.005,.053),(-.003,.043),(-.015,.042)],.0036,steel,x=-.019,bevel=.0005)
    for y in (.0445,.046,.0475):box('Bolt catch serration',(-.021,y,-.009),(.0004,.0005,.009),steel,bevel=.0001)
    # The magazine catch's stamped arm lies along the well.
    profile('Magazine catch arm',[(-.0555,.0445),(-.0570,.0460),(-.0570,.0480),(-.0555,.0494),(-.0530,.0492),(-.0300,.0482),
        (-.0265,.0496),(-.0235,.0480),(-.0235,.0440),(-.0265,.0424),(-.0300,.0440),(-.0530,.0447)],.0030,steel,x=-.0198,bevel=.0005)
    box('Magazine release fence',(.018,.0505,-.0295),(.0045,.015,.021),anodized,bevel=.0015)
    box('Magazine release button',(.0215,.0505,-.0295),(.0038,.011,.014),steel,release,.001)
    for z in (-.034,-.031,-.028,-.025):box('Magazine button serration',(.0235,.0505,z),(.0003,.007,.0005),burnished,release,.0001)
    cyl('Selector shaft',(-.0185,.049,.026),.005,.005,steel,axis='X')
    profile('Selector lever',[(.026,.052),(.040,.049),(.042,.045),(.038,.043),(.023,.046)],.0035,steel,x=-.0215,bevel=.0006,rounded=True)
    # Thin hinged cover pivots on its LOWER edge, leaving the port genuinely open.
    box('Dust cover',(.021,.073,-.052),(.0015,.015,.073),steel,cover,.0006)
    for z in (-.080,-.052,-.024):cyl('Dust cover hinge',(.021,.066,z),.00165,.012,steel,cover,'Z',24)

    # Colt SOCOM nominal closed-bolt-face to crown: 368.300 mm.
    BORE=.075;BOLT_FACE=-.105;CROWN=BOLT_FACE-.3683
    for name,z0,z1,r in [('Chamber extension',-.129,-.105,.0128),('SOCOM heavy barrel',-.285,-.129,.0097),('M203 relief',-.309,-.285,.0085),('Forward barrel',CROWN+.013,-.309,.0083),('Muzzle thread',CROWN,CROWN+.013,.00635)]:
        tube(name,(0,BORE,(z0+z1)/2),r,.00285,z1-z0,steel)
    # Receiver extension is hollow and coaxial; the carrier is not oversized.
    tube('Buffer extension',(0,BORE,.140),.01455,.0128,.166,anodized)
    tube('Castle nut',(0,BORE,.073),.0192,.0143,.014,steel,axis='Z',sides=48)
    for i in range(4):
        a=i*math.tau/4;cut(bpy.data.objects['Castle nut'],box('CUT',(math.cos(a)*.019,BORE+math.sin(a)*.019,.073),(.005,.005,.010),None,None,0))
    plate=profile('Receiver end plate',[(.058,.091),(.072,.091),(.074,.068),(.069,.055),(.058,.055)],.038,steel,bevel=.001)
    cut(plate,cyl('CUT',(0,BORE,.066),.0148,.024,None,None,'Z',48,0))
    # Bolt/carrier and gas key; ports/last-round lockback are visible authored motion.
    carrier=cyl('Bolt carrier',(0,BORE,-.015),.0123,.156,burnished,bolt,'Z',48)
    tube('Bolt head',(0,BORE,-.09875),.0069,.0048,.0155,burnished,head)
    cyl('Recessed bolt face',(0,BORE,-.10425),.00475,.0015,burnished,head,'Z',32,.0001)
    for i in range(1,8):
        a=i*math.tau/8
        loft('Bolt locking lug',[[(math.cos(a+d)*r,BORE+math.sin(a+d)*r,z) for r,d in [(.0065,-.18),(.0098,-.18),(.0098,.18),(.0065,.18)]] for z in (-.1065,-.0985)],burnished,head,.00015,True)
    # Visual bolt-head seating pocket; internal contours are fit-inferred.
    cut(bpy.data.objects['Chamber extension'],cyl('CUT',(0,BORE,-.106),.00995,.0046,None,None,'Z',48,0))
    # Radius stays below the .82 mm roof above the inlet: a blanket 1 mm
    # bevel folds the thin mouth into self-intersecting/rendered cap triangles.
    key_mesh=box('Carrier gas key',(0,.089,-.0355),(.009,.007,.048),steel,bolt,.00035)
    cut(key_mesh,cyl('CUT',(0,.0899,-.050),.00178,.026,None,None,'Z',24,0))
    for z in (-.0495,-.0195):cyl('Gas key screw',(0,.0932,z),.0023,.0015,steel,bolt,'Y',16)
    for z in (-.076,-.065,-.054):cut(carrier,cyl('CUT',(.0124,.078,z),.00135,.004,None,None,'X',24,0))
    # Charging handle clears the extension and MaTech through the complete stroke.
    stem=box('Charging handle stem',(0,.09475,-.030),(.013,.0015,.190),anodized,handle,.0002)
    # Inverted-U section wraps, rather than cuts through, the carrier gas key.
    cut(stem,box('CUT',(0,.0923,-.030),(.010,.005,.194),None,None,0))
    profile('Charging T bow',[(.063,.0945),(.075,.0945),(.078,.0975),(.075,.1025),(.064,.1025)],.063,anodized,handle,.001,rounded=True)
    profile('Charging latch',[(.055,.0945),(.074,.0945),(.078,.0975),(.076,.1015),(.066,.1015),(.058,.0985)],.007,steel,handle,.0006,x=-.027,rounded=True)
    cyl('Charging latch pin',(-.027,.1005,.068),.0014,.004,steel,handle,'Y',20)
    profile('Curved trigger',[(-.007,.048),(.002,.048),(.007,.030),(.006,.022),
        (.004,.010),(-.002,.000),(-.005,-.003),(-.003,.004),(.000,.014),(.001,.024),
        (.000,.033),(-.002,.040)],.0064,steel,trigger,.0007,rounded=True)

    # RIS II FSP two-piece body: full envelope targets, supported quad rails,
    # slotted walls and genuine front-sight cutout. No polymer free-float panels.
    HG_REAR=-.133;HG_FRONT=HG_REAR-.31115
    # FSP is the half-length of the rail pocket centred on the front-sight base.
    GAS=-.329;FSP=.027
    # Native corner windows avoid the bevel/Boolean explosion of invisible side
    # slots. The four diagonal rows are actually visible above/below the side rails.
    outline=[(-.0235,-.009),(-.009,-.0235),(.009,-.0235),(.0235,-.009),(.0235,.009),(.009,.0235),(-.009,.0235),(-.0235,.009)]
    def vent_panel(name,p0,p1):
        a,b=Vector(p0),Vector(p1);u=(b-a).normalized();normal=Vector((u.y,-u.x));mid=(a+b)/2;width=(b-a).length
        verts=[];faces=[];smooth=[];lookup={}
        def point(uv,z,back=False):
            p=mid+u*uv-normal*(.0018 if back else 0)
            key=(round(p.x,12),round(p.y+BORE,12),round(z,12))
            if key not in lookup:lookup[key]=len(verts);verts.append(key)
            return lookup[key]
        count=19;pitch=(HG_REAR-HG_FRONT)/count
        angles=sorted(set([i*math.tau/16 for i in range(16)]+[math.atan2(y,x)%math.tau for x in (-width/2,width/2) for y in (-pitch/2,pitch/2)]))
        for cell in range(count):
            z=HG_FRONT+(cell+.5)*pitch
            if mid.y>0 and abs(z-GAS)<FSP:continue
            rings=[[],[],[],[]]
            for angle in angles:
                cs,sn=math.cos(angle),math.sin(angle);t=min(width/2/max(abs(cs),1e-10),pitch/2/max(abs(sn),1e-10))
                for row,(radius,back) in enumerate([(t,False),(.0061,False),(t,True),(.0061,True)]):rings[row].append(point(cs*radius,z+sn*radius,back))
            for i in range(len(angles)):
                j=(i+1)%len(angles);of,oh,ib,ih=rings
                faces += [(of[i],of[j],oh[j],oh[i]),(ib[j],ib[i],ih[i],ih[j]),(oh[i],oh[j],ih[j],ih[i])];smooth += [False,False,True]
                vi,vj=Vector(verts[of[i]]),Vector(verts[of[j]])
                # Long side boundaries and only actual row ends, not internal caps.
                edge=(abs((Vector((vi.x,vi.y-BORE))-mid).dot(u))>width/2-1e-7 and abs((Vector((vj.x,vj.y-BORE))-mid).dot(u))>width/2-1e-7)
                start=cell==0 or (mid.y>0 and abs(z-pitch-GAS)<FSP)
                stop=cell==count-1 or (mid.y>0 and abs(z+pitch-GAS)<FSP)
                end=(start and abs(vi.z-(z-pitch/2))<1e-7 and abs(vj.z-(z-pitch/2))<1e-7) or (stop and abs(vi.z-(z+pitch/2))<1e-7 and abs(vj.z-(z+pitch/2))<1e-7)
                if edge or end:faces.append((of[j],of[i],ib[i],ib[j]));smooth.append(False)
        o=mesh(name,verts,faces,fde,bevel=0)
        for face,shade in zip(o.data.polygons,smooth):face.use_smooth=shade
    core=None
    for i,p0 in enumerate(outline):
        p1=outline[(i+1)%len(outline)]
        if i%2==0:vent_panel('RIS II diagonal vents',p0,p1);continue
        # Cardinal inner faces define the explicit 29.210 mm circular clearance.
        if abs(p0[0]-p1[0])<1e-8:inner=[(math.copysign(.014605,p0[0]),p0[1]),(math.copysign(.014605,p1[0]),p1[1])]
        else:inner=[(p0[0],math.copysign(.014605,p0[1])),(p1[0],math.copysign(.014605,p1[1]))]
        o=loft('RIS II structural web',[[(x,BORE+y,z) for x,y in [p0,p1,inner[1],inner[0]]] for z in (HG_FRONT,HG_REAR)],fde,bevel=.0002,rounded=False)
        if p0[1]>0 and p1[1]>0:
            core=o
            # Separate gas-tube clearance above the circular barrel gauge.
            cut(core,box('CUT',(0,.091,.5*(HG_FRONT+HG_REAR)),(.0045,.0042,.319),None,None,0))
    # Six-bolt mounting flange and barrel nut sit within the nominal rail envelope.
    # Stand just proud of the panel ends: flush faces would black out each other's occlusion.
    flange=tube('RIS II bolt-up flange',(0,BORE,HG_REAR-.0038),.026,.014605,.0084,fde)
    cut(flange,box('CUT',(0,.091,HG_REAR-.004),(.0045,.0042,.016),None,None,0))
    # The flange is also the rail's support at this joint. Relieve its shoulders
    # below the standard neck so a clamp lip does not cut into the circular rim.
    for side in (-1,1):
        cut(flange,box('CUT rail shoulder relief',(side*.017,BORE+.0286-picatinny.NECK_DEPTH-.0002+.005,HG_REAR-.004),
                      (.019,.010,.010),None,None,0))
    for i in range(6):
        a=math.tau*i/6+.20;x=math.cos(a)*.0218;y=BORE+math.sin(a)*.0218
        screw=cyl('RIS II mounting screw',(x,y,HG_REAR-.0025),.0032,.005,steel,axis='Z',sides=24)
        cut(screw,cyl('CUT',(x,y,HG_REAR+.0005),.00145,.002,None,None,'Z',6,0))
    # Identical rail profile on top/bottom/sides; rotate, never scale its head.
    guard_groove,bottom_radius=-.250,.02855
    def rail(name,z0,z1,side='top',mat=fde):
        angle=0 if side=='top' else math.pi if side=='bottom' else -side*math.pi/2
        radius=.0286 if side=='top' else bottom_radius if side=='bottom' else .028321
        origin=-.067 if name=='Upper receiver rail' else guard_groove
        def rings(outline,a,b):
            return [[(x*math.cos(angle)-y*math.sin(angle),
                      BORE+x*math.sin(angle)+y*math.cos(angle),z)
                     for x,y in outline] for z in (a,b)]
        base=loft(name+' web',rings(picatinny.section(radius,radius-.0056,slot=True),*picatinny.bed(z0,z1)),mat,bevel=0,rounded=False)
        for a,b in picatinny.lands(z0,z1,origin):
            if name.startswith('RIS II') and side=='top' and abs((a+b)/2-GAS)<FSP:continue
            loft(name+' tooth',rings(picatinny.section(radius,radius-.0056),a,b),mat,bevel=0,rounded=False)
        if name.startswith('RIS II') and side=='top':cut(base,box('CUT',(0,.102,GAS),(.031,.055,2*FSP),None,None,0))
    rail('Upper receiver rail',-.136,.055,'top',anodized)
    for side in ('top','bottom',-1,1):rail('RIS II '+str(side),HG_FRONT,HG_REAR,side)
    cut(core,box('CUT',(0,.102,GAS),(.031,.055,2*FSP),None,None,.001))
    # F-marked A2 base, forged yoke, round gas boss and protected front post.
    before_front=set(asset.objects)
    tube('A2 gas boss',(0,BORE,GAS),.0132,.00835,.047,steel)
    # Cast A-frame with a real triangular through-window.
    tower=profile('A2 tower casting',[(GAS+.022,.065),(GAS+.022,.086),(GAS+.006,.112),(GAS-.007,.135),(GAS-.018,.137),(GAS-.022,.134),(GAS-.022,.065)],.0218,steel,bevel=.0008,rounded=True)
    window=profile('CUT',[(GAS+.014,.093),(GAS-.009,.126),(GAS-.013,.126),(GAS-.014,.096),(GAS+.009,.092)],.030,None,None,.0015,rounded=True)
    cut(tower,window,bake_cutter=True)
    POST_BASE=.132642
    box('A2 post platform',(0,POST_BASE-.002,GAS-.007),(.018,.004,.016),steel,bevel=.0005)
    SIGHT_Y=.1395
    front_post=cyl('Front sight post',(0,(POST_BASE+SIGHT_Y)/2,GAS-.007),.0013,SIGHT_Y-POST_BASE,steel,axis='Y',sides=16)
    # Original post dimensions/zero; 1.4 mm luminous band. Clear the original
    # side faces by 10 µm and cap by 1 µm, avoiding coincident paint/metal surfaces.
    front_tip=cyl('Front sight tip',(0,SIGHT_Y-.0007+.0000005,GAS-.007),.00131,.001401,paint,axis='Y',sides=16,bevel=0)
    for x in (-.009,.009):
        profile('A2 protective ear',[(GAS+.003,.128),(GAS-.003,.140),(GAS-.009,.145),(GAS-.015,.146),(GAS-.020,.142),(GAS-.020,.128)],.0043,steel,bevel=.0007,x=x,rounded=True)
    for z in (GAS-.012,GAS+.013):cyl('A2 taper pin',(0,.068,z),.0018,.031,steel,axis='X',sides=24)
    # Seat the decorative tube between the receiver and the sight assembly.
    tube_front, tube_rear = GAS-.010, -.0585
    tube('Gas tube',(0,.0899,(tube_front+tube_rear)/2),.00165,.0007,tube_rear-tube_front,burnished,sides=24)
    gas_socket=box('A2 gas-tube socket',(0,.0895,GAS-.005),(.0065,.005,.020),steel,bevel=.00012)
    cut(gas_socket,cyl('CUT',(0,.0899,GAS-.005),.00180,.026,None,None,'Z',24,0))
    for obj in set(asset.objects)-before_front:
        if obj.name!='Gas tube':obj.parent=irons_root;obj.matrix_parent_inverse=irons_root.matrix_world.inverted()
    # Replacement collar and bored tube seat retain the gas system without the tower.
    tube('Low-profile gas collar',(0,BORE,GAS),.0125,.00835,.032,steel,low_block)
    seat=box('Low-profile gas tube seat',(0,.086,GAS-.005),(.013,.014,.020),steel,low_block,.0005)
    cut(seat,cyl('CUT',(0,BORE,GAS),.00835,.040,None,None,'Z',48,0))
    cut(seat,cyl('CUT',(0,.0899,GAS-.005),.00180,.026,None,None,'Z',24,0))
    for obj in low_block.children:obj.hide_render=True
    # Removable flash hider; the barrel thread stays on the receiver.
    muzzle_device=empty('MUZZLE_device',parent=rig)
    before_muzzle=set(asset.objects)
    # SureFire nominal 66.04 mm; metric catalog conflict is disclosed in README.md.
    FH_LEN=.06604;FH_REAR=CROWN+.013;FH_TIP=FH_REAR-FH_LEN
    for name,z0,z1,r in [('FH556RC mounting shank',FH_REAR-.018,FH_REAR,.0114),('FH556RC suppressor bearing',FH_REAR-.034,FH_REAR-.018,.0119)]:
        o=tube(name,(0,BORE,(z0+z1)/2),r,.003,z1-z0,steel)
        if name=='FH556RC mounting shank':cut(o,cyl('CUT',(0,BORE,CROWN+.0065),.0064,.0144,None,None,'Z',48,0))
    # Four open tines, not a closed/slotted fake cylinder at the exit.
    for i in range(4):
        a=i*math.tau/4+.20;rings=[]
        for z,r in [(FH_REAR-.030,.0119),(FH_REAR-.043,.0109),(FH_TIP+.001,.0101),(FH_TIP,.0098)]:
            rings.append([(math.cos(a+d)*radius,BORE+math.sin(a+d)*radius,z) for radius,d in [(r,-.33),(r,.33),(r-.003,.33),(r-.003,-.33)]])
        loft('FH556RC tine',rings,steel,bevel=.0003,rounded=True)
    for obj in set(asset.objects)-before_muzzle:
        obj.parent=muzzle_device;obj.matrix_parent_inverse=muzzle_device.matrix_world.inverted()
    # Thread adapter: 1/2-28 barrel to the shared can's 5/8-24 rear seat.
    empty('MOUNT_muzzle',(0,BORE,CROWN+.013),rig)
    muzzle_adapter=empty('MUZZLE_device_removed',parent=rig)
    tube('M4 thread adapter',(0,BORE,CROWN+.0065),.0079375,.0064,.013,steel,muzzle_adapter)
    # A2 grip has varying rounded sections, a backstrap and its characteristic ledge.
    # Last field rakes the lower sections into the angled heel.
    rings=[];grip_stations=[(.034,.031,.0155,.022,0),(.019,.035,.016,.021,0),(.005,.039,.016,.021,0),
        (-.012,.046,.0167,.022,0),(-.027,.054,.0168,.023,0),(-.043,.065,.0168,.024,0),
        (-.055,.071,.016,.024,.16),(-.0625,.071,.0155,.0235,.23)]
    for y,z,rx,rz,heel in grip_stations:
        ring=[]
        for a in [j*math.tau/32 for j in range(32)]:
            offset=math.copysign(abs(math.sin(a))**.65,math.sin(a))*rz
            ring.append((math.copysign(abs(math.cos(a))**.65,math.cos(a))*rx,y+heel*offset,z+offset))
        rings.append(ring)
    grip=loft('A2 sculpted grip',rings,materials['grip'],bevel=0)
    profile('A2 finger ledge',[(.030,-.019),(.025,-.028),(.043,-.031),(.047,-.023)],.032,polymer,bevel=.0015,rounded=True)
    cyl('A2 grip screw',(0,-.059,.071),.0048,.002,steel,axis='Y',sides=24)
    # SOPMOD storage needs only the shallow recess at each visible cap.
    cheek=[(-.003,.091),(.003,.091),(.013,.087),(.024,.076),(.0325,.060),(.033,.049),(.029,.040),(.018,.0385),(.009,.048),(-.009,.048),(-.018,.0385),(-.029,.040),(-.033,.049),(-.0325,.060),(-.024,.076),(-.013,.087)]
    stock_body=loft('LMT SOPMOD body',[[(x,y,z) for x,y in cheek] for z in (.095,.112,.261,.274)],polymer,bevel=.001,rounded=True)
    cut(stock_body,cyl('CUT',(0,BORE,.174),.01475,.185,None,None,'Z',48,0))
    for side in (-1,1):
        cut(stock_body,cyl('CUT',(side*.023,.052,.096),.0089,.011,None,None,'Z',40,0))
        cyl('LMT storage cap',(side*.023,.052,.098),.0088,.005,polymer,axis='Z',sides=40)
        profile('LMT cap turn tab',[(.094,.049),(.094,.055),(.096,.057),(.102,.055),(.102,.049)],.0038,polymer,x=side*.023,bevel=.0004,rounded=True)
    # LMT side reference: pad square to the buffer axis, not raked.
    web=profile('LMT structural web',[(.113,.056),(.274,.056),(.274,-.032),(.265,-.030),(.170,.008),(.142,.026),(.120,.025)],.018,polymer,bevel=.0012,rounded=True)
    slot=profile('CUT',[(.204,.028),(.254,.028),(.254,.034),(.204,.034)],.030,None,None,.002,rounded=True)
    cut(web,slot,bake_cutter=True)
    cut(web,box('CUT',(0,.007,.263),(.030,.035,.0045),None,None,.001))
    profile('LMT rear brace',[(.266,.056),(.276,.056),(.276,-.032),(.269,-.032)],.021,polymer,bevel=.0012,rounded=True)
    for side in (-1,1):
        tube('LMT QD socket',(side*.0115,.012,.242),.0063,.0047,.005,steel,axis='X',sides=32)
        cut(web,cyl('CUT',(side*.0115,.012,.242),.0047,.012,None,None,'X',32,0))
    profile('LMT adjustment lever',[(.131,.034),(.165,.034),(.207,.013),(.211,.002),(.206,-.001),(.172,.021),(.131,.023)],.029,polymer,bevel=.001,rounded=True)
    cyl('LMT adjustment pin',(0,.017,.164),.0038,.009,steel,axis='Y',sides=24)
    pad=[(-.029,.090),(.029,.090),(.032,.066),(.027,.040),(.014,.027),(.013,-.034),(-.013,-.034),(-.014,.027),(-.027,.040),(-.032,.066)]
    loft('SOPMOD rubber buttpad',[[(x,y,z) for x,y in pad] for z in (.274,.284)],rubber,bevel=.0018,rounded=True)

    # MaTech: seated steel base, range wedge, windage drum, open peep and stalk.
    before_rear=set(asset.objects)
    box('MaTech rail base',(0,.109,.023),(.033,.011,.050),steel,bevel=.0008)
    for x in (-.015,.015):box('MaTech clamp',(x,.1065,.023),(.006,.007,.044),steel,bevel=.0006)
    profile('MaTech ranging wedge',[(-.002,.111),(.035,.111),(.033,.126),(.025,.128),(.016,.120),(-.002,.118)],.020,steel,bevel=.0007)
    cyl('MaTech pivot',(0,.121,.028),.0038,.028,steel,axis='X')
    stalk=profile('MaTech aperture stalk',[(.029,.119),(.033,.119),(.038,.137),(.031,.139)],.0045,materials['sight'],bevel=.0004,rounded=True)
    # Original 2.2 mm bore, unchanged center and 7.6 mm outer cup.
    peep=[(-.0017,.0035),(0,.0038),(.0017,.0036),(.0020,.0032),(.0019,.0028),(0,.0011),(-.0017,.0011)]
    verts=[(math.cos(a)*r,SIGHT_Y+math.sin(a)*r,.034+z) for z,r in peep for a in [i*math.tau/48 for i in range(48)]]
    faces=[(j*48+i,j*48+(i+1)%48,((j+1)%len(peep))*48+(i+1)%48,((j+1)%len(peep))*48+i) for j in range(len(peep)) for i in range(48)]
    mesh('MaTech open aperture',verts,faces,materials['sight'],bevel=0,rounded=True)
    cyl('MaTech windage drum',(.018,.121,.028),.0044,.0055,steel,axis='X',sides=32)
    for y in (.112,.114,.116):box('MaTech thumb traction',(-.012,y,.002),(.008,.0005,.011),steel,bevel=.0001)
    for obj in set(asset.objects)-before_rear:
        obj.parent=irons_root;obj.matrix_parent_inverse=irons_root.matrix_world.inverted()

    # Standard USGI metal magazine; complete shape is photo-informed, not PMAG-sized.
    mag_stations=[(.054,-.0685,.0295),(.022,-.068,.0295),(-.010,-.067,.029),
        (-.035,-.0695,.029),(-.060,-.076,.0295),(-.078,-.082,.0295),(-.092,-.0865,.029)]
    def magazine_rings(width,inside=False):
        rings=[]
        offsets=sorted([-.030,.030]+[center+d for center in (-.020,-.006,.009,.022) for d in (-.002,-.0012,-.0007,0,.0007,.0012,.002)])
        for y,z,depth in mag_stations:
            ring=[]
            for side in (-1,1):
                for d in (offsets if side==-1 else offsets[::-1]):
                    dent=max(.0005*max(0,1-abs(d-center)/.0015) for center in (-.020,-.006,.009,.022))
                    # The stamped floor end follows the lower curve: it is not a
                    # horizontal chop through both walls of a curved magazine.
                    slope=max(0,min(1,(-y-.060)/.032))*.25
                    ring.append((side*(width-dent),y-d*slope,z+d*(depth-(.0007 if inside else 0))/.030))
            rings.append(ring)
        return rings
    outer,inner=magazine_rings(.01235),magazine_rings(.01165,True)
    n=len(outer[0]);k=len(outer);verts=[v for rings in (outer,inner) for ring in rings for v in ring];faces=[]
    for row in range(k-1):
        for i in range(n):
            j=(i+1)%n;a=row*n+i;b=row*n+j;c=(row+1)*n+j;d=(row+1)*n+i
            faces += [(a,b,c,d),(a+k*n,d+k*n,c+k*n,b+k*n)]
    for row in (0,k-1):
        for i in range(n):
            a=row*n+i;b=row*n+(i+1)%n;faces.append((a,b,b+k*n,a+k*n))
    mag_shell=mesh('USGI formed aluminum body',verts,faces,magmat,mag,.0001,True)
    mag_shell.modifiers['Selective edge radius'].segments=2
    for side in (-1,1):
        profile('USGI feed lip',[(-.094,.052),(-.090,.056),(-.050,.056),(-.039,.052),(-.042,.048),(-.090,.048)],.0015,magmat,mag,.0004,x=side*.0108)
    profile('USGI floorplate',[(-.116,-.083),(-.116,-.085),(-.0565,-.101),(-.0565,-.099)],.0265,magmat,mag,.0006,rounded=True)
    box('USGI follower',(0,.046,-.068),(.021,.004,.051),follower,mag,.0007)
    # Visible top cartridges use the same parent for loaded/empty state.
    case_profile=[(0,.00478),(-.00115,.00478),(-.00115,.0043),(-.0025,.0043),(-.0025,.0047),(-.030,.0044),(-.037,.0042),(-.040,.00285),(-.0447,.00285)]
    def cartridge_part(name,loc,section,mat,parent):
        x,y,z=loc
        return loft(name,[[(x+math.cos(a)*r,y+math.sin(a)*r,z+dz) for a in [i*math.tau/24 for i in range(24)]] for dz,r in section],mat,parent,0,True)
    for x,y in [(-.0045,.054),(.0045,.049)]:
        # Stagger vertically; do not shove an oversized bullet through the front
        # wall. 44.7 mm case + 12.7 mm exposed ogive fits the 59 mm feed envelope.
        cartridge_part('Magazine cartridge',(x,y,-.0398),case_profile,brass,round_live)
        cartridge_part('Magazine projectile',(x,y,-.0845),[(0,.00285),(-.003,.0028),(-.0075,.0019),(-.0115,.0008),(-.0127,.0001)],copper,round_live)
    cartridge_part('Review fired case',(0,0,.02235),case_profile,brass,case)

    detail(Detail(shop,asset,xyz,(1,0,0),(0,0,1),(0,1,0)),BORE,GAS,HG_REAR,HG_FRONT)
    for name,pos in [('MOUNT_optic',(0,BORE+.0286,-.067)),('SOCKET_muzzle',(0,BORE,FH_TIP)),('SOCKET_ejection',(.023,.081,-.052)),('SOCKET_sight',(0,SIGHT_Y,.034)),('SOCKET_front_post',(0,SIGHT_Y,GAS-.007)),('SOCKET_bolt_face',(0,BORE,BOLT_FACE)),('SOCKET_barrel_crown',(0,BORE,CROWN))]:empty(name,pos,rig)
    # Explicit static components retain exported envelopes/clearance evidence,
    # including mounting screws, rather than hiding them in a receiver primitive.
    for o in asset.objects:
        if o.type!='MESH' or o.parent!=body:continue
        parent=guard_root if o.name.startswith('RIS II') else stock_root if o.name.startswith(('LMT ','SOPMOD ')) else None
        if parent:o.parent=parent;o.matrix_parent_inverse=parent.matrix_world.inverted()
    # The peep's stalk stops .1 mm below its open 2.2 mm bore.
    active(stalk);bpy.ops.object.convert(target='MESH')
    base=min(v.co.z for v in stalk.data.vertices);top=max(v.co.z for v in stalk.data.vertices)
    scale=(SIGHT_Y-.0011-.0001-base)/(top-base)
    for v in stalk.data.vertices:v.co.z=base+(v.co.z-base)*scale
    # The fresh magazine is the same mesh.
    for o in list(asset.objects):
        if o.type=='MESH' and o.parent in (mag,round_live):
            clone=o.copy();clone.data=o.data;asset.objects.link(clone);clone.parent=spare if o.parent==mag else round_spare;clone.name=o.name+' | spare'
    # Right RIS II seat: TOR Mini sits outboard, ahead of the support hand and FSP.
    rail_mount=empty('MOUNT_rail',(.028321,BORE,guard_groove-16*picatinny.PITCH),guard_root)
    rail_mount.rotation_euler.y=-math.pi/2
    empty('MOUNT_foregrip',(0,BORE-bottom_radius,guard_groove),guard_root)
    parts=[rig,bolt,head,handle,trigger,cover,release,mag,spare,case,round_live,round_spare]
    parents=[body,muzzle_device,muzzle_adapter,guard_root,stock_root,irons_root,low_block,bolt,head,handle,trigger,cover,release,mag,spare,case,round_live,round_spare]
    return asset,parts,parents
