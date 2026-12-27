"""MPX native mechanisms and shared wrist/finger controls at 120 Hz.
Game recoil remains reactive. The left hand keeps a partial magazine; empties fall free.
Source stays +X forward. Runtime normalizes the GLB basis once, including curves.
"""
import copy
import json
import math
import bpy
from mathutils import Vector, Quaternion, Matrix
from common import ease
from reload_motion import free_fall, steady_wrists
from review_hands import author_review_hands

C = Matrix(((0, 0, -1), (-1, 0, 0), (0, 1, 0)))
CI = C.inverted()
FPS = 120

def xyz(v): return C @ Vector(v)
def quat(q): return (C @ q.to_matrix() @ CI).to_quaternion()
def eq(e): return Quaternion((1, 0, 0), e[0]) @ Quaternion((0, 1, 0), e[1]) @ Quaternion((0, 0, 1), e[2])

def author_actions(root, asset, rig, parts, mag, spare, bolt, trigger, release, mag_catch, rounds):
    scene = bpy.context.scene
    ref = json.loads((root / 'src/weapons/authored/sig-mpx/hand-reference.json').read_text())
    indexed = ref['sides']['right']['indexed']
    support = Vector(ref['grips']['left']['pos'])
    controls = []; hands = {}; clips = {}
    def control(name):
        o = bpy.data.objects.new(name, None); asset.objects.link(o); o.parent = rig
        o.rotation_mode = 'QUATERNION'; o.empty_display_size = .004; controls.append(o)
        return o
    for side, prefix in [('left', 'L'), ('right', 'R')]:
        cs = {'wrist': control('hand_' + prefix)}
        for i in range(4):
            cs[f'finger_{i}_root'] = control(f'{prefix}_finger_{i}_root')
            for j in range(3): cs[f'finger_{i}_{j}'] = control(f'{prefix}_finger_{i}_{j}')
        for name in ('thumb_base', 'thumb_0', 'thumb_1'): cs[name] = control(prefix + '_' + name)
        hands[side] = cs
    for o in parts: o.rotation_mode = 'QUATERNION'
    rest = {o: (o.location.copy(), o.rotation_quaternion.copy(), o.scale.copy()) for o in parts}
    all_parts = parts + controls
    def key(o, time, loc=(0, 0, 0), rot=(0, 0, 0), scale=1):
        o.location = rest[o][0] + xyz(loc)
        o.rotation_quaternion = rest[o][1] @ quat(eq(tuple(math.radians(a) for a in rot)))
        o.scale = (scale,) * 3
        for prop in ('location', 'rotation_quaternion', 'scale'): o.keyframe_insert(prop, frame=time * FPS, group=o.name)
    def pose(side, time, pos=None, q=None, p=None):
        data = ref['sides'][side]; cs = hands[side]; f = time * FPS
        wrist = cs['wrist']; wrist.location = xyz(pos if pos is not None else ref['grips'][side]['pos'])
        wrist.rotation_quaternion = quat(q if q is not None else Quaternion((data['quaternion'][3], *data['quaternion'][:3])))
        for prop in ('location', 'rotation_quaternion'): wrist.keyframe_insert(prop, frame=f)
        p = p if p is not None else data['grip']
        for i in range(4):
            o = cs[f'finger_{i}_root']; o.rotation_quaternion = quat(eq((0, p['fingerSpread'][i], 0))); o.keyframe_insert('rotation_quaternion', frame=f)
            for j in range(3):
                o = cs[f'finger_{i}_{j}']; o.rotation_quaternion = quat(eq((-p['fingers'][i][j], 0, 0))); o.keyframe_insert('rotation_quaternion', frame=f)
        o = cs['thumb_base']; o.rotation_quaternion = quat(p.get('thumbQuaternion', eq(p['thumbBase'])))
        o.rotation_quaternion.make_compatible(quat(eq(data['grip']['thumbBase']))); o.keyframe_insert('rotation_quaternion', frame=f)
        for j in range(2):
            o = cs[f'thumb_{j}']; o.rotation_quaternion = quat(eq((-p['thumb'][j], 0, 0))); o.keyframe_insert('rotation_quaternion', frame=f)
    def relaxed(side):
        p = copy.deepcopy(ref['sides'][side]['grip']); p['fingers'] = [[.15, .25, .18], [.20, .30, .20], [.25, .32, .24], [.32, .36, .27]]; p['thumb'] = [.12, .20]
        return p
    def contact(name, time, pos=None):
        data = ref[name]; pose('left', time, pos if pos is not None else data['pos'], Quaternion((data['quaternion'][3], *data['quaternion'][:3])), data['pose'])
    def catch_thumb(p, press, wrap=0):
        """Thumb raised over the magazine catch, pressed onto it, then wrapped around the magazine."""
        over, held = ref['magazineRelease']['pose'], ref['magazine']['pose']
        p = copy.deepcopy(p)
        p['thumbQuaternion'] = eq(over['thumbBase']).slerp(eq(held['thumbBase']), wrap)
        p['thumb'] = [(1-wrap)*x+wrap*y for x,y in zip((-.35*(1-press), over['thumb'][1]), held['thumb'])]
        return p
    def free_left_path(keys):
        # Body-space release/approach, not a hand sliding with the weapon rig.
        for f in range(math.ceil(keys[0][0]*FPS), math.floor(keys[-1][0]*FPS)+1):
            t = f/FPS
            a,b = next((a,b) for a,b in zip(keys,keys[1:]) if a[0] <= t <= b[0]+1e-6)
            u = (t-a[0])/(b[0]-a[0]); u = u*u*(3-2*u)
            scene.frame_set(f)
            gm = CI.to_4x4() @ rig.matrix_local @ C.to_4x4()
            pos = Vector(a[1]).lerp(Vector(b[1]),u)
            q = a[2].slerp(b[2],u)
            p = copy.deepcopy(a[3])
            p['fingers'] = [[(1-u)*x+u*y for x,y in zip(xa,xb)] for xa,xb in zip(a[3]['fingers'],b[3]['fingers'])]
            p['thumb'] = [(1-u)*x+u*y for x,y in zip(a[3]['thumb'],b[3]['thumb'])]
            p['thumbQuaternion'] = eq(a[3]['thumbBase']).slerp(eq(b[3]['thumbBase']),u)
            p['fingerSpread'] = [(1-u)*x+u*y for x,y in zip(a[3]['fingerSpread'],b[3]['fingerSpread'])]
            pose('left',t,gm.inverted() @ pos,gm.to_quaternion().inverted() @ q,p)
    def begin(name, duration):
        clips[name] = {'frames': [0, duration * FPS], 'duration': duration, 'events': []}
        for o in all_parts:
            o.animation_data_create(); o.animation_data.action = None
            for t in o.animation_data.nla_tracks: t.mute = True
            o.animation_data.action = bpy.data.actions.new(name + ' | ' + o.name)
        for o in parts:
            key(o, 0, scale=0 if o == spare else 1); key(o, duration, scale=0 if o == spare else 1)
        for side in hands: pose(side, 0); pose(side, duration)
    def finish(name):
        steady_wrists(cs['wrist'] for cs in hands.values())
        for o in all_parts:
            ad = o.animation_data; action = ad.action
            for layer in action.layers:
                for strip in layer.strips:
                    for bag in strip.channelbags:
                        for curve in bag.fcurves:
                            for point in curve.keyframe_points:
                                point.interpolation = 'CONSTANT' if curve.data_path == 'scale' else 'BEZIER'
                                point.handle_left_type = 'AUTO_CLAMPED'; point.handle_right_type = 'AUTO_CLAMPED'
            track = ad.nla_tracks.new(); track.name = name; strip = track.strips.new(name, 0, action)
            strip.action_frame_start = 0; strip.action_frame_end = math.ceil(clips[name]['frames'][1]); strip.extrapolation = 'HOLD'; strip.blend_type = 'REPLACE'
            ad.action = None; track.mute = True
    begin('Idle', 0); finish('Idle')  # single rest pose
    duration = 60 / 950
    for name, locked in [('Fire', False), ('Last_Shot', True)]:
        begin(name, duration)
        for t, z in [(0, 0), (.014, .038), (.025, .038), (.045, .038 if locked else 0), (duration, .038 if locked else 0)]: key(bolt, t, (0, 0, z))
        for t, angle in [(0, 0), (.006, -9), (.025, -9), (.050, 0)]: key(trigger, t, rot=(angle, 0, 0))
        p = copy.deepcopy(ref['sides']['right']['grip']); p['fingers'][0] = [a + .035 for a in p['fingers'][0]]
        pose('right', .006, p=p); pose('right', .025, p=p); pose('right', .050)
        # Non-reciprocating charging handle remains still. Only the live casing
        # pool emits a case; there is deliberately no exported spent-case mesh.
        if locked: key(rounds, .025, scale=0); key(rounds, duration, scale=0)
        clips[name]['events'] = [{'time': .025, 'event': 'review_casing_eject'}]; finish(name)
    def moved(part, time):
        """The part's motion from rest at a frame, in game space."""
        # Keys blend by component, so an evaluated rotation is not yet a unit quaternion.
        scene.frame_set(round(time*FPS))
        return CI.to_4x4() @ Matrix.LocRotScale(part.location, part.rotation_quaternion.normalized(), None) @ C.to_4x4()
    def turned(name): return Quaternion((ref[name]['quaternion'][3], *ref[name]['quaternion'][:3]))
    # The well leans forward; a magazine leaves and enters along it.
    WELL = Vector((0, -1, -.25)).normalized()
    for name, d, empty in [('Reload_Tactical', 2.4, False), ('Reload_Empty', 3.2, True)]:
        begin(name, d)
        # Muzzle up and the well turned to the support hand, the stock staying low by the
        # shoulder. The gun drifts between contacts and every contact knocks it.
        if empty:
            work = [(.12,(.004,.020,-.026),(3,4,-2)),(.36,(-.022,.098,-.112),(27,20,-24)),(.54,(-.034,.088,-.104),(23,24,-38)),(.72,(-.022,.097,-.112),(26,19,-27)),
                    (1.26,(-.018,.090,-.108),(23,18,-24)),(1.74,(-.022,.099,-.112),(27,21,-30)),(2.04,(-.021,.092,-.110),(25,20,-28)),(2.14,(-.017,.113,-.108),(31,18,-25)),
                    (2.33,(-.023,.094,-.110),(24,20,-23)),(2.66,(-.026,.097,-.112),(25,23,-20)),(2.81,(-.020,.088,-.098),(29,20,-24)),(2.93,(-.017,.074,-.088),(20,15,-15)),
                    (3.11,(.001,-.005,.002),(-1.4,-.6,1))]
        else:
            work = [(.12,(.004,.020,-.026),(3,4,-2)),(.36,(-.022,.096,-.112),(26,20,-27)),(.56,(-.021,.099,-.112),(27,20,-26)),(.65,(-.028,.082,-.106),(21,21,-33)),
                    (.84,(-.021,.097,-.111),(27,19,-25)),(1.17,(-.018,.090,-.108),(24,18,-24)),(1.52,(-.022,.099,-.112),(27,21,-30)),(1.79,(-.021,.092,-.110),(25,20,-28)),
                    (1.87,(-.017,.112,-.108),(31,18,-24)),(1.99,(-.019,.086,-.102),(23,18,-22)),(2.28,(.001,-.005,.002),(-1.4,-.6,1))]
        for time, loc, rot in work: key(rig, time, loc, rot)
        def aside(time, offset):
            """An offset seen by the eye, in the raised gun's space."""
            scene.frame_set(round(time*FPS))
            return CI @ rig.matrix_basis.to_3x3().inverted() @ C @ Vector(offset)
        # Released, below the view, back from the pouch, at the well's mouth and home.
        # The dropped prop replaces an empty at `clear`, so it must be out of the wider world view too.
        out, clear, fetched, mouth, insert = (.53, .88, 1.12, 1.88, 2.13) if empty else (.60, .89, 1.10, 1.61, 1.86)
        pouch = (-.13, -.33, .08)
        if empty:
            for f, m in free_fall(rig, xyz(WELL), .062, xyz((0, -.13, -.10)), 5, round(out*FPS), round(clear*FPS)):
                loc, q, _ = m.decompose(); mag.location = loc; mag.rotation_quaternion = q; mag.scale = (float(f < round(clear*FPS)),)*3
                for prop in ('location', 'rotation_quaternion', 'scale'): mag.keyframe_insert(prop, frame=f, group=mag.name)
        else:
            for time, loc, rot, s in [(out-.03, (0,0,0), (0,0,0), 1), (out+.04, WELL*.030, (0,0,0), 1), (out+.11, WELL*.085, (4,0,-3), 1),
                                      (clear, aside(clear, pouch), (24,0,-30), 0)]: key(mag, time, loc, rot, s)
        for time, loc, rot, s in [(fetched, aside(fetched, pouch), (-14,0,-34), 1),
                                  (fetched*.45+mouth*.55, aside(fetched*.45+mouth*.55, (-.055,-.115,.03)), (6,-8,-16), 1),
                                  (mouth, WELL*.068+Vector((-.003,0,.003)), (3,0,-3), 1), (insert-.09, WELL*.048, (0,0,0), 1),
                                  (insert, -.0015*WELL, (0,0,0), 1), (insert+.05, (0,0,0), (0,0,0), 1), (d-1/FPS, (0,0,0), (0,0,0), 1)]: key(spare, time, loc, rot, s)
        for k in (.06, .30, .60, .94): pose('right', k*d, p=indexed)
        for time, s in [(out-.13,0), (out-.04,1), (out+.04,1), (out+.14,0)]: key(mag_catch, time, (.0015*s,0,0))
        if empty: key(rounds, 0, scale=0)
        # The left hand drops off the handguard, then straight to the magazine or the pouch.
        aimed = turned('magazine'); held = ref['magazine']['pose']
        stock = Quaternion((ref['sides']['left']['quaternion'][3], *ref['sides']['left']['quaternion'][:3])); half = stock.slerp(aimed, .5)
        cupped = relaxed('left'); cupped['fingers'] = [[.30,.60,.45], [.38,.75,.55], [.48,.85,.55], [.62,.80,.50]]
        carried = []
        def ride(part, first, last, grip=lambda time: held):
            """Follow the evaluated part every frame: interpolated endpoints let the glove slide off it."""
            carried.append([first, last, part.name])
            for f in range(math.ceil(first*FPS), math.floor(last*FPS)+1):
                m = moved(part, f/FPS); pose('left', f/FPS, m @ Vector(ref['magazine']['pos']), m.to_quaternion() @ aimed, grip(f/FPS))
        # Drop clear of the rail adapter before turning toward the magazine.
        pose('left', .065, support + Vector((0,-.034,0))); pose('left', .125, support + Vector((-.022,-.074,.012)))
        if empty:
            # The thumb presses the catch on the hand's way to the pouch, and the empty drops.
            press = Vector(ref['boltRelease']['pos']) + Vector(ref['magazineRelease']['thumb']) - Vector(ref['boltRelease']['thumb'])
            pose('left', .23, [-.130,-.122,-.030], half, cupped)
            contact('boltRelease', out-.19, press + Vector((-.030,-.006,.008)))
            for time, sunk in [(out-.13,0), (out-.04,.0015), (out+.04,.0015)]: contact('boltRelease', time, press + Vector((sunk,0,0)))
            contact('boltRelease', out+.13, press + Vector((-.050,-.050,.030)))
            pose('left', out+.32, Vector(ref['magazine']['pos']) + aside(out+.32, pouch), aimed, relaxed('left'))
        else:
            pose('left', .26, [-.108,-.128,-.060], half, catch_thumb(cupped, 0))
            ride(mag, .39, clear, lambda time: catch_thumb(held, ease((time-out+.15)/.10), ease((time-out-.11)/.17)))
        ride(spare, fetched, insert+.05)
        pose('left', insert+.13, [-.092,-.140,-.010], aimed, relaxed('left'))
        if empty:
            for time, z in [(0,.038), (2.755,.038), (2.80,0), (d,0)]: key(bolt, time, (0,0,z))
            for time, angle in [(0,0), (2.64,0), (2.74,-9), (2.90,0)]: key(release, time, rot=(0,0,angle))
            pose('left', 2.46, [-.100,-.128,.012], turned('boltRelease'), relaxed('left'))
            rm = Matrix.LocRotScale(rest[release][0], rest[release][1], Vector((1,1,1)))
            pad = xyz(ref['boltRelease']['thumb'])
            for f in range(math.ceil(2.58*FPS), math.floor(2.80*FPS)+1):
                scene.frame_set(f)
                delta = release.matrix_local @ rm.inverted()
                contact('boltRelease', f/FPS, Vector(ref['boltRelease']['pos']) + CI @ (delta @ pad-pad))
            pose('left', 2.90, [-.112,-.128,-.050], half)
        else:
            pose('left', 2.07, [-.110,-.132,-.075], half)
        pose('left', d-.20, support + Vector((-.022,-.074,.012)))
        pose('left', d-.13, support + Vector((0,-.040,0)))
        pose('left', d-.065)
        clips[name]['contactWindows'] = carried
        clips[name]['events'] = [{'time': .02*d, 'event': 'start'}, {'time': out, 'event': 'magout'}, {'time': insert, 'event': 'magin'}, {'time': d-.0001, 'event': 'end'}]
        if empty: clips[name]['events'] += [{'time': clear, 'event': 'magdrop'}, {'time': 2.80, 'event': 'boltrelease'}]
        clips[name]['events'].sort(key=lambda e: e['time']); finish(name)
    d = 4
    begin('Inspect', d)
    for phase, loc, rot in [
        (.04, (.008, -.008, .006), (-3, 5, 0)),
        (.147, (.006, .058, -.073), (9, 42, 7)),
        (.203, (.006, .053, -.069), (7, 39, 6)),
        (.363, (-.006, .042, -.081), (8, 45, 11)),
        (.47, (-.017, .048, -.075), (22, 40, 47)),
        (.543, (-.022, .058, -.072), (28, 35, 73)),
        (.65, (-.019, .056, -.069), (26, 32, 70)),
        (.78, (-.008, .031, -.037), (18, 20, 28)),
        (.89, (.005, -.006, .004), (-2, 2, -2)),
        (.963, (0, 0, 0), (0, 0, 0)),
    ]: key(rig, phase*d, loc, rot)
    # Keep the support grip; seat the firing fingers on the visible side.
    pos = (.04050, -.09420, .15695)
    q = Quaternion((.682278, -.073526, -.025364, -.726944))
    fitted = {
        'fingerSpread': [-.197, -.025, -.097, -.210],
        'fingers': [[-.202, 1.256, .239], [.220, 1.531, 1.133], [.353, 1.564, .976], [.383, 1.679, .808]],
        'thumbBase': [-1.292, -.477, -2.720],
        'thumb': [.042, 1.144],
    }
    for phase in (.067, .933): pose('right', phase*d, pos, q, fitted)
    right_wrist = hands['right']['wrist']
    right_wrist.location = xyz((.059, -.105, .159))
    for phase in (.017, .05, .95, .983):
        right_wrist.keyframe_insert('location', frame=phase*d*FPS)
    clips['Inspect']['events'] = [{'time': d-.0001, 'event': 'end'}]; finish('Inspect')
    for name, d, drawing in [('Draw', .52, True), ('Holster', .34, False)]:
        begin(name, d)
        # On holster, let the stock hand peel below the rail before dipping the gun.
        for k,a in ([(0,1),(.25,.75),(.70,.12),(.86,0),(1,0)] if drawing else [(0,0),(.13,0),(.25,.08),(.65,.75),(1,1)]):
            key(rig,k*d,(.11*a,-.38*a,.12*a),(-44*a,42*a,36*a))
            pose('right',k*d,p=indexed if a > .02 else None)
        gp = ref['sides']['left']['grip']
        gq = Quaternion((ref['sides']['left']['quaternion'][3],*ref['sides']['left']['quaternion'][:3]))
        r = ref['restLeft']; rq = Quaternion((r['quaternion'][3],*r['quaternion'][:3]))
        # Approach below/outboard of the PM II objective. Change the curl
        # below the rail, not while the glove is already against it.
        approach = support + Vector((-.13,-.095,.05) if drawing else (-.27,-.18,.05))
        low = support + Vector((0, -.025 if drawing else -.052, 0))
        if drawing:
            keys = [(0,r['pos'],rq,r['pose']),(.30*d,r['pos'],rq,r['pose']),(.70*d,approach,gq,r['pose']),
                    (.89*d,low,gq,r['pose']),(.95*d,low,gq,gp),(d,support,gq,gp)]
        else:
            keys = [(0,support,gq,gp),(.03*d,support,gq,gp),(.12*d,low,gq,gp),
                    (.20*d,low.lerp(approach,.4),gq,gp),(.28*d,approach,gq,r['pose']),
                    (.60*d,approach,gq,r['pose']),(.95*d,r['pos'],rq,r['pose']),(d,r['pos'],rq,r['pose'])]
        free_left_path(keys)
        clips[name]['events'] = [{'time': d-.0001, 'event': 'end'}]; finish(name)
    author_review_hands(root, rig, hands, all_parts, clips, basis=C, label='MPX')
    # Restore an invertible canonical pose before exporting static children.
    for o, (pos, q, scale) in rest.items():
        o.location = pos; o.rotation_quaternion = q; o.scale = scale
    return clips
