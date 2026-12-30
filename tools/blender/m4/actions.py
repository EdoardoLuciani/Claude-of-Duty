"""M4 Blender weapon/wrist/finger authoring; shared skins appended for DCC review.
Game recoil stays in its existing reactive layer, not a duplicate baked kick.
"""
import json
import math
import bpy
from mathutils import Vector, Matrix
from review_hands import turn
from weapon_kit.actions import C, Actions

CI=C.inverted();FPS=Actions.fps


def author_actions(root,asset,rig,parts,mag,spare,bolt,head,handle,trigger,cover,release,case):
    scene=bpy.context.scene
    ref=json.loads((root/'src/weapons/authored/m4a1-block-ii/hand-reference.json').read_text())
    kit=Actions(asset,rig,parts,ref,hidden=(spare,case));key,pose,clips=kit.key,kit.pose,kit.clips;begin,finish=kit.begin,kit.finish
    firing=ref['sides']['right']
    pulled,indexed=({**firing['grip'],'fingers':[firing[index],*firing['grip']['fingers'][1:]]} for index in ('pull','indexed'))
    def held(name):
        """A solved hold's wrist position, rotation and fingers."""
        at=ref[name];return Vector(at['pos']),turn(at),at['pose']
    def opened(p):
        """Fingers spread and thumb swung wide, to come off a hold without dragging through it."""
        return {**p,'fingers':[[-.15,.1,.1]]*4,'thumb':[-.1,.05],'thumbBase':[p['thumbBase'][0]-.5,*p['thumbBase'][1:]]}
    rail,support=Vector(ref['grips']['left']['pos']),ref['sides']['left']['grip']
    free_support=opened(support)
    below=rail+Vector((-.012,-.035,.004))    # just off the handguard
    port=CI@bpy.data.objects['SOCKET_ejection'].location
    begin('Idle',0);finish('Idle')  # single rest pose
    for name,locked in [('Fire',False),('Last_Shot',True)]:
        begin(name,.075)
        # Existing reactive viewmodel/camera recoil remains unchanged. Blender
        # authors the mechanism and trigger finger, not another root impulse.
        for t,z in [(0,0),(.021,.062),(.035,.052),(.0465,.062 if locked else 0),(.075,.062 if locked else 0)]:key(bolt,t,(0,0,z))
        for t,a in [(0,0),(.006,22.5),(.035,22.5),(.0465,22.5 if locked else 0),(.075,22.5 if locked else 0)]:key(head,t,rot=(0,0,a))
        for t,a in [(0,0),(.010,-12),(.026,-12),(.0465,0)]:key(trigger,t,rot=(a,0,0))
        key(cover,0,rot=(0,0,0));key(cover,.018,rot=(0,0,-165));key(cover,.075,rot=(0,0,-165))
        pose('right',.010,p=pulled);pose('right',.024,p=pulled);pose('right',.044)
        key(case,.03375,port,scale=1);key(case,.066,(.16,.12,-.015),rot=(95,25,65));key(case,.075,scale=0)
        clips[name]['events']=[{'time':.03375,'event':'review_casing_eject'}]
        finish(name)
    # Exact gameplay event times, independent of rounded video/sampler frames.
    for name,d,empty_reload in [('Reload_Tactical',2.1,False),('Reload_Empty',2.9,True)]:
        begin(name,d)
        out=.16 if empty_reload else .20;drop=.30 if empty_reload else .34;insert=.71 if empty_reload else .81
        for k,loc,rot in [(.10,(.012,-.024,.02),(-8,16,23)),(.44,(.016,-.030,.026),(-7,20,28)),(.70,(.012,-.022,.022),(-7,16,25)),(.95,(0,0,0),(0,0,0))]:key(rig,k*d,loc,rot)
        for k,loc,s in [(0,(0,0,0),1),(out-.025,(0,0,0),1),(out,(0,-.033,0),1),(drop-.02,(.01,-.20,.04),1),(drop,(.02,-.32,.06),0),(1,(0,0,0),1)]:key(mag,k*d,loc,scale=s)
        appear=drop+.045
        for k,loc,s in [(0,(.02,-.32,.06),0),(appear,(.02,-.31,.05),1),(insert-.14,(.01,-.15,.02),1),(insert-.045,(0,-.035,0),1),(insert,(0,0,0),1),(.999,(0,0,0),1),(1,(0,0,0),0)]:key(spare,k*d,loc,scale=s)
        for k in (.06,.35,.60,.94):pose('right',k*d,p=indexed)
        # The firing hand slides forward a little for the index to reach the release.
        for k in (out-.05,out+.01):pose('right',k*d,*held('release'))
        key(release,(out-.05)*d);key(release,(out-.015)*d,(-.0012,0,0));key(release,(out+.02)*d,(-.0012,0,0));key(release,(out+.07)*d)
        mw,mq,mp=held('magazine');beside=mw+Vector((-.055,-.004,.004))
        # Drop off the rail, then close on the magazine from its open side.
        pose('left',.04*d,below,p=free_support)
        pose('left',(out-.085)*d,beside,mq,opened(mp))
        pose('left',(out-.04)*d,mw,mq,mp)
        pose('left',drop*d,mw+Vector((.02,-.32,.06)),mq,mp)
        pose('left',appear*d,mw+Vector((.02,-.31,.05)),mq,mp)
        pose('left',(insert+.03)*d,mw,mq,mp)
        pose('left',(insert+.07)*d,beside,mq,opened(mp))
        for first,last,part in [(out-.04,drop-.015,mag),(appear,insert+.03,spare)]:
            for f in range(math.ceil(first*d*FPS),math.floor(last*d*FPS)+1):
                scene.frame_set(f);pm=Matrix.LocRotScale(part.location,part.rotation_quaternion,Vector((1,1,1)));gm=CI.to_4x4()@pm@C.to_4x4()
                pose('left',f/FPS,gm@mw,gm.to_quaternion()@mq,mp)
        if empty_reload:
            # Charging handle and carrier share the original release beats.
            for k,z in [(0,.062),(.90,.062),(.917,0),(1,0)]:key(bolt,k*d,(0,0,z))
            for k,a in [(0,22.5),(.90,22.5),(.917,0),(1,0)]:key(head,k*d,rot=(0,0,a))
            for k,z in [(0,0),(.86,0),(.90,.082),(.905,.082),(.917,0),(1,0)]:key(handle,k*d,(0,0,z))
            wrist,cq,cp=held('charging')
            # Free approach/return stay outboard of and behind rail-mounted sights; evenly
            # spaced keys hold the hand below about 3 m/s.
            free={**cp,'fingers':[[-.3,.8,.5],*cp['fingers'][1:]],'thumb':[-.1,cp['thumb'][1]],'thumbBase':[cp['thumbBase'][0]-.4,*cp['thumbBase'][1:]]}
            lift=Vector((-.015,.028,-.006))    # the index unhooks up and outwards
            pose('left',.80*d,[-.215,-.03,.07],cq,free)
            pose('left',.827*d,[-.20,.13,.095],cq,free)
            pose('left',.845*d,wrist+lift,cq,free)
            pose('left',.86*d,wrist,cq,cp)
            # Follow the evaluated handle stroke, not a reused magazine grip.
            for f in range(math.ceil(.86*d*FPS),math.floor(.90*d*FPS)+1):
                scene.frame_set(f);pose('left',f/FPS,wrist+CI@handle.location,cq,cp)
            pose('left',.90*d,wrist+Vector((0,0,.082)),cq,cp)
            pose('left',.908*d,wrist+lift+Vector((0,0,.082)),cq,free)
            pose('left',.929*d,[-.20,.11,.085],cq,free)
            pose('left',.945*d,[-.195,.045,-.03],p=free_support)
            pose('left',.967*d,below,p=free_support)
        else:pose('left',.94*d,below,p=free_support)
        pose('left',.983*d)
        for k in (0,1):key(cover,k*d,rot=(0,0,-165))
        clips[name]['events']=[{'time':.02*d,'event':'start'},{'time':out*d,'event':'magout'},{'time':insert*d,'event':'magin'}]
        clips[name]['events'] += ([{'time':.90*d,'event':'charge'},{'time':.917*d,'event':'boltrelease'}] if empty_reload else [{'time':.88*d,'event':'slap'}])
        clips[name]['events'].append({'time':.995*d,'event':'end'});finish(name)
    inspect_end=6
    begin('Inspect',inspect_end)
    for t,loc,rot in [
        (.10,(.014,-.009,.012),(-3,0,2)),
        (.29,(.030,.035,-.035),(19,9,-4)),
        (.46,(.044,.068,-.093),(18,31,9)),
        (.68,(.050,.080,-.120),(9,58,10)),
        (.92,(.047,.079,-.109),(7,55,6)),
        (2.85,(.023,.062,-.145),(6,64,7)),
        (3.65,(.007,.057,-.146),(6,68,11)),
        (4.10,(-.018,.038,-.112),(30,50,17)),
        (4.30,(-.026,.048,-.104),(37,46,45)),
        (4.51,(-.029,.055,-.119),(33,49,76)),
        (4.76,(-.025,.054,-.111),(34,45,75)),
        (4.98,(.001,.036,-.070),(32,31,33)),
        (5.21,(.006,.016,-.029),(13,18,6)),
        (5.48,(.005,-.008,.006),(-3,2,-2)),
        (5.83,(0,0,0),(0,0,0)),
    ]:key(rig,t,loc,rot)

    # Drop off the rail with the fingers opening, then park the hand in
    # ready space so it doesn't orbit with the receiver during the reveal.
    loose={**support,'fingers':[[.15,.25,.18],[.20,.30,.20],[.25,.32,.24],[.32,.36,.27]],'thumb':[.12,.20]}
    pose('left',.10,below,p=free_support)
    pose('left',.18,(-.127,-.010,-.191),p=free_support)
    pose('left',.28,(-.167,-.055,-.185),p=loose)
    lq=turn(ref['sides']['left'])
    for t,pos in [
        (.40,(-.194,-.200,-.170)),
        *((t,(-.225,-.284,-.133)) for t in (.68,.92,2.85,3.65,3.95)),
        (4.30,(-.222,-.217,-.155)),
    ]:
        f=round(t*FPS,6)
        scene.frame_set(math.floor(f),subframe=f%1)
        ready_to_rig=CI.to_4x4()@rig.matrix_basis.inverted()@C.to_4x4()
        pose('left',t,ready_to_rig@Vector(pos),ready_to_rig.to_quaternion()@lq,loose)
    pose('left',4.55,(-.156,-.024,-.204),p=loose)
    pose('left',4.76,(-.120,.006,-.204),p=loose)
    pose('left',4.94,below,p=free_support)
    pose('left',5.08)
    clips['Inspect']['events']=[{'time':inspect_end-.025,'event':'end'}];finish('Inspect')
    for name,d,drawing in [('Draw',.62,True),('Holster',.4,False)]:
        begin(name,d)
        for k,amount in ([(0,1),(.25,.78),(.78,.04),(.93,0),(1,0)] if drawing else [(0,0),(.20,.08),(.75,.8),(1,1)]):
            key(rig,k*d,(.025*amount,-.13*amount,.24*amount),(-22*amount,20*amount,12*amount))
            # The support hand stays open under the handguard until the gun is still.
            pose('left',k*d,rail+Vector((-.02,-.055,.02))*max(amount,.6),p=free_support) if amount else pose('left',k*d)
            pose('right',k*d,p=indexed if amount>.2 else None)
        clips[name]['events']=[{'time':.995*d,'event':'end'}];finish(name)

    return clips,kit.controls,kit.review(root,'M4')
