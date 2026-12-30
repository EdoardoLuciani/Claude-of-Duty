"""AX338 weapon/wrist/finger actions; shared runtime reactive layers remain."""
import copy
import json
import math
import bpy
from mathutils import Vector, Matrix
from review_hands import turn
from weapon_kit.actions import C, Actions

CI=C.inverted();FPS=Actions.fps

def author_actions(root,asset,rig,parts,mag,spare,bolt,trigger):
    scene=bpy.context.scene
    ref=json.loads((root/'src/weapons/authored/ax338/hand-reference.json').read_text())
    kit=Actions(asset,rig,parts,ref,hidden=(spare,));key,pose,clips=kit.key,kit.pose,kit.clips;rest=kit.rest
    right_ranges=[]
    def begin(name,duration):right_ranges.clear();kit.begin(name,duration)
    def finish(name,left_ranges=()):
        def interpolation(o,frame):
            # Dense skin-fitted contact spans are samples, not free Bezier tangents: easing
            # their channels independently can overshoot the clearance solve.
            if o.name.startswith(('R_finger_1_','R_finger_2_','R_finger_3_')):return 'LINEAR'
            left,right=(o.name=='hand_'+side or o.name.startswith(side+'_') for side in 'LR')
            ranges=left_ranges if left else right_ranges if right else ()
            return 'LINEAR' if any(lo*FPS<=frame<hi*FPS-.00001 for lo,hi in ranges) else 'BEZIER'
        kit.finish(name,interpolation)
    indexed,opened=(ref['rightUnwrap'][i]['pose'] for i in (0,-1))
    def release_right(first,last,closing=False):
        right_ranges.append((first,last))
        for row in ref['rightRelease']:
            t=1-row['t'] if closing else row['t']
            pose('right',first+(last-first)*t,p=row['pose'],digits=('finger_0',))
    def grasp_right(first,last,closing=False):
        right_ranges.append((first,last))
        for row in ref['rightUnwrap']:
            t=1-row['t'] if closing else row['t']
            pose('right',first+(last-first)*t,p=row['pose'],digits=('finger_1','finger_2','finger_3','thumb'))
    begin('Idle',0);finish('Idle')  # single rest pose
    firing=copy.deepcopy(ref['sides']['right']['grip']);firing['fingers'][0]=[a+.002 for a in firing['fingers'][0]]
    for name in ('Fire','Last_Shot'):
        begin(name,.12)
        # A manually operated rifle does not reciprocate its bolt on discharge.
        # Existing reactive recoil supplies the shot impulse.
        key(trigger,.012,rot=(-8,0,0));key(trigger,.055,rot=(-8,0,0));key(trigger,.10)
        pose('right',.012,p=firing);pose('right',.055,p=firing);pose('right',.10)
        finish(name)
    beside=[.180,*ref['grips']['right']['pos'][1:]]  # straight out from the grip, clear of it
    pull=.100  # how far the bolt draws back
    off_closed,off_open=[.180,.020,.085],[.170,.110,ref['bolt']['pos'][2]+pull]  # the hand beside the bolt
    def mostly(a,b):return [mostly(x,y) for x,y in zip(a,b)] if isinstance(a,list) else a+(b-a)*.75
    def let_go(first,indexed_at,last):
        """The index leaves the guard, then the grip unwraps; the wrist waits until that is half done."""
        half=ref['rightUnwrap'][len(ref['rightUnwrap'])//2]
        pose('right',first);pose('right',indexed_at+(last-indexed_at)*half['t'],p=half['pose'])
        release_right(first,indexed_at);grasp_right(indexed_at,last)
    def work_bolt(enter,first,last,leave,approach,retreat):
        """Open the pinch over the knob, ride the bolt from `first` to `last`, then open and leave."""
        data=ref['bolt'];q=turn(data);wrist=Vector(data['pos']);right_ranges.append((enter,leave))
        for time,pos in ((enter,approach),(leave,retreat)):pose('right',time,pos,q,data['open'])
        # Normalize Blender's component-interpolated quaternion before composing
        # the rigid transform, matching the exported glTF/Three rotation. A raw
        # quaternion matrix otherwise moves contacts by several millimetres.
        # Native evaluated hinge/pull transforms include rotation around bore.
        rest_matrix=Matrix.LocRotScale(rest[bolt.name][0],rest[bolt.name][1],Vector((1,1,1)))
        def ride(f,at=wrist):
            scene.frame_set(math.floor(f),subframe=f%1);pm=Matrix.LocRotScale(bolt.location,bolt.rotation_quaternion.normalized(),Vector((1,1,1)))
            gm=CI.to_4x4()@pm@rest_matrix.inverted()@C.to_4x4()
            return gm@at,gm.to_quaternion()@q
        # Close most of the way just off the knob: fingers still spread there sweep through it.
        closing={k:[mostly(a,b) for a,b in zip(data['open'][k],data['pose'][k])] for k in data['pose']}
        pose('right',enter+(first-enter)*.6,*ride(first*FPS,wrist+Vector((.006,.006,.003))),closing)
        for f in sorted({*range(math.ceil(first*FPS),math.floor(last*FPS)+1),first*FPS,last*FPS}):
            pose('right',f/FPS,*ride(f),data['pose'])
    begin('Bolt_Cycle',1.1);d=1.1
    # Gameplay schedules the cycle immediately on discharge, so this action
    # must include the initial trigger beat; Fire cannot play underneath it.
    key(trigger,.012,rot=(-8,0,0));key(trigger,.022,rot=(-8,0,0));key(trigger,.045)
    pose('right',.012,p=firing);pose('right',.022,p=firing)
    for k,loc,rot in [(0,(0,0,0),(0,0,0)),(.12,(0,0,0),(0,0,0)),(.16,(0,0,0),(0,0,60)),(.22,(0,0,pull),(0,0,60)),(.40,(0,0,pull),(0,0,60)),(.52,(0,0,0),(0,0,60)),(.74,(0,0,0),(0,0,0)),(1,(0,0,0),(0,0,0))]:
        key(bolt,k*d,loc,rot)
    let_go(.030,.046,.072)
    pose('right',.085*d,beside,p=opened)
    work_bolt(.107*d,.12*d,.76*d,.79*d,off_closed,off_closed)
    pose('right',.82*d,beside,p=opened);pose('right',.88*d,p=opened)
    grasp_right(.88*d,.96*d,True);release_right(.96*d,d,True)
    clips['Bolt_Cycle']['events']=[{'time':.22*d,'event':'bolt:open'},{'time':.52*d,'event':'chamber'},{'time':.74*d,'event':'bolt:close'},{'time':.995*d,'event':'end'}]
    finish('Bolt_Cycle')
    for name,d,empty_reload in [('Reload_Tactical',2.8,False),('Reload_Empty',3.6,True)]:
        begin(name,d)
        out=.16 if empty_reload else .20;drop=.30 if empty_reload else .34;insert=.71 if empty_reload else .81;appear=drop+.045
        for k,loc,rot in [(.10,(.012,-.024,.02),(-8,16,23)),(.44,(.016,-.030,.026),(-7,20,28)),(.70,(.012,-.022,.022),(-7,16,25)),(.96,(0,0,0),(0,0,0))]:key(rig,k*d,loc,rot)
        for k,loc,scale in [(0,(0,0,0),1),(out-.025,(0,0,0),1),(out,(0,-.027,0),1),(drop-.02,(.01,-.20,.04),1),(drop,(.02,-.32,.06),0),(insert,(0,0,0),0),(insert+.04,(0,0,0),1),(1,(0,0,0),1)]:key(mag,k*d,loc,scale=scale)
        for k,loc,scale in [(0,(.02,-.32,.06),0),(appear,(.02,-.31,.05),1),(insert-.14,(.01,-.15,.02),1),(insert-.045,(0,-.035,0),1),(insert,(0,0,0),1),(insert+.039,(0,0,0),1),(insert+.04,(0,0,0),0),(1,(0,0,0),0)]:key(spare,k*d,loc,scale=scale)
        for k in ((.35,.60) if empty_reload else (.06,.35,.60,.94)):pose('right',k*d,p=indexed)
        if not empty_reload:
            release_right(0,.06*d);release_right(.94*d,d,True)
        mq=turn(ref['magazine']);mp=ref['magazine']['pose']
        # Native skin-fitted unwrap; the far fingers must clear before travel.
        for row in ref['release']:pose('left',.025*d*row['t'],row['pos'],p=row['pose'])
        pose('left',.065*d,[-.095,-.095,-.095],mq,ref['magazine']['open'])
        for row in ref['magazine']['grasp']:
            pose('left',(out-.055+.015*row['t'])*d,ref['magazine']['pos'],mq,row['pose'])
        # Keep the old grip until disappearance; opening it before the drop
        # swept the padded thumb through the magazine's rear/floor corner.
        pose('left',drop*d,Vector(ref['magazine']['pos'])+Vector((.02,-.32,.06)),mq,mp)
        pose('left',appear*d,Vector(ref['magazine']['pos'])+Vector((.02,-.31,.05)),mq,mp)
        pose('left',(insert+.03)*d,ref['magazine']['pos'],mq,mp)
        for row in ref['magazine']['grasp']:
            pose('left',(insert+.03+.025*(1-row['t']))*d,ref['magazine']['pos'],mq,row['pose'])
        pose('left',(insert+.08)*d,Vector(ref['magazine']['pos'])+Vector((-.045,-.040,.045)),mq,ref['magazine']['open'])
        for first,last,part in [(out-.04,drop,mag),(appear,insert+.03,spare)]:
            for f in range(math.ceil(first*d*FPS),math.floor(last*d*FPS)+1):
                scene.frame_set(f);pm=Matrix.LocRotScale(part.location,part.rotation_quaternion,Vector((1,1,1)));gm=CI.to_4x4()@pm@C.to_4x4()
                pose('left',f/FPS,gm@Vector(ref['magazine']['pos']),gm.to_quaternion()@mq,mp)
        if empty_reload:
            # Open without a second case event; the original last-shot ejection
            # timing is a retained gameplay simplification, not real mechanics.
            for k,z,angle in [(0,0,0),(.05,0,0),(.08,0,60),(.12,pull,60),(.86,pull,60),(.90,0,60),(.917,0,0),(1,0,0)]:key(bolt,k*d,(0,0,z),(0,0,angle))
            let_go(0,.007*d,.015*d)
            pose('right',.026*d,beside,p=opened)
            work_bolt(.040*d,.05*d,.13*d,.142*d,off_closed,off_open)
            pose('right',.155*d,beside,p=opened);pose('right',.17*d,p=opened)
            grasp_right(.17*d,.24*d,True);grasp_right(.74*d,.78*d)
            # Stay seated until unwrap begins; otherwise the next lateral
            # waypoint's Bezier curve drags wrapped fingers through the grip.
            pose('right',.74*d,p=indexed);pose('right',.78*d,p=opened)
            pose('right',.79*d,beside,p=opened)
            # Clear the housing laterally before rotating/unfolding the hand.
            work_bolt(.815*d,.83*d,.925*d,.935*d,off_open,off_closed)
            pose('right',.95*d,beside,p=opened);pose('right',.97*d,p=opened)
            grasp_right(.97*d,.985*d,True);release_right(.985*d,d,True)
        for row in ref['release']:pose('left',(.94+.04*(1-row['t']))*d,row['pos'],p=row['pose'])
        clips[name]['events']=[{'time':.02*d,'event':'start'},{'time':out*d,'event':'magout'},{'time':insert*d,'event':'magin'}]
        clips[name]['events']+=([{'time':.90*d,'event':'charge'},{'time':.917*d,'event':'boltrelease'}] if empty_reload else [{'time':.88*d,'event':'slap'}])
        clips[name]['events'].append({'time':.995*d,'event':'end'})
        finish(name,[(0,.025*d),((out-.055)*d,(out-.04)*d),((insert+.03)*d,(insert+.055)*d),(.94*d,.98*d)])
    # Lead with the bolt side, then unwind without sweeping the long barrel.
    d=4.8;begin('Inspect',d)
    for phase,loc,rot in [
        (.09,(.015,.017,-.080),(10,11,12)),
        (.20,(.003,.038,-.166),(27,24,54)),
        (.29,(-.015,.047,-.191),(34,31,72)),
        (.45,(-.011,.044,-.185),(31,32,68)),
        (.57,(.009,.039,-.166),(17,34,34)),
        (.69,(.027,.048,-.179),(10,38,7)),
        (.83,(.024,.043,-.170),(8,36,4)),
        (.92,(.012,.019,-.087),(4,19,0)),
        (.98,(0,0,0),(0,0,0)),
    ]:key(rig,phase*d,loc,rot)
    clips['Inspect']['events']=[{'time':.995*d,'event':'end'}];finish('Inspect')
    for name,d,drawing in [('Draw',.88,True),('Holster',.56,False)]:
        begin(name,d)
        for k,amount in ([(0,1),(.25,.78),(.78,.04),(.93,0),(1,0)] if drawing else [(0,0),(.20,.08),(.75,.8),(1,1)]):
            key(rig,k*d,(.025*amount,-.13*amount,.24*amount),(-22*amount,20*amount,12*amount))
            # Keep the support grip on the rifle while drawing/holstering it.
            # Translating a still-wrapped hand pulled its far fingers through
            # the tube; the weapon/root motion already supplies the gesture.
            pose('left',k*d);pose('right',k*d,p=indexed if amount>.2 else None)
        release_right(.25*d,.78*d,True) if drawing else release_right(.20*d,.75*d)
        clips[name]['events']=[{'time':.995*d,'event':'end'}];finish(name)

    kit.review(root,'AX338')
    return clips,kit.controls
