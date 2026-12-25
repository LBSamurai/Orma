"""Posture estimation for the Go2 Sport controller."""
import time, math
from collections import deque
from manual import Manual, SPORT
ACTIONS={'up':(1004,'down','up'), 'down':(1005,'up','down')}

def stance(q,r):
    if max(abs(r[0]),abs(r[1]))>10 or max(abs(x) for x in q[::3])>.65:return 'unknown'
    knees=q[2::3]
    if all(-2.32<x<-.60 for x in knees):return 'up'
    if all(-3.05<x<-2.4 for x in knees):return 'down'
    return 'unknown'

class Posture(Manual):
    def __init__(self,emit,stop,clock=time.monotonic):
        self.emit=emit
        self.stop=stop
        self.clock=clock
        self.samples=deque(maxlen=80)
        self.active=None
        self.expected=None
        self.sent=False
        self.bus=None
        self.cooldown=0
        self.uncertain=False
        self.reason='waiting'
        self.expires=0
        self.init_manual()
    def add(self,v):
        self.measure=v;self.low_time=self.clock()
        q,r=v.get('q'),v.get('rpy')
        if (not q or len(q)!=12 or not r or len(r)!=3 or
            not all(type(x) in (float,int) and math.isfinite(x) for x in q+r)):
            self.samples.clear()
            self.reason='invalid'
            return
        now=self.clock()
        # Check every measurement before decimation. A short excursion also
        # invalidates the previous stable window.
        pose=stance(q,r)
        if pose=='unknown':
            self.samples.clear()
            self.reason='tilt' if max(abs(r[0]),abs(r[1]))>10 else 'unstable'
            return
        if self.samples:
            stamp,old,angles,soc=self.samples[-1]
            if (now-stamp>1.25 or stance(old,angles)!=pose or
                (pose=='down' and (v.get('soc') or 0)<20<=(soc or 0) and now-stamp<.07) or
                any(max(abs(a-b) for a,b in zip(prev,q))>.10 or
                    max(abs(a-b) for a,b in zip(tilt[:2],r[:2]))>2 for _,prev,tilt,_ in self.samples)):
                self.samples.clear()
            elif now-stamp<.07:
                # Retain the newest battery reading without counting an extra observation.
                self.samples[-1]=(stamp,old,angles,v.get('soc'))
                return
        self.reason='waiting'
        self.samples.append((now,q,r,v.get('soc')))
        # Six observations even when the low-state channel drops to 1 Hz.
        while len(self.samples)>6 and now-self.samples[0][0]>1.55:self.samples.popleft()
    def state(self):
        a=self.samples
        if len(a)<6 or self.clock()-a[-1][0]>1.25 or a[-1][0]-a[0][0]<.68:return 'unknown'
        return stance(a[-1][1],a[-1][2])
    def allowed(self,action):
        return bool(action in ACTIONS and ACTIONS[action][0] not in self.unsupported and self.bus and not self.uncertain and
            not self.stop.is_set() and self.clock()>=self.cooldown and
            (self.clock()-self.motion_time>1.25 or self.motion_ready()) and
            self.state()==ACTIONS[action][1] and
            (action!='up' or (self.samples[-1][3] or 0)>=20))
    def info(self):
        pose=self.state()
        reason=None
        if pose=='unknown':reason=self.reason
        elif self.clock()<self.cooldown:reason='cooldown'
        elif pose=='down':
            soc=self.samples[-1][3]
            if soc is None:reason='noBattery'
            elif soc<20:reason='lowBattery'
        return dict(posture=pose,reason=reason,canUp=not self.active and self.allowed('up'),
                    canDown=not self.active and self.allowed('down'),busy=bool(self.active),locked=self.uncertain,
                    driveLidar=self.lidar_ready(),
                    canPrepareDrive=not self.active and self.can_prepare_drive(),
                    unsupported=sorted(self.unsupported),commands=self.permissions())
