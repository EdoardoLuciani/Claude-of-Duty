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
import picatinny
from prop_kit.finishes import cloth
from reflectance import BRASS, COPPER, STEEL
from review_hands import without_review_hands
from evolys.actions import author_actions
from evolys.export import consolidate_static_surfaces, prepare_export_actions, validate_export
from weapon_kit.bake import Workshop, join
from weapon_kit.detail import Detail
from weapon_kit.shapes import chamfered, eased, skin
from weapon_kit.finishes import NYLON, PHOSPHATE, bright as polished, cartridge, coated, moulded, rubber as rubbered, stippled

TAN, CANVAS, INK = (.205, .152, .090), (.150, .108, .062), (.045, .036, .026)
PORT, FEED, MUZZLE = (24, 78, 103), (-40, 160, 85), (0, 575, 75)    # soot sources in asset millimetres
FINISHES = {
    'tan': lambda inks: coated(TAN, .52, wear=.54, scuff=.6, grain=.5, thin=1.35, dust=.36, inks=inks,
                               soot=[(PORT, 34, .7), (FEED, 40, .45)]),
    'black': lambda inks: moulded(NYLON, .60, wear=.55, inks=inks),
    'steel': lambda inks: coated(PHOSPHATE, .48, STEEL, wear=.60, scuff=.5, grain=.8, bare=.28, thin=2.2, dust=.2,
                                 inks=inks, soot=[(MUZZLE, 46, .95)]),
    'sight': lambda inks: coated(PHOSPHATE, .62, STEEL, wear=.05, scuff=.1, grain=.5, polish=.04, dust=.1),
    'bright': lambda inks: polished((.46, .455, .45), .30, inks=inks, soot=[(PORT, 26, .4)]),
    'stipple': lambda inks: stippled(NYLON, 1.6),
    'rubber': lambda inks: rubbered(),
    'canvas': lambda inks: cloth(CANVAS, 3.4, .35),
    'webbing': lambda inks: cloth(tuple(c * .55 for c in CANVAS), 2.8, .25, 'webbing'),
    'brass': lambda inks: cartridge(BRASS),
    'copper': lambda inks: cartridge(COPPER, .3, name='copper'),
}


def texels(name):
    """Atlas share by how close a part comes to the player's eye."""
    near = {'Rear aperture': 2.6, 'Upper shaped': 1.25, 'Shaped lateral': 1.2, 'Cover raised': 1.2, 'Rail tooth': 1.15, '406 mm': .5,
            'Pouch fabric': .6, 'Pouch rigid': .8, 'Pouch stitched': .7, 'Butt pad': .7, 'Stock carrier': .8, 'Lower Picatinny': .7,
            'Short stroke': .4, 'Belt': .8, 'Disintegrating': .7, 'Link': .6}
    return next((share for start, share in near.items() if name.startswith(start)), 1)


def detail(d, zy, barrel_end, crown):
    """What only the bake sees, traced on the same studio photograph; `zy` reads its pixels."""
    receiver, guard, web, lid = 'Upper shaped receiver', 'Truss handguard', 'Stock carrier and web', 'Shaped lateral feed cover'
    for side in (-1, 1):
        line = lambda name, off, a, b, width, depth, **more: d.slot(name, side, off, zy(*a), zy(*b), width * .001, depth, **more)
        # Receiver: parting seams, pressed stiffening ribs, spot-weld rows and rivets.
        line(receiver, .0235, (612, 160), (1256, 160), 1.1, .55, round=.2)
        line(receiver, .0235, (612, 262), (1060, 262), 1.0, .5, round=.2)
        line(receiver, .0235, (1236, 140), (1236, 300), .9, .5, round=.2)
        for i in range(4 if side == 1 else 0):    # the left side carries the maker's lines instead
            line(receiver, .0235, (652+i*24, 198), (664+i*24, 176), 3.4, .8, round=.4)
        for i in range(5):
            line(receiver, .0235, (1085+i*28, 246), (1085+i*28, 288), 4.2, .8, round=.5)
        for i in range(7):
            d.pin(receiver, side, .0235, zy(640+i*66, 334), 1.3)
        for px in (700, 850, 1000, 1150):
            d.pin(receiver, side, .0235, zy(px, 151), 1.2)
        d.wall(receiver, side, .0235, [zy(*p) for p in [(628,270),(742,270),(742,324),(628,324)]], .6, round=.5)
        d.text(receiver, 'S', side, .0229, zy(*((668, 283) if side == -1 else (662, 283))), .0042, color=INK, depth=-.9)
        d.text(receiver, 'A', side, .0229, zy(*((726, 283) if side == -1 else (720, 283))), .0042, color=(.40,.045,.025), depth=-.9)
        # Handguard: rolled lips round the truss and a grip panel with ribs.
        line(guard, .0235, (1262, 140), (1556, 140), .9, .5, round=.2)
        line(guard, .0235, (1262, 236), (1592, 236), .9, .5, round=.2)
        d.pin(guard, side, .0235, zy(1588, 200), 2.4, 'torx')
        cover = 'Handguard molded cover' if side == -1 else 'Handguard molded cover.001'
        for i in range(8):
            line(cover, .0275, (1302+i*24, 258), (1294+i*24, 294 if i < 7 else 284), 3.0, .9, round=.5)
        # Stock: strut channels, position numbers and hollow cheek edge.
        line(web, .0145, (152, 392), (262, 312), 3.6, .9, round=.5)
        line(web, .0145, (352, 236), (400, 236), 3.0, .8, round=.4)
        line('Stock cheek shell', .0235, (150, 176), (392, 176), 1.4, .8, round=.35)
        line('Stock cheek shell', .0235, (150, 184), (392, 184), 1.4, .8, round=.35)
        d.text('Stock cheek shell', 'FN', side, .0235, zy(*((150, 208) if side == -1 else (182, 208))), .0062, 'square', depth=1.1)
        for i in range(5):
            d.pin('Buffer extension', side, .0140, zy(430+i*26, 236), 2.0)
        # Pouch: load-bearing webbing, double-stitched seams, stencil.
        off, panel = (.031+.0013, 'Pouch stitched panel.001') if side == 1 else (.077+.0013, 'Pouch stitched panel')
        for y in (-.022, -.047, -.072):
            d.wall(panel, side, off, [(-.2135,y+.0065),(-.1185,y+.0065),(-.1185,y-.0065),(-.2135,y-.0065)], .9, raised=True, finish=d.webbing, round=.4)
            for z in (-.2085, -.1900, -.1660, -.1420, -.1235):
                d.rows(panel, (side*(off+.0009),y,z), (side,0,0), (0,1,0), 2, 1.8, (.7,9), .6, finish=d.webbing)
        for y in (-.0095, -.0905):
            d.rows(panel, (side*off,y,-.166), (side,0,0), (0,1,0), 34, 2.8, (1.9,.8), .5)
    d.text(receiver, 'FN EVOLYS', -1, .0235, (.0200,.1000), .0050, 'square', color=INK, depth=-1.0)
    d.text(receiver, 'FN HERSTAL  7.62x51', -1, .0235, (.0200,.0920), .0030, color=INK, depth=-1.0)
    d.text(receiver, 'EV 004182', 1, .0235, (-.0330,.0310), .0028, color=INK, depth=-1.0)
    d.text('Right lower ejection shield', 'CAL 7.62', 1, .0275, (-.0790,.0365), .0032, 'square', color=(.40,.40,.38), depth=-.9)
    d.slot_numbers('Continuous Picatinny spine', -.3905, .1105, .105-30*.01005, d.rail_top, (.42,.33,.22))
    # Feed cover: pressed cooling ribs, warning and hinge knuckles.
    for i in range(6):
        d.slot('Cover raised flank', -1, .0470, (-.1840+i*.0125,.0745), (-.1790+i*.0125,.0965), .0034, 1.0, round=.5)
    d.slot(lid, -1, .0400, (-.200,.1120), (-.108,.1120), .0012, .6, round=.2)
    d.slot(lid, -1, .0400, (-.206,.0560), (-.090,.0560), .0012, .6, round=.2)
    d.text(lid, 'FEED', -1, .0400, (-.0985,.0655), .0034, 'square', color=(.40,.40,.38), depth=-.9)
    d.bands('Feed hinge', (-.027,.077,-.215), 6.0, 1.0, .6, count=4, pitch=11, axis=(0,1,0))
    # Barrel group and turned controls.
    d.flutes('406 mm barrel', (0,.075,-.487), 8.0, 8, (2.6,34), .8, round=.5)
    d.bands('Gas block', (0,.075,-.421), 18.0, 1.4, .8, count=3, pitch=9)
    d.flutes('Regulator knob', (0,.044,-.435), 9.0, 16, (1.3,11), .7)
    d.screw('Regulator knob', (0,.044,-.4420), (0,0,-1), 4.5, 'slot')
    d.bands('Muzzle shoulder', (0,.075,barrel_end+.005), 13.0, 1.0, .5, count=3, pitch=3.4)
    d.bands('Flash hider', (0,.075,crown+.040), 11.2, 1.1, .5, count=3, pitch=3)
    d.flutes('Receiver castle nut', (0,.075,.110), 16.0, 8, (4,8), .8)
    d.bands('Charging pull knob', (.047,.073,-.075), 9.0, 1.2, .7, count=5, pitch=4, axis=(1,0,0))
    d.rows('Charging slider', (.040,.073,-.075), (1,0,0), (0,1,0), 18, 4.0, (1.6,11), .7)
    d.rows('Curved trigger', (0,.0035,-.0245), (0,.3,-1), (0,1,.3), 3, 1.7, (.6,14), .3)
    for name in ('Cover latch', 'Cover latch.001'):
        o = d.parts[name]
        d.rows(name, (-.0495,.086,-.208 if name == 'Cover latch' else -.093), (-1,0,0), (0,1,0), 5, 2.3, (1.1,11), .5)
    d.rows('Butt pad', (0,.0220,.3703), (0,-.084,1), (0,1,.084), 17, 5.0, (40,2.2), 1.5, step=(0,1,.084), round=.4)
    for name in ('Selector lever', 'Selector lever.001'):
        d.rows(name, (.031 if name[-1] == '1' else -.031,.033,-.006), (1 if name[-1] == '1' else -1,0,0), (0,1,0), 4, 2.2, (1.0,4), .4)


def build(output, render=False, quick=False):
    OUT=output
    OUT.mkdir(parents=True,exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene;scene.render.fps=120;scene.unit_settings.system='METRIC'
    C=Matrix(((1,0,0),(0,0,-1),(0,1,0)))
    def xyz(v):return C@Vector(v)
    asset=bpy.data.collections.new('EVOLYS | authored components');scene.collection.children.link(asset)
    def active(o):
        bpy.ops.object.select_all(action='DESELECT');o.select_set(True);bpy.context.view_layer.objects.active=o

    def empty(name,loc=(0,0,0),parent=None):
        o=bpy.data.objects.new(name,None);asset.objects.link(o);o.location=xyz(loc);o.parent=parent;o.empty_display_size=.01;bpy.context.view_layer.update();return o
    rig=empty('EVOLYS_RIG');body=empty('receiver',parent=rig);hg=empty('handguard',parent=rig)
    stock=empty('stock',parent=rig);irons=empty('IRON_sights',parent=rig)
    device=empty('MUZZLE_device',parent=rig);adapter=empty('MUZZLE_device_removed',parent=rig)
    cover=empty('feed_cover',(-.025,.060,-.215),rig)
    charging=empty('charging_handle',parent=rig);bolt=empty('bolt',parent=rig);trigger=empty('trigger',(0,.003,-.020),rig)
    pouch=empty('pouch',parent=rig);spare=empty('pouch_spare',parent=rig)
    shop=Workshop('EVOLYS',OUT/'textures',apart=('feed_cover','charging_handle','bolt','pouch','pouch_spare','belt_rig','IRON_sights','MUZZLE_device','MUZZLE_device_removed'),density=texels)
    mat=lambda name:shop.finish(name,FINISHES[name])
    fde,black,steel,sight,bright,stipple,rubber,canvas,webbing,brass,copper=map(mat,FINISHES)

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

    def feed_channel():
        # Visible lateral mouth, normal to the 45-degree feed. It clears the full
        # cartridge/link envelope rather than hiding penetration with a dark decal.
        t=Vector((2**-.5,2**-.5,0));normal=Vector((-t.y,t.x,0));center=Vector((-.026,.071,-.164))
        verts=[center+t*a+normal*b+Vector((0,0,z)) for a in (-.048,.048) for b in (-.0105,.0105) for z in (-.045,.045)]
        return mesh('CUT angled belt mouth',verts,[(0,1,3,2),(4,6,7,5),(0,4,5,1),(2,3,7,6),(0,2,6,4),(1,5,7,3)],None,None,0)

    def slab(name,points,width,chamfer,mat=black,parent=body,x=0,bevel=.0008):
        rows=chamfered(points,width,chamfer)
        return mesh(name,[(x+dx,y,z) for dx,outline in rows for z,y in outline],skin(len(points),len(rows)),mat,parent,bevel)

    # Right studio photo traced in its displayed 2000-pixel coordinate system.
    # ONE 948 mm full-retracted scale, no independent horizontal/vertical fitting.
    S=.948/(1956-57)
    def zy(px,py):return ((805-px)*S,.075+(219-py)*S)
    def traced(points):return [zy(x,y) for x,y in points]
    upper=slab('Upper shaped receiver',traced([(596,144),(615,127),(1263,127),(1268,152),(1268,302),(1200,308),(1190,344),(1100,344),(1086,322),(947,322),(933,338),(625,343),(596,323)]),.047,.0040,fde)
    # Side reliefs and feed cavity, not dark rectangles on a sealed solid.
    for side in (-1,1):
        cut(upper,box('CUT rear relief',(side*.024,.035,.006),(.006,.019,.105),None,None,.001))
        cut(upper,box('CUT lower channel',(side*.025,.067,-.040),(.006,.013,.240),None,None,.001))
    cut(upper,box('CUT ejection port',(.022,.103,-.078),(.022,.018,.046),None,None,.0015))
    cut(upper,box('CUT feed tray',(-.023,.086,-.155),(.032,.057,.134),None,None,.002))
    cut(upper,feed_channel())
    feed_back=box('Feed back wall',(-.009,.086,-.155),(.004,.052,.130),steel)
    cut(feed_back,feed_channel())
    box('Port dark throat',(.006,.102,-.078),(.004,.016,.043),black)
    for z in (-.170,-.207):
        cut(upper,box('CUT upper lightening pocket',(.024,.106,z),(.008,.013,.031),None,None,.002))
    box('Right lower ejection shield',(.026,.032,-.093),(.003,.023,.068),black,body,.001)
    for y in (.022,.041):
        for z in (-.122,-.063):cyl('Shield fastener',(.028,y,z),.0022,.002,bright,body,'X',20)
    # Sloped top shoulders bridge the narrow rail to the receiver sides.
    for side in (-1,1):
        profile('Receiver shoulder',traced([(618,129),(1225,129),(1225,144),(618,144)]),.007,fde,x=side*.024,bevel=.001)
    # Lower polymer trigger module and curved guard.
    profile('Lower trigger module',traced([(634,318),(760,318),(782,329),(871,330),(875,352),(820,365),(769,376),(721,342),(639,339)]),.041,black,bevel=.002,smooth=True)
    guard=profile('Curved trigger guard',traced([(783,349),(912,348)]+eased([(912,381),(907,400),(896,414),(873,426),(853,433),(827,434),(810,430),(788,418),(779,405)])),.018,black,bevel=.0013)
    cut(guard,profile('CUT guard',traced([(800,357),(898,356)]+eased([(898,380),(893,397),(880,409),(864,418),(842,420),(824,418),(808,407),(800,393)])),.04,None,None,bevel=.002))
    grip_points=traced([(711,341),(765,336),(814,343),(840,354),(824,372),(815,383),(795,394),(783,405),(786,414),(799,420),(786,429),(769,433),(759,439),(740,480),(721,518),(724,540),(720,550),(711,554),(627,532),(623,529),(630,519),(645,491),(662,460),(681,426),(695,403),(704,381),(703,370),(700,360)])
    # Vary section depth instead of another flat extruded grip slab.
    n=len(grip_points);zc=sum(z for z,y in grip_points)/n;yc=sum(y for z,y in grip_points)/n
    rings=[[(x,yc+(y-yc)*scale,zc+(z-zc)*scale) for z,y in grip_points] for x,scale in [(-.017,.88),(-.014,1),(.014,1),(.017,.88)]]
    faces=[tuple(range(n-1,-1,-1)),tuple(range(3*n,4*n))]+[(j*n+i,j*n+(i+1)%n,(j+1)*n+(i+1)%n,(j+1)*n+i) for j in range(3) for i in range(n)]
    mesh('Sculpted grip',[v for ring in rings for v in ring],faces,black,bevel=.001,smooth=True)
    for side in (-1,1):
        profile('Recessed grip stipple',traced([(716,389),(765,407),(721,509),(705,533),(645,516),(687,436)]),.0016,stipple,x=side*.017,bevel=.001,smooth=True)
    profile('Curved trigger',traced(eased([(847,357),(861,380),(876,399),(879,411)])+eased([(868,409),(850,401),(837,386),(826,369),(824,357)])),.006,steel,trigger,bevel=.0006)
    # Full-length rail: standard slot spacing, real gap geometry.
    rail_y=.075+(219-123)*S+.0055  # Raise the supported neck to clear the guard/closed feed cover.
    for name, outline, spans in [
        ('Continuous Picatinny spine',picatinny.section(rail_y+.002,rail_y-.0105,slot=True),[picatinny.bed(-.3905,.1105)]),
        ('Rail tooth',picatinny.section(rail_y+.002,rail_y-.0105),picatinny.lands(-.3905,.1105,.105-30*.01005)),
    ]:
        for a,b in spans:
            vertices,faces=picatinny.prism(outline,-b,-a)
            mesh(name,[(x,z,-y) for x,y,z in vertices],faces,fde,bevel=0)
    # Handguard shell with the alternating triangular openings visible in photos.
    hg_shell=slab('Truss handguard',traced([(1250,127),(1557,127),(1616,188),(1606,262),(1560,322),(1250,322)]),.047,.0040,fde,hg)
    # Open central volume plus actual through-side vents.
    cut(hg_shell,box('CUT inner guard',(0,.078,-.326),(.037,.079,.189),None,None,.002))
    for a,b,c in [(1290,1316,1342),(1385,1412,1438),(1480,1507,1534)]:
        cut(hg_shell,profile('CUT triangle down',traced([(a,157),(c,157),(b,189)]),.10,None,None,bevel=.0015))
    for a,b,c in [(1269,1271,1292),(1338,1365,1392),(1435,1461,1487),(1531,1558,1585)]:
        cut(hg_shell,profile('CUT triangle up',traced([(a,191),(c,191),(b,158)]),.10,None,None,bevel=.0015))
    for a,b in [(1290,1347),(1365,1422),(1438,1495),(1512,1569)]:
        z,y=zy((a+b)/2,219);cut(hg_shell,box('CUT MLOK',(0,y,z),(.10,.006,(b-a)*S),None,None,.0015))
    for a,b,c in [(1283,1304,1325),(1395,1416,1437),(1509,1530,1551)]:
        cut(hg_shell,profile('CUT lower triangle',traced([(a,253),(c,253),(b,279)]),.10,None,None,bevel=.001))
    # Black grip covers obscure some bottom openings exactly as on FN studio gun.
    for side in (-1,1):
        profile('Handguard molded cover',traced([(1282,247),(1504,247),(1516,255),(1516,281),(1512,290),(1486,290),(1472,300),(1435,315),(1345,316),(1340,328),(1270,328),(1270,304),(1282,300),(1284,281),(1275,278),(1272,265)]),.005,black,hg,x=side*.025,bevel=.0014)
    # Thin barrel, gas regulator and hollow slotted flash hider. Barrel face/crown
    # datum is explicitly 406 mm, not measured against the overall muzzle device.
    barrel_end=zy(1832,219)[0];breech=barrel_end+.406
    cyl('406 mm barrel',(0,.075,(breech+barrel_end)/2),.008,.406,steel,hg,sides=40)
    cyl('Gas block',(0,.075,-.421),.018,.034,steel,hg,sides=40)
    box('Gas regulator base',(0,.057,-.422),(.037,.020,.035),steel,hg,.0012)
    cyl('Regulator knob',(0,.044,-.435),.009,.014,bright,hg,sides=24)
    cyl('Short stroke piston',(0,.048,-.316),.004,.205,steel,hg,sides=20)
    crown=zy(1956,219)[0];hider=abs(crown-barrel_end)
    h=cyl('Flash hider',(0,.075,(crown+barrel_end)/2),.0112,hider,steel,device,sides=40)
    cut(h,cyl('CUT bore',(0,.075,(crown+barrel_end)/2),.0041,hider+.004,None,None,sides=32,bevel=0))
    for i in range(4):
        ang=i*math.pi/2;x=math.sin(ang)*.01;y=.075+math.cos(ang)*.01
        cutter=box('CUT flash slot',(x,y,crown+.016),(.004,.006,.026),None,None,.0008);cutter.rotation_euler.y=ang;cut(h,cutter)
    cyl('Muzzle shoulder',(0,.075,barrel_end+.005),.013,.014,steel,device,sides=32)
    # Exterior game-fit sleeve, not a certified FN thread specification. Its
    # 18.6 mm OD clears the unchanged SRD762Ti's 19 mm rear opening.
    sleeve=cyl('EVOLYS suppressor adapter',(0,.075,barrel_end-.008),.0093,.016,steel,adapter,sides=40)
    cut(sleeve,cyl('CUT adapter bore',(0,.075,barrel_end-.008),.0041,.020,None,None,sides=32,bevel=0))
    adapter.hide_render=True;adapter.hide_viewport=True
    # Revised 2024 M4-type stock with the actual broad cheek shell, latch, open web.
    cyl('Buffer extension',(0,.075,.228),.014,.262,steel,stock,sides=40)
    cyl('Receiver castle nut',(0,.075,.110),.016,.011,steel,stock,sides=32)
    profile('Stock cheek shell',traced([(89,232),(110,201),(135,170),(148,158),(166,153),(398,152),(404,156),(408,178),(411,190),(405,199),(399,204),(373,204),(363,207),(353,216),(340,234),(334,237),(299,237),(288,231),(187,232),(177,241),(122,242)]),.047,black,stock,bevel=.002,smooth=True)
    # Continuous carrier: the cheek riser is a separate shell ON this frame, not
    # suspended above it. Its rear spine closes the space behind the upper pad.
    web=profile('Stock carrier and web',traced([(77,186),(87,187),(91,225),(112,229),(338,228),(350,217),(372,198),(401,192),(412,189),(412,258),(384,258),(382,281),(338,282),(330,285),(280,319),(147,410),(139,427),(127,431),(103,431),(91,427),(85,419),(81,394)]),.029,black,stock,bevel=.0014)
    cut(web,profile('CUT triangular stock void',traced([(149,283),(157,276),(165,270),(178,265),(221,263),(245,266),(251,274),(254,282),(249,291),(233,308),(210,328),(178,352),(156,371),(145,374),(137,371),(133,365),(131,353),(127,319),(123,308),(123,298),(128,291),(136,288)]),.06,None,None,bevel=.0014))
    for points in [[(104,273),(109,273),(113,278),(117,339),(116,346),(111,348),(105,346),(100,283)],[(166,370),(205,340),(210,340),(211,343),(210,346),(169,377),(165,377),(163,374)],[(110,409),(116,407),(126,407),(130,410),(130,415),(126,418),(113,418),(109,414)]]:
        cut(web,profile('CUT stock sling slot',traced(points),.06,None,None,bevel=.001))
    # The QD bore runs through the carrier too; a ring over a sealed slab is not
    # the white circular opening present in both reference profiles.
    z,y=zy(147,281)
    cut(web,cyl('CUT stock QD bore',(0,y,z),.0048,.060,None,None,'X',32,0))
    for side in (-1,1):
        ring=cyl('Stock QD sling eye',(side*.015,y,z),.008,.003,steel,stock,'X',32)
        cut(ring,cyl('CUT sling eye',(side*.015,y,z),.0048,.010,None,None,'X',32,0))
        # Relief borders follow the actual lower strut, outside the sling aperture.
        profile('Stock lower reinforcing rib',traced([(135,407),(275,305),(279,311),(140,416)]),.002,black,stock,x=side*.015,bevel=.0007)
        z,y=zy(259,261);cyl('Stock latch pin',(side*.015,y,z),.0035,.003,bright,stock,'X',24)
    profile('Stock latch',traced([(173,290),(185,284),(246,264),(268,264),(276,268),(276,274),(269,279),(191,299),(178,299),(172,295)]),.025,black,stock,bevel=.001)
    profile('Butt pad',traced([(57,197),(61,190),(76,186),(84,188),(85,213),(84,231),(88,254),(106,412),(104,422),(98,428),(90,431),(82,429),(76,423),(72,414),(66,348),(60,267),(57,236)]),.047,rubber,stock,bevel=.002,smooth=True)
    # Side-hinged feed cover: hinge at forward end, vertical pivot. Exterior and
    # tray contours are photo-informed, not functional manufacturing internals.
    feed_cover=profile('Shaped lateral feed cover',[(-.217,.050),(-.080,.050),(-.076,.108),(-.096,.115),(-.108,.123),(-.198,.120),(-.214,.106)],.012,black,cover,x=-.034,bevel=.0015)
    cut(feed_cover,feed_channel())
    flank=box('Cover raised flank',(-.042,.085,-.151),(.010,.036,.078),black,cover,.002)
    cut(flank,feed_channel())
    cyl('Feed hinge',(-.027,.077,-.215),.006,.057,steel,body,'Y',24)
    for z in (-.208,-.093):box('Cover latch',(-.043,.086,z),(.013,.015,.014),steel,cover,.001)
    # Feed tray/pawls visible while loading. No concealed functional detail.
    floor=box('Feed floor',(-.028,.058,-.154),(.036,.007,.125),steel)
    cut(floor,feed_channel())
    for z in (-.211,-.116):
        # Fore/aft lips bracket (rather than intersect) projectile tips and rims.
        lip=box('Feed mouth guide',(-.029,.068,z),(.040,.006,.006),steel)
        lip.rotation_euler=(C@Matrix.Rotation(math.pi/4,3,'Z')@C.inverted()).to_euler()
    # Ambidextrous controls, supported charging slider and receiver fasteners.
    box('Charging rail',(.027,.073,-.061),(.009,.008,.168),steel)
    box('Charging slider',(.033,.073,-.075),(.014,.015,.082),steel,charging,.001)
    cyl('Charging pull knob',(.047,.073,-.075),.009,.026,black,charging,'X',32)
    box('Visible bolt through port',(.009,.099,-.078),(.014,.014,.065),bright,bolt,.001)
    for side in (-1,1):
        for px,py in [(615,174),(639,186),(781,182),(1240,179),(615,328)]+([(1059,186)] if side>0 else []):
            z,y=zy(px,py);cyl('Receiver fastener',(side*.024,y,z),.0038,.004,steel,body,'X',24)
        cyl('Selector axle',(side*.024,.031,.015),.007,.008,steel,body,'X',24)
        box('Selector lever',(side*.028,.033,.001),(.006,.005,.025),black,body,.001)
    # Rail-mounted removable irons. The rear aperture and front post tip own
    # one axis; neither belongs to the separately mounted optic assembly.
    rail_top=rail_y+.002;sight_y=rail_top+.026
    rear_z=.105-3*.01005;front_z=.105-46*.01005
    for z in (rear_z,front_z):
        box('Iron rail foot',(0,rail_top+.002,z),(.025,.004,.022),black,irons,.0006)
        for side in (-1,1):
            box('Iron rail clamp',(side*.012,rail_top-.001,z),(.003,.006,.016),steel,irons,.0004)
        cyl('Iron cross bolt',(0,rail_top+.002,z),.0018,.030,bright,irons,'X',24)
    box('Rear aperture pedestal',(0,rail_top+.0135,rear_z),(.008,.019,.006),sight,irons,.0005)
    aperture=cyl('Rear aperture',(0,sight_y,rear_z),.004,.003,sight,irons,sides=48)
    cut(aperture,cyl('CUT rear aperture',(0,sight_y,rear_z),.0012,.010,None,None,sides=48,bevel=0))
    box('Front post pedestal',(0,rail_top+.010,front_z),(.010,.012,.008),black,irons,.0006)
    box('Front sight post',(0,sight_y-.005,front_z),(.0018,.010,.002),steel,irons,.0001)
    for side in (-1,1):
        box('Front protective ear',(side*.007,rail_top+.017,front_z),(.003,.026,.006),black,irons,.0007)
    empty('SOCKET_front_post',(0,sight_y,front_z),rig)
    # Rearward whole-groove seat; optics supply their own riser/base and sight.
    empty('MOUNT_optic',(0,rail_top,.105-30*.01005+6*picatinny.PITCH),rig)
    # FN's studio profile shows a direct underside rail below the molded covers.
    lower_y=zy(0,336)[1]
    box('Lower Picatinny spine',(0,lower_y+.007,-.3072),(picatinny.NECK_HALF*2,.008,.1696),fde,hg,.0002)
    bottom_rail=(0,lower_y,-.363725)
    empty('MOUNT_foregrip',bottom_rail,hg)
    frame_matrix=Matrix.Translation(C@Vector(bottom_rail))@Matrix.Rotation(math.pi,4,'Y')
    picatinny.build_rail('Lower Picatinny',frame_matrix,-.141325,.028275,fde,hg,asset)
    empty('MOUNT_muzzle',(0,.075,barrel_end),rig)
    # Both rail modules use the right-side adapter, leaving the underside for grips.
    side=empty('MOUNT_rail',(.034,lower_y+.065,bottom_rail[2]-.010),hg)
    side.rotation_euler.y=-math.pi/2
    bpy.context.view_layer.update()
    frame=side.matrix_world
    picatinny.build_rail('Side Picatinny',frame@Matrix.Rotation(math.pi,4,'Y'),-.0226,.0226,fde,hg,asset)
    support=[(-.008,.0038),(.008,.0038),(.009,.0135),(-.009,.0135)]
    verts,faces=picatinny.prism(support,-.019,.019)
    mesh('Side rail backing',[C.transposed()@(frame@Vector(v)) for v in verts],faces,fde,hg,bevel=0)
    # Soft 100-round pouch with a rigid lid and open fabric throat for the belt tail.
    # Filled cloth: rounded in plan, belly out and drawn in at the lid and the base seam.
    def corner(x,z,r=.011):
        return [(x*sx-r*sx+r*math.cos(a),z*sz-r*sz+r*math.sin(a)) for sx,sz,start in ((1,1,0),(-1,1,1),(-1,-1,2),(1,-1,3)) for a in (math.tau/4*(start+i/4) for i in range(5))]
    rings=[[(-.023+x,y,-.166+z) for x,z in corner(hx,hz)] for y,hx,hz in
           [(-.1015,.0440,.0525),(-.0965,.0510,.0595),(-.0600,.0540,.0625),(-.0250,.0532,.0618),(.0055,.0505,.0600)]]
    fabric=mesh('Pouch fabric body',[v for ring in rings for v in ring],skin(20,5),canvas,pouch,0,True)
    lid=box('Pouch rigid lid',(-.023,.009,-.166),(.104,.012,.122),black,pouch,.002)
    cut(lid,box('CUT pouch belt exit',(-.0593,.009,-.164),(.022,.026,.091),None,None,.002))
    cut(fabric,box('CUT pouch inner throat',(-.0593,-.012,-.164),(.022,.050,.091),None,None,.002))
    for side in (-1,1):box('Pouch stitched panel',(-.023+side*.054,-.050,-.166),(.0026,.087,.105),canvas,pouch,.0009)
    box('Pouch front strap',(-.023,-.055,-.103),(.020,.080,.003),webbing,pouch,.0008)
    box('Pouch strap buckle',(-.023,-.034,-.1015),(.027,.015,.004),black,pouch,.0009)
    box('Pouch mount tongue',(-.005,.020,-.165),(.030,.023,.055),steel,pouch,.001)
    # The replacement is the same pouch.
    for o in [o for o in asset.objects if o.parent==pouch]:
        clone=o.copy();asset.objects.link(clone);clone.name=o.name+' | spare';clone.parent=spare
    # Eight rigidly weighted rounds and links in one skinned mesh.
    # Each Fire clip translates each bone by one 12.7 mm pitch along the feed curve.
    data=bpy.data.armatures.new('Belt bones');belt=bpy.data.objects.new('belt_rig',data);asset.objects.link(belt);belt.parent=rig
    active(belt);bpy.ops.object.mode_set(mode='EDIT')
    def belt_pos(index):
        # Arc-length parameterized: diagonal entry, smooth 25 mm-radius turn,
        # then vertical through the real lid slot. Exactly one pitch per shot;
        # the hidden lower tail must not continue off the pouch's left edge.
        distance=index*.0127;diagonal=3*.0127;radius=.025;arc=radius*math.pi/4
        if distance<=diagonal:
            return (-.025-distance*2**-.5,.073-distance*2**-.5,-.168)
        x=-.025-diagonal*2**-.5;y=.073-diagonal*2**-.5
        angle=min((distance-diagonal)/radius,math.pi/4)
        x-=radius*(math.cos(math.pi/4-angle)-math.cos(math.pi/4))
        y-=radius*(math.sin(math.pi/4)-math.sin(math.pi/4-angle))
        if distance>diagonal+arc:y-=distance-diagonal-arc
        return (x,y,-.168)
    for i in range(8):
        b=data.edit_bones.new('belt_'+str(i));b.head=xyz(belt_pos(i));b.tail=b.head+Vector((0,.012,0));b.use_deform=True
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.context.view_layer.update()
    # Every round shares the first one's meshes, so they also share their bake.
    x0,y0,z0=belt_pos(0)
    round_parts=[
        turned('Belt brass',x0,y0,[(z0+.040,.005975),(z0+.0385,.005975),(z0+.0385,.00565),(z0+.004,.0056),(z0-.005,.0043),(z0-.011,.0043)],brass,belt),
        turned('Belt ogive',x0,y0,[(z0-.010,.0039),(z0-.016,.0039),(z0-.020,.0035),(z0-.026,.0024),(z0-.033,.00045),(z0-.034,.0001)],copper,belt),
    ]
    for dz in (-.002,.012):
        ring=cyl('Disintegrating link',(x0,y0,z0+dz),.0065,.004,steel,belt,sides=20)
        cut(ring,cyl('CUT link bore',(x0,y0,z0+dz),.00585,.008,None,None,sides=20,bevel=0));round_parts.append(ring)
    tab=box('Link connecting tab',(0,0,0),(.011,.003,.021),steel,belt,.0004)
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
    d=Detail(shop,asset,xyz,(1,0,0),(0,0,1),(0,1,0));d.rail_top,d.webbing=rail_top,webbing.name
    detail(d,zy,barrel_end,crown)
    shop.run(asset)
    # One mesh per assembly sharing a rigid transform, preserving all hinge nodes.
    for parent in (body,hg,stock,irons,device,adapter,cover,charging,bolt,trigger,pouch,spare):
        objects = [o for o in asset.objects if o.type == 'MESH' and o.parent == parent]
        for o in objects:
            groups = ('FOREGRIP_rail',) if o.name.startswith('Lower Picatinny ') else ()
            if o.name.startswith(('Side Picatinny ', 'Side rail backing')):
                groups += ('LASER_mount_hardware',)
                if o.name.startswith('Side Picatinny '):
                    groups += ('LASER_mating_rail',)
            for name in groups:
                o.vertex_groups.new(name=name)
        # Shared bakes: weights live in the mesh, so tag each object's own copy.
            if groups:
                o.data = o.data.copy()
                for group in o.vertex_groups:group.add(list(range(len(o.data.vertices))),1,'REPLACE')
        join(objects,parent.name+'_mesh')
    for o,bone_name in belt_meshes:
        o.data=o.data.copy()
        o.vertex_groups.new(name=bone_name).add(list(range(len(o.data.vertices))),1,'REPLACE')
    belt_mesh=join([o for o,_ in belt_meshes],'belt_mesh')
    mod=belt_mesh.modifiers.new('Rigid linked belt','ARMATURE');mod.object=belt
    for name,pos,parent in [('SOCKET_muzzle',(0,.075,crown),rig),('SOCKET_ejection',(.031,.103,-.078),rig),('SOCKET_sight',(0,sight_y,rear_z),rig),('SOCKET_pouch',(-.023,-.048,-.166),rig)]:empty(name,pos,parent)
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
    notes=bpy.data.texts.new('START HERE');notes.write('FN EVOLYS 7.62 / CURRENT STOCK / REMOVABLE IRONS / NO BIPOD\nOriginal game art, not a scan or certified CAD. Reference/photo caveats are in README.md.\nEight weapon/wrist/finger clips at 120 fps; belt_rig is a single batched skinned linked belt.\nShared review skins are not exported. Runtime ammunition controls belt-tail visibility.\nPacked original PBR maps. Select matching NLA tracks on every control and arm for review.\nGenerated preview: edit tools/blender/evolys/build.py and evolys/export.py; calibration and shared review arms are read-only inputs. Regeneration overwrites manual edits.\n')
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'fn-evolys-762.blend'))
    if render:
        (OUT/'renders').mkdir(exist_ok=True)
        for name in ('hero','left','right','top','feed_detail'):
            scene.camera=bpy.data.objects[name];scene.render.filepath=str(OUT/'renders'/(name+'.png'));bpy.ops.render.render(write_still=True)
    # Save the editable original actions first; prepare only the in-memory runtime copy.
    prepare_export_actions(asset, clips)
    consolidate_static_surfaces(asset)
    adapter.hide_viewport=False
    bpy.ops.object.select_all(action='DESELECT')
    for o in asset.objects:o.select_set(True)
    bpy.context.view_layer.objects.active=rig
    with without_review_hands():
        bpy.ops.export_scene.gltf(filepath=str(OUT/'fn-evolys-762.glb'),export_format='GLB',use_selection=True,export_animations=True,export_animation_mode='ACTIONS',export_anim_single_armature=False,export_merge_animation='NLA_TRACK',export_frame_range=False,export_force_sampling=False,export_optimize_animation_keep_anim_object=True,export_sampling_interpolation_fallback='LINEAR',export_tangents=True,export_extras=True,export_yup=True,export_cameras=False,export_lights=False)
    raw,doc=validate_export(OUT/'fn-evolys-762.glb',clips)
    primitives=[p for n in doc['nodes'] if 'mesh' in n for p in doc['meshes'][n['mesh']]['primitives']]
    stats={'triangles':sum(doc['accessors'][p['indices']]['count']//3 for p in primitives),'primitives':len(primitives),'materials':len(doc['materials']),'images':len(doc['images']),'bytes':len(raw)}
    manifest={'asset':'FN EVOLYS 7.62 / revised stock / removable rail irons / 100-round pouch / no optic / no bipod','units':'metres','clips':clips,'stats':stats,'textureResolution':shop.size[0],'belt':{'rounds':8,'pitch':.0127,'fireDuration':60/700,'rig':'belt_rig'},'dimensions':{'barrel':.406,'retractedOverall':.948,'barrelFace':breech,'barrelCrown':barrel_end,'muzzle':crown},'source':'tools/blender/evolys/build.py + tools/blender/evolys/export.py + tools/blender/evolys/actions.py + tools/blender/evolys/hand-reference.ts'}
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
