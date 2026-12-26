"""Named exterior assemblies. Dimensions in metres; +X forward, -Y ejection.
`detail` holds what only the bake sees: lettering, panel lines, pins, traction and turned grooves.

Edit the assembly function matching the part. Helpers and Blender state are
local to build_geometry; importing this module creates no scene objects.
"""
import math

import bpy
from mathutils import Matrix, Vector
from mcx.primitives import create_primitives
import picatinny
from weapon_kit.bake import spares
from weapon_kit.detail import Detail
from weapon_kit.finishes import CUT
from weapon_kit.shapes import eased

# Engraving on the grey coating, and a cartridge seen through the magazine wall.
SHADE, INSIDE = (.026, .028, .030), (.011, .008, .007)
# Magazine side view: (height, rear, front).
MAGAZINE = [(-.030,-.029,.032),(-.075,-.0305,.032),(-.088,-.0315,.033),(-.111,-.031,.034),(-.131,-.028,.037),(-.146,-.025,.041),(-.161,-.022,.044)]


def edge(column):
    """One edge of the magazine as a function of height, carried on below its last station."""
    def at(z):
        a, b = next(((a, b) for a, b in zip(MAGAZINE, MAGAZINE[1:]) if z >= b[0]), MAGAZINE[-2:])
        return a[column]+(b[column]-a[column])*(z-a[0])/(b[0]-a[0])
    return at


rear, front = edge(1), edge(2)


def detail(d, bore):
    upper, lower, well = 'VIRTUS upper forging', 'Ambidextrous lower receiver', 'Flared magazine well'
    guard, mag, butt = 'Hollow octagonal VIRTUS handguard', 'Curved .300 magazine shell', 'Stock butt frame'
    for side in (-1, 1):
        # Upper and lower: barrel-lock screws and the front pivot pin.
        d.pin(upper, side, .0232, (.034,-.0005), 3.0, 'torx')
        d.pin(upper, side, .0232, (.033,.0225), 2.2, 'torx')
        d.pin('Front pivot boss', side, .0237, (.0375,-.0125), 3.6)
        d.slot(well, side, .0240, (-.0385,-.0560), (.0335,-.0440), .0009, .5, round=.4)
        # Bullet pictograms round the selector.
        for x, z in [(-.1275,-.0315),(-.0985,-.0265)]:
            d.shade(lower, side, .0212, [[(x,z),(x,z+.0012),(x+.0026,z+.0012),(x+.0036,z+.0006),(x+.0026,z)]], CUT)
        # Handguard: the front lock screw and the extrusion's side band.
        d.pin(guard, side, .026, (.2425,.0135), 2.0, 'torx')
        for z in (.0172, .0020):
            d.slot(guard, side, .026, (.0600,z), (.2470,z), .0007, .4, round=.2)
        # Stock and grip lettering.
        d.text(butt, 'SIG SAUER', side, .0195, (-.418 if side == -1 else -.382,-.0210), .0034, 'oblique', depth=1.0)
        d.text('Ergonomic pistol grip', 'SIG SAUER', side, .0155, (-.111 if side == -1 else -.101,-.0600), .0026, 'oblique',
               align='RIGHT' if side == -1 else 'LEFT', depth=.8)
        # Lancer-pattern magazine: moulded frames, dotted panels and the rounds showing through the wall.
        wall = lambda t, z: (rear(z)+t*(front(z)-rear(z)), z+(t-.5)*.012)
        bands = [-.0985,-.1215,-.1445,-.1665]
        for z in bands:
            d.slot(mag, side, .0125, wall(.06,z), wall(.94,z), .0016, .5, raised=True, round=.3)
        for t in (.05,.36,.95):
            for a, b in zip([-.0760]+bands, bands+[-.1750]):
                d.slot(mag, side, .0125, wall(t,a), wall(t,b), .0014, .5, raised=True, round=.3)
        d.dots(mag, side, .0125, [wall(t, a+(b-a)*k) for a, b in zip([-.0790]+bands, bands) for k in (.2,.4,.6,.8)
                                  for t in (.12,.20,.28,.44,.54,.64,.74,.84)], .0008, 1.4)
        d.shade(mag, side, .0125, [[wall(.36,z), wall(.94,z+.0065), wall(.94,z+.0050), wall(.36,z-.0010)] for z in [-.0830-i*.0098 for i in range(9)]], INSIDE)
    # Maker's lettering is only on the documented non-ejection side.
    d.text(lower, 'SIG SAUER INC.', 1, .0212, (-.0660,-.0185), .0017, 'sans', color=SHADE, depth=-1.2)
    d.text(lower, 'NEWINGTON, NH USA', 1, .0212, (-.0660,-.0211), .0014, 'sans', color=SHADE, depth=-1.2)
    d.text(lower, '63B 004417', 1, .0212, (-.0640,-.0340), .0019, color=SHADE, depth=-1.2)
    d.roundel(well, 'SIG', 1, .0240, (.004,-.0310), .0085, color=SHADE)
    d.text(well, 'SIG MCX   MULTI-CAL', 1, .0240, (.004,-.0425), .0017, 'sans', align='CENTER', color=SHADE, depth=-1.2)
    d.text(upper, 'SIG MCX', 1, .0245, (.0010,.0045), .0062, 'square', depth=1.6)
    for x in (-.0422,.0102):
        d.pin('Upper sling plate', 1, .0270, (x,.0229), 2.6, 'torx')
    # Barrel, gas block, muzzle, controls.
    d.bands('Barrel under vented guard', (.262,0,bore), 8.7, .9, .4, count=2, pitch=4)
    d.bands('Base muzzle collar', (.281,0,bore), 10.5, .9, .5, count=4, pitch=2.6)
    d.flutes('Forward assist button', (-.1150,-.0285,.0065), 8.6, 16, (1.0,6), .5)
    d.screw('Forward assist button', (-.11975,-.0285,.0065), (-1,0,0), 4.6, 'pin')
    d.rows('Magazine release button', (-.0487,-.0280,-.0290), (0,-1,0), (0,0,1), 5, 2.4, (5.5,1.1), .5, step=(0,0,1))
    d.rows('Magazine lever pad', (-.0447,.0289,-.0265), (0,1,0), (0,0,1), 7, 2.2, (1.0,7), .5)
    d.rows('Bolt release pad', (-.0460,.0283,.0015), (0,1,0), (0,0,1), 5, 1.9, (8,.9), .5, step=(0,0,1))
    d.rows('Ergonomic pistol grip', (-.1080,0,-.1040), (.95,0,-.31), (.31,0,.95), 11, 4.0, (17,1.7), .7, raised=True, step=(.23,0,.97))
    d.rows('Curved trigger blade', (-.0765,0,-.056), (1,0,0), (0,0,1), 3, 1.7, (.6,16), .3)
    for name, side in [('Charging latch', -1), ('Charging latch.001', 1)]:
        d.rows(name, (-.1674,side*.0275,.0305), (1,0,0), (0,0,1), 5, 1.3, (.6,5), .4, step=(-.2,side,0))
    for name, x in [('Backup sight knob', -.146), ('Backup sight knob.001', .236)]:
        d.flutes(name, (x,-.0132,.0550), 4.2, 14, (.7,4), .35, axis=(0,1,0))
    d.screw('Stock hinge cap', (-.1915,.0142,.0232), (0,0,1), 2.4, 'torx')
    for z in (-.018, .021):
        d.screw('Rear 1913 interface', (-.188,-.008,z), (-1,0,0), 2.4, 'torx')
    d.rows('Rubber recoil pad', (-.4412,0,-.032), (-1,0,-.099), (-.099,0,1), 17, 5.0, (32,2.0), 1.4, step=(-.099,0,1), round=.35)
    d.rows('Bolt carrier visible through port', (.013,-.0200,.0155), (0,-1,.25), (0,.25,1), 6, 3.0, (1.1,5), .6)
    d.wall('Dust cover hinge', -1, .0247, [(-.052,-.002),(.040,-.002),(.040,-.0012),(-.052,-.0012)], .5, round=.1)


def build_geometry(shop, materials):
    asset = bpy.data.collections.new("MCX VIRTUS | authored components")
    bpy.context.scene.collection.children.link(asset)
    anodized = materials['anodized']
    polymer = materials['polymer']
    rubber = materials['rubber']
    steel = materials['steel']
    brass = materials['brass']
    copper = materials['copper']
    smoke = materials['smoke']
    coating = materials['coating']

    def empty(name, loc=(0, 0, 0), parent=None):
        obj = bpy.data.objects.new(name, None)
        asset.objects.link(obj)
        obj.parent = parent
        obj.location = loc
        obj.empty_display_size = .018
        return obj


    rig = empty('MCX_RIG')
    rig['asset'] = 'SIG MCX VIRTUS / .300 BLK / reference-backed exterior'
    rig['forward'] = '+X in Blender; metres; right-side ejection is -Y'
    rig['hand_rig'] = 'Not included; grip sockets are provided'
    body = empty('receiver', parent=rig)
    mag = empty('magazine', parent=rig)
    spare = empty('magazine_spare', parent=rig)
    bolt = empty('bolt', parent=rig)
    handle = empty('charging_handle', parent=rig)
    trigger = empty('trigger', (-.065, 0, -.034), rig)
    cover = empty('dust_cover', (-.02, -.027, -.022), rig)
    stock = empty('stock_assembly', parent=body)
    case = empty('spent_case', parent=rig)
    release = empty('bolt_release', (-.072, .027, -.045), rig)
    irons = empty('IRON_sights', parent=body)
    folded = empty('IRON_sights_removed', parent=body)
    muzzle = empty('MUZZLE_device', parent=body)
    # Barrel, muzzle device and muzzle datums share this bore axis.
    bore = .009

    active, finish, box, profile, plate, turned, loft, cylinder, ellipsoid, cut, opening, relief, tube = create_primitives(asset, body, materials)

    def fastener(x, y, z, radius, parent=body):
        cylinder('Fastener head', (x, y*1.015, z), radius, .0012, steel, 'Y', parent, vertices=16)

    def build_receiver():
        # Exterior profiles traced against both sides of the gray VIRTUS SBR photographs.
        # Unpublished contours remain photo-inferred, not manufacturing dimensions.
        wall, field = .0245, .0013
        def section(x, bottom):
            half = [(.0118,.036),(.0205,.0335),(wall,.0288),(wall,bottom+.0012),(.0233,bottom)]
            return [(x,y,z) for y,z in half] + [(x,-y,z) for y,z in reversed(half)]
        # The rounded rear corner sits against the lower's raised shoulder.
        upper = loft('VIRTUS upper forging', [section(*at) for at in [(-.1478,.0120),(-.1468,.0035),(-.1435,-.0015),
            (-.1380,-.0045),(-.1310,-.0062),(.0780,-.0062)]], coating, bevel=.0006, rounded=False)
        # The nose meets the guard's diagonal rear shoulder at every height;
        # a square extension would leave a raised ledge across that seam.
        for vertex in upper.data.vertices:
            if vertex.co.x > .077:
                vertex.co.x = .045 + .033*max(0,min(1,(vertex.co.z-.010)/.024))
        # Left: the low field round the sling plate, the rear groove and the step under it.
        relief(upper, 1, [(.060,.0272),(-.0515,.0272),(-.0515,.0185),(-.0465,.0144),(.0165,.0144),(.0213,.0105),
            (.0213,.0085),(.0080,-.0042),(.0080,-.0100),(.060,-.0100)], wall, field)
        relief(upper, 1, [(-.0702,.0263),(-.1550,.0263),(-.1550,.0150),(-.0760,.0170),(-.0702,.0205)], wall, .0018)
        relief(upper, 1, [(-.1550,.0135),(-.1075,.0135),(-.1075,.0060),(-.1030,.0005),(-.0960,-.0022),(-.0751,-.0030),
            (-.0751,-.0100),(-.1550,-.0100)], wall, .0009)
        # Right: the field round the port, the rear groove and the forward assist's bed.
        relief(upper, -1, [(-.0720,.0275),(.0360,.0275),(.0415,.0235),(.0415,-.0100),(-.0720,-.0100)], wall, field)
        relief(upper, -1, [(-.1550,.0225),(-.0800,.0225),(-.0800,.0150),(-.1550,.0150)], wall, .0016)
        relief(upper, -1, [(-.1130,.0014),(-.0780,.0014),(-.0780,-.0100),(-.1130,-.0100)], wall, .0024)
        for side in (-1,1):
            relief(upper, side, [(.0600,.0256),(.0420,.0256),(.0375,.0205),(.0375,.0155),(.0405,.0129),(.0600,.0129)], wall-field, .0012)
        opening(upper, (-.006,-.022,.013), (.085,.024,.020), .0035)
        box('Port interior shadow', (-.006,.001,.013), (.089,.008,.021), rubber)
        # Steel carrier, dust cover and rear deflector on the ejection side only.
        cylinder('Bolt carrier visible through port', (-.005,-.010,.013), .0105, .099, materials['burnished'], parent=bolt, vertices=32)
        box('Carrier extraction recess', (.004,-.021,.015), (.018,.001,.009), steel, bolt, .001)
        flap = box('Dust cover plate', (-.006,-.0335,-.005), (.087,.020,.002), coating, cover, .0007)
        flap.rotation_euler.x = math.pi/6
        cylinder('Dust cover hinge', (-.006,-.0235,0), .0017, .092, steel, parent=cover)
        for x in (-.035,.027):
            rib = box('Dust cover rib', (x,-.0335,-.0063), (.0016,.016,.0012), coating, cover)
            rib.rotation_euler.x = math.pi/6
        loft('Brass deflector', [[(x,y,z) for x,z in outline] for y,outline in
            [(-.0210,[(-.0738,.0268),(-.0614,.0276),(-.0520,.0226),(-.0520,.0042),(-.0592,.0038),(-.0738,.0111)]),
             (-.0335,[(-.0640,.0238),(-.0595,.0243),(-.0545,.0212),(-.0545,.0072),(-.0580,.0066),(-.0640,.0128)])]],
            coating, bevel=.0012, rounded=False)
        cylinder('Forward assist housing',(-.096,-.0285,.0065), .0080, .026, coating)
        cylinder('Forward assist tail',(-.079,-.0275,.0065), .0052, .010, coating)
        cylinder('Forward assist button', (-.1145,-.0285,.0065), .0086, .0105, steel)
        # The left sling plate replaces the ejection side's hardware.
        plate('Upper sling plate', [(.0156,.0205),(.0156,.0255),(.0125,.0283),(-.0445,.0283),(-.0476,.0255),(-.0476,.0205),
            (-.0445,.0176),(-.0400,.0176),(-.0370,.0200),(.0050,.0200),(.0080,.0176),(.0125,.0176)], .0050, .0008, y=.0245)
        # The lower carries the takedown band, then climbs behind the upper to the stock interface.
        lower = plate('Ambidextrous lower receiver', [(.0375,-.0068),(-.1310,-.0068),(-.1385,-.0051),(-.1441,-.0020),
            (-.1475,.0031),(-.1486,.0118),(-.1486,.0345),(-.1605,.0345),(-.1605,.0262),(-.1752,.0262),(-.1752,-.0065),
            (-.1630,-.0225),(-.1310,-.0370),(-.1000,-.0400),(.0290,-.0400),(.0290,-.0200),(.0375,-.0180)], .0484, .0012, coating)
        opening(lower, (-.162,0,.0325), (.030,.021,.0126), .0008)
        # A backing just inside both walls, so the seam between them never shows daylight.
        profile('Receiver seam core', [(-.1500,-.0100),(.0370,-.0100),(.0370,-.0030),(-.1280,-.0030),(-.1280,.0270),(-.1500,.0270)],
                .0435, coating, bevel=0)
        for side in (-1,1):
            relief(lower, side, [(-.0565,-.0105),(-.1330,-.0105),(-.1385,-.0158),(-.1367,-.0273),(-.1310,-.0460),(-.0565,-.0460)], .0242, .0030)
            relief(lower, side, [(-.0440,-.0132),(.0600,-.0132),(.0600,-.0500),(-.0440,-.0500)], .0242, .0030)
            fastener(-.131, side*.0236, -.0125, .0036)
            fastener(-.0600, side*.0211, -.0205, .0021)
            fastener(-.0816, side*.0211, -.0284, .0021)
            for x in (-.0978,-.1248):
                box('Selector stop', (x,side*.0212,-.0170), (.0055,.0026,.0042), coating)
        cylinder('Front pivot boss', (.0375,0,-.0125), .0062, .0474, coating, 'Y')
        boss = cylinder('Rear sling boss', (-.1592,0,-.0079), .0078, .0504, coating, 'Y', bevel=.0010)
        for part in (lower, boss):
            cut(part, cylinder('CUT', (-.1592,0,-.0079), .0040, .080, None, 'Y', None, 24, 0))
        magwell = plate('Flared magazine well', [(-.041,-.0140),(.0345,-.0140),(.0360,-.0155),
            (.036,-.056),(.038,-.061),(-.035,-.072),(-.041,-.069)], .0480, .0020, coating)
        lip = plate('Magazine well lip', [(-.0405,-.0670),(.0370,-.0535),(.0395,-.0575),(.0385,-.0615),(-.0365,-.0750),(-.0405,-.0725)],
                    .0530, .0020, coating)
        for part in (magwell, lip):
            opening(part, (.0005,0,-.055), (.067,.029,.070), .002)
        # The guard's flats meet in soft corners round an oval finger opening.
        guard = plate('Sculpted trigger guard', [(-.0980,-.0370),(-.0310,-.0370),(-.0340,-.0640),(-.0370,-.0715),(-.0480,-.0745),
            (-.0590,-.0797),(-.0770,-.0797),(-.0880,-.0742),(-.0980,-.0690)], .0160, .0022, coating)
        finger = [(-.0395,-.0470),(-.0440,-.0395),(-.0530,-.0360),(-.0740,-.0360),(-.0830,-.0395),(-.0870,-.0470),
            (-.0870,-.0600),(-.0840,-.0680),(-.0765,-.0757),(-.0600,-.0759),(-.0490,-.0712),(-.0405,-.0620)]
        cut(guard, profile('CUT', eased(finger, 3, True), .040, None, None, 0))
        # A continuous, rounded blade, with its head embedded in the receiver.
        # Offset a sampled Bezier centreline instead of beveling a six-corner polygon.
        # The finger-facing concavity opens toward the muzzle (+X), not the grip.
        control = [Vector(p) for p in [(-.066,-.035),(-.079,-.050),(-.080,-.060),(-.067,-.068)]]
        front, back_edge = [], []
        for i in range(25):
            t = i/24; u = 1-t
            centre = u**3*control[0] + 3*u*u*t*control[1] + 3*u*t*t*control[2] + t**3*control[3]
            tangent = 3*u*u*(control[1]-control[0]) + 6*u*t*(control[2]-control[1]) + 3*t*t*(control[3]-control[2])
            normal = Vector((-tangent.y, tangent.x)).normalized() * .0021
            front.append(tuple(centre+normal)); back_edge.append(tuple(centre-normal))
        profile('Curved trigger blade', front + back_edge[::-1], .007, steel, trigger, .0007)
        # Pointed selector head with its thumb lever trailing rearward.
        for side in (-1,1):
            cylinder('Selector hub', (-.1116,side*.0212,-.0236), .0064,.0030,steel,'Y')
            plate('Ambidextrous selector paddle', [(-.1040,-.0236),(-.1085,-.0184),(-.1140,-.0184),(-.1180,-.0211),(-.1290,-.0220),
                (-.1306,-.0244),(-.1290,-.0268),(-.1180,-.0272),(-.1140,-.0290),(-.1085,-.0290)], .0046, .0012, steel, y=side*.0243)
        plate('Magazine release fence', [(-.0592,-.0200),(-.0550,-.0160),(-.0440,-.0160),(-.0395,-.0200),
            (-.0395,-.0330),(-.0470,-.0415),(-.0530,-.0415),(-.0592,-.0340)], .0050, .0014, coating, y=-.0235)
        box('Magazine release button', (-.0487,-.0262,-.0290), (.0080,.0036,.0155), steel, bevel=.0012)
        # Left side: the magazine lever's bar reaches back to its pad, under the tall bolt catch.
        box('Magazine lever bar', (-.0245,.0243,-.0254), (.0225,.0036,.0050), steel, bevel=.0010)
        box('Magazine lever pad', (-.0447,.0260,-.0265), (.0185,.0058,.0100), steel, bevel=.0012)
        cylinder('Bolt release pad', (-.0460,.0265,.0015), .0058, .0036, steel, 'Y', release, bevel=.0007)
        plate('Bolt release paddle', [(-.0425,-.0010),(-.0495,-.0010),(-.0485,-.0193),(-.0430,-.0193)], .0036, .0008, steel, release, .0265)
        box('Bolt release foot', (-.0395,.0274,-.0172), (.0175,.0046,.0042), steel, release, .0010)
        # Molded grip: a narrow web swells into a rounded palm section.
        # Side-view station coordinates are photo-inferred, not a scanned grip.
        stations = eased([(-.022,-.159,-.122,.0125),(-.032,-.154,-.1035,.0136),(-.045,-.1425,-.0920,.0143),(-.057,-.1392,-.0896,.0148),
            (-.070,-.1440,-.0932,.0156),(-.082,-.1520,-.1026,.0164),(-.096,-.1580,-.1080,.0171),(-.112,-.1640,-.1120,.0172),
            (-.130,-.1680,-.1160,.0172),(-.139,-.1690,-.1185,.0170)], 2)
        def palm(station, degrees, out=0):
            z, back, front, w = station
            c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
            reach = (abs(c)**3.6 + abs(s)**3.6)**(1/3.6)
            along = ((front-back)/2+out)*c/reach
            # The base leans; ease into it so the last sections never cross.
            lean = .36*min(1, max(0, (-.112-z)/.027))
            return ((back+front)/2+along, (w+out)*s/reach, z-lean*along)
        rings = [[palm(at, i*15) for i in range(24)] for at in stations]
        loft('Ergonomic pistol grip', rings, polymer, bevel=.0005)
        loft('Grip floor plate', [[(-.144+(x+.144)*grow,y*grow,z-drop) for x,y,z in rings[-1]] for grow,drop in [(1.03,-.0010),(1.03,.0022),(.98,.0030)]],
             rubber, bevel=.0005)
        arc = range(38,143,13)
        for side in (-1,1):
            loft('Grip inset stipple panel', [[palm(at,side*d,.0006) for d in arc] + [palm(at,side*d,-.0015) for d in reversed(arc)]
                                              for at in stations if -.132 < at[0] < -.074], materials['stipple'], bevel=0)

    def build_handguard():
        # Handguard is a hollow octagonal extrusion, not black decals on a box.
        # Build the shell along X from octagonal Y/Z rings.
        # 8-inch PDW exterior, including its rear receiver overlap. Width/section are
        # inferred from photographs; 203.2 mm is the catalog's nominal length.
        # Side-photo registration uses rail pitch, not an independent height
        # stretch. The lower edge sits just below the bore; the rear upper
        # shoulder runs diagonally into the receiver instead of a square cuff.
        ring = [(-.015,.034),(.015,.034),(.026,.019),(.026,-.007),(.017,-.019),(-.017,-.019),(-.026,-.007),(-.026,.019)]
        rear = [.077,.077,.052,.045,.045,.045,.045,.052]
        verts = [(x,y,z) for x,(y,z) in zip(rear,ring)] + [(.2482,y,z) for y,z in ring]
        faces = [(i,(i+1)%8,(i+1)%8+8,i+8) for i in range(8)]
        mesh = bpy.data.meshes.new('Handguard shell'); mesh.from_pydata(verts,[],faces);mesh.update()
        obj = bpy.data.objects.new('Hollow octagonal VIRTUS handguard',mesh);asset.objects.link(obj)
        active(obj);bpy.ops.object.mode_set(mode='EDIT');bpy.ops.mesh.select_all(action='SELECT');bpy.ops.mesh.normals_make_consistent(inside=False);bpy.ops.object.mode_set(mode='OBJECT')
        solid = obj.modifiers.new('Wall thickness','SOLIDIFY');solid.thickness=.0022
        bpy.ops.object.modifier_apply(modifier=solid.name)
        # Break the long edges first: the vents' short ones would clamp a later bevel to nothing.
        edges = obj.modifiers.new('Extrusion edges','BEVEL');edges.width = .0012
        bpy.ops.object.modifier_apply(modifier=edges.name)
        handguard = finish(obj,obj.name,coating,bevel=.0004)
        # Four side M-LOK lands: a short rear land followed by three full slots.
        for x,length in [(.1095,.011),(.1396,.032),(.1796,.032),(.2193,.032)]:
            opening(handguard,(x,0,.0094),(length,.072,.0068),.0026)
        # Two slanted vents, two large windows with a link between, and the swept lower openings.
        vents = [[(x-.0065,.0187),(x,.0262),(x+.0117,.0262),(x+.0109,.0236),(x+.0058,.0187)] for x in (.1112,.1315)]
        vents += [[(.1556,.0320),(.1610,.0365),(.1781,.0365),(.1789,.0325),(.1738,.0249),(.1563,.0249)],
                  [(.1767,.0190),(.1774,.0222),(.1840,.0277),(.1949,.0272),(.1934,.0236),(.1869,.0182)],
                  [(.2060,.0256),(.2060,.0365),(.2362,.0365),(.2362,.0320),(.2290,.0249)]]
        for points in vents:
            cut(handguard,profile('CUT',points,.072,None,None,.0010))
        for i in range(7):
            x = .1025+i*.0199
            cut(handguard,profile('CUT',[(x,-.0046),(x+.0131,-.0043),(x+.0178,-.0090),(x+.0203,-.0148),(x+.0116,-.0140)],.072,None,None,.0012))
        for x in (.120,.160,.200):
            opening(handguard,(x,0,-.018),(.028,.014,.018),.002)
        for side in (-1,1):
            tube_obj = cylinder('QD sling socket',(.0830,side*.0262,.0094),.0078,.003,steel,'Y')
            cut(tube_obj,cylinder('CUT',(.0830,side*.0262,.0094),.0046,.008,None,'Y',None,24,0))
        # Barrel/gas exterior silhouettes only. The accessory is not a functional model.
        # Full 228.6 mm exterior includes the 4.6 mm threaded end below.
        cylinder('Barrel under vented guard',(.162,0,bore),.0087,.224,steel)
        cylinder('Gas system silhouette',(.146,0,.028),.0036,.168,steel)
        box('Gas block silhouette',(.233,0,.015),(.014,.023,.029),steel)
        # Same across/up interface as every weapon; this rifle remains +X forward.
        for name,outline,a,b in picatinny.rail_parts('Continuous top rail foot','Picatinny rail tooth',-.1655,.247,-.036,.046,.035):
            loft(name,[[(y,x,z) for x,z in outline] for y in (a,b)],coating,bevel=0)
        # Folding irons: a low clamp, two hinge ears, and a slim leaf standing between them.
        for x in (-.15,.232):
            plate('Backup sight base',[(x-.0150,.0400),(x+.0150,.0400),(x+.0150,.0480),(x+.0125,.0505),(x-.0125,.0505),(x-.0150,.0480)],.0250,.0012,steel)
            for side in (-1,1):
                plate('Backup sight ear',[(x-.0045,.0495),(x+.0125,.0495),(x+.0085,.0572),(x+.0055,.0592),(x+.0020,.0588),(x-.0005,.0565)],
                      .0036,.0007,steel,y=side*.0092)
            leaf = x+.004
            cylinder('Backup sight hinge',(leaf,0,.0550),.0021,.0244,steel,'Y',vertices=16)
            cylinder('Backup sight knob',(leaf,-.0132,.0550),.0042,.0050,steel,'Y',vertices=20,bevel=.0006)
            box('Folded backup sight leaf',(x-.006,0,.0540),(.019,.0130,.0040),polymer,folded)
            standing = lambda name,outline,thick,mat: loft(name,[[(leaf+dx,y,z) for y,z in outline] for dx in (-thick/2,thick/2)],mat,irons,.0005,False)
            if x < 0:
                # Hinge-supported aperture leaf: an actual open bore, not glass.
                standing('Rear sight leaf stalk',[(-.0066,.0520),(.0066,.0520),(.0066,.0590),(.0040,.0655),(.0034,.0722),(-.0034,.0722),(-.0040,.0655),(-.0066,.0590)],
                         .0034,materials['sight'])
                tube('Rear sight aperture',(leaf,0,.077),.0063,.0025,.0030,materials['sight'],irons)
            else:
                standing('Front sight leaf',[(-.0072,.0520),(.0072,.0520),(.0088,.0640),(.0030,.0650),(.0022,.0668),(-.0022,.0668),(-.0030,.0650),(-.0088,.0640)],.0040,polymer)
                box('Front sight post',(leaf,0,.0715),(.002,.0018,.011),steel,irons,bevel=.0001)
                for side in (-1,1):
                    standing('Front sight protective ear',[(side*y,z) for y,z in [(.0060,.0630),(.0088,.0630),(.0108,.0700),(.0108,.0775),(.0090,.0845),(.0070,.0845),(.0084,.0770),(.0084,.0705)]],.0046,polymer)

    def build_charging_handle():
        # OEM KIT-MCX-CHARGE-HANDLE-SM: swept rear bow, separate hooked small
        # latches and pivot pins. Exterior inferred from SIG/installed-VIRTUS photos.
        # It remains one rigid animation group; latch articulation is not introduced.
        # Hidden forward length keeps the exposed stem supported at full 75 mm rack.
        box('Charging handle stem',(-.1225,0,.031),(.140,.013,.007),anodized,handle)
        # Seen from above: a tapered T whose raised rib closes round the pivots.
        half = [(-.1715,.0078),(-.1745,.0150),(-.1762,.0225),(-.1782,.0246),(-.1806,.0238),(-.1870,.0195),(-.1950,.0100)]
        outline = half + [(x,-y) for x,y in reversed(half)]
        flat = lambda name,points,low,high,bevel: loft(name,[[(x,y,z) for x,y in points] for z in (low,high)],anodized,handle,bevel,False)
        flat('Ambidextrous charging handle',outline,.0270,.0352,.0011)
        arc = [math.radians(100+i*16) for i in range(11)]
        rim = lambda r: [(-.1760+r*math.cos(a),r*1.25*math.sin(a)) for a in arc]
        flat('Charging handle rib',rim(.0112)+rim(.0088)[::-1],.0346,.0364,.0005)
        for side in (-1,1):
            flat('Charging latch',[(x,side*y) for x,y in [(-.1622,.0072),(-.1622,.0098),(-.1712,.0165),(-.1672,.0270),(-.1680,.0300),(-.1730,.0326),
                (-.1752,.0314),(-.1748,.0262),(-.1785,.0215),(-.1810,.0150),(-.1720,.0072)]],.0276,.0334,.0007)
            cylinder('Charging latch pivot',(-.1748,side*.0052,.0354),.0011,.0007,steel,'Z',handle,12,0)

    def build_stock():
        # Factory VIRTUS stock in its fixed extended pose.
        box('Rear 1913 interface',(-.181,0,.001),(.014,.030,.051),steel,bevel=.0016)
        # Keep the stock's upper shoulder below the charging-handle path.
        # A slim barrel in three segments, clear of the plate on its left.
        hinge, hinge_shoulder = (-.1915,.0142), .0195
        turned('Stock hinge knuckle',*hinge,[(.0060,-.023),(.0070,-.0222),(.0070,-.0166),(.0058,-.0160),(.0058,-.0150),(.0070,-.0144),
            (.0070,.0084),(.0058,.0090),(.0058,.0104),(.0070,.0110),(.0070,hinge_shoulder)],steel,stock)
        turned('Stock hinge cap',*hinge,[(.0062,hinge_shoulder),(.0062,.0208),(.0034,.0214),(.0034,.0232)],steel,stock)
        plate('Stock hinge latch',[(-.1850,-.0070),(-.1985,-.0070),(-.1998,-.0120),(-.1940,-.0165),(-.1850,-.0165)],.0168,.0014,steel,stock,.0127)
        box('Stock hinge yoke',(-.1955,.0040,.0088),(.0120,.0230,.0194),anodized,stock,.0018)
        fastener(-.1955,-.0073,.0088,.0030,stock)
        # A narrow strut with channelled sides runs back into the butt.
        spine = plate('Stock upper spine',[(-.1905,.0190),(-.365,.0190),(-.365,.0008),(-.1905,.0008)],.0156,.0014,anodized,stock)
        for side in (-1,1):
            relief(spine,side,[(-.2060,.0154),(-.3600,.0154),(-.3600,.0044),(-.2060,.0044)],.0078,.0028)
        # The butt follows the pad into a rounded toe and a relieved lower shoulder.
        stock_body=profile('Stock butt frame',[(-.304,.028),(-.429,.028),(-.436,.024),
            (-.432,-.027),(-.427,-.075),(-.424,-.090),(-.398,-.090),(-.390,-.086),
            (-.388,-.080),(-.392,-.072),(-.399,-.063),(-.395,-.057),(-.365,-.025),
            (-.340,-.021),(-.323,.000),(-.304,.000)],.037,polymer,stock,.0025,rounded=True)
        cut(stock_body,profile('CUT',[(-.409,-.054),(-.384,-.028),(-.381,-.026),
            (-.379,-.028),(-.406,-.059),(-.410,-.060)],.052,None,None,.002))
        for side in (-1,1):
            profile('Stock molded side panel',[(-.320,.012),(-.419,.012),(-.421,-.016),
                (-.397,-.018),(-.370,-.015),(-.336,-.011)],.0011,polymer,stock,.0012,y=side*.019)
            for x in (-.341,-.395):
                opening(stock_body,(x,side*.020,.012),(.022,.006,.004),.0015)
            profile('Stock stipple panel',[(-.418,-.024),(-.397,-.024),(-.417,-.060),
                (-.422,-.068)],.001,materials['stipple'],stock,.001,y=side*.019)
            profile('Stock stipple panel',[(-.334,-.0005),(-.360,-.0005),(-.394,-.0145),
                (-.371,-.0125),(-.340,-.0075)],.001,materials['stipple'],stock,.001,y=side*.0197)
        profile('Rubber recoil pad',[(-.428,.029),(-.441,.027),(-.446,.016),(-.437,-.075),
            (-.433,-.089),(-.427,-.092),(-.418,-.089),(-.423,-.073),(-.431,.018)],
            .040,rubber,stock,.002,rounded=True)
        # The latch rides the underside of the spine within the tapered shoulder.
        profile('Length adjustment latch',[(-.353,.0030),(-.320,.0030),(-.327,-.008),
            (-.344,-.019),(-.353,-.017)],.022,polymer,stock,.0012)
        for side in (-1,1):
            socket = cylinder('Stock sling socket',(-.419,side*.021,-.008),.0065,.003,steel,'Y',stock)
            cut(socket,cylinder('CUT',(-.419,side*.021,-.008),.0042,.008,None,'Y',None,24,0))

    def build_magazines():
        # Blend the seated neck into the body's forward sweep just below the well.
        sections = MAGAZINE
        outline = [(rear,z) for z,rear,_ in sections]
        outline += [(-.016,-.185),(.047,-.168)]
        outline += [(front,z) for z,_,front in reversed(sections)]
        profile('Curved .300 magazine shell', outline, .025, smoke, mag, .0016, rounded=True)
        profile('Magazine base plate', [(-.020,-.181),(.048,-.162),(.051,-.171),(-.017,-.191)],
                .028, polymer, mag, .0012, rounded=True)
        for z,rear,front in sections[2:]:
            for x in (rear,front):
                box('Magazine edge traction rib', (x,0,z), (.0022,.023,.003), smoke, mag, .0006)
        # Visual feed-end detail, visible only when the magazine leaves the well.
        for y in (-.006,.006):
            cylinder('Top round brass', (.007,y,-.033), .0045, .031, brass, parent=mag, vertices=24)
            ellipsoid('Top round copper', (.023,y,-.033), (.009,.0038,.0038), copper, mag)
        # Duplicate magazine geometry for replacement/retention animation.
        spares(asset,{mag:spare})

    def build_casing():
        # Spent casing: bottle-neck silhouette, open neck, extractor groove and primer.
        # Mesh is stylized visual geometry, intentionally not dimensioned cartridge data.
        profile_rings=[(-.019,.0048),(-.0175,.0048),(-.017,.0042),(-.015,.0042),(-.014,.0047),(.009,.0045),(.013,.0037),(.018,.0037)]
        verts=[]
        for x,r in profile_rings:
            verts.extend((x,math.cos(i*math.tau/32)*r,math.sin(i*math.tau/32)*r) for i in range(32))
        faces=[]
        for j in range(len(profile_rings)-1):
            faces.extend((j*32+i,j*32+(i+1)%32,(j+1)*32+(i+1)%32,(j+1)*32+i) for i in range(32))
        faces.append(tuple(range(31,-1,-1)))
        mesh=bpy.data.meshes.new('Spent brass mesh');mesh.from_pydata(verts,[],faces);mesh.update()
        obj=bpy.data.objects.new('Ejected bottle-neck brass',mesh);asset.objects.link(obj)
        finish(obj,obj.name,brass,case,.0001)
        cylinder('Spent primer',(-.0191,0,0),.0018,.0003,copper,parent=case,vertices=24,bevel=0)
        tube('Casing open neck',(.017,0,0),.0037,.0031,.002,brass,case)
        cylinder('Case interior shadow',(.012,0,0),.0031,.0003,rubber,parent=case,vertices=24,bevel=0)

    bpy.context.view_layer.update()
    build_receiver()
    build_handguard()
    # The 9-inch barrel ends at its 5/8-24 direct-thread shoulder. An open
    # three-prong game-fit flash hider replaces the former integrated can.
    tube('Muzzle thread',(.2763,0,bore),.00794,.0041,.0046,steel)
    tube('Base muzzle collar',(.281,0,bore),.0105,.0080,.014,steel,muzzle)
    tube('Base muzzle throat',(.289,0,bore),.0105,.0041,.004,steel,muzzle)
    # Three swept tines: arc sections that taper and twist towards the crown.
    for i in range(3):
        rings = []
        for x, outer, twist in [(.288,.0105,0),(.303,.0104,.10),(.316,.0098,.26),(.317,.0092,.28)]:
            middle = i*math.tau/3+twist
            arc = [middle+a for a in (-.62,-.31,0,.31,.62)]
            rings.append([(x,math.cos(a)*outer,bore+math.sin(a)*outer) for a in arc] +
                         [(x,math.cos(a)*.0066,bore+math.sin(a)*.0066) for a in reversed(arc)])
        loft('Base muzzle prong',rings,steel,muzzle,.0003)
    build_charging_handle()
    build_stock()
    build_magazines()
    build_casing()

    detail(Detail(shop,asset,lambda v:v,(0,1,0),(1,0,0),(0,0,1)),bore)

    # Named attachment / integration sockets; adapter hand contacts follow the fit.
    for name,loc,parent in [('SOCKET_muzzle',(.317,0,bore),rig),('SOCKET_ejection',(-.018,-.030,.004),rig),('SOCKET_grip_R',(-.139,0,-.099),rig),('SOCKET_grip_L',(.171,0,-.020),rig),('SOCKET_magazine',(.004,0,-.042),mag),('SOCKET_sight',(-.146,0,.077),rig),('SOCKET_front_post',(.236,0,.077),rig)]:
        empty(name,loc,parent)

    # Rail contact frames: attachment Blender +Y maps to rifle +X; +Z stays up.
    # The optic mount sits forward of the deployed rear leaf so mounted optics clear it.
    for name, loc in [('MOUNT_optic',(-.036,0,.046)),('MOUNT_muzzle',(.274,0,bore))]:
        mount = empty(name,loc,body)
        mount.rotation_euler.z = -math.pi/2

    # Game-fit adapter seats on the upper-right handguard chamfer (11:15 slope).
    # The vertical side seat crossed the live support glove. Rotate the entire
    # supported adapter, not just the laser; native mechanism timing stays put.
    roll = Matrix.Rotation(-math.atan2(11,15), 3, 'X')
    offset = Vector((0,0,.010))
    rail = empty('MOUNT_rail', roll @ Vector((.221,-.038,0)) + offset, body)
    rail.rotation_euler = (roll @ Matrix(((0,1,0),(0,0,1),(1,0,0)))).to_euler()
    box('Laser rail adapter web',(.221,-.0304,0),(.055,.0088,.014),coating)
    for x in (.201,.241):
        cylinder('Laser rail adapter screw',(x,-.0358,0),.002,.004,steel,'Y')
    for obj in asset.objects:
        if obj.type == 'MESH' and obj.name.startswith('Laser rail '):
            obj.location = roll @ obj.location + offset
            obj.rotation_euler = roll.to_euler()
    bpy.context.view_layer.update()
    picatinny.build_rail('Laser rail adapter',rail.matrix_world@Matrix.Rotation(math.pi,4,'Y'),-.0226,.0226,anodized,body,asset)

    # Permanent cosmetic underside rail; the backing bridges the open lower slots.
    foregrip = empty('MOUNT_foregrip', (.212, 0, -.024), body)
    foregrip.rotation_euler.z = -math.pi / 2
    rear, front = -.094, .030
    box('Foregrip rail adapter backing', (.212 + (rear + front) / 2, 0, -.0179),
        (front - rear + .002, .022, .003), coating)
    bpy.context.view_layer.update()
    picatinny.build_rail('Foregrip rail adapter', foregrip.matrix_world @ Matrix.Rotation(math.pi, 4, 'Y'),
                        rear, front, anodized, body, asset, bottom=-.005)

    return asset, [rig, mag, spare, bolt, handle, trigger, cover, case, release]
