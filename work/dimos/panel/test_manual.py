"""Use the installed WebRTC serializer and a memory-only channel."""
import asyncio, json, io, math, time, unittest
from unitree_webrtc_connect.msgs.pub_sub import WebRTCDataChannelPubSub
import sensors as s
from manual import CATALOG, EXIT_CODES, SPORT, SPORT_STATE, DIRECTIONS, KEY_HOLDS

class FakeChannel:
    readyState='open'
    def __init__(self,test):
        self.test=test
        self.bus=WebRTCDataChannelPubSub(self)
        self.sent=[]
        self.code=0
        self.silent=False
        self.errors=[]
        self.bad_id=False
    def send(self,frame):
        t=self.test
        data=json.loads(frame)
        api=data['data']['header']['identity']['api_id']
        bad=json.loads(frame)
        bad['data']['parameter']='{"data":"extra"}'
        if s.accepted(frame) or t.p.authorize_packet(json.dumps(bad)):
            self.errors.append('unfiltered')
        if not t.p.authorize_packet(frame):raise PermissionError()
        if t.p.authorize_packet(frame):self.errors.append('duplicate')
        self.sent.append(data)
        if api==1008 or (self.silent and api!=1003):return
        header=json.loads(frame)['data']['header']
        if self.bad_id:header['identity']['api_id']=9999
        header['status']={'code':self.code}
        value={2055:True,1026:-1}.get(api,'private')
        reply=dict(type='res',topic='rt/api/sport/response',
                   data=dict(header=header,data=json.dumps(dict(data=value))))
        loop=asyncio.get_running_loop()
        loop.call_soon(self.bus.run_resolve,reply)
        if api in (1004,1005,1006,1009,1010,1030,2041,2043):
            loop.call_later(.01,t.sample,{1005:1004,1009:1007}.get(api,1002))
    def codes(self):
        return [r['data']['header']['identity']['api_id'] for r in self.sent]

class ManualTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.monitor=s.Monitor(io.StringIO())
        self.p=self.monitor.post
        self.t=100.
        self.p.clock=lambda:self.t
        self.ch=FakeChannel(self);self.p.bus=self.ch.bus
        self.events=[]
        self.p.emit=lambda kind,**data:self.events.append(data)
    def sample(self,mode=100,soc=76,temp=39):
        for _ in range(10):
            self.t+=.18
            self.p.add(dict(q=[0,1.3,-2.77 if mode==1004 else -1.47]*4,
                       rpy=[0,0,0],soc=soc,motor=temp,temps=[temp]*12))
        self.p.motion_sample(dict(mode=0,error_code=mode,velocity=[0,0,0],yaw=0))
        self.p.lidar_ok=True;self.p.health_time=self.p.cloud_time=self.t
    async def test_entire_catalog(self):
        expected={*range(1001,1011),1015,1016,1017,1019,1020,1022,1023,1026,1027,1028,
                  1029,1030,1031,1032,1034,1036,1061,1062,1063,2041,2043,2044,2045,2046,
                  2047,2048,2049,2050,2051,2054,2055,2056,2058,2059}
        self.assertEqual({r['id'] for r in CATALOG.values()},expected)
        for key,row in CATALOG.items():
            with self.subTest(key=key):
                self.t+=3
                mode={'up':1004,'ground':1004,'pose':1091,'sit':1007,
                      'exit':EXIT_CODES.get(row['id'])}.get(row['gate'],100)
                self.sample(mode)
                self.assertIn(key,self.p.permissions())
                n=len(self.ch.sent)
                self.p.request(key,self.t)
                if key=='drive':
                    self.assertEqual(len(self.ch.sent),n)
                    self.assertEqual(self.events[-1]['result'],'armed')
                    continue
                await asyncio.wait_for(self.p.task,6)
                self.assertEqual(len(self.ch.sent),n+1)
                sent=self.ch.sent[-1]
                self.assertEqual(sent['topic'],SPORT)
                self.assertEqual(self.ch.codes()[-1],row['id'])
                self.assertEqual(json.loads(sent['data']['parameter']),row['params'])
                self.assertEqual('policy' in sent['data']['header'],key in ('damp','stopmove'))
                self.assertIn(self.events[-1]['result'],['up','down','seated','accepted','read','stopped'])
                if key=='speed':self.assertEqual(self.events[-1]['value'],-1)
                if key=='autoread':self.assertIs(self.events[-1]['value'],True)
        self.assertFalse(self.ch.errors)
        self.assertNotIn('private',str(self.events))
    async def test_priority_interrupt(self):
        self.sample();self.ch.silent=True
        self.p.request('hello',self.t)
        await asyncio.sleep(.01)
        self.p.request('sit',self.t)
        self.p.request('stopmove',self.t)
        await self.p.task
        self.assertEqual(self.ch.codes(),[1016,1003])
        self.assertEqual(self.events[-1]['result'],'stopped')
        self.assertTrue(self.p.uncertain)
        self.t+=4;self.sample()
        self.assertEqual(self.p.permissions(),['stopmove'])
        self.p.request('stopmove',self.t);await self.p.task
        self.assertTrue(self.p.uncertain)
    async def test_unsent_action_cancelled(self):
        self.sample();self.p.request('hello',self.t)
        self.p.request('stopmove',self.t)
        await self.p.task
        self.assertEqual(self.ch.codes(),[1003])
        self.assertFalse(self.p.uncertain)
    async def test_mismatch_and_unavailable(self):
        self.sample()
        self.ch.code=3203
        self.p.request('avoid',self.t);await self.p.task
        self.assertEqual(self.events[-1]['result'],'rejected')
        self.t+=3;self.sample()
        self.assertFalse(self.p.available('avoid'))
        self.ch.bad_id=True
        self.p.request('hello',self.t);await self.p.task
        self.assertTrue(self.p.uncertain)
        self.assertEqual(self.events[-1]['result'],'unknown')
    async def test_guards(self):
        self.sample()
        for bad in ['1008','manual','sport','move','stop','joystickOff','flip123','']:
            self.assertFalse(self.p.available(bad))
        self.assertFalse(self.p.available('rise'))
        self.assertFalse(self.p.available('recover'))
        self.assertFalse(self.p.available('damp'))
        self.assertFalse(self.p.available('center'))
        self.sample(temp=61)
        self.assertFalse(self.p.available('dance1'))
        self.sample(soc=35)
        self.assertFalse(self.p.available('backflip'))
        self.sample(soc=11)
        self.assertFalse(self.p.available('hello'))
        self.sample();self.p.lidar_ok=False
        for k in ('avoid','drive','dance1','handstand'):self.assertFalse(self.p.available(k))
        self.sample();self.p.motion['velocity'][0]=.4
        self.assertFalse(self.p.available('drive'))
        self.sample();self.p.motion['mode']=7
        self.assertFalse(self.p.available('hello'))
        self.sample();self.t+=2
        self.assertEqual(self.p.permissions(),['stopmove'])
        self.assertFalse(self.ch.sent)
        self.assertEqual(CATALOG['remote']['params'],{'data':True})
    async def test_release_watchdog_and_directions(self):
        for key,xyz in DIRECTIONS.items():
            self.t+=3;self.sample()
            self.p.drive_input('disarm',0)
            n=len(self.ch.sent)
            self.p.drive_input(key,0)
            self.assertEqual(len(self.ch.sent),n)
            self.p.request('drive',self.t)
            self.p.drive_input(key,0)
            await asyncio.sleep(.01)
            self.assertEqual(len(self.ch.sent),n+1)
            packet=self.ch.sent[-1]
            self.assertEqual(json.loads(packet['data']['parameter']),dict(zip('xyz',xyz)))
            if key=='forward':self.p.drive_input('release',0)
            elif key=='left':self.p.lidar_ok=False
            elif key=='right':self.p.motion_time-=1
            elif key=='turnL':self.p.drive_input('disarm',0)
            else:self.t+=.21
            await self.p.task
            self.assertEqual(self.ch.codes()[n:],[1008,1003])
        self.assertFalse(self.ch.errors)
    async def test_short_pulse_still_expires_with_keep(self):
        self.sample()
        self.p.request('drive',self.t)
        self.p.drive_input('forward',0)
        for _ in range(7):
            self.t+=.10
            self.p.motion_time=self.p.low_time=self.t
            self.p.drive_input('keep',0)
            await asyncio.sleep(.05)
        self.assertEqual(self.ch.codes()[-1],1003)
        self.assertEqual(self.ch.codes().count(1003),1)
        self.assertTrue(self.p.drive_armed)
        self.p.drive_input('disarm',0)
    async def test_prepare_from_standing_verifies_gait_before_arming(self):
        self.sample(1002)
        self.assertTrue(self.p.info()['canPrepareDrive'])
        self.assertNotIn('drive',self.p.permissions())
        self.p.request('drive',self.t)
        self.assertFalse(self.p.drive_armed)
        self.monitor.command(f'prepareDrive {time.time()}\n'.encode())
        await asyncio.sleep(.075)
        self.assertEqual(self.ch.codes(),[2045])
        self.assertFalse(self.p.drive_armed)
        self.assertTrue(self.p.info()['busy'])
        self.p.drive_input('walk:forward',0)
        self.assertEqual(self.ch.codes(),[2045])
        self.sample(100)
        await asyncio.wait_for(self.p.task,.5)
        self.assertEqual(self.events[-1]['result'],'armed')
        self.assertTrue(self.p.drive_armed)
        self.assertIn('drive',self.p.permissions())
        self.assertEqual(self.ch.codes(),[2045])
        self.p.drive_input('walk:turnL',0);await asyncio.sleep(.01)
        self.p.drive_input('release',0);await self.p.task
        self.assertEqual(self.ch.codes(),[2045,1008,1003])
        self.assertFalse(self.ch.errors)
    async def test_prepare_does_not_replace_an_active_gait(self):
        for mode in (100,2007,2010,1004,1005,1013,0):
            self.sample(mode)
            self.assertFalse(self.p.info()['canPrepareDrive'])
            self.p.prepare_drive(0)
            self.assertFalse(self.p.drive_armed)
            self.assertFalse(self.p.active)
        self.sample(1002);self.p.prepare_drive(.6)
        self.p.lidar_ok=False;self.p.prepare_drive(0)
        self.sample(1002,soc=15);self.p.prepare_drive(0)
        self.assertFalse(self.ch.sent)
        self.assertFalse(self.p.active)
    async def test_prepare_cancellation_and_unverified_telemetry(self):
        for issue in ('disarm','stale','lidar','gait','refusal','moving'):
            with self.subTest(issue=issue):
                self.t+=3;self.sample(1002)
                self.ch.code=4205 if issue=='refusal' else 0
                self.p.prepare_drive(0);task=self.p.task
                await asyncio.sleep(.07)
                if issue=='disarm':self.p.drive_input('disarm',0)
                if issue=='stale':
                    self.t+=.55
                    await asyncio.sleep(.07)
                    self.assertFalse(self.p.drive_armed)
                    self.assertFalse(self.p.available('drive'))
                    self.t+=.70
                if issue=='lidar':self.p.lidar_ok=False
                if issue=='gait':self.sample(2007)
                if issue=='moving':
                    self.sample(100)
                    self.p.motion.update(velocity=[.12,0,0])
                    await asyncio.sleep(.07)
                    self.assertFalse(self.p.drive_armed)
                    self.t+=2
                await asyncio.wait_for(task,.5)
                self.assertFalse(self.p.drive_armed)
                self.assertFalse(self.p.preparing)
                self.assertEqual(self.events[-1]['direction'],'drive')
        self.assertEqual(self.ch.codes(),[2045]*6)
    async def test_slow_state_waits_without_retry_or_stale_motion(self):
        self.sample(1002)
        self.p.prepare_drive(0)
        task=self.p.task
        await asyncio.sleep(.07)
        self.assertEqual(self.ch.codes(),[2045])
        for i in range(6):
            # Exercise the gap between the movement and display limits.
            self.t+=.70
            self.p.health_time=self.p.cloud_time=self.t
            await asyncio.sleep(.05)
            self.assertFalse(self.p.drive_armed)
            self.assertFalse(self.p.available('drive'))
            self.assertFalse(task.done())
            self.t+=.30
            self.p.add(self.p.measure)
            self.p.motion_sample(dict(mode=0,error_code=100,velocity=[0,0,0],yaw=0))
            await asyncio.sleep(.05)
            self.assertEqual(self.p.drive_armed,i==5)
        await asyncio.wait_for(task,.5)
        self.assertEqual(self.events[-1]['result'],'armed')
        self.t+=.51
        self.p.motion_sample(dict(mode=0,error_code=100,velocity=[0,0,0],yaw=0))
        self.p.drive_input('walk:forward',0)
        self.assertEqual(self.events[-1]['result'],'blocked')
        self.assertEqual(self.ch.codes(),[2045])
    async def test_prepare_cancel_before_send_or_stop_during_request(self):
        self.sample(1002);self.p.prepare_drive(0)
        self.p.drive_input('disarm',0);await self.p.task
        self.assertFalse(self.ch.sent)
        self.ch.silent=True;self.p.prepare_drive(0);await asyncio.sleep(.04)
        self.p.request('stopmove',self.t);await self.p.task
        self.assertEqual(self.ch.codes(),[2045,1003])
        self.assertFalse(self.p.drive_armed)
        self.assertFalse(self.p.preparing)
        self.assertTrue(self.p.uncertain)
    async def test_walk_until_key_up_and_reuse_confirmation(self):
        self.sample();self.p.request('drive',self.t)
        self.assertFalse(self.ch.sent)
        self.monitor.command(f'walk:forward {time.time()}\n'.encode())
        await asyncio.sleep(.01)
        for i in range(260):
            self.t+=.10
            self.p.motion_time=self.p.low_time=self.p.health_time=self.p.cloud_time=self.t
            self.p.motion_sample(dict(mode=0,error_code=1005,velocity=[.12,0,0],yaw=0))
            self.p.drive_input('keep',0)
            self.assertTrue(self.p.drive_ready())
            if i%50==0:await asyncio.sleep(.05)
        self.assertGreater(len(self.ch.sent),4)
        self.assertEqual(set(self.ch.codes()),{1008})
        for m in self.ch.sent:
            self.assertEqual(json.loads(m['data']['parameter']),dict(zip('xyz',DIRECTIONS['forward'])))
        self.monitor.command(b'release\n')
        self.assertFalse(self.p.drive_ready())
        self.p.drive_input('keep',0)
        await asyncio.wait_for(self.p.task,1)
        self.assertEqual(self.ch.codes()[-1],1003)
        self.assertTrue(self.events[-1]['driveArmed'])
        self.t+=30;self.sample()
        self.p.drive_input('walk:forward',0);await asyncio.sleep(.01)
        self.p.drive_input('release',0);await self.p.task
        self.assertEqual(self.ch.codes()[-2:],[1008,1003])
        self.assertFalse(self.ch.errors)
    async def test_all_held_directions_and_fast_changes(self):
        self.sample();self.p.request('drive',self.t)
        self.assertEqual(len(KEY_HOLDS),10)
        for direction,vector in DIRECTIONS.items():
            with self.subTest(direction=direction):
                start=len(self.ch.sent)
                self.monitor.command(f'walk:{direction} {time.time()}\n'.encode())
                await asyncio.sleep(.01)
                self.assertEqual(self.events[-1]['moveKey'],direction)
                self.assertEqual(self.events[-1]['moveTarget'],math.hypot(*vector))
                for _ in range(16):
                    self.t+=.10
                    self.p.health_time=self.p.cloud_time=self.t
                    self.p.add(self.p.measure)
                    x,y,yaw=vector
                    self.p.motion_sample(dict(mode=0,error_code=1005,velocity=[x,y,0],yaw=yaw))
                    self.p.drive_input('keep',0)
                    self.assertTrue(self.p.drive_ready())
                await asyncio.sleep(.05)
                self.monitor.command(b'release\n')
                await asyncio.wait_for(self.p.task,1)
                self.assertEqual(self.ch.codes()[-1],1003)
                self.assertGreaterEqual(len(self.ch.sent)-start,3)
                report=self.events[-1]
                self.assertTrue(report['moveObserved'])
                self.assertEqual(report['moveKey'],direction)
                self.assertEqual(report['moveCount'],len(self.ch.sent)-start-1)
                self.assertEqual(report['moveSamples'],16)
                self.assertAlmostEqual(report['movePeak'],math.hypot(*vector))
                for packet in self.ch.sent[start:-1]:
                    self.assertEqual(json.loads(packet['data']['parameter']),dict(zip('xyz',vector)))
                self.assertFalse(self.p.available('drive'))
                self.t+=.04
                self.p.add(self.p.measure)
                self.assertFalse(self.p.available('drive'))
                self.p.motion_sample(dict(mode=0,error_code=100,velocity=[.12,0,0],yaw=0))
                self.assertFalse(self.p.available('drive'))
                self.t+=.04
                self.p.motion_sample(dict(mode=0,error_code=100,velocity=[0,0,0],yaw=0))
                self.assertIn('drive',self.p.info()['commands'])
                self.assertFalse(self.p.allowed('down'))
                self.assertFalse(self.p.available('hello'))
        self.assertFalse(self.ch.errors)
        self.assertEqual(self.ch.codes().count(1003),10)
        self.p.drive_input('disarm',0)
        self.assertFalse(self.p.available('drive'))
    def test_body_frame_setpoints(self):
        # Independent expectations for the packets, including zero on every
        # unused axis. The Mac sheet must disclose the same limits.
        self.assertEqual(DIRECTIONS,{
            'forward':(.20,0,0),'back':(-.25,0,0),
            'left':(0,.30,0),'right':(0,-.30,0),
            'turnL':(0,0,.50),'turnR':(0,0,-.50),
            'forwardL':(.20,.20,0),'forwardR':(.20,-.20,0),
            'backL':(-.20,.20,0),'backR':(-.20,-.20,0)})
        self.assertTrue(CATALOG['drive']['advanced'])
        for value in ('0.20 m/s','0.25 m/s','0.30 m/s','0.28 m/s','0.50 rad/s'):
            self.assertIn(value,CATALOG['drive']['note'])
        for key,(x,y,yaw) in DIRECTIONS.items():
            with self.subTest(key=key):
                self.assertLessEqual(x*x+y*y,.3**2)
                self.assertLessEqual(abs(yaw),.50)
                if key.startswith(('forward','back')):
                    self.assertEqual(x>0,key.startswith('forward'))
                    self.assertEqual(yaw,0)
                    if key.endswith(('L','R')):
                        self.assertEqual(abs(x),abs(y))
                        self.assertEqual(y>0,key.endswith('L'))
                    else:self.assertEqual(y,0)
    async def test_no_step_or_only_lean_stops_and_never_retries(self):
        for key in DIRECTIONS:
            with self.subTest(direction=key):
                self.t+=3;self.sample();self.p.request('drive',self.t)
                self.p.drive_input('walk:'+key,0)
                task=self.p.task
                await asyncio.sleep(.01)
                for i in range(13):
                    self.t+=.10
                    self.p.low_time=self.p.health_time=self.p.cloud_time=self.t
                    self.p.measure['rpy'][1]=4
                    # A single transient sample must not count as walking.
                    speed=.20 if i==8 else .01
                    self.p.motion_sample(dict(mode=0,error_code=1005,velocity=[speed,0,0],yaw=speed))
                    self.p.drive_input('keep',0)
                self.assertFalse(self.p.drive_ready())
                await asyncio.wait_for(task,.5)
                self.assertEqual(self.events[-1]['driveFault'],'noMotion')
                self.assertFalse(self.events[-1]['moveObserved'])
                self.assertEqual(self.events[-1]['movePeak'],.20)
                self.assertEqual(self.events[-1]['result'],'stopped')
                self.assertFalse(self.p.drive_armed)
                count=len(self.ch.sent)
                self.t+=3;self.sample();self.p.drive_input('keep',0)
                self.p.drive_input('walk:'+key,0)
                self.assertEqual(len(self.ch.sent),count)
                self.assertEqual(self.ch.codes()[-2:],[1008,1003])
    async def test_still_or_wrong_turn_stops_with_report_and_no_escalation(self):
        # Reproduce the build 15 symptom with fresh (but stationary) Sport data.
        for key,yaw in [('back',0),('left',0),('right',0),('turnL',0),('turnR',0),
                        ('turnL',-.18),('turnR',.18),('turnR',-.079)]:
            with self.subTest(direction=key,yaw=yaw):
                self.t+=3;self.sample();self.p.request('drive',self.t)
                start=len(self.ch.sent)
                self.monitor.command(f'walk:{key} {time.time()}\n'.encode())
                task=self.p.task
                await asyncio.sleep(.01)
                for i in range(1,14):
                    self.t+=.10
                    self.p.health_time=self.p.cloud_time=self.t
                    self.p.add(self.p.measure)
                    self.monitor.message(dict(topic=SPORT_STATE,data=dict(
                        mode=0,error_code=100,velocity=[0,0,0],yaw_speed=yaw)))
                    self.p.drive_input('keep',0)
                    if i==6:await asyncio.sleep(.05)
                    self.assertEqual(self.p.drive_ready(),i<13)
                await asyncio.wait_for(task,.5)
                report=self.events[-1]
                self.assertEqual(report['driveFault'],'noMotion')
                self.assertEqual(report['moveKey'],key)
                self.assertEqual(report['movePeak'],abs(yaw))
                self.assertEqual(report['moveSamples'],12)
                self.assertFalse(report['moveObserved'])
                self.assertFalse(report['driveArmed'])
                self.assertGreaterEqual(report['moveCount'],2)
                self.assertEqual(self.ch.codes()[start:],[1008]*report['moveCount']+[1003])
                for packet in self.ch.sent[start:-1]:
                    self.assertEqual(json.loads(packet['data']['parameter']),dict(zip('xyz',DIRECTIONS[key])))
                self.assertEqual(self.ch.sent[-1]['data']['header']['policy'],{'priority':1})

    async def test_late_velocity_cannot_revive_expired_command(self):
        self.sample();self.p.request('drive',self.t)
        self.p.drive_input('walk:back',0);task=self.p.task
        await asyncio.sleep(.01)
        for i in range(13):
            self.t+=.10
            self.p.health_time=self.p.cloud_time=self.t
            self.p.add(self.p.measure)
            self.p.motion_sample(dict(mode=0,error_code=100,velocity=[-.1 if i>=11 else 0,0,0],yaw=0))
            self.p.drive_input('keep',0)
        await asyncio.wait_for(task,.5)
        self.assertEqual(self.events[-1]['driveFault'],'noMotion')
        self.assertFalse(self.events[-1]['moveObserved'])
        self.assertEqual(self.ch.codes(),[1008,1003])

    async def test_motion_then_stall_and_missing_velocity(self):
        for key in ('forwardR','turnR'):
            self.t+=3;self.sample();self.p.request('drive',self.t)
            self.p.drive_input('walk:'+key,0)
            task=self.p.task
            await asyncio.sleep(.01)
            for i in range(36):
                self.t+=.10
                self.p.low_time=self.p.health_time=self.p.cloud_time=self.t
                self.p.drive_input('keep',0)
                x,y,yaw=DIRECTIONS[key] if i<23 else (0,0,0)
                self.p.motion_sample(dict(mode=0,error_code=1005,velocity=[x,y,0],yaw=yaw))
                if i<35:self.assertTrue(self.p.drive_ready())
            await asyncio.wait_for(task,.5)
            self.assertEqual(self.events[-1]['driveFault'],'noMotion')
            self.assertTrue(self.events[-1]['moveObserved'])
        self.t+=3;self.sample();self.p.request('drive',self.t)
        self.p.drive_input('walk:backL',0)
        await asyncio.sleep(.01)
        self.p.motion_sample(dict(mode=0,error_code=1005,velocity=None,yaw=0))
        await asyncio.wait_for(self.p.task,.5)
        self.assertEqual(self.events[-1]['driveFault'],'telemetry')

    async def test_no_fast_change_when_stop_failed(self):
        self.sample();self.p.request('drive',self.t)
        self.p.drive_input('walk:turnL',0);await asyncio.sleep(.01)
        self.ch.code=4205
        self.p.drive_input('release',0);await self.p.task
        self.assertFalse(self.p.drive_armed)
        self.assertTrue(self.p.uncertain)
        self.sample();self.p.drive_input('walk:back',0)
        self.assertEqual(self.ch.codes(),[1008,1003])
    async def test_walk_no_restart_on_lost_key_or_telemetry(self):
        for fault in ('timeout','lidar','sport','battery','disarm','tilt'):
            self.t+=3;self.sample();self.p.request('drive',self.t)
            self.p.drive_input('walk:forward',0);await asyncio.sleep(.01)
            if fault=='timeout':
                self.t+=.21;self.p.drive_input('keep',0)
            elif fault=='lidar':self.p.lidar_ok=False
            elif fault=='sport':self.p.motion_time-=1
            elif fault=='battery':self.p.measure['soc']=10
            elif fault=='disarm':self.p.drive_input('disarm',0)
            else:self.p.measure['rpy'][0]=15
            await asyncio.wait_for(self.p.task,1)
            self.assertEqual(self.ch.codes()[-2:],[1008,1003])
            self.assertFalse(self.p.drive_armed)
            self.t+=3;self.sample()
            self.p.drive_input('keep',0);self.p.drive_input('walk:forward',0)
            self.assertFalse(self.p.active)
    async def test_walk_stopmove_preempts_and_no_implicit_authority(self):
        self.sample();self.p.drive_input('walk:forward',0)
        self.assertFalse(self.p.active)
        self.p.request('drive',self.t);self.p.drive_input('walk:forward',.3)
        self.assertFalse(self.p.active)
        self.p.drive_input('walk:forward',0);await asyncio.sleep(.01)
        self.p.request('stopmove',self.t);await self.p.task
        self.assertEqual(self.ch.codes(),[1008,1003])
        self.assertFalse(self.p.drive_armed)
    async def test_disconnect_in_motion(self):
        self.sample()
        for key in ('drive','forward'):
            self.monitor.command(f'{key} {time.time()}\n'.encode())
        await asyncio.sleep(.01)
        self.monitor.command(b'stop\n')
        await asyncio.sleep(.06)
        self.assertEqual(self.ch.codes(),[1008,1003])
        self.assertFalse(self.p.drive_armed)
    async def test_sensor_topics(self):
        self.monitor.out=io.StringIO()
        data=dict(mode=0,error_code=100,gait_type=1,body_height=.3,velocity=[.01,.02,0],yaw_speed=.1,foot_force=[22,25,26,29],extra='private')
        self.monitor.message(dict(topic=SPORT_STATE,data=data))
        self.assertNotIn('private',self.monitor.out.getvalue())
        self.assertEqual(json.loads(self.monitor.out.getvalue())['velocity'],data['velocity'])
        self.assertIsNone(s.sport({'mode':True,'velocity':[float('nan'),0,0]})['velocity'])
        self.assertFalse(s.accepted(json.dumps(dict(type='msg',topic=SPORT_STATE,data={}))))
        self.assertTrue(s.accepted(json.dumps(dict(type='subscribe',topic=SPORT_STATE))))
        self.assertEqual(s.low(dict(motor_state=[dict(temperature=i+25) for i in range(12)]))['temps'],list(range(25,37)))
    async def test_probe_never_acts(self):
        self.sample();self.monitor.probe=True
        for key in list(CATALOG)+list(DIRECTIONS)+list(KEY_HOLDS)+['keep','prepareDrive']:
            self.monitor.command(f'{key} {time.time()}\n'.encode())
        await asyncio.sleep(.02)
        self.assertFalse(self.ch.sent)
