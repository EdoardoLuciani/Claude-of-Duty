"""EVOLYS mechanism, linked-belt and shared-arm control authoring at 120 Hz.
Visual open-bolt mechanism; gameplay ammunition/chamber rules are unchanged.
"""
import copy
import json
import math
import bpy
from mathutils import Vector, Quaternion, Matrix
from common import fcurves
from review_hands import author_review_hands

C=Matrix(((1,0,0),(0,0,-1),(0,1,0)));CI=C.inverted();FPS=120

def xyz(v):return C@Vector(v)
def quat(q):return (C@q.to_matrix()@CI).to_quaternion()
def eq(e):return Quaternion((1,0,0),e[0])@Quaternion((0,1,0),e[1])@Quaternion((0,0,1),e[2])

def author_actions(root,asset,rig,parts,belt,belt_pos):
    scene=bpy.context.scene
    ref=json.loads((root/'src/weapons/authored/fn-evolys-762/hand-reference.json').read_text())
    controls=[];hand_controls={};clips={}
    def control(name):
        o=bpy.data.objects.new(name,None);asset.objects.link(o);o.parent=rig;o.rotation_mode='QUATERNION';o.empty_display_size=.004;controls.append(o);return o
    for side,prefix in [('left','L'),('right','R')]:
        values={'wrist':control('hand_'+prefix)}
        for i in range(4):
            values[f'finger_{i}_root']=control(f'{prefix}_finger_{i}_root')
            for j in range(3):values[f'finger_{i}_{j}']=control(f'{prefix}_finger_{i}_{j}')
        for name in ('thumb_base','thumb_0','thumb_1'):values[name]=control(prefix+'_'+name)
        hand_controls[side]=values
    by_name={o.name:o for o in parts};cover=by_name['feed_cover'];charging=by_name['charging_handle'];bolt=by_name['bolt'];trigger=by_name['trigger'];pouch=by_name['pouch'];spare=by_name['pouch_spare']
    all_parts=parts+controls+[belt]
    for o in parts:o.rotation_mode='QUATERNION'
    rest={o.name:(o.location.copy(),o.rotation_quaternion.copy()) for o in parts}
    def key(o,time,loc=(0,0,0),rot=(0,0,0),scale=1):
        o.location=rest[o.name][0]+xyz(loc);o.rotation_quaternion=rest[o.name][1]@quat(eq(tuple(math.radians(a) for a in rot)));o.scale=(scale,)*3
        for prop in ('location','rotation_quaternion','scale'):o.keyframe_insert(prop,frame=time*FPS,group=o.name)
    def pose(side,time,pos=None,q=None,p=None):
        data=ref['sides'][side];cs=hand_controls[side];f=time*FPS
        pos=pos if pos is not None else ref['grips'][side]['pos'];q=q if q is not None else Quaternion((data['quaternion'][3],*data['quaternion'][:3]));p=p if p is not None else data['grip']
        wrist=cs['wrist'];wrist.location=xyz(pos);wrist.rotation_quaternion=quat(q)
        wrist.keyframe_insert('location',frame=f);wrist.keyframe_insert('rotation_quaternion',frame=f)
        for i in range(4):
            o=cs[f'finger_{i}_root'];o.rotation_quaternion=quat(eq((0,p['fingerSpread'][i],0)));o.keyframe_insert('rotation_quaternion',frame=f)
            for j in range(3):
                o=cs[f'finger_{i}_{j}'];o.rotation_quaternion=quat(eq((-p['fingers'][i][j],0,0)));o.keyframe_insert('rotation_quaternion',frame=f)
        o=cs['thumb_base'];o.rotation_quaternion=quat(eq(p['thumbBase']));o.rotation_quaternion.make_compatible(quat(eq(data['grip']['thumbBase'])));o.keyframe_insert('rotation_quaternion',frame=f)
        for j in range(2):
            o=cs[f'thumb_{j}'];o.rotation_quaternion=quat(eq((-p['thumb'][j],0,0)));o.keyframe_insert('rotation_quaternion',frame=f)
    def bone_pose(time,phase=0,load=1,offset=(0,0,0)):
        for i,pb in enumerate(belt.pose.bones):
            delta=xyz(Vector(belt_pos(i-phase))+Vector(offset)-Vector(belt_pos(i)))
            pb.location=pb.bone.matrix_local.to_3x3().inverted()@delta
            before=Vector(belt_pos(i+.01))-Vector(belt_pos(i));after=Vector(belt_pos(i-phase+.01))-Vector(belt_pos(i-phase))
            angle=math.atan2(after.y,after.x)-math.atan2(before.y,before.x)
            basis=pb.bone.matrix_local.to_3x3();pb.rotation_mode='QUATERNION'
            pb.rotation_quaternion=(basis.inverted()@C@Matrix.Rotation(angle,3,'Z')@CI@basis).to_quaternion()
            pb.scale=(load,)*3
            for prop in ('location','rotation_quaternion','scale'):pb.keyframe_insert(prop,frame=time*FPS,group=pb.name)
    def begin(name,duration):
        clips[name]={'frames':[0,duration*FPS],'duration':duration,'events':[]}
        for o in all_parts:
            o.animation_data_create();o.animation_data.action=None
            for t in o.animation_data.nla_tracks:t.mute=True
            o.animation_data.action=bpy.data.actions.new(name+' | '+o.name)
        for o in parts:
            key(o,0,scale=0 if o==spare else 1);key(o,duration,scale=0 if o==spare else 1)
        for side in ('left','right'):pose(side,0);pose(side,duration)
        bone_pose(0);bone_pose(duration)
    def finish(name):
        # Keys blend by component: opposite signs would turn a wrist the long way round.
        for side in hand_controls.values():
            turn=[c for c in fcurves(side['wrist'].animation_data.action) if c.data_path=='rotation_quaternion']
            keys=list(zip(*(c.keyframe_points for c in turn)))
            for before,after in zip(keys,keys[1:]):
                if sum(a.co.y*b.co.y for a,b in zip(before,after))<0:
                    for point in after:point.co.y*=-1
            for c in turn:c.update()
        for o in all_parts:
            ad=o.animation_data;a=ad.action
            for layer in a.layers:
                for strip in layer.strips:
                    for bag in strip.channelbags:
                        for curve in bag.fcurves:
                            for point in curve.keyframe_points:
                                point.interpolation='CONSTANT' if curve.data_path.endswith('scale') else 'BEZIER'
                                point.handle_left_type='AUTO_CLAMPED';point.handle_right_type='AUTO_CLAMPED'
            t=ad.nla_tracks.new();t.name=name;st=t.strips.new(name,0,a);st.action_frame_start=0;st.action_frame_end=math.ceil(clips[name]['frames'][1]);st.extrapolation='HOLD';st.blend_type='REPLACE';ad.action=None;t.mute=True
    def relaxed(side):
        p=copy.deepcopy(ref['sides'][side]['grip']);p['fingers']=[[.15,.25,.18],[.20,.30,.20],[.25,.32,.24],[.32,.36,.27]];p['thumb']=[.12,.20];return p
    def index_pose(angles,spread):
        p=copy.deepcopy(ref['sides']['right']['grip']);p['fingers'][0]=angles;p['fingerSpread'][0]=spread;return p
    indexed=index_pose((.235,.03,.12),.03)
    # Retract past the guard before extending the index alongside the receiver.
    clear_guard=index_pose((.273,.113,.388),.270)
    def turned(name):
        q=ref[name]['quaternion'];return Quaternion((q[3],*q[:3]))
    def contact(name,time,pos=None,q=None,side='left'):
        data=ref[name];pose(side,time,pos or data['pos'],q or turned(name),data['pose'])
    def frames(first,last):return [f/FPS for f in range(math.ceil(first*FPS-1e-6),math.floor(last*FPS+1e-6)+1)]
    def moved(part,time):
        """The part's motion from rest at a frame, in game space."""
        scene.frame_set(round(time*FPS));now,start=(Matrix.LocRotScale(*pose,None) for pose in ((part.location,part.rotation_quaternion),rest[part.name]))
        return CI.to_4x4()@now@start.inverted()@C.to_4x4()
    def ride(name,part,first,last,side='left',base=None,q=None,grip=None,turn=1):
        """Follow the evaluated part every frame: interpolated endpoints let the glove slide off it.
        `grip` stays on the part while the wrist takes only `turn` of its rotation."""
        base=Vector(base or ref[name]['pos']);grip=Vector(grip or base);q=q or turned(name)
        for time in frames(first,last):
            m=moved(part,time);wrist=Quaternion().slerp(m.to_quaternion(),turn)
            contact(name,time,m@grip+wrist@(base-grip),wrist@q,side)
    release=Vector(ref['grips']['left']['pos'])+Vector((0,-.065,0))
    begin('Idle',0);key(bolt,0,(0,0,.050));finish('Idle')  # single rest pose
    duration=60/700
    for name in ('Fire','Last_Shot'):
        begin(name,duration)
        # One positive feed advance; no belt jitter driven by frame RNG.
        for t,z in [(0,.050),(.014,0),(.042,.058),(.068,.050),(duration,.050)]:key(bolt,t,(0,0,z))
        for t,a in [(0,0),(.010,-10),(.040,-10),(.075,0)]:key(trigger,t,rot=(a,0,0))
        bone_pose(0,0);bone_pose(.008,0);bone_pose(.050,1);bone_pose(duration,1)
        # Follow the moving trigger with the pad, not a uniform curl that
        # drives the whole index knuckle into the grip.
        p=index_pose((.370,.462,.613),.340)
        pose('right',.010,p=p);pose('right',.040,p=p);pose('right',.075)
        clips[name]['events']=[{'time':.014,'event':'review_ignition'},{'time':.042,'event':'review_feed'}];finish(name)
    # Knuckles forward and thumb up: the forearm passes through here between palm-up and palm-down.
    z=-Vector((.8,.25,-.55)).normalized();y=Vector((-.45,.1,-.88));y=(y-z*y.dot(z)).normalized()
    edge=Matrix((y.cross(z),y,z)).transposed().to_quaternion()
    # The belt's free end stands this many rounds down the feed path in a fresh pouch.
    TAB=3.5
    for name,d,empty in [('Reload_Tactical',3.4,False),('Reload_Empty',4.8,True)]:
        begin(name,d)
        # Both reloads swing the side cover open, swap the pouch with its belt, lay the fresh
        # belt in the tray and push the cover shut; only the empty one then racks the handle.
        # Raise and turn the feed side to the eye, and let every contact knock the gun.
        work=[(.34,(-.030,.052,-.100),(9,21,-9)),(.50,(-.030,.054,-.098),(10,22,-10)),(.57,(-.026,.052,-.100),(10,20,-8)),(.74,(-.030,.056,-.098),(11,23,-11)),
              (.98,(-.030,.058,-.098),(12,23,-11)),(1.06,(-.034,.044,-.096),(9,24,-13)),(1.22,(-.028,.060,-.100),(13,22,-9)),(1.42,(-.027,.049,-.102),(9,20,-6)),(1.64,(-.031,.057,-.099),(12,23,-11)),
              (1.82,(-.030,.055,-.100),(11,22,-10)),(1.89,(-.028,.069,-.102),(14,21,-8)),(2.08,(-.030,.056,-.100),(11,23,-11)),(2.36,(-.027,.053,-.101),(10,21,-9)),
              (2.62,(-.030,.055,-.100),(11,22,-10)),(2.76,(-.019,.049,-.104),(8,18,-5)),(2.90,(-.028,.050,-.098),(9,19,-9))]
        for time,loc,rot in work:key(rig,time,loc,rot)
        emptied,fresh,seated,laid,shut=1.28,1.38,1.86,2.32,2.74
        for time,a in [(0,0),(.46,0),(.70,-96),(.78,-104),(.88,-99),(1.00,-100),(1.06,-103),(1.16,-100),(1.84,-100),(1.90,-97),(2.00,-100),(2.50,-100),(shut,0),(d,0)]:key(cover,time,rot=(0,a,0))
        away=(-.08,-.34,.06)
        for time,loc,rot,s in [(0,(0,0,0),0,1),(.98,(0,0,0),0,1),(1.04,(-.004,-.022,.002),-2,1),(emptied,away,-16,0),(d-.02,(0,0,0),0,0),(d,(0,0,0),0,1)]:key(pouch,time,loc,(0,0,rot),s)
        for time,loc,rot,s in [(0,away,-16,0),(fresh,away,-16,1),(1.66,(-.010,-.060,.006),-5,1),(1.78,(-.002,-.020,0),0,1),(seated,(0,.002,0),0,1),(1.91,(0,0,0),0,1),(d-.02,(0,0,0),0,1),(d,(0,0,0),0,0)]:key(spare,time,loc,(0,0,rot),s)
        # The old belt slides out of the tray behind its pouch; the fresh one is drawn up into it.
        def ease(time,first,last):
            t=min(1,max(0,(time-first)/(last-first)));return t*t*(3-2*t)
        def slack(time):return TAB*(ease(time,1.00,1.12) if time<fresh else 1-ease(time,2.12,laid))
        for time in frames(.98,laid):
            bone_pose(time,-slack(time),0 if emptied<=time<fresh or (empty and time<fresh) else 1,moved(pouch if time<fresh else spare,time).translation)
        if empty:bone_pose(0,load=0)
        # Left hand: off the handguard, unlatch and fling the cover open.
        leave=lambda pos,time,q=edge:pose('left',time,pos,q=q,p=relaxed('left'))
        pose('left',.03);pose('left',.12,release)
        leave([-.205,-.010,-.140],.24);leave([-.210,.050,-.060],.31)
        # Pinch the latch with the wrist dropped in line with the forearm.
        rise=Quaternion((0,0,1),math.radians(24));pinch=Vector((-.045,.052,-.115));latch=Vector((-.045,.088,-.040))
        reach=latch+rise@(Vector(ref['feed']['pos'])-pinch);unlatch=rise@turned('feed')
        contact('feed',.38,reach,unlatch)
        ride('feed',cover,.44,.63,base=reach,q=unlatch,grip=latch,turn=.45)
        # Drop under the pouch, strip it away and come back with the next one.
        leave([-.235,-.050,-.110],.78)
        cup=Vector(ref['pouch']['pos']);contact('pouch',.92,cup+Vector((-.012,-.014,0)))
        ride('pouch',pouch,.98,emptied);ride('pouch',spare,fresh,1.94)
        # Up the pouch's outer face to the belt tab, and draw it across the tray.
        leave([-.190,-.075,-.095],2.02)
        feed=Vector(ref['feed']['pos']);tab=lambda time:feed+Vector(belt_pos(2+slack(time)))-Vector(belt_pos(2))
        for time in frames(2.12,laid+.04):contact('feed',time,tab(time))
        # Back out from under the optic, round the open cover, and push it shut.
        leave([-.180,.082,-.080],2.41,turned('feed'));leave([-.215,.090,-.120],2.47)
        ride('cover',cover,2.54,2.80,grip=(-.0485,.090,-.122),turn=.5)
        leave([-.205,.010,-.140],2.92);leave([-.205,-.045,-.200],2.99)
        pose('right',.04*d,p=clear_guard);pose('right',.08*d,p=indexed)
        key(bolt,0,(0,0,.050));key(bolt,d,(0,0,.050))
        pose('left',3.07,release);pose('left',3.16)
        if empty:
            # The handle is on the right: the left hand holds the gun up while the firing
            # hand reaches over, racks it and comes back to the grip.
            for time,loc,rot in [(3.28,(-.020,.030,-.090),(3,8,14)),(3.56,(-.030,.034,-.092),(1,4,24)),(3.70,(-.030,.034,-.092),(1,4,24)),(3.90,(-.032,.026,-.066),(5,2,26)),(4.04,(-.030,.034,-.096),(0,5,23)),(4.28,(-.020,.022,-.070),(1,3,12)),(4.60,(0,-.003,-.004),(-.6,0,-1)),(4.76,(0,0,0),(0,0,0))]:key(rig,time,loc,rot)
            for time,z in [(3.68,0),(3.88,.065),(3.95,.065),(4.01,0)]:key(charging,time,(0,0,z))
            for time,z in [(3.68,.050),(3.88,.065),(4.01,.050)]:key(bolt,time,(0,0,z))
            hooked=Vector(ref['charging']['pos']);open_hand=relaxed('right');approach=turned('charging')
            pose('right',3.10,p=indexed)
            pose('right',3.24,[.085,-.070,.130],p=open_hand)
            pose('right',3.42,hooked+Vector((.045,-.050,.075)),q=approach,p=open_hand)
            contact('charging',3.57,hooked+Vector((.004,.022,-.004)),side='right')
            ride('charging',charging,3.66,3.94,'right')
            pose('right',4.08,hooked+Vector((.045,-.020,.110)),q=approach,p=open_hand)
            pose('right',4.26,[.085,-.070,.130],p=open_hand)
            pose('right',4.39,p=indexed)
        else:
            for time,loc,rot in [(3.18,(-.010,.012,-.034),(2,7,-2)),(3.32,(0,-.003,-.003),(-.5,0,.5)),(3.38,(0,0,0),(0,0,0))]:key(rig,time,loc,rot)
            pose('right',3.0,p=indexed)
        pose('right',.94*d,p=indexed);pose('right',.97*d,p=clear_guard)
        clips[name]['beltClearTime']=emptied;clips[name]['beltInsertTime']=fresh;clips[name]['beltSeatedTime']=seated
        clips[name]['events']=[{'time':.02*d,'event':'start'},{'time':1.00,'event':'magout'},{'time':seated,'event':'magin'}]
        if empty:clips[name]['events'] += [{'time':3.72,'event':'charge'},{'time':4.00,'event':'boltrelease'}]
        clips[name]['events'].append({'time':.995*d,'event':'end'});finish(name)

    # Let the feed side settle before rolling the supported receiver over.
    d=5;begin('Inspect',d)
    for phase,loc,rot in [
        (.07,(.010,-.019,-.064),(-6,8,2)),
        (.18,(.020,.058,-.176),(7,47,-7)),
        (.27,(.012,.067,-.179),(9,57,-13)),
        (.43,(-.001,.058,-.175),(8,53,-8)),
        (.54,(-.015,.039,-.174),(22,49,29)),
        (.66,(-.036,.054,-.188),(42,44,79)),
        (.79,(-.033,.054,-.180),(39,42,75)),
        (.88,(-.009,.026,-.114),(23,33,39)),
        (.97,(0,0,0),(0,0,0)),
    ]:key(rig,phase*d,loc,rot)
    key(bolt,0,(0,0,.050));key(bolt,d,(0,0,.050))
    clips['Inspect']['events']=[{'time':.995*d,'event':'end'}];finish('Inspect')
    for name,d,drawing in [('Draw',.75,True),('Holster',.5,False)]:
        begin(name,d)
        for k,a in ([(0,1),(.25,.78),(.78,.04),(.93,0),(1,0)] if drawing else [(0,0),(.2,.08),(.75,.8),(1,1)]):
            key(rig,k*d,(.025*a,-.15*a,.24*a),(-22*a,20*a,12*a));pos=Vector(ref['grips']['left']['pos'])+Vector((-.08*a,-.055*a,0))
            pose('left',k*d,pos,p=relaxed('left') if a>.2 else None);pose('right',k*d,p=indexed if a>.2 else None)
        pose('right',(.515 if drawing else .475)*d,p=clear_guard)
        key(bolt,0,(0,0,.050));key(bolt,d,(0,0,.050));clips[name]['events']=[{'time':.995*d,'event':'end'}];finish(name)
    # Shared review skins are baked from these controls, never exported.
    author_review_hands(root,rig,hand_controls,all_parts,clips,basis=C,label='EVOLYS')
    return clips
