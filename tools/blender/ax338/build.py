"""Build original early AX338 game art from Python; Blender 5.3.1, metres.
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
import picatinny
from review_hands import without_review_hands
from ax338.actions import author_actions
from ax338.export import validate_export
from sampled_actions import prepare_export_actions
from reflectance import BRASS, COPPER, STEEL
from weapon_kit.bake import Workshop, join
from weapon_kit.detail import Detail
from weapon_kit.shapes import chamfered, skin
from weapon_kit.finishes import BLACK, NYLON, PHOSPHATE, bright as polished, cartridge, coated, moulded, rubber as rubbered, stippled

EARTH, INK = (.150, .098, .055), (.42, .42, .40)
PORT, MUZZLE = (22, 35, 81), (0, 840, 75)    # soot sources in asset millimetres
FINISHES = {
    'earth': lambda inks: coated(EARTH, .54, wear=.50, scuff=.65, grain=.6, thin=1.35, dust=.36, inks=inks),
    'black': lambda inks: coated(BLACK, .46, wear=.46, scuff=.55, dust=.16, inks=inks),
    'polymer': lambda inks: moulded(NYLON, .60, wear=.55, inks=inks),
    'steel': lambda inks: coated(PHOSPHATE, .47, STEEL, wear=.56, scuff=.5, grain=.7, bare=.28, thin=2.2, dust=.2,
                                 inks=inks, soot=[(PORT, 30, .45), (MUZZLE, 70, .95)]),
    'magazine': lambda inks: coated(PHOSPHATE, .47, STEEL, wear=.5, scuff=.7, grain=.5, bare=.28, thin=2.2, dust=.2, edge=.3, inks=inks),
    'sight': lambda inks: coated(PHOSPHATE, .62, STEEL, wear=.05, scuff=.1, grain=.5, polish=.04, dust=.1),
    'bright': lambda inks: polished((.50, .495, .49), .26, inks=inks, soot=[(PORT, 24, .3)]),
    'stipple': lambda inks: stippled(NYLON, 1.6),
    'rubber': lambda inks: rubbered(),
    'brass': lambda inks: cartridge(BRASS),
    'copper': lambda inks: cartridge(COPPER, .3, name='copper'),
}


def texels(name):
    """Atlas share by how close a part comes to the player's eye."""
    near = {'Rear open aperture': 2.4, 'Rear aperture stalk': 2.2, 'Steel flat': 1.35, 'Bolt ': 1.35, 'Cheekpiece': 1.2, 'Dark Earth': 1.1,
            '27 inch': .55, 'Octagonal': .85, 'Butt adjustment': .6, 'Rubber butt': .7, 'Butt spacer': .7, 'Stock carrier': .6,
            'Foregrip rail': .7, 'Integral rail': .6, 'Front sight': .8}
    return next((share for start, share in near.items() if name.startswith(start)), 1)


def detail(d, breech, crown, muzzle):
    """What only the bake sees; the words are documented, their typography and pin seats approximate."""
    action = 'Steel flat-bottom action'
    for side in (-1, 1):
        more = '' if side == -1 else '.001'
        # Action: bonded seam, recoil-lug screws and lightening flutes ahead of the port.
        d.slot(action, side, .0200, (.066,.0575), (-.150,.0575), .0011, .5, round=.2)
        for i in range(4):
            d.slot(action, side, .0200, (-.0985-i*.0105,.0690), (-.1045-i*.0105,.0815), .0034, .9, round=.45)
        d.pin(action, side, .0200, (.062,.0870), 2.6, 'torx')
        d.pin(action, side, .0200, (-.1430,.0950), 2.6, 'torx')
        # Chassis skins: relieved field, heat vents and captive bolts.
        panel = 'Chassis side skin'+more
        d.wall(panel, side, .0232, [(-.128,.0500),(-.028,.0500),(-.028,.0420),(-.120,.0420)], .7, round=.6)
        for i in range(6):
            d.slot(panel, side, .0232, (-.0400-i*.0150,.0335), (-.0480-i*.0150,.0130), .0050, 1.1, round=.6)
        for point in [(-.0125,.0510),(-.1580,.0510),(-.1330,.0040),(-.0125,.0040)]:
            d.pin(panel, side, .0232, point, 2.7, 'torx', finish=d.steel)
        # Stock sides: moulded field, position scale and chamfered relief along the spine.
        stock = 'Dark Earth stockside'+more
        d.wall(stock, side, .0230, [(.162,.0420),(.276,.0420),(.276,.0250),(.172,.0250)], 1.0, round=.7)
        for i in range(7):
            d.slot(stock, side, .0220, (.1830+i*.0125,.0278), (.1785+i*.0125,.0392), .0034, .9, raised=True, round=.5)
        d.wall(stock, side, .0230, [(.2935,.0040),(.3205,.0040),(.3225,-.0270),(.2955,-.0270)], 1.0, round=.7)
        d.slot(stock, side, .0230, (.130,.0530), (.322,.0530), .0011, .5, round=.2)
        # Magazine: pressed panels, witness holes and calibre.
        d.wall('Magazine steel body', side, .0170, [(-.106,.0100),(-.044,.0100),(-.044,-.0260),(-.106,-.0260)], .6, round=.6)
        for i in range(3):
            d.pin('Magazine steel body', side, .0166, (-.1185,-.0020-i*.0120), 1.6)
        d.text('Magazine steel body', '.338 LM  10', side, .0164, (-.1000 if side == -1 else -.0500,-.0190), .0040, 'square', color=INK, depth=-.7)
        d.rows('Magazine floorplate', (side*.0190,-.041,-.075), (side,0,0), (0,1,0), 15, 6.0, (2.0,3.4), .5)
        # Cheekpiece ribs, butt hardware, brake chamfers.
        d.rows('Cheekpiece', (side*.0165,.0958,.229), (side*.62,.78,0), (-side*.78,.62,0), 3, 4.0, (116,1.6), .8, step=(-side*.78,.62,0), round=.4)
        for y in (.052,.018,-.027,-.060):
            d.slot('Rubber butt pad', side, .0215, (.3620,y), (.3745,y), .0040, 1.2, round=.5)
    d.text(action, 'ACCURACY INTERNATIONAL', -1, .0200, (-.0830,.0905), .0028, 'sans', color=INK, depth=-1.0)
    d.text(action, 'AX338', -1, .0200, (-.0830,.0835), .0050, 'square', color=INK, depth=-1.0)
    d.text(action, '.338 LAPUA MAGNUM', -1, .0200, (-.0480,.0825), .0024, color=INK, depth=-1.0)
    d.text(action, 'PORTSMOUTH ENGLAND', -1, .0200, (.0120,.0700), .0022, 'sans', color=INK, depth=-1.0)
    d.text(action, 'SAFE', 1, .0200, (.0640,.0950), .0022, color=INK, depth=-.8)
    d.slot_numbers('Continuous top rail', -.5795, .0755, -.089, .118, INK)
    # Bolt: oil flutes, shroud knurl, gripped knob.
    d.flutes('Bolt tube', (0,.075,-.020), 10.0, 6, (2.4,120), .8, round=.5)
    d.flutes('Bolt shroud', (0,.075,.074), 12.0, 18, (1.3,14), .6)
    d.screw('Bolt shroud', (0,.075,.085), (0,0,1), 5.2, 'slot')
    d.bands('Bolt handle root', (.018,.075,.050), 5.0, .9, .4, count=2, pitch=4, axis=(1,0,0))
    # Knob rings run square to the shank, which leaves the knob inboard and up.
    d.bands('Bolt knob', (.0655,.0530,.050), 10.6, 1.1, .8, count=3, pitch=3.0, axis=(1,-.12,0))
    # Barrel flutes and brake lands.
    d.flutes('27 inch barrel', (0,.075,-.690), 11.4, 6, (4.6,150), 1.2, round=.8)
    d.bands('Factory brake', (0,.075,muzzle+.009), 14.0, 1.2, .6, count=2, pitch=3)
    d.flutes('Brake lock nut', (0,.075,crown-.007), 15.0, 10, (3,7), .8)
    for name in ('Butt pad adjustment wheel', 'Length of pull lock'):
        d.flutes(name, (0 if name[5] == 'p' else -.026,-.035 if name[5] == 'p' else -.029,.351 if name[5] == 'p' else .308),
                 9.0 if name[5] == 'p' else 8.0, 18, (1.2,30), .7, axis=(1,0,0))
    d.flutes('Rear support pad', (0,-.091,.309), 14.0, 24, (1.6,6), .8, axis=(0,1,0))
    d.rows('Rubber butt pad', (0,-.005,.380), (0,0,1), (0,1,0), 25, 6.0, (38,2.6), 1.5, step=(0,1,0), round=.5)
    d.rows('Curved trigger', (0,.0060,.0195), (0,.35,-1), (0,1,.35), 3, 1.6, (.6,16), .3)
    d.rows('Magazine latch', (0,-.037,.0140), (0,0,1), (0,1,0), 5, 2.6, (8,1.1), .6, step=(0,1,0))


def build(output,render=False,quick=False):
    OUT=output
    OUT.mkdir(parents=True,exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene;scene.render.fps=120;scene.unit_settings.system='METRIC'
    C=Matrix(((1,0,0),(0,0,-1),(0,1,0)))
    def xyz(v):return C@Vector(v)
    asset=bpy.data.collections.new('AX338 | authored components');scene.collection.children.link(asset)
    def active(o):
        bpy.ops.object.select_all(action='DESELECT');o.select_set(True);bpy.context.view_layer.objects.active=o

    def empty(name,loc=(0,0,0),parent=None):
        o=bpy.data.objects.new(name,None);asset.objects.link(o);o.location=xyz(loc);o.parent=parent;o.empty_display_size=.01;bpy.context.view_layer.update();return o
    rig=empty('AX338_RIG');body=empty('receiver',parent=rig);hg=empty('handguard',parent=rig)
    stock=empty('stock',parent=rig);irons=empty('IRON_sights',parent=rig)
    muzzle_device=empty('MUZZLE_device',parent=rig)
    muzzle_adapter=empty('MUZZLE_device_removed',parent=rig)
    bolt=empty('bolt',(0,.075,.050),rig);trigger=empty('trigger',(0,.049,.016),rig)
    mag=empty('magazine',parent=rig);spare=empty('magazine_spare',parent=rig)
    mag_rounds=empty('magazine_round',parent=mag);spare_rounds=empty('magazine_spare_round',parent=spare)
    shop=Workshop('AX338',OUT/'textures',apart=('magazine','magazine_spare','magazine_round','magazine_spare_round','bolt','IRON_sights','MUZZLE_device','MUZZLE_device_removed'),density=texels)
    mat=lambda name:shop.finish(name,FINISHES[name])
    fde,black,polymer,steel,magmat,sight,bright,stipple,rubber,brass,copper=map(mat,FINISHES)

    # Geometry is authored in game metres, converted only at the Blender boundary.
    def finish(o,name,mat=black,parent=body,bevel=.0005,smooth=False):
        o.name=name
        for c in list(o.users_collection):c.objects.unlink(o)
        asset.objects.link(o)
        # Primitives are created in world space; preserve it when attaching hinges.
        bpy.context.view_layer.update();world=o.matrix_world.copy();o.parent=parent
        if parent:o.matrix_parent_inverse=parent.matrix_world.inverted()
        o.matrix_world=world
        if mat:o.data.materials.append(mat)
        active(o);bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
        if bevel:
            m=o.modifiers.new('Machined edge radius','BEVEL');m.width=bevel;m.segments=2
        if smooth:
            for poly in o.data.polygons:poly.use_smooth=True
        return o

    def box(name,loc,dims,mat=black,parent=body,bevel=.0005):
        bpy.ops.mesh.primitive_cube_add(size=1,location=xyz(loc));o=bpy.context.object;o.dimensions=(dims[0],dims[2],dims[1]);return finish(o,name,mat,parent,bevel)

    def mesh(name,verts,faces,mat=black,parent=body,bevel=.0005,smooth=False):
        d=bpy.data.meshes.new(name);d.from_pydata([xyz(v) for v in verts],[],faces);d.update();o=bpy.data.objects.new(name,d);asset.objects.link(o);active(o)
        bpy.ops.object.mode_set(mode='EDIT');bpy.ops.mesh.select_all(action='SELECT');bpy.ops.mesh.normals_make_consistent(inside=False);bpy.ops.object.mode_set(mode='OBJECT')
        return finish(o,name,mat,parent,bevel,smooth)

    def profile(name,points,width,mat=black,parent=body,x=0,bevel=.0005,smooth=False):
        n=len(points);verts=[(x+s*width/2,y,z) for s in (-1,1) for z,y in points];faces=[tuple(range(n-1,-1,-1)),tuple(range(n,2*n))]+[(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
        return mesh(name,verts,faces,mat,parent,bevel,smooth)

    def cyl(name,loc,r,length,mat=steel,parent=body,axis='Z',sides=32,bevel=.00015):
        bpy.ops.mesh.primitive_cylinder_add(vertices=sides,radius=r,depth=length,location=xyz(loc));o=bpy.context.object
        direction=xyz({'X':(1,0,0),'Y':(0,1,0),'Z':(0,0,1)}[axis]);o.rotation_euler=direction.to_track_quat('Z','Y').to_euler();return finish(o,name,mat,parent,bevel,True)

    def turned(name,x,y,section,mat,parent=None,sides=24):
        verts=[(x+math.sin(i*2*math.pi/sides)*r,y+math.cos(i*2*math.pi/sides)*r,z) for z,r in section for i in range(sides)]
        faces=[tuple(range(sides-1,-1,-1)),tuple(range((len(section)-1)*sides,len(section)*sides))]
        faces += [(j*sides+i,j*sides+(i+1)%sides,(j+1)*sides+(i+1)%sides,(j+1)*sides+i) for j in range(len(section)-1) for i in range(sides)]
        return mesh(name,verts,faces,mat,parent,.0001,True)

    def cut(o,cutter):
        bpy.context.view_layer.update();active(o);m=o.modifiers.new('True opening','BOOLEAN');m.operation='DIFFERENCE';m.object=cutter
        while o.modifiers.find(m.name):bpy.ops.object.modifier_move_up(modifier=m.name)
        bpy.ops.object.modifier_apply(modifier=m.name);bpy.data.objects.remove(cutter,do_unlink=True)


    def slab(name,points,width,chamfer,mat=black,parent=body,x=0,bevel=.0008):
        rows=chamfered(points,width,chamfer)
        return mesh(name,[(x+dx,y,z) for dx,outline in rows for z,y in outline],skin(len(points),len(rows)),mat,parent,bevel)

    def fastener(name,x,y,z,r=.0027,parent=body):
        o=cyl(name,(x,y,z),r,.002,bright,parent,'X',24)
        cut(o,cyl('CUT hex',(x,y,z),r*.52,.004,None,None,'X',6,0))
        return o

    # Published overall/barrel anchors; other exterior datums are photo estimates.
    # Barrel is 27 inches = 685.8 mm, NOT simultaneously exact 686 mm.
    breech=-.110;crown=breech-.6858;muzzle=-.870;butt=.380
    upper=slab('Steel flat-bottom action',[(-.155,.0525),(.075,.0525),(.075,.094),(.0675,.1015),(-.155,.1015)],.040,.0045,black,bevel=.0009)
    cut(upper,box('CUT open ejection port',(.021,.081,-.035),(.024,.023,.100),None,None,.002))
    # Continuous external bolt tube visible through the real ejection opening.
    cyl('Bolt tube',(0,.075,-.027),.010,.180,bright,bolt,'Z',48)
    cyl('Bolt shroud',(0,.075,.068),.012,.034,steel,bolt,'Z',40)
    cyl('Bolt handle root',(.014,.075,.050),.005,.026,bright,bolt,'X',24)
    # Bolt rotates about bore, not around the handle knob.
    mesh('Bolt handle swept stem',[(x,y,z) for z in (.044,.054) for x,y in [(.017,.076),(.042,.054),(.061,.051),(.061,.058),(.042,.062),(.021,.084)]],
        [tuple(range(5,-1,-1)),tuple(range(6,12))]+[(i,(i+1)%6,(i+1)%6+6,i+6) for i in range(6)],steel,bolt,.001)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24,ring_count=12,radius=.011,location=xyz((.062,.054,.050)))
    finish(bpy.context.object,'Bolt knob',polymer,bolt,.0001,True)
    lower=slab('Bonded chassis',[(-.180,.061),(.019,.061),(.022,.045),(-.004,.038),(-.004,-.002),(-.132,-.008),(-.177,.017)],.042,.0040,black)
    cut(lower,box('CUT magazine well',(0,-.002,-.075),(.038,.120,.106),None,None,.001))
    cut(upper,box('CUT magazine feed channel',(0,.055,-.075),(.032,.025,.104),None,None,.001))
    # Bonded Dark Earth skins break up the chassis walls; the well and the port stay clear of them.
    for side in (-1,1):
        slab('Chassis side skin',[(-.168,.0570),(-.004,.0570),(-.004,-.0010),(-.129,-.0060),(-.168,.0190)],.0046,.0016,fde,x=side*.0209,bevel=.0008)
    # The previous hinge floated 21 mm behind the action. This load-bearing adapter
    # reaches into the action and the hinge, with clearance around the bolt shroud.
    mount=profile('Receiver stock mount',[(.060,.068),(.094,.068),(.120,.058),(.120,.035),(.096,.035),(.073,.038),(.060,.043)],.027,black)
    cut(mount,cyl('CUT shroud clearance',(0,.075,.083),.013,.066,None,None,'Z',48,0))
    # Compact rounded guard and shallow aperture, not the old long angular loop.
    def rounded_guard(z0,z1,y0,y1,r):
        return [(z+math.cos(a)*r,y+math.sin(a)*r) for z,y,start in [(z0+r,y0+r,180),(z1-r,y0+r,270),(z1-r,y1-r,0),(z0+r,y1-r,90)] for a in np.radians(np.linspace(start,start+90,9))]
    guard=profile('Tan trigger guard',rounded_guard(-.0157,.0522,-.0148,.0293,.010),.031,fde,bevel=.0007)
    housing=profile('CUT union grip housing',[(-.0157,.060),(.098,.060),(.119,.054),(.117,.037),(.079,.025),(-.0157,.025)],.031,fde,bevel=.0007)
    active(guard);m=guard.modifiers.new('Integral upper grip housing','BOOLEAN');m.operation='UNION';m.object=housing
    bpy.ops.object.modifier_apply(modifier=m.name);bpy.data.objects.remove(housing,do_unlink=True)
    cut(guard,profile('CUT trigger guard',rounded_guard(-.0091,.0469,-.0091,.0218,.008),.070,None,None,bevel=.0003))
    # Trace the two longitudinal boundaries independently in the unchanged brochure
    # registration. Elliptical cross-sections alone do NOT make a curved grip.
    rows=json.loads(Path(__file__).with_name('grip-profile.json').read_text())['rows']
    registration=json.loads(Path(__file__).with_name('photo-review.json').read_text())[0]
    ppm=registration['pixels_per_metre'];cx=registration['image_size'][0]/2;cy=registration['image_size'][1]/2
    # Shape-preserving cubic Hermite interpolation: smooth the traced curves without
    # overshooting their neck/heel extrema or bowing the near-vertical lower front.
    def grip_curve(p,column):
        x=[r[0] for r in rows];v=[r[column] for r in rows]
        slopes=[(v[i+1]-v[i])/(x[i+1]-x[i]) for i in range(len(x)-1)]
        tangents=[slopes[0]]
        for i in range(1,len(x)-1):
            a,b=slopes[i-1],slopes[i];h0=x[i]-x[i-1];h1=x[i+1]-x[i]
            w0=2*h1+h0;w1=h1+2*h0
            tangents.append((w0+w1)/(w0/a+w1/b) if a*b>0 else 0)
        tangents.append(slopes[-1])
        i=min(len(x)-2,max(0,next((j for j in range(len(x)-1) if p<=x[j+1]),len(x)-2)))
        h=x[i+1]-x[i];t=(p-x[i])/h
        return (2*t**3-3*t*t+1)*v[i]+(t**3-2*t*t+t)*h*tangents[i]+(-2*t**3+3*t*t)*v[i+1]+(t**3-t*t)*h*tangents[i+1]
    grip_sections=[]
    for p in sorted(set(np.linspace(rows[0][0],rows[-1][0],65).tolist()+[r[0] for r in rows])):
        back=registration['center'][2]+(cx-grip_curve(p,1))/ppm
        front=registration['center'][2]+(cx-grip_curve(p,2))/ppm
        grip_sections.append((registration['center'][1]+(cy-p)/ppm,(back+front)/2,grip_curve(p,3),(back-front)/2))
    n=len(grip_sections)
    verts=[(w*math.sin(i*math.tau/32),y,z+d*math.cos(i*math.tau/32)) for y,z,w,d in grip_sections for i in range(32)]
    faces=[tuple(range(31,-1,-1)),tuple(range((n-1)*32,n*32))]+[(j*32+i,j*32+(i+1)%32,(j+1)*32+(i+1)%32,(j+1)*32+i) for j in range(n-1) for i in range(32)]
    grip=mesh('Pistol grip spine',verts,faces,fde,body,.0003,True)
    # Seat against the unchanged guard without crossed exterior faces at the neck.
    # Keep the editable parts separate; remove only their overlapping grip volume.
    guard_seat=guard.copy();guard_seat.data=guard.data.copy();asset.objects.link(guard_seat)
    cut(grip,guard_seat)
    # Rear wrap follows the same curves all the way to the rounded heel.
    patch_sections=[s for s in grip_sections if s[0]<=registration['center'][1]+(cy-700)/ppm]
    for side in (-1,1):
        angles=[0,.3,.6,.9,1.2,1.5]
        patch=[(side*(w+.0007)*math.sin(a),y,z+(d+.0007)*math.cos(a)) for y,z,w,d in patch_sections for a in angles]
        mesh('Grip stipple insert',patch,[(j*6+i,j*6+i+1,(j+1)*6+i+1,(j+1)*6+i) for j in range(len(patch_sections)-1) for i in range(5)],stipple,body,0,True)
        fastener('Grip screw',side*.0193,-.040,.098,.003,body)
    # Hidden mounting stem above the aperture; the exposed hooked blade is ~29 mm
    # tall and curves forward (toward negative Z), as in the early brochure.
    profile('Curved trigger',[(.022,.044),(.028,.044),(.027,.024),(.027,.013),(.023,.001),(.015,-.006),(.008,-.007),(.008,-.003),(.013,-.001),(.019,.006),(.021,.016),(.021,.026)],.005,steel,trigger,bevel=.0005)
    # Early brochure stock is a solid upper carrier / vertical butt housing, not
    # the later AXMC triangular A-frame. The hinge and adjustment hardware remain.
    # Compact leaf/pin assembly, not a barrel-like cylinder across the rifle.
    # The central entry matches the stock's actual 27 mm spine and 35..58 mm
    # vertical throat. Hidden hinge construction remains a brochure-based estimate.
    box('Stock hinge',(0,.0465,.119),(.027,.023,.020),black,stock,.0005)
    for side in (-1,1):
        box('Hinge receiver leaf',(side*.018,.045,.110),(.010,.028,.014),steel,body,.0006)
        box('Hinge stock leaf',(side*.018,.045,.123),(.010,.028,.014),steel,stock,.0006)
    # Small vertical folding pin on the side; three alternating knuckles.
    for i,y in enumerate((.0345,.0445,.0545)):
        cyl('Hinge knuckle',(-.019,y,.1165),.0035,.009,steel,body if i==1 else stock,'Y',24,.0003)
    cyl('Hinge pin',(-.019,.0445,.1165),.0018,.029,bright,stock,'Y',24,.0002)
    for side in (-1,1):
        # A gusset carries the spine into the butt housing instead of a bare square corner.
        slab('Dark Earth stockside',[(.120,.058),(.321,.058),(.327,.052),(.331,-.062),(.325,-.068),(.291,-.068),(.285,-.062),(.283,-.022),(.252,.010),(.155,.010),(.135,.035),(.120,.035)],.010,.0030,fde,stock,x=side*.018,bevel=.0009)
        for z,y in [(.128,.048),(.172,.048),(.265,.048),(.308,.048),(.308,-.038)]:
            fastener('Stockside torx',side*.024,y,z,.0038,stock)
    # The old full-height box projected 21.5 mm below the entry and looked detached.
    # Taper only its concealed front to the stockside throat; preserve the carrier
    # behind that throat and the accepted external furniture silhouette.
    profile('Stock carrier',[(.118,.0565),(.332,.0565),(.332,.0135),(.155,.0135),(.135,.035),(.118,.035)],.027,black,stock,bevel=.001)
    # Interior housing and two actual extension guides bridge the old 4.5 mm gap.
    box('Butt adjustment housing',(0,-.022,.313),(.028,.091,.035),black,stock,.001)
    for y in (.035,-.038):
        cyl('Butt extension guide',(0,y,.335),.0045,.034,bright,stock,'Z',24)
    box('Butt spacer',(0,-.005,.349),(.027,.150,.025),steel,stock,.001)
    cyl('Length of pull lock',(-.026,-.029,.308),.008,.008,black,stock,'X',32)
    cyl('Butt pad adjustment wheel',(0,-.035,.351),.009,.034,black,stock,'X',32)
    for side in (-1,1):
        cyl('Stock sling cup',(side*.024,.017,.145),.0055,.002,steel,stock,'X',32)
        cyl('Stock sling recess',(side*.0251,.017,.145),.0038,.0004,black,stock,'X',24,0)
        for y in (.050,-.057):fastener('Butt plate fastener',side*.014,y,.349,.0025,stock)
    slab('Rubber butt pad',[(.358,-.083),(.374,-.083),(.380,-.076),(.380,.066),(.374,.073),(.358,.073)],.043,.0050,rubber,stock,bevel=.0012)
    for z in (.184,.274):cyl('Cheek riser',(0,.068,z),.004,.048,bright,stock,'Y',20)
    # Rolled comb: flat-bottomed, crowned across, its ends drawn down.
    comb=lambda k,drop:[(-.025*k,.0795),(.025*k,.0795),(.025*k,.0880-drop),(.0215*k,.0935-drop),(.0125*k,.0975-drop),(0,.0985-drop),(-.0125*k,.0975-drop),(-.0215*k,.0935-drop),(-.025*k,.0880-drop)]
    ends=[(.1555,.86,.0050),(.1600,.95,.0018),(.1680,1,0),(.2900,1,0),(.2980,.95,.0018),(.3025,.86,.0050)]
    mesh('Cheekpiece',[(x,y,z) for z,k,drop in ends for x,y in comb(k,drop)],skin(9,6),polymer,stock,.0009,True)
    for z in (.184,.274):cyl('Cheek adjuster',(.026,.060,z),.007,.008,black,stock,'X',24)
    cyl('Rear support foot',(0,-.078,.309),.006,.020,bright,stock,'Y',24)
    cyl('Rear support pad',(0,-.091,.309),.014,.007,rubber,stock,'Y',32)
    # Faceted free-floating tube: eight actual planes, matching inner wall, open
    # muzzle rim. A bevelled solid box produced the wrong cross-section and slots.
    hg0=-.175;hg1=hg0-.406
    section=[(.014,.026),(.027,.013),(.027,-.013),(.014,-.026),(-.014,-.026),(-.027,-.013),(-.027,.013),(-.014,.026)]
    verts=[(x,.075+y,z) for z in (hg0,hg1) for x,y in section]
    tube=mesh('Octagonal slotted forend',verts,[tuple(range(7,-1,-1)),tuple(range(8,16))]+[(i,(i+1)%8,(i+1)%8+8,i+8) for i in range(8)],black,hg,.0003)
    inside=[(x*.85,.075+y*.85,z) for z in (hg0+.003,hg1-.003) for x,y in section]
    cut(tube,mesh('CUT free float bore',inside,[tuple(range(7,-1,-1)),tuple(range(8,16))]+[(i,(i+1)%8,(i+1)%8+8,i+8) for i in range(8)],None,None,0))
    box('Forend rear collar',(0,.075,hg0+.002),(.058,.053,.009),black,hg,.004)
    cut(bpy.context.object,cyl('CUT collar clearance',(0,.075,hg0+.002),.021,.020,None,None,'Z',32,0))
    # One continuous KeySlot outline, repeated with the vents in a single cut.
    arc=math.pi-math.asin(.55)
    slot=[(.005*math.cos(a),.005*math.sin(a)) for a in np.linspace(-arc,arc,15)]+[(-.012,.00275),(-.0135,.00125),(-.0135,-.00125),(-.012,-.00275)]
    cutters=[profile('CUT KeySlot',[(z+dz,row+dy) for dz,dy in slot],.018,None,None,x=side*.025,bevel=0)
             for side in (-1,1) for row in (.064,.085) for z in np.linspace(hg0-.025,hg1+.025,15)]
    cutters += [box('CUT upper vent',(side*.019,.100,z),(.012,.013,.017),None,None,.001)
                for side in (-1,1) for z in np.linspace(hg0-.030,hg1+.030,9)]
    active(cutters[0])
    for cutter in cutters[1:]:cutter.select_set(True)
    bpy.ops.object.join();cut(tube,cutters[0])
    for side in (-1,1):
        profile('Tan forward grip panel',[(hg0,.057),(hg0-.140,.057),(hg0-.137,.028),(hg0+.006,.032)],.006,fde,hg,x=side*.026,bevel=.003)
        # Inboard mounting strip overlaps both the rounded panel shoulder and the
        # tube's lower diagonal wall; a panel sitting below that wall would float.
        box('Panel inboard anchor',(side*.024,.0575,-.246),(.004,.002,.137),black,hg,.0002)
        for z in np.arange(hg0-.019,hg0-.130,-.011):
            box('Panel moulded rib',(side*.0295,.044,float(z)),(.0015,.026,.0025),fde,hg,.0006)
        for z in (hg0-.010,hg0-.122):fastener('Panel screw',side*.030,.042,z,.003,hg)
    # Shared MIL-STD-1913 profile (picatinny.py): real teeth and cross slots.
    box('Integral rail web',(0,.104,-.252),(.014,.011,.655),black,hg,.0004)
    for name, outline, spans, mat in [
        ('Continuous top rail',picatinny.section(.118,.1075,slot=True),[picatinny.bed(-.5795,.0755)],black),
        ('Rail tooth',picatinny.section(.118,.1075),picatinny.lands(-.5795,.0755,-.089),black),
    ]:
        for a,b in spans:
            vertices,faces=picatinny.prism(outline,-b,-a)
            mesh(name,[(x,z,-y) for x,y,z in vertices],faces,mat,hg,bevel=0)
    # Barrel external profile and factory high-efficiency open brake.
    turned('27 inch barrel',0,.075,[(breech,.016),(breech-.070,.015),(hg1,.012),(crown,.011)],steel,body,48)
    brake=turned('Factory brake',0,.075,[(crown,.011),(crown-.012,.014),(muzzle+.004,.014),(muzzle,.012)],steel,muzzle_device,48)
    cut(brake,cyl('CUT brake axial passage',(0,.075,(muzzle+crown)/2),.0052,.080,None,None,'Z',32,0))
    for z in (crown-.026,crown-.050):
        cut(brake,box('CUT lateral brake port',(0,.075,z),(.060,.014,.016),None,None,.002))
    cyl('Brake lock nut',(0,.075,crown-.007),.015,.006,black,muzzle_device,'Z',40)
    # Separate open M18x1.5-to-can sleeve, shown only with the brake removed.
    adapter=turned('338 threaded adapter',0,.075,[(crown,.011),(crown-.003,.0115),(crown-.020,.0115)],steel,muzzle_adapter,48)
    cut(adapter,cyl('CUT adapter bore',(0,.075,crown-.010),.0055,.024,None,None,'Z',48,0))
    # Ten-round double-row magazine; two separate authored transfer controls.
    for parent,rounds in ((mag,mag_rounds),):
        # 105 x 104 x 34 mm provisional envelope; CIP COAL is 95.61 mm.
        # Old 83 mm depth could not contain even the visible 103 mm cartridges.
        shell=box('Magazine steel body',(0,.014,-.075),(.034,.105,.104),magmat,parent,.0012)
        cut(shell,box('CUT magazine interior',(0,.01635,-.075),(.0316,.1073,.1016),None,None,.0004))
        box('Magazine floorplate',(0,-.041,-.075),(.038,.005,.107),black,parent,.0007)
        for side in (-1,1):
            for z in (-.112,-.038):
                box('Magazine formed rib',(side*.0173,.011,z),(.0014,.094,.003),magmat,parent,.0005)
            box('Magazine feed lip',(side*.013,.067,-.066),(.005,.004,.080),magmat,parent,.0005)
        for x in (-.007,.007):
            turned('Visible .338 cartridge',x,.057,[(-.027,.0074),(-.077,.0073),(-.087,.0056),(-.098,.0043),(-.1205,.0007)],brass,rounds,24)
    # The replacement is the same magazine.
    for o in [o for o in asset.objects if o.type=='MESH' and o.parent in (mag,mag_rounds)]:
        clone=o.copy();asset.objects.link(clone);clone.name=o.name+' | spare';clone.parent=spare if o.parent==mag else spare_rounds
    # The latch hangs from a carrier behind the well, inside the guard's front web.
    profile('Magazine latch carrier',[(-.0125,.040),(.0010,.040),(.0135,-.028),(.0135,-.032),(.0030,-.032),(-.0125,-.002)],.012,black,bevel=.0009)
    box('Magazine latch',(0,-.037,.008),(.010,.016,.012),steel,body,.001)
    # Rail-mounted aperture/post irons, independent of optional optics. Feet sit
    # on the .118 m Picatinny tooth tops; a 595 mm radius shares one aim line.
    sight_y=.151;rear=.055;front=-.540
    for z in (rear,front):
        box('Iron rail foot',(0,.1205,z),(.026,.005,.025),black,irons,.0006)
        cyl('Iron clamp crossbolt',(0,.119,z),.002,.032,steel,irons,'X',24)
        cyl('Iron pivot',(0,.126,z),.0035,.023,steel,irons,'X',24)
    box('Rear aperture stalk',(0,.135,rear),(.006,.020,.004),sight,irons,.0004)
    aperture=cyl('Rear open aperture',(0,sight_y,rear),.007,.004,sight,irons,'Z',48)
    cut(aperture,cyl('CUT aperture',(0,sight_y,rear),.0023,.010,None,None,'Z',48,0))
    box('Front sight post',(0,(.126+sight_y)/2,front),(.0018,sight_y-.126,.002),steel,irons,.0001)
    for side in (-1,1):
        box('Front sight guard',(side*.008,.139,front),(.003,.035,.005),steel,irons,.0006)
    for name,pos in [('SOCKET_muzzle',(0,.075,muzzle)),('SOCKET_ejection',(.027,.081,-.035)),('SOCKET_sight',(0,sight_y,rear)),('SOCKET_magazine',(0,.080,-.075)),
                     ('MOUNT_optic',(0,.118,-.089)),('MOUNT_muzzle',(0,.075,crown)),('MOUNT_rail',(.038,.075,-.455))]:empty(name,pos,rig)
    # TOR Mini's body is below its local seat: +Z points into this side rail.
    bpy.data.objects['MOUNT_rail'].rotation_euler=(0,-math.pi/2,0)
    box('Laser rail adapter web',(.0304,.075,-.455),(.0088,.014,.055),black,hg,.0004)
    bpy.context.view_layer.update()
    picatinny.build_rail('Laser rail adapter',bpy.data.objects['MOUNT_rail'].matrix_world@Matrix.Rotation(math.pi,4,'Y'),-.0226,.0226,steel,hg,asset)
    for z in (-.475,-.435):
        cyl('Laser rail adapter screw',(.0358,.075,z),.002,.004,steel,hg,'X',24)

    foregrip=empty('MOUNT_foregrip',(0,.044,-.386),hg)
    rail_rear,rail_front=-.104,.070
    box('Foregrip rail adapter backing',(0,.0509,-.386-(rail_rear+rail_front)/2),
        (.020,.0046,rail_front-rail_rear+.002),black,hg)
    bpy.context.view_layer.update()
    picatinny.build_rail('Foregrip rail adapter',foregrip.matrix_world@Matrix.Rotation(math.pi,4,'Y'),
                        rail_rear,rail_front,steel,hg,asset,bottom=-.005)

    d=Detail(shop,asset,xyz,(1,0,0),(0,0,1),(0,1,0));d.steel=steel.name
    detail(d,breech,crown,muzzle)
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
    stats=validate_export(OUT/'ax338.glb',clips)
    manifest={'asset':'Early AX338 / Dark Earth / factory brake / removable rail irons / no optional attachments','units':'metres','clips':clips,'stats':stats,'textureResolution':shop.size[0],'contactGeometry':{'magazine':contact_boxes,'pistolGripSections':grip_sections},'dimensions':{'barrel':.6858,'overall':1.250,'barrelFace':breech,'barrelCrown':crown,'muzzle':muzzle,'butt':butt,'ironSightRadius':rear-front,'ironSightHeight':sight_y,'magazineBodyHeight':.105,'magazineDepth':.104,'magazineThickness':.034,'magazineHeight':.1125},'source':'tools/blender/ax338/build.py + tools/blender/ax338/actions.py + tools/blender/ax338/export.py; calibration stage: tools/blender/ax338/hand-reference.ts'}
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
