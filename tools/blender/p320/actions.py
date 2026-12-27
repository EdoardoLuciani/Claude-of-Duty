"""Blender P320 action authoring. Called by build.py, not at runtime.
Wrist trajectories and every finger/ thumb channel are Blender actions. Shared
arm skins are appended for DCC review; runtime reuses the game's same skins.
"""
import copy
import json
import math
import bpy
from mathutils import Vector, Quaternion, Matrix
from reload_motion import free_fall, steady_wrists
from review_hands import author_review_hands, eq

C=Matrix(((1,0,0),(0,0,-1),(0,1,0)))
CI=C.inverted()

def xyz(v):return C@Vector(v)
def quat(q):return (C@q.to_matrix()@CI).to_quaternion()

def author_actions(root,asset,rig,parts,mag,spare,slide,barrel,trigger,catch,round_live):
    scene=bpy.context.scene
    ref=json.loads((root/'src/weapons/authored/p320-full-size/hand-reference.json').read_text())
    controls=[];hand_controls={}
    def control(name):
        o=bpy.data.objects.new(name,None);asset.objects.link(o);o.parent=rig
        o.rotation_mode='QUATERNION';o.empty_display_size=.004
        controls.append(o);return o
    for side,prefix in [('left','L'),('right','R')]:
        values={'wrist':control('hand_'+prefix)}
        for i in range(4):
            values[f'finger_{i}_root']=control(f'{prefix}_finger_{i}_root')
            for j in range(3):values[f'finger_{i}_{j}']=control(f'{prefix}_finger_{i}_{j}')
        for name in ('thumb_base','thumb_0','thumb_1'):values[name]=control(prefix+'_'+name)
        hand_controls[side]=values
    all_parts=parts+controls
    bpy.context.view_layer.update()
    rest={o.name:(o.location.copy(),o.rotation_euler.copy(),o.scale.copy()) for o in parts}
    clips={}
    def key(o,f,loc=(0,0,0),rot=(0,0,0),scale=1):
        base=rest[o.name];o.location=base[0]+Vector(loc)
        o.rotation_euler=Vector(base[1])+Vector(tuple(math.radians(v) for v in rot));o.scale=(scale,)*3
        for p in ('location','rotation_euler','scale'):o.keyframe_insert(p,frame=f,group=o.name)
    def pose(side,f,pos=None,q=None,p=None):
        data=ref['sides'][side];cs=hand_controls[side]
        pos=pos if pos is not None else ref['grips'][side]['pos']
        q=q if q is not None else Quaternion((data['quaternion'][3],*data['quaternion'][:3]))
        p=p if p is not None else data['grip']
        wrist=cs['wrist'];wrist.location=xyz(pos);wrist.rotation_quaternion=quat(q)
        wrist.keyframe_insert('location',frame=f);wrist.keyframe_insert('rotation_quaternion',frame=f)
        for i in range(4):
            o=cs[f'finger_{i}_root'];o.rotation_quaternion=quat(eq((0,p['fingerSpread'][i],0)));o.keyframe_insert('rotation_quaternion',frame=f)
            for j in range(3):
                o=cs[f'finger_{i}_{j}'];o.rotation_quaternion=quat(eq((-p['fingers'][i][j],0,0)));o.keyframe_insert('rotation_quaternion',frame=f)
        o=cs['thumb_base'];o.rotation_quaternion=quat(eq(p['thumbBase']))
        o.keyframe_insert('rotation_quaternion',frame=f)
        for j in range(2):
            o=cs[f'thumb_{j}'];o.rotation_quaternion=quat(eq((-p['thumb'][j],0,0)));o.keyframe_insert('rotation_quaternion',frame=f)
    def begin(name,end):
        clips[name]={'frames':[0,end],'duration':end/60,'events':[]}
        for o in all_parts:
            o.animation_data_create();o.animation_data.action=None
            for t in o.animation_data.nla_tracks:t.mute=True
            o.animation_data.action=bpy.data.actions.new(name+' | '+o.name)
        for o in parts:
            key(o,0,scale=0 if o==spare else 1);key(o,end,scale=0 if o==spare else 1)
        for side in ('left','right'):pose(side,0);pose(side,end)
    def finish(name,end):
        steady_wrists(cs['wrist'] for cs in hand_controls.values())
        for o in all_parts:
            ad=o.animation_data;action=ad.action
            for layer in action.layers:
                for strip in layer.strips:
                    for bag in strip.channelbags:
                        for curve in bag.fcurves:
                            for point in curve.keyframe_points:
                                point.interpolation='CONSTANT' if curve.data_path=='scale' else 'BEZIER'
                                point.handle_left_type='AUTO_CLAMPED';point.handle_right_type='AUTO_CLAMPED'
            track=ad.nla_tracks.new();track.name=name
            strip=track.strips.new(name,0,action);strip.action_frame_start=0;strip.action_frame_end=end
            strip.extrapolation='HOLD';strip.blend_type='REPLACE'
            ad.action=None;track.mute=True
    def relaxed(side):
        p=copy.deepcopy(ref['sides'][side]['grip'])
        p['fingers']=[[.15,.25,.18],[.20,.30,.20],[.25,.32,.24],[.32,.36,.27]]
        p['thumb']=[.12,.20]
        return p
    # Trigger finger is visibly indexed during handling rather than welded to blade.
    indexed,curled=ref['sides']['right']['indexed'],ref['sides']['right']['curled']
    loose=relaxed('left')
    def near_grip(*offset):return Vector(ref['grips']['left']['pos'])+Vector(offset)
    begin('Idle',0)  # single rest pose; procedural sway owns idle motion
    finish('Idle',0)
    for name,locked in [('Fire',False),('Last_Shot',True)]:
        begin(name,12)
        if locked:
            key(round_live,1,scale=0);key(round_live,12,scale=0)
        # Mechanism, trigger and finger only: the game's recoil springs kick the whole gun.
        for f,y in [(0,0),(2,-.027),(4,-.026),(7,-.027 if locked else 0),(12,-.027 if locked else 0)]:key(slide,f,(0,y,0))
        for f,y,a in [(0,0,0),(2,-.004,3.5),(4,-.004,3.5),(7,-.004 if locked else 0,3.5 if locked else 0),(12,-.004 if locked else 0,3.5 if locked else 0)]:key(barrel,f,(0,y,0),(a,0,0))
        for f,a in [(0,0),(1,-12),(4,-12),(8,0)]:key(trigger,f,rot=(a,0,0))
        p=copy.deepcopy(ref['sides']['right']['grip']);p['fingers'][0]=[a+.045 for a in p['fingers'][0]]
        pose('right',1,p=p);pose('right',4,p=p);pose('right',8)
        clips[name]['events']=[{'time':0,'event':'shot'},{'time':2/60,'event':'casing_eject'}]
        finish(name,12)
    def turned(q):return Quaternion((q[3],*q[:3]))
    def facing(finger,back):
        z=-Vector(finger).normalized();y=Vector(back);y=(y-z*y.dot(z)).normalized()
        return Matrix((y.cross(z),y,z)).transposed().to_quaternion()
    # A magazine leaves and enters along the raked grip.
    WELL=xyz((0,-1,.243)).normalized()
    # The magazine is carried in a wrapped hand, which rolls under the floorplate at the
    # well: the cupped palm catches and seats it clear of the firing hand.
    grab=(Vector(ref['magazine']['pos']),turned(ref['magazine']['quaternion']),ref['magazine']['pose'])
    cupped=relaxed('left');cupped['fingers']=[[.35,.55,.35],[.42,.62,.40],[.50,.66,.42],[.58,.70,.45]]
    finger=Vector((.32,.60,-.73)).normalized();back=Vector((-.70,-.68,-.24));back=(back-finger*back.dot(finger)).normalized()
    push=(Vector((0,-.085,.022))-finger*.084+back*.030,facing(finger,back),cupped)
    def mixed(a,b,t):
        if isinstance(a,dict):return {k:mixed(a[k],b[k],t) for k in b if k in a}
        if isinstance(a,(list,tuple)):return [mixed(x,y,t) for x,y in zip(a,b)]
        return a+(b-a)*t
    # Hand paths, magazines and finger changes are synchronized in the DCC.
    # Below the view both magazines remain discrete objects.
    for name,end,empty_reload in [('Reload_Tactical',168,False),('Reload_Empty',198,True)]:
        begin(name,end)
        # The pistol comes up with its well turned to the support hand, drifts between
        # contacts and is knocked by every one of them.
        if empty_reload:
            work=[(9,(.004,.004,.012),(4,-3,2)),(22,(-.036,-.030,.104),(27,25,16)),(28,(-.048,-.024,.090),(22,43,19)),(39,(-.038,-.030,.103),(28,31,17)),
                  (71,(-.034,-.028,.095),(24,28,15)),(104,(-.040,-.031,.104),(28,34,18)),(122,(-.038,-.029,.097),(26,32,17)),(128,(-.034,-.032,.120),(33,29,15)),
                  (137,(-.040,-.028,.097),(25,27,19)),(155,(-.043,-.030,.102),(26,22,23)),(161,(-.038,-.040,.094),(33,20,21)),(169,(-.028,-.022,.070),(20,14,14)),
                  (188,(.001,.002,-.004),(-1.4,-1,-.6))]
        else:
            work=[(9,(.004,.004,.012),(4,-3,2)),(22,(-.038,-.030,.104),(28,30,17)),(29,(-.036,-.030,.108),(29,28,16)),(34,(-.044,-.025,.088),(22,37,19)),
                  (45,(-.037,-.030,.103),(28,30,17)),(72,(-.034,-.028,.096),(25,28,15)),(101,(-.040,-.031,.104),(28,34,18)),(117,(-.038,-.029,.097),(26,32,17)),
                  (123,(-.034,-.032,.119),(33,29,15)),(132,(-.035,-.026,.090),(23,24,15)),(157,(.001,.002,-.004),(-1.4,-1,-.6))]
        for f,loc,rot in work:key(rig,f,loc,rot)
        def aside(f,offset):
            """An offset seen by the eye, in the raised pistol's space."""
            scene.frame_set(f)
            return rig.matrix_basis.to_3x3().inverted()@xyz(offset)
        # Released, below the view, back from the pouch, at the well's mouth and home.
        out,clear,fetched,mouth,home=(24,45,58,103,127) if empty_reload else (29,52,68,100,122)
        pouch=(-.13,-.27,.06)
        if empty_reload:
            for f,m in free_fall(rig,WELL,.105,xyz((0,-.035,.01)),-6,out,clear):
                loc,q,_=m.decompose();mag.location=loc;mag.rotation_euler=q.to_euler('XYZ',mag.rotation_euler);mag.scale=(float(f<clear),)*3
                for prop in ('location','rotation_euler','scale'):mag.keyframe_insert(prop,frame=f,group=mag.name)
        else:
            for f,loc,rot,s in [(out-2,(0,0,0),(0,0,0),1),(out+3,WELL*.030,(0,0,0),1),(out+11,WELL*.118,(4,-3,0),1),(clear,aside(clear,pouch),(26,-22,0),0)]:key(mag,f,loc,rot,s)
        key(mag,end-1,scale=0)
        for f,loc,rot,s in [(fetched,aside(fetched,pouch),(-8,-26,0),1),((fetched+mouth)//2,aside((fetched+mouth)//2,(-.050,-.120,.02)),(6,-14,-6),1),(mouth,WELL*.112+Vector((-.003,0,0)),(3,-3,0),1),
                            (home-13,WELL*.062,(0,0,0),1),(home-5,WELL*.034,(0,0,0),1),(home,WELL*-.0015,(0,0,0),1),(home+3,(0,0,0),(0,0,0),1),(end-1,(0,0,0),(0,0,0),1)]:key(spare,f,loc,rot,s)
        # Final frame atomically exchanges meshes; end-1 is not double visible.
        key(spare,end,scale=0);key(mag,end)
        # Keep the right thumb in its normal grip for the entire reload.
        # Only the trigger finger changes pose; no magazine-release gesture.
        # Lift the still-curled index before extending it above the rearward pad.
        for f in [4,end-10]:pose('right',f,p=curled)
        for f in [12,40,80,120,end-20]:pose('right',f,p=indexed)
        carried=[]
        def ride(part,first,last,wrapped):
            """Follow the evaluated part every frame, `wrapped` going from the flat palm (0) to the carry (1)."""
            held=[f for f in range(first,last+1) if wrapped(f)==1];carried.append([held[0]/60,held[-1]/60,part.name])
            for f in range(first,last+1):
                scene.frame_set(f)
                m=CI.to_4x4()@Matrix.LocRotScale(part.location,part.rotation_euler.to_quaternion(),None)@C.to_4x4()
                t=wrapped(f);pose('left',f,m@push[0].lerp(grab[0],t),m.to_quaternion()@push[1].slerp(grab[1],t),mixed(push[2],grab[2],t))
        def blend(first,last):return lambda f:(lambda u:u*u*(3-2*u))(max(0,min(1,(f-first)/(last-first))))
        grip=turned(ref['sides']['left']['quaternion']);below=grip.slerp(push[1],.6)
        # Peel away outboard before opening the fingers beside the compact laser seat.
        pose('left',2);pose('left',7,near_grip(-.030,-.022,.004))
        if empty_reload:
            pose('left',17,near_grip(-.070,-.120,.040),below,cupped)
            pose('left',39,CI@(WELL*.10+aside(39,pouch))+grab[0],grab[1],loose)
        else:
            pose('left',16,near_grip(-.045,-.095,.020),below,cupped)
            pose('left',23,push[0]+Vector((0,-.036,.009)),push[1],cupped)
            ride(mag,out,clear,blend(out+4,out+14))
        ride(spare,fetched,home+4,lambda f:1-blend(home-20,home-4)(f))
        pose('left',home+9,push[0]+Vector((-.020,-.036,.010)),push[1],cupped)
        back=home+22 if empty_reload else end-13
        pose('left',back-9,near_grip(-.045,-.060,.012),below,cupped)
        if empty_reload:
            key(round_live,0,scale=0);key(round_live,end-1,scale=0);key(round_live,end)
            for f in (back,162):pose('left',f,p=ref['sides']['left']['release'])
            pose('left',174)
            for f,y in [(0,-.027),(157,-.027),(160,0),(end,0)]:key(slide,f,(0,y,0))
            for f,y,a in [(0,-.004,3.5),(157,-.004,3.5),(160,0,0),(end,0,0)]:key(barrel,f,(0,y,0),(a,0,0))
            key(catch,150)
            for f in (157,161):key(catch,f,rot=(0,-8,0))
            key(catch,170)
        else:pose('left',back)
        clips[name]['contactWindows']=carried
        clips[name]['events']=[{'time':out/60,'event':'magazine_out'},{'time':home/60,'event':'magazine_in'}]
        if empty_reload:clips[name]['events'].append({'time':160/60,'event':'bolt_forward'})
        finish(name,end)
    begin('Inspect',372)
    for f,loc,rot in [
        (6,(0,-.010,-.010),(-4,0,2)),
        (17,(.039,-.068,.080),(10,5,46)),
        (30,(.046,-.087,.136),(20,7,79)),
        (53,(.037,-.081,.104),(14,6,77)),
        (179,(.031,-.080,.102),(13,8,78)),
        (203,(.009,-.094,.112),(6,4,83)),
        (222,(.008,-.081,.115),(35,-20,63)),
        (235,(.007,-.083,.111),(76,-48,-10)),
        (248,(.014,-.073,.100),(93,-49,-42)),
        (278,(.023,-.067,.097),(78,-41,-28)),
        (301,(.022,-.057,.089),(66,-33,-18)),
        (321,(.025,-.045,.076),(43,1,27)),
        (340,(.012,-.013,.005),(9,-2,7)),
        (366,(0,0,0),(0,0,0)),
    ]:key(rig,f,loc,rot)

    # Leave the grip outboard before the turn. While detached, key the wrist in
    # ready space so it drops below view instead of orbiting with the slide.
    left=ref['sides']['left']
    lq=Quaternion((left['quaternion'][3],*left['quaternion'][:3]))
    C4,CI4=C.to_4x4(),CI.to_4x4()
    pose('left',5,near_grip(-.023,-.009,.007))
    for f,pos,p in [
        (12,near_grip(-.068,-.042,.025),left['grip']),
        (23,(-.148,-.197,.117),loose),
        *((f,(-.142,-.246,.101),loose) for f in (38,179,222,235,248,278,301)),
        (321,(-.127,-.229,.104),loose),
        (338,(-.105,-.128,.097),loose),
    ]:
        scene.frame_set(f)
        unrotate=CI4@rig.matrix_basis.inverted()@C4
        pose('left',f,unrotate@Vector(pos),unrotate.to_quaternion()@lq,p)
    pose('left',351,near_grip(-.028,-.015,.011))
    pose('left',365)
    finish('Inspect',372)
    for name,end,drawing in [('Draw',30,True),('Holster',24,False)]:
        begin(name,end)
        for f,k in ([(0,1),(8,.76),(21,.04),(30,0)] if drawing else [(0,0),(7,.08),(18,.80),(24,1)]):
            key(rig,f,(.045*k,-.08*k,-.22*k),(38*k,-12*k,12*k))
            pos=near_grip(-.065*k,-.075*k,.02*k)
            pose('left',f,pos,p=relaxed('left') if k>.2 else None)
            pose('right',f,p=indexed if k>.2 else None)
        pose('right',15 if drawing else 12,p=curled)
        finish(name,end)

    # Shared review skins are baked from these controls, never exported.
    hands=author_review_hands(root,rig,hand_controls,all_parts,clips,basis=C,label='P320')
    return clips,controls,hands
