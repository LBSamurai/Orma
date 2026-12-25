"""Fixed Sport requests. No user-provided topic, API number or parameter."""
import asyncio
import json
import math
import secrets
from pathlib import Path

SPORT='rt/api/sport/request'
SPORT_STATE='rt/lf/sportmodestate'
CATALOG={c['key']:c for c in json.loads(Path(__file__).with_name('commands.json').read_text())}
REFUSALS={-1,3203,4101,4202,4205,4206,401001,401003}
# One fixed Move vector per hold. Never ramp up or retry a stalled command.
# The lateral and yaw magnitudes match the Unitree Go2 SportClient example.
# Back and diagonals are local choices, not calibrated firmware thresholds.
DIRECTIONS={'forward':(.20,0.,0.),'back':(-.25,0.,0.),'left':(0.,.30,0.),
            'right':(0.,-.30,0.),'turnL':(0.,0.,.50),'turnR':(0.,0.,-.50),
            'forwardL':(.20,.20,0.),'forwardR':(.20,-.20,0.),
            'backL':(-.20,.20,0.),'backR':(-.20,-.20,0.)}
MOVE_INTERVAL=1/30
MOTION_TIMEOUT=1.25
MIN_PLANAR=.05
MIN_YAW=.08
KEY_HOLDS={'walk:'+direction:direction for direction in DIRECTIONS}
EXIT_CODES={2044:2011,2046:2008,2047:2009,2048:2007,2049:2010,
            2050:2017,2051:2016,2056:2019,2059:2021}
STANDING={0,100,1002,1013,1015,1016,1017,1091,2007,2010,2016}
# No joystick drive in acrobatic, running, follow, passive, or ambiguous modes.
DRIVABLE={100,2007,2010}
assert len(CATALOG)==62 and len({c['id'] for c in CATALOG.values()})==44

def code_for(data):
    code=data.get('error_code')
    if type(data.get('mode')) is int and data['mode']==0 and type(code) is int:return code

def identity(uid,api):
    return {'id':uid,'api_id':api}

def status_of(reply,uid,api):
    header=reply['data']['header']
    ident=header['identity']
    if any(type(ident.get(k))!=int or ident[k]!=v for k,v in identity(uid,api).items()):return None
    status=header['status']['code']
    return status if type(status)==int else None

def read_value(data,api):
    # Only the two typed values can leave the connector. Never relay raw device strings.
    val=data.get('data')
    if type(val)==str:
        try:val=json.loads(val)
        except ValueError:return None
    if isinstance(val,dict):val=val.get('data')
    if api==2055 and type(val)==bool:return val
    if api==1026 and type(val)==int and val in (-1,1):return val
    return None

class Manual:
    def init_manual(self):
        self.task=None
        self.motion={}
        self.motion_time=self.low_time=self.health_time=self.cloud_time=-math.inf
        self.measure={}
        self.lidar_ok=False
        self.drive_armed=False
        self.preparing=False
        self.drive_stopped_at=None
        self.released=asyncio.Event()
        self.held=None
        self.keep_until=0
        self.last_stop=-math.inf
        self.authorizing=False
        self.drive_sent=False
        self.reply_ms=None
        self.unsupported=set()

    def motion_sample(self,data):
        self.motion_time=self.clock()
        self.motion=data
        # A queued Move has no acknowledgement. Require successive fresh
        # velocity samples, never body tilt or the mode number alone.
        if self.active!='drive' or not self.drive_sent or not self.held:return
        # A late sample must not revive an expired hold between two pulses.
        if self.motion_time-self.motion_seen_at>=MOTION_TIMEOUT:return
        velocity,yaw=data.get('velocity'),data.get('yaw')
        if velocity is None or yaw is None:
            self.previous_motion=False
            return
        turn=DIRECTIONS[self.held][2]
        # Planar speed is a magnitude. It does not attest travel direction.
        speed=abs(yaw) if turn else math.hypot(*velocity[:2])
        self.motion_peak=max(self.motion_peak or 0.,speed)
        self.motion_samples+=1
        moving=(speed>=MIN_YAW and yaw*turn>0) if turn else speed>=MIN_PLANAR
        if moving and self.previous_motion:
            self.motion_seen_at=self.motion_time
            self.motion_observed=True
        self.previous_motion=moving

    def motion_ready(self):
        v=self.motion.get('velocity')
        yaw=self.motion.get('yaw')
        return (self.clock()-self.motion_time<1.25 and v is not None and
                math.hypot(*v[:2])<.08 and yaw is not None and abs(yaw)<.15)

    def lidar_ready(self):
        return self.lidar_ok and self.clock()-self.health_time<3 and self.clock()-self.cloud_time<1

    def available(self,key):
        row=CATALOG.get(key)
        if not row or not self.bus or self.stop.is_set():return False
        if key=='stopmove':return True
        if row['id'] in self.unsupported:return False
        if self.uncertain:return False
        # Only the same armed drive can continue without the general cooldown.
        # Require new measurements after the acknowledged StopMove, then run
        # all normal checks including stationary velocity and stable posture.
        if key=='drive' and self.drive_armed and self.drive_stopped_at is not None:
            if min(self.low_time,self.motion_time)<=self.drive_stopped_at:return False
        elif self.clock()<self.cooldown:return False
        if key in ('up','down'):return self.allowed(key)
        if self.clock()-self.low_time>1.25:return False
        gate=row['gate']
        if gate=='read':return True
        if not self.measure.get('q') or not self.measure.get('rpy'):return False
        if gate=='setting':return self.state() in ('up','down')
        if not self.motion_ready():return False
        code=code_for(self.motion)
        if code is None:return False
        if gate=='exit':return code==EXIT_CODES[row['id']]
        if (self.measure.get('soc') or 0)<20:return False
        if gate=='ground':return self.state()=='down' and code in (0,1001,1004)
        if gate=='sit':return code==1007 and abs(self.measure['rpy'][0])<10 and abs(self.measure['rpy'][1])<45
        if self.state()!='up' or code not in STANDING:return False
        if gate=='pose':return code in (1013,1091)
        if gate in ('lidar','drive','dynamic') and not self.lidar_ready():return False
        if gate=='drive':
            return (code in DRIVABLE and self.clock()-self.low_time<.5 and
                    self.clock()-self.motion_time<.5)
        if gate=='dynamic':
            temp=self.measure.get('motor')
            temperatures=self.measure.get('temps') or []
            return (code in (100,1002,2010) and self.measure['soc']>=40 and
                    len(temperatures)==12 and all(t is not None for t in temperatures) and
                    temp is not None and temp<60 and max(map(abs,self.measure['rpy'][:2]))<5)
        return True

    def permissions(self):
        return [k for k in CATALOG if (not self.active or k=='stopmove') and self.available(k)]

    def can_prepare_drive(self):
        # A separate permission, never sufficient for a Move packet.
        return (not self.drive_armed and code_for(self.motion)==1002 and self.available('free')
                and CATALOG['drive']['id'] not in self.unsupported and self.lidar_ready()
                and self.clock()-self.low_time<.5 and self.clock()-self.motion_time<.5)

    def prepare_drive(self,age):
        if self.active or not 0<=age<.5 or not self.can_prepare_drive():
            self.event('drive','blocked',driveArmed=False)
            return
        self.drive_input('disarm',0)
        self.released.clear()
        self.preparing=True
        self.active='free';self.sent=False;self.reply_ms=None
        self.expires=self.clock()+.5-age
        self.event('drive','sending',preparing=True)
        self.task=asyncio.create_task(self.prepare_free_walk())

    async def prepare_free_walk(self):
        result='blocked';detail={}
        try:
            if self.released.is_set() or not self.can_prepare_drive() or self.clock()>=self.expires:return
            status,_=await self.rpc(CATALOG['free'])
            if not self.sent:return
            result='unknown'
            if status is None:return
            if status!=0:
                if status==3203:self.unsupported.add(CATALOG['free']['id'])
                if -999999<=status<=999999:detail['code']=status
                if status in REFUSALS:result='rejected'
                return
            # Acknowledging FreeWalk is not proof of a gait change. Rebuild
            # the stable posture window and require a subsequent Sport report.
            after=self.clock()
            self.samples.clear()
            result='notReady'
            # LowState may arrive at 1 Hz. Allow six new observations while
            # passively waiting, with no retry and no Move. The final gate
            # below still requires both readings to be younger than 500 ms.
            for _ in range(188):
                if self.released.is_set() or self.stop.is_set():
                    result='cancel';return
                if (self.clock()-after>=7.5 or self.clock()-self.low_time>=1.25
                        or self.clock()-self.motion_time>=1.25 or not self.lidar_ready()
                        or (self.measure.get('soc') or 0)<20 or not self.measure.get('q')
                        or not self.measure.get('rpy') or max(map(abs,self.measure['rpy'][:2]))>10
                        or code_for(self.motion) not in (1002,100)):return
                if min(self.low_time,self.motion_time)>after and self.available('drive'):
                    self.drive_armed=True
                    result='armed';return
                try:await asyncio.wait_for(self.released.wait(),.04)
                except asyncio.TimeoutError:pass
        except Exception:
            result='unknown' if self.sent else 'blocked'
        finally:
            if self.task is asyncio.current_task():
                self.preparing=False
                self.finish('drive',result,detail)

    def drive_fault(self):
        now=self.clock()
        if now>=self.keep_until:return 'heartbeat'
        if now-self.low_time>=.5 or now-self.motion_time>=.5:return 'telemetry'
        if not self.lidar_ready():return 'lidar'
        if (self.measure.get('soc') or 0)<20:return 'battery'
        if not self.measure.get('q') or not self.measure.get('rpy'):return 'telemetry'
        if max(map(abs,self.measure['rpy'][:2]))>=12:return 'tilt'
        if code_for(self.motion) not in DRIVABLE|{1005}:return 'gait'
        if self.motion.get('velocity') is None or self.motion.get('yaw') is None:return 'telemetry'
        if now-self.motion_seen_at>=MOTION_TIMEOUT:return 'noMotion'

    def drive_ready(self):
        return (self.drive_armed and self.held in DIRECTIONS and self.clock()<self.expires
                and not self.uncertain and not self.stop.is_set() and not self.drive_fault())

    def event(self,key,result,**extra):
        self.emit('action',direction=key,result=result,locked=self.uncertain,**extra)

    def drive_input(self,key,age):
        now=self.clock()
        if key in ('release','disarm'):
            if key=='disarm':
                self.drive_armed=False
                self.drive_stopped_at=None
            self.held=None;self.released.set()
            return
        if key=='keep':
            if self.held and 0<=age<.15 and now<self.keep_until:self.keep_until=now+.2-age
            return
        continuous=key in KEY_HOLDS
        if continuous:key=KEY_HOLDS[key]
        if key not in DIRECTIONS or self.active:return
        if not 0<=age<.15 or not self.drive_armed or not self.available('drive'):
            self.event('drive','blocked')
            return
        # Only native-verified holds (keys or the two mouse turns) renew past 600 ms.
        # Every movement still needs a fresh heartbeat within 200 ms.
        self.released.clear()
        self.motion_seen_at=now
        self.previous_motion=self.motion_observed=False
        self.motion_samples=0
        self.motion_peak=None
        self.held=key;self.keep_until=now+.2-age
        self.expires=math.inf if continuous else now+.6-age
        self.active='drive';self.sent=False;self.drive_sent=False
        self.reply_ms=None
        self.task=asyncio.create_task(self.jog())

    def packet(self,api,params,priority):
        uid=secrets.randbelow(2147483645)+1
        header={'identity':identity(uid,api)}
        if priority:header['policy']={'priority':1}
        self.expected={'type':'req','topic':SPORT,'data':{'header':header,'parameter':json.dumps(params)}}
        self.authorizing=True
        return uid

    def authorize_packet(self,frame):
        if not self.authorizing or not self.expected or not self.active:return False
        api=self.expected['data']['header']['identity']['api_id']
        if self.preparing and (self.active!='free' or api!=CATALOG['free']['id']
                or self.released.is_set() or not self.can_prepare_drive()):return False
        if api==1008:
            if self.active!='drive' or not self.drive_ready():return False
        elif api==1003:
            if self.active not in ('drive','stopmove'):return False
        elif (self.sent or not self.available(self.active) or self.clock()>=self.expires
              or self.clock()-self.low_time>.35):return False
        try:ok=isinstance(frame,str) and json.loads(frame)==self.expected
        except ValueError:return False
        if ok:self.sent=True;self.authorizing=False
        return ok

    def pulse(self,api,params):
        self.packet(api,params,api==1003)
        try:
            self.bus.publish_without_callback(SPORT,self.expected['data'],msg_type='req')
            if self.authorizing:raise PermissionError()
        finally:self.expected=None;self.authorizing=False

    def shutdown(self):
        self.drive_input('disarm',0)
        if self.active=='drive' and self.drive_sent and self.bus:
            try:self.pulse(1003,{})
            except Exception:pass
            self.drive_sent=False

    async def rpc(self,row):
        api=row['id'];params=row['params']
        priority=api in (1001,1003)
        uid=self.packet(api,params,priority)
        options=dict(id=uid,api_id=api,parameter=params)
        if priority:options['priority']=1
        try:
            started=self.clock()
            self.reply_ms=None
            reply=await self.bus.publish_request_new(SPORT,options,timeout=row['seconds'])
            if self.authorizing:return None,{}
            status=status_of(reply,uid,api)
            if status is not None:self.reply_ms=round(1000*(self.clock()-started))
            return status,reply['data']
        finally:
            # StopMove may already own the channel after a cancellation.
            if self.task is asyncio.current_task():self.expected=None;self.authorizing=False

    async def jog(self):
        result='blocked';detail={}
        direction=self.held
        pulses=0
        try:
            while self.drive_ready():
                self.drive_sent=True
                vector=DIRECTIONS[direction]
                self.pulse(1008,dict(zip('xyz',vector)))
                pulses+=1
                if pulses==1:
                    target=abs(vector[2]) or math.hypot(*vector[:2])
                    detail.update(moveKey=direction,moveTarget=target)
                    self.event('drive','sending',**detail)
                try:await asyncio.wait_for(self.released.wait(),MOVE_INTERVAL)
                except asyncio.TimeoutError:pass
            # Missing heartbeat, loss of telemetry or incompatible state.
            # A normal key release and the end of a short pulse stay armed.
            if self.held and self.clock()<self.expires:
                detail['driveFault']=self.drive_fault() or 'interrupted'
                self.drive_armed=False
            # Stop sampling the hold before the (possibly slow) StopMove reply.
            self.held=None
            if self.drive_sent and not self.stop.is_set():
                status,_=await self.rpc(CATALOG['stopmove'])
                result='stopped' if status==0 else 'unknown'
        except Exception:
            if self.drive_sent:
                try:self.pulse(1003,{})
                except Exception:pass
                result='unknown'
        finally:
            if self.task is asyncio.current_task():
                if pulses:
                    detail.update(moveCount=pulses,moveSamples=self.motion_samples,
                                  movePeak=self.motion_peak,moveObserved=self.motion_observed)
                self.drive_sent=False;self.held=None
                self.finish('drive',result,detail)

    def request(self,key,ts):
        now=self.clock()
        if key=='stopmove':
            if self.active=='stopmove':return
            if not self.active and now-self.last_stop<.35:
                self.event(key,'blocked');return
            if not self.available(key) or not 0<=now-ts<=1.5:
                self.emit('halt',result='blocked');return
            self.last_stop=now
            if self.active:
                if self.sent and self.active!='drive':self.uncertain=True
                if self.task:self.task.cancel()
                self.preparing=False
                self.expected=None;self.authorizing=False;self.drive_sent=False
        elif self.active:return
        if not self.available(key) or not 0<=now-ts<=1.5:
            self.event(key,'blocked');return
        self.drive_input('disarm',0)
        if key=='drive':
            self.drive_armed=True
            self.event(key,'armed')
            return
        self.active=key;self.expires=ts+1.5;self.sent=False
        self.event(key,'sending')
        self.task=asyncio.create_task(self.perform(key))

    def finish(self,key,result,detail):
        self.expected=None;self.authorizing=False
        if result=='unknown':self.uncertain=True;self.drive_armed=False
        if key=='drive':
            detail['driveArmed']=self.drive_armed
            if result=='stopped' and self.drive_armed:self.drive_stopped_at=self.clock()
        self.active=None;self.task=None
        if result!='armed' and (key!='drive' or self.sent):
            self.cooldown=self.clock()+(0 if CATALOG[key]['gate']=='read' else 2)
        if self.sent and self.reply_ms is not None:detail['replyMs']=self.reply_ms
        if not self.stop.is_set():self.event(key,result,**detail)

    async def perform(self,key):
        row=CATALOG[key]
        result='blocked';detail={}
        try:
            if key!='stopmove':
                deadline=min(self.expires,self.clock()+1.25)
                while self.available(key) and self.clock()-self.low_time>.32 and self.clock()<deadline:
                    await asyncio.sleep(.035)
                if not self.available(key) or self.clock()>=deadline or self.clock()-self.low_time>.35:return
            status,data=await self.rpc(row)
            result='unknown'
            if not self.sent or status is None:return
            if status!=0:
                if status==3203:self.unsupported.add(row['id'])
                if -999999<=status<=999999:detail['code']=status
                if status in REFUSALS and key!='stopmove':result='rejected'
                return
            if row['gate']=='read':
                value=read_value(data,row['id'])
                if value is not None:detail['value']=value
                result='read';return
            if key=='stopmove':result='stopped';return
            # Only posture changes have an independent end-position check.
            self.samples.clear()
            if key not in ('up','down','rise','sit','recover'):
                if row['id'] in (1030,2041,2043):await asyncio.sleep(4)
                result='accepted';return
            after=self.clock()
            for _ in range(84):
                if self.stop.is_set():return
                if key=='sit':
                    if self.motion_time>after and code_for(self.motion)==1007 and self.motion_ready():
                        result='seated';return
                elif self.state()==('down' if key=='down' else 'up'):
                    result='down' if key=='down' else 'up';return
                await asyncio.sleep(.1)
        except (Exception,asyncio.CancelledError):
            result='unknown' if self.sent else 'blocked'
        finally:
            if self.task is asyncio.current_task():
                if row['gate']=='read' and result=='unknown':result='unavailable'
                self.finish(key,result,detail)
