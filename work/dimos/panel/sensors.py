"""Go2 PRO monitor. Private pipe. Data is ephemeral unless the user approves 3D capture."""
import os, sys, json, asyncio, logging, signal, base64, time, math, contextlib, resource
from pathlib import Path
from unittest.mock import patch
from collections import Counter
import getpass
import warnings
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(Path(__file__).resolve().parent))
from receiver import Receiver, CLOUD, ALT
from capture import Capture
from posture import Posture, SPORT
from manual import CATALOG, DIRECTIONS, KEY_HOLDS, SPORT_STATE
import account as auth
import battery as lb

STATE=lb.TOPIC
POSE="rt/utlidar/robot_pose"
SENSOR="rt/utlidar/switch"
HEALTH="rt/utlidar/lidar_state"
INFO=("rt/servicestate","rt/multiplestate",SPORT_STATE)
TOPICS=(STATE,POSE,CLOUD,HEALTH)
def accepted(frame):
    if lb.permitted(frame): return True
    if not isinstance(frame,str): return False
    try: m=json.loads(frame)
    except ValueError: return False
    if not isinstance(m,dict):return False
    if m==dict(type="msg",topic=SENSOR,data="on"):return True
    if m.get("type") in ("subscribe","unsubscribe"):
        return set(m)=={"type","topic"} and m["topic"] in TOPICS+(ALT,)+INFO
    if set(m)!={"type","topic","data"} or m['topic']!="": return False
    if m["type"]=="vid": return m["data"] in ("off","on")
    if m["type"]=="rtc_inner_req" and isinstance(m["data"],dict) and m["data"].get("req_type")=="rtt_probe_send_from_mechine":
        return len(frame)<4096 and all(isinstance(v,(int,str,float)) for v in m["data"].values())
    return m["type"]=="rtc_inner_req" and m["data"] in (
          {"req_type":"disable_traffic_saving","instruction":"on"},
          {"req_type":"disable_traffic_saving","instruction":"off"})

def validate():
    lb.validate_filter()
    for msg in [dict(type='msg',topic='rt/utlidar/switch',data='off'),
                dict(type='req',topic='rt/api/sport/request',data={}),
                dict(type='aud',topic='',data='on'),
                dict(type='subscribe',topic='rt/lowcmd')]:
        if accepted(json.dumps(msg)):raise RuntimeError('Filter')
def number(x,lo=-1e4,hi=1e4):
    return x if type(x) in (float,int) and lo<=x<=hi and math.isfinite(x) else None
def fields(x):
    return x if isinstance(x,dict) else {}
def vector(items,n):
    if type(items) is list and len(items)>=n and all(number(x)!=None for x in items[:n]):
        return items[:n]
def low(data):
    data=fields(data)
    imu=vector(fields(data.get("imu_state")).get("rpy"),3)
    raw=data.get("motor_state")
    motors=[fields(m) for m in raw[:12]] if type(raw) is list else []
    angles=vector([m.get("q") for m in motors],12)
    temps=[m.get("temperature") for m in motors if number(m.get("temperature"),1,150)!=None]
    return dict(soc=number(fields(data.get("bms_state")).get("soc"),0,100),
                voltage=number(data.get("power_v"),1,60),motor=max(temps,default=None),
                amps=number(data.get('power_a'),-200,200),
                feet=vector(data.get('foot_force'),4),
                temps=[number(m.get('temperature'),1,150) for m in motors],
                rpy=[round(math.degrees(x),2) for x in imu] if imu else None,q=angles)
def sport(data):
    data=fields(data)
    def integer(name):
        x=data.get(name)
        if type(x)==int and 0<=x<2**32:return x
    return dict(mode=integer('mode'),error_code=integer('error_code'),gait=integer('gait_type'),
                height=number(data.get('body_height'),-1,2),velocity=vector(data.get('velocity'),3),
                yaw=number(data.get('yaw_speed'),-20,20),feet=vector(data.get('foot_force'),4))
def position(data):
    pose=fields(fields(data).get("pose"))
    pos=vector([fields(pose.get("position")).get(c) for c in "xyz"],3)
    rot=vector([fields(pose.get("orientation")).get(c) for c in "xyzw"],4)
    if pos and rot and 0.8<sum(x*x for x in rot)<1.2:
        return pos+rot
def cloud_frame(data):
    import numpy as np
    raw=fields(data.get('data')).get('points')
    if raw is None:return
    pts=np.asarray(raw)
    if pts.ndim!=2 or pts.shape[1]!=3 or not len(pts) or pts.dtype.kind not in 'iuf':return
    pts=pts[np.isfinite(pts).all(axis=1)]
    if not len(pts) or np.any(np.abs(pts.astype(float))>1e5):return
    if len(pts)>52000: pts=pts[np.linspace(0,len(pts)-1,52000,dtype=int)]
    centre=pts.mean(axis=0).round(3)
    values=np.clip((pts-centre)*1000,-32767,32767).round().astype('<i2')
    return dict(xyz=base64.b64encode(values.tobytes()).decode('ascii'),
                n=len(pts),centre=centre.tolist(),resolution=number(data.get('resolution'),0.001,1))
def video_frame(frame):
    from PIL import Image
    from io import BytesIO
    width=min(960,frame.width);height=round(width*frame.height/frame.width)
    rgb=frame.reformat(width=width,height=height,format='rgb24').to_image()
    buff=BytesIO()
    rgb.save(buff,'JPEG',quality=78)
    return dict(jpeg=base64.b64encode(buff.getvalue()).decode('ascii'),w=width,h=height)
def authenticate(email,password,serial):
    with contextlib.closing(auth.UnitreeClient()) as client:
        client.login_email(email,password)
        d=auth.select_device(client.list_devices(),serial)
        if not d or not d.key:return None
        return d.key
class CloudRecovery:
    """Retry subscriptions only. Never power-cycle the sensor or repeat a command."""
    def __init__(self):
        self.attempt=0
        self.next_at=0.

    def due(self,now,last):
        if now-last<4:
            self.attempt=0
            self.next_at=0.
            return
        if now<self.next_at:return
        target=CLOUD if self.attempt%2==0 else ALT
        self.next_at=now+min(30,5*2**min(self.attempt,3))
        self.attempt+=1
        return target

class Monitor:
    def __init__(self,out,probe=False):
        self.out=out
        self.probe=probe
        self.stop=asyncio.Event()
        self.post=Posture(self.emit,self.stop)
        self.input_buffer=b''
        self.last_permissions=None
        self.sent=Counter()
        self.count=Counter()
        self.since={}
        self.summary={}
        self.bad=0
        self.rx=Receiver()
        self.health={}
        self.have_cloud=False
        self.video_on=False
        self.capture=None
    def report_capture(self,force=False):
        scan=self.capture
        if scan is None:return
        if force or scan.done.is_set() or self.allow('capture3d',.5):
            report=scan.report()
            self.emit('capture3d',**report)
            if report['state'] in ('ready','error'):self.capture=None
    def end_capture(self,interrupted=False):
        scan=self.capture
        if scan is not None:
            scan.stop(interrupted)
            self.report_capture(True)
    def reject_capture(self,code):
        self.emit('capture3d',id='',state='error',code=code,elapsed=0,frames=0,clouds=0,
                  points=0,poses=0,imu=0,dropped=0,rejected=0,blurred=0,duplicates=0)
    def start_capture(self,cmd):
        if self.capture is not None:
            self.report_capture(True)
            return
        try:
            age=time.time()-float(cmd.split(b' ',1)[1])
            if self.post.bus is None or not 0<=age<1:raise ValueError()
            scan=Capture()
            scan.start()
        except (ValueError,OverflowError):code='stale'
        except (OSError,RuntimeError):code='storage'
        else:
            self.capture=scan
            self.report_capture(True)
            return
        self.reject_capture(code)
    def emit(self,kind,**args):
        if self.probe and kind in ('video','cloud','status','pose','sport'):
            self.count[kind]+=1
            if kind=='status':
                self.summary['battery']=args['soc']
                self.summary['status_fields']=[k for k,v in args.items() if v is not None]
            if kind=='cloud':self.summary['points']=args['n']
            if kind=='video':self.summary['format']=[args['w'],args['h']]
            return
        msg=json.dumps(dict(kind=kind,**args),allow_nan=False,separators=(',',':'))
        try: self.out.write(msg+'\n'); self.out.flush()
        except (BrokenPipeError,OSError): self.stop.set()
    def allow(self,name,secs):
        now=time.monotonic()
        if now-self.since.get(name,-100)<secs:return False
        self.since[name]=now
        return True
    def message(self,msg):
        if self.stop.is_set() or not isinstance(msg,dict):return
        scan=self.capture
        if scan:t=time.monotonic()
        topic=msg.get('topic')
        data=msg.get('data')
        if topic==SPORT_STATE:
            sample=sport(data)
            self.post.motion_sample(sample)
            if self.allow('sport',.10):self.emit('sport',**sample)
            return
        if topic in INFO:
            self.rx.state(topic,data)
            return
        if topic==STATE:
            v=low(data)
            self.post.add(v)
            if scan:scan.imu(t,data)
            info=self.post.info()
            perms=(info['canUp'],info['canDown'],info['posture'],'drive' in info['commands'],info['canPrepareDrive'])
            if not self.allow(STATE,.19) and self.last_permissions==perms:return
            self.last_permissions=perms
            self.emit('status',**v,**info)
            return
        if not isinstance(data,dict):return
        if topic==HEALTH:
            self.rx.cnt['state']+=1
            self.health={k:number(data.get(k),-1e8,1e8) for k in ("cloud_frequency","error_state","sys_rotation_speed","cloud_size","cloud_packet_loss_rate","cloud_scan_num","imu_frequency")}
            self.health["stamp"]=time.monotonic()
            self.post.health_time=self.post.clock()
            self.post.lidar_ok=self.health['error_state']==0
        elif topic==POSE:
            value=position(data)
            if value:
                if scan:scan.pose(t,value,data)
                if self.allow(POSE,.12):self.emit('pose',value=value,**({'stamp':t} if scan else {}))
        elif topic in (CLOUD,ALT):
            self.rx.cnt["delivered"]+=1
            if topic==ALT and self.rx.source=='compressed' and time.monotonic()-self.rx.last<2:return
            pts=self.rx.parse(data,topic)
            if pts is None:return
            try:
                if not len(pts):
                    self.rx.cnt['empty']+=1
                    return
                value=cloud_frame({'data':{'points':pts},'resolution':data.get('resolution')})
            except (ValueError,TypeError,OverflowError):
                value=None
            if not value:
                self.rx.cnt['invalid']+=1
                return
            self.have_cloud=True
            self.post.cloud_time=self.post.clock()
            self.rx.accepted(topic,len(pts))
            if scan:scan.cloud(t,pts,data,value['resolution'])
            if self.allow(CLOUD,.115):
                self.rx.cnt["sent"]+=1
                self.emit('cloud',**value,**({'stamp':t} if scan else {}))
    async def frames(self,track):
        while not self.stop.is_set():
            frame=await track.recv()
            if self.stop.is_set():break
            scan=self.capture if self.video_on else None
            if scan:
                t=time.monotonic()
                pose=scan.latest_pose
            if self.video_on and self.allow('video',.075):
                data=await asyncio.to_thread(video_frame,frame)
                if scan:data.update(stamp=t,nativeWidth=frame.width,nativeHeight=frame.height)
                if self.video_on and not self.stop.is_set():self.emit('video',**data)
            # Use the original frame, never the reduced preview. PyAV may
            # reuse the same converter, so only one thread touches it at once.
            if scan and self.video_on and not self.stop.is_set():
                scan.video(t,frame,pose)
    def receive(self):
        # add_reader watches the descriptor, not Python's buffered reader.
        # Consume complete lines together so a following stop cannot be stranded.
        try: chunk=os.read(sys.stdin.fileno(),4096)
        except BlockingIOError:return
        except OSError:chunk=b''
        *lines,self.input_buffer=(self.input_buffer+chunk).split(b'\n')
        if not chunk or b'stop' in lines or any(len(x)>63 or not x for x in lines) or len(self.input_buffer)>63:
            asyncio.get_running_loop().remove_reader(sys.stdin.fileno())
            self.command(b'stop\n')
            return
        if any(line.startswith(b'stopmove ') for line in lines):
            recording=self.capture is not None
            self.command(next(line for line in lines if line.startswith(b'stopmove '))+b'\n')
            # Stop always wins. Acknowledge a discarded simultaneous start
            # so the native consent UI cannot remain stuck waiting for it.
            if not recording and not self.probe and any(line.startswith(b'capture3d ') for line in lines):
                self.reject_capture('stale')
            return
        for line in lines:self.command(line+b'\n')
    def command(self,cmd):
        if not cmd or cmd==b'stop\n':
            self.post.shutdown()
            self.stop.set()
            self.end_capture(interrupted=True)
            return
        if self.probe or self.stop.is_set():return
        if cmd==b'end3d\n':
            self.end_capture()
            return
        if cmd.startswith(b'capture3d '):
            self.start_capture(cmd)
            return
        if cmd in (b'release\n',b'disarm\n'):
            self.post.drive_input(cmd.strip().decode('ascii'),0)
            return
        try:
            action,ts=cmd.decode('ascii').strip().split()
            age=time.time()-float(ts)
            if not 0<=age<1:raise ValueError()
        except (ValueError,UnicodeError):
            if cmd.startswith(b'keep '):return
            if cmd.startswith(b'stopmove '):
                self.emit('halt',result='blocked')
                self.end_capture()
                return
            self.emit('action',result='blocked')
            return
        if action in DIRECTIONS or action in KEY_HOLDS or action=='keep':
            self.post.drive_input(action,age)
        elif action=='prepareDrive':
            self.post.prepare_drive(age)
        elif action in CATALOG:
            self.post.request(action,self.post.clock()-age)
            if action=='stopmove':self.end_capture()
    async def run(self,email,password):
        validate()
        loop=asyncio.get_running_loop()
        if not self.probe: loop.add_reader(sys.stdin.fileno(),self.receive)
        for sig in (signal.SIGTERM,signal.SIGINT):
            loop.add_signal_handler(sig,self.stop.set)
        self.emit('phase',text='account')
        target = auth.target()
        if target is None:
            self.emit("error",code="configuration")
            return
        ip, serial = target
        key=await asyncio.to_thread(authenticate,email,password,serial)
        del email,password
        if self.stop.is_set():return
        if not key:
            self.emit("error",code="device")
            return
        self.emit('phase',text='link')
        try:
            await self.session(key,ip)
        finally:
            scan=self.capture
            if scan:
                scan.stop(interrupted=True)
                await asyncio.to_thread(scan.worker.join,2)
                self.report_capture(True)
    async def session(self,key,ip):
        from dimos.robot.unitree.webrtc_connect import UnitreeWebRTCConnection,WebRTCConnectionMethod,RTC_TOPIC
        from aiortc import RTCDataChannel,RTCPeerConnection
        if RTC_TOPIC['ULIDAR_SWITCH']!=SENSOR or RTC_TOPIC['ULIDAR']!=ALT:raise RuntimeError()
        if tuple(RTC_TOPIC[x] for x in ['LOW_STATE','ROBOTODOM','ULIDAR_ARRAY','ULIDAR_STATE'])!=TOPICS: raise RuntimeError()
        conn=UnitreeWebRTCConnection(WebRTCConnectionMethod.LocalSTA,ip=ip,aes_128_key=key)
        from unitree_webrtc_connect.constants import SPORT_CMD
        if (RTC_TOPIC['SPORT_MOD'],SPORT_CMD['StandUp'],SPORT_CMD['StandDown'])!=(SPORT,1004,1005):
            raise RuntimeError()
        send=RTCDataChannel.send
        offer=RTCPeerConnection.createOffer
        def filtered(ch,frame):
            if not accepted(frame) and not self.post.authorize_packet(frame):
                if self.probe:
                    msg=json.loads(frame); payload=msg.get('data')
                    self.summary['filterType']=str(msg.get('type'))[:18]
                    if isinstance(payload,dict):self.summary['fields']=[str(k)[:30] for k in payload][:8]
                self.bad+=1;self.stop.set()
                raise PermissionError()
            t=json.loads(frame)['type']
            if t=='msg' and self.sent[t]>=1:
                self.bad+=1;self.stop.set()
                raise PermissionError()
            self.sent[t]+=1
            return send(ch,frame)
        async def data_only(peer):
            for trans in peer.getTransceivers():
                if trans.kind=='video':trans.direction='recvonly'
                else:trans.direction='inactive'
            return await offer(peer)
        with patch.object(RTCDataChannel,'send',filtered),patch.object(RTCPeerConnection,'createOffer',data_only):
            topics=[];dc=None;traffic=False
            try:
                await asyncio.wait_for(conn.connect(),26)
                dc=conn.datachannel
                if not dc.data_channel_opened:raise ConnectionError()
                if self.stop.is_set():return
                dc.set_decoder('native')
                conn.video.add_track_callback(self.frames)
                if not self.probe:
                    self.post.bus=dc.pub_sub
                self.emit("connected")
                self.rx.listen(dc)
                async def bandwidth(active):
                    try:self.rx.rate=bool(await asyncio.wait_for(dc.disableTrafficSaving(active),2)) and active
                    except (TimeoutError,KeyError):self.rx.rate=None
                def subscribe(topic):
                    if topic not in topics:topics.append(topic)
                    dc.pub_sub.subscribe(topic,self.message)
                async def refresh(topic=CLOUD):
                    if topic in topics:
                        dc.pub_sub.unsubscribe(topic)
                        await asyncio.sleep(.2)
                    if not self.stop.is_set():subscribe(topic)
                # First allow the driver to confirm its network type. The peer
                # can change its traffic-saving policy during initialisation.
                for topic in (HEALTH,POSE,STATE,*INFO):subscribe(topic)
                wait=time.monotonic()+1.8
                net=dc.rtc_inner_req.network_status
                while not self.stop.is_set() and not net.network_status and time.monotonic()<wait:
                    await asyncio.sleep(.05)
                if self.stop.is_set():return
                traffic=True
                await bandwidth(True)
                if self.stop.is_set():return
                dc.pub_sub.publish_without_callback(SENSOR,"on")
                await asyncio.sleep(.30)
                if self.stop.is_set():return
                subscribe(CLOUD)
                start=time.monotonic()
                self.rx.stage=1
                recovery=CloudRecovery()
                while not self.stop.is_set():
                    if not dc.data_channel_opened or conn.pc.connectionState in ('failed','disconnected','closed'):
                        raise ConnectionError()
                    self.report_capture()
                    age=time.monotonic()-start
                    if not self.video_on and (age>=3.0 or self.have_cloud):
                        self.video_on=True
                        conn.video.switchVideoChannel(True)
                    if not self.have_cloud:
                        if self.rx.stage==1 and age>=5:
                            self.rx.stage=2
                            await bandwidth(True)
                            if self.stop.is_set():break
                            await refresh()
                        elif self.rx.stage==2 and age>=10:
                            self.rx.stage=3
                            subscribe(ALT)
                        elif self.rx.stage==3 and age>=15:
                            self.rx.stage=4
                            await bandwidth(False)
                            if self.stop.is_set():break
                            await refresh()
                        elif self.rx.stage==4 and age>=19:
                            self.rx.stage=5
                            await bandwidth(True)
                            if self.stop.is_set():break
                            await refresh()
                    if (self.have_cloud or self.rx.stage==5) and not self.post.active:
                        # Keep looking after a lost stream, including when
                        # the initial subscription produced no points at all.
                        retry=recovery.due(time.monotonic(),self.rx.last if self.have_cloud else start+19)
                        if retry and not self.probe:
                            await refresh(retry)
                    if self.probe and age>=27:break
                    if age>3600:
                        self.emit('error',code='limit');break
                    if self.allow('alive',.95):
                        self.rx.network=net.network_status if net.network_status in ('STA-L','STA-T','4G') else None
                        report=self.rx.snapshot()
                        if time.monotonic()-self.health.get('stamp',-1e4)<3:
                            report.update({k:v for k,v in self.health.items() if k!='stamp'})
                        if self.probe:self.summary['health']=report
                        else:self.emit('health',**report)
                        self.emit("alive")
                    await asyncio.sleep(.10)
                if self.bad:self.emit('error',code='guard')
            finally:
                self.post.shutdown()
                self.stop.set()
                self.post.bus=None
                self.end_capture(interrupted=True)
                self.video_on=False
                if dc and dc.data_channel_opened:
                    with contextlib.suppress(Exception):conn.video.switchVideoChannel(False)
                    for topic in topics:
                        with contextlib.suppress(Exception):dc.pub_sub.unsubscribe(topic)
                    if traffic:
                        with contextlib.suppress(Exception):
                            await asyncio.wait_for(dc.disableTrafficSaving(False),1)
                await asyncio.wait_for(conn.disconnect(),4)
                if self.probe:
                    self.emit('proof',frames=dict(self.count),sent=dict(self.sent),blocked=self.bad,**self.summary)
def main():
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    warnings.simplefilter('error',getpass.GetPassWarning)
    logging.disable(logging.CRITICAL)
    probe=sys.argv[1:]==['--trial']
    monitor=Monitor(sys.stdout,probe)
    if probe:
        if not sys.stdin.isatty():return
        login=(getpass.getpass('Unitree email    ').strip(),getpass.getpass('Unitree password    '))
    elif sys.argv[1:]==['--app']:
        login=json.loads(sys.stdin.buffer.readline(4096))
        if not isinstance(login,list) or len(login)!=2 or not all(type(x)==str and x for x in login):return
    else:return
    with open(os.devnull,'w') as silent,contextlib.redirect_stdout(silent),contextlib.redirect_stderr(silent):
        try:
            job=monitor.run(*login)
            del login
            asyncio.run(job)
        except (Exception,SystemExit) as exc:
            code=type(exc).__name__
            codes={'RobotBusyError':'busy','AesKeyRejectedError':'device','LocalSignalingPortError':'lan',
                   'UnitreeCloudBlockedError':'service','UnitreeCloudError':'account',
                   'TimeoutError':'timeout','DataChannelTimeoutError':'timeout','ConnectionError':'lost',
                   'NoSdpAnswerError':'lan','AesKeyRequiredError':'device','PermissionError':'guard'}
            monitor.emit('error',code=codes.get(code,'other'))
            if probe:monitor.emit('failure',category=code)
        finally:monitor.emit('closed')
if __name__=='__main__':main()
