"""Blender P320 action authoring. Called by build.py, not at runtime.
Wrist trajectories and every finger/ thumb channel are Blender actions. Shared
arm skins are appended for DCC review; runtime reuses the game's same skins.
"""
import copy
import json
import math
import bpy
from mathutils import Vector, Matrix
from review_hands import turn
from weapon_kit.actions import C, Actions

CI=C.inverted()

class FrameActions(Actions):
    """Times are 60 Hz frames. Part offsets are Blender-space metres and Euler degrees."""
    fps=1
    def rest_pose(self,part):return part.location.copy(),Vector(part.rotation_euler)
    def key(self,o,time,loc=(0,0,0),rot=(0,0,0),scale=1):
        location,rotation=self.rest[o.name]
        o.location=location+Vector(loc);o.rotation_euler=rotation+Vector([math.radians(v) for v in rot]);o.scale=(scale,)*3
        for prop in ('location','rotation_euler','scale'):o.keyframe_insert(prop,frame=time,group=o.name)
    def begin(self,name,duration):
        super().begin(name,duration);self.clips[name]['duration']=duration/60


def author_actions(root,asset,rig,parts,mag,spare,slide,barrel,trigger,catch,round_live):
    scene=bpy.context.scene
    ref=json.loads((root/'src/weapons/authored/p320-full-size/hand-reference.json').read_text())
    kit=FrameActions(asset,rig,parts,ref,hidden=(spare,));key,pose,clips=kit.key,kit.pose,kit.clips
    begin,finish,relaxed=kit.begin,kit.finish,kit.relaxed
    bpy.context.view_layer.update()
    # Trigger finger is visibly indexed during handling rather than welded to blade.
    indexed,curled=ref['sides']['right']['indexed'],ref['sides']['right']['curled']
    def near_grip(*offset):return Vector(ref['grips']['left']['pos'])+Vector(offset)
    begin('Idle',0)  # single rest pose; procedural sway owns idle motion
    finish('Idle')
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
        finish(name)
    # Hand paths, magazines and finger changes are synchronized in the DCC.
    # At the below-frame handoff both magazines remain discrete objects.
    for name,end,empty_reload in [('Reload_Tactical',144,False),('Reload_Empty',162,True)]:
        begin(name,end)
        for f,loc,rot in [(15,(.008,-.016,.003),(10,-18,5)),(32,(.014,-.024,.009),(12,-22,7)),(75,(.012,-.023,.008),(12,-22,7)),(108,(.010,-.017,.003),(8,-15,5)),(end-12,(0,0,0),(0,0,0))]:key(rig,f,loc,rot)
        # Seated -> departing -> offscreen old magazine. Empty falls, tactical held.
        for f,loc,rot,s in [(18,(0,0,0),(0,0,0),1),(28,(0,-.005,-.022),(0,0,0),1),
                            (43,(-.012,-.030,-.16),(10,0,-8),1),(58,(-.03,-.055,-.31),(18,0,-16),1),
                            (60,(-.03,-.055,-.34),(18,0,-16),0),(end-1,(0,0,0),(0,0,0),0)]:key(mag,f,loc,rot,s)
        for f,loc,rot,s in [(58,(-.03,-.04,-.32),(-10,0,-10),0),(60,(-.03,-.04,-.29),(-10,0,-10),1),
                            (78,(-.016,-.025,-.16),(-8,0,-7),1),(94,(-.005,-.011,-.045),(-4,0,-2),1),
                            (103,(0,.0005,.003),(0,0,0),1),(107,(0,0,0),(0,0,0),1),(end-1,(0,0,0),(0,0,0),1)]:key(spare,f,loc,rot,s)
        # Final frame atomically exchanges meshes; end-1 is not double visible.
        key(spare,end,scale=0);key(mag,end)
        # Keep the right thumb in its normal grip for the entire reload.
        # Only the trigger finger changes pose; no magazine-release gesture.
        # Lift the still-curled index before extending it above the rearward pad.
        for f in [4,end-10]:pose('right',f,p=curled)
        for f in [10,20,27,38,65,100,end-20]:pose('right',f,p=indexed)
        # Support wrist wraps the magazine below its base, with fingers curling
        # around its body instead of an open hand following a floating magazine.
        magpose=copy.deepcopy(ref['magazine']['pose'])
        # Wrist rotations are genuine keyframed quaternions, not runtime offsets.
        mq=turn(ref['magazine'])
        # Peel away outboard before opening the fingers beside the compact laser seat.
        sequence=[(4,near_grip(-.030,-.015,0),None,ref['sides']['left']['grip']),
                  (10,near_grip(-.044,-.056,0),None,relaxed('left')),
                  (14,[-.085,-.130,.055],mq,relaxed('left')),
                  (19,[-.046,-.104,.042],mq,magpose),
                  (28,[-.046,-.126,.047],mq,magpose),
                  (43,[-.058,-.254,.072],mq,magpose),
                  (58,[-.076,-.40,.10],mq,magpose),
                  (61,[-.076,-.382,.087],mq,magpose),
                  (78,[-.062,-.254,.067],mq,magpose),
                  (94,[-.051,-.139,.053],mq,magpose),
                  (103,[-.046,-.091,.042],mq,magpose),
                  (109,[-.048,-.102,.048],mq,magpose),
                  (114 if empty_reload else end-18,near_grip(-.038,-.045,0),None,ref['sides']['left']['grip']),
                  (end-12,ref['grips']['left']['pos'],None,ref['sides']['left']['grip'])]
        if empty_reload:
            key(round_live,0,scale=0);key(round_live,end-1,scale=0);key(round_live,end)
            # Old mag falls without the support hand; hand retrieves the fresh one.
            sequence=[k for k in sequence if k[0] not in (14,19,28)]
            sequence += [(19,[-.090,-.16,.13],None,relaxed('left')),
                         (28,[-.090,-.27,.14],mq,relaxed('left')),
                         (120,ref['grips']['left']['pos'],None,ref['sides']['left']['release']),
                         (128,ref['grips']['left']['pos'],None,ref['sides']['left']['release']),
                         (138,ref['grips']['left']['pos'],None,ref['sides']['left']['grip'])]
            for f,y in [(0,-.027),(126,-.027),(129,0),(end,0)]:key(slide,f,(0,y,0))
            for f,y,a in [(0,-.004,3.5),(126,-.004,3.5),(129,0,0),(end,0,0)]:key(barrel,f,(0,y,0),(a,0,0))
            key(catch,125,rot=(0,0,0));key(catch,127,rot=(0,-8,0));key(catch,133)
        for f,pos,q,p in sorted(sequence,key=lambda t:t[0]):pose('left',f,pos,q,p)
        # Bake the retained/fresh magazine contact from the SAME authored part
        # transforms. Dense sampling preserves contact through curved wrist motion.
        for first,last,part in ([] if empty_reload else [(19,58,mag)])+[(61,109,spare)]:
            for f in range(first,last+1):
                scene.frame_set(f)
                pm=Matrix.LocRotScale(part.location,part.rotation_euler.to_quaternion(),Vector((1,1,1)))
                gm=CI.to_4x4()@pm@C.to_4x4()
                pos=gm@Vector(ref['magazine']['pos']);q=gm.to_quaternion()@mq
                pose('left',f,pos,q,magpose)
        clips[name]['events']=[{'time':0,'event':'start'},{'time':28/60,'event':'magout'},{'time':103/60,'event':'magin'}]
        if empty_reload:clips[name]['events'].append({'time':129/60,'event':'boltrelease'})
        clips[name]['events'].append({'time':end/60-.0001,'event':'end'})
        finish(name)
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
    lq=turn(left)
    C4,CI4=C.to_4x4(),CI.to_4x4()
    loose=relaxed('left')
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
    clips['Inspect']['events']=[{'time':372/60-.0001,'event':'end'}];finish('Inspect')
    for name,end,drawing in [('Draw',30,True),('Holster',24,False)]:
        begin(name,end)
        for f,k in ([(0,1),(8,.76),(21,.04),(30,0)] if drawing else [(0,0),(7,.08),(18,.80),(24,1)]):
            key(rig,f,(.045*k,-.08*k,-.22*k),(38*k,-12*k,12*k))
            pos=near_grip(-.065*k,-.075*k,.02*k)
            pose('left',f,pos,p=relaxed('left') if k>.2 else None)
            pose('right',f,p=indexed if k>.2 else None)
        pose('right',15 if drawing else 12,p=curled)
        clips[name]['events']=[{'time':end/60-.0001,'event':'end'}];finish(name)

    kit.review(root,'P320')
    return clips,kit.controls
