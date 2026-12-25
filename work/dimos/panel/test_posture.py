import asyncio, json, time, io, unittest
from unittest.mock import patch
from pathlib import Path
import sensors as s
from posture import Posture,SPORT
from unitree_webrtc_connect.msgs.pub_sub import WebRTCDataChannelPubSub
from aiortc import RTCPeerConnection

class Channel:
    readyState='open'
    def __init__(self,test):
        self.test=test
        self.bus=WebRTCDataChannelPubSub(self)
        self.sent=[]
        self.code=0
        self.reply_api=None
        self.deny=0
    def send(self,frame):
        t=self.test
        data=json.loads(frame)
        t.assertEqual(data['topic'],SPORT)
        t.assertFalse(s.accepted(frame))
        wrong=json.loads(frame)
        wrong['data']['header']['identity']['api_id']=1008
        self.deny+=not t.p.authorize_packet(json.dumps(wrong))
        if not t.p.authorize_packet(frame):raise PermissionError()
        self.sent.append(data)
        self.deny+=not t.p.authorize_packet(frame)
        if self.code is None:raise ConnectionError()
        data=json.loads(frame)
        data['type']='res'
        data['topic']='rt/api/sport/response'
        data['data']['header']['status']={'code':self.code}
        actual=data['data']['header']['identity']['api_id']
        if self.reply_api is not None:data['data']['header']['identity']['api_id']=self.reply_api
        loop=asyncio.get_running_loop()
        loop.call_soon(self.bus.run_resolve,data)
        loop.call_later(.01,t.samples,'up' if actual==1004 else 'down')
class PostureTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.m=s.Monitor(io.StringIO())
        self.t=0
        self.p=self.m.post
        self.p.clock=lambda:self.t
        self.ch=Channel(self)
        self.p.bus=self.ch.bus
        self.out=[]
        self.p.emit=lambda k,**kw:self.out.append(kw['result'])
    def samples(self,stance='down',soc=50,tilt=1):
        for i in range(12):
            self.t+=.20
            self.p.add(dict(q=[0,1.3,-1.47 if stance=='up' else -2.77]*4,rpy=[tilt,-4,0],soc=soc))
    async def test_real_driver_fake_channel(self):
        self.samples()
        for request,code in [('up',1004),('down',1005)]:
            self.p.request(request,self.t)
            self.p.request(request,self.t)
            await asyncio.sleep(.2)
            self.assertEqual(self.out,['sending',request])
            self.assertEqual(self.ch.sent[-1]['data']['header']['identity']['api_id'],code)
            self.out.clear()
            self.samples(request)
        self.assertEqual(len(self.ch.sent),2)
        self.assertEqual(self.ch.deny,4)
    async def test_disconnected_stale_invalid_and_motion(self):
        self.samples(soc=9)
        self.assertFalse(self.p.allowed('up'))
        self.samples(tilt=22)
        self.assertFalse(self.p.allowed('up'))
        self.samples()
        self.p.request('down',self.t)
        self.p.request('up',self.t-8)
        self.p.request('walk',self.t)
        self.t+=1.55
        self.p.request('up',self.t)
        self.samples()
        self.p.add(dict(q=[0,0,-1]*4,rpy=[0]*3,soc=60))
        self.assertEqual(self.p.state(),'unknown')
        self.p.stop.set()
        self.p.request('up',self.t)
        self.assertFalse(self.ch.sent)
        self.assertEqual(self.out,['blocked']*5)
    async def test_reject(self):
        self.samples()
        self.ch.code=4202
        self.p.request('up',self.t)
        await asyncio.sleep(.05)
        self.assertEqual(self.out[-1],'rejected')
        self.assertFalse(self.p.uncertain)
    async def test_unmatched_reply_despite_expected_position(self):
        self.samples()
        self.ch.reply_api=1005
        self.p.request('up',self.t)
        await asyncio.sleep(.2)
        self.assertEqual(self.out,['sending','unknown'])
        self.assertTrue(self.p.info()['locked'])
        self.assertFalse(self.p.allowed('down'))
    async def test_unknown_status_locks(self):
        self.samples()
        self.ch.code=7098
        self.p.request('up',self.t)
        await asyncio.sleep(.05)
        self.assertEqual(self.out,['sending','unknown'])
        self.assertTrue(self.p.info()['locked'])
    async def test_low_rate_stale_then_new_measurements(self):
        for i in range(6):
            self.t+=1
            self.p.add(dict(q=[0,1.3,-2.77]*4,rpy=[0,0,0],soc=50))
            self.assertEqual(self.p.allowed('up'),i==5)
        self.t+=.7
        self.p.request('up',self.t)
        await asyncio.sleep(.05)
        self.assertFalse(self.ch.sent)
        self.t+=.3
        self.p.add(dict(q=[0,1.3,-2.77]*4,rpy=[0,0,0],soc=50))
        await asyncio.sleep(.25)
        self.assertEqual(self.out,['sending','up'])
        self.assertEqual(len(self.ch.sent),1)
    async def test_stop_before_dispatch(self):
        self.samples()
        self.t+=.6
        self.p.request('up',self.t)
        await asyncio.sleep(.02)
        self.m.command(b'stop\n')
        self.samples()
        await asyncio.sleep(.05)
        self.assertFalse(self.ch.sent)
        self.assertFalse(self.p.active)
    async def test_overtime_locks_and_never_retries(self):
        self.samples()
        self.ch.code=4201
        self.p.request('up',self.t)
        await asyncio.sleep(.05)
        self.assertEqual(self.out,['sending','unknown'])
        self.samples()
        self.p.request('up',self.t)
        self.assertEqual(self.out[-1],'blocked')
        self.assertEqual(len(self.ch.sent),1)
    async def test_tilt_between_samples(self):
        self.samples(tilt=9.9)
        self.assertTrue(self.p.allowed('up'))
        self.t+=.025
        self.p.add(dict(q=[0,1.3,-2.77]*4,rpy=[11.3,-4,0],soc=90))
        self.assertFalse(self.p.allowed('up'))
        self.assertEqual(self.p.info()['reason'],'tilt')
        for i in range(10):
            self.t+=.2
            self.p.add(dict(q=[0,1.3,-2.77]*4,rpy=[(-1)**i*5,0,0],soc=90))
        self.assertFalse(self.p.allowed('up'))
    async def test_battery_and_confirmation_deadline(self):
        self.samples(soc=None)
        self.assertEqual(self.p.info()['reason'],'noBattery')
        self.samples(soc=19)
        self.assertEqual(self.p.info()['reason'],'lowBattery')
        self.samples(soc=20)
        self.p.request('up',self.t-.8)
        self.t+=.8
        await asyncio.sleep(.05)
        self.assertEqual(self.out,['sending','blocked'])
        self.assertFalse(self.ch.sent)
    async def test_partial_input_and_stop_in_same_read(self):
        self.samples()
        cmd=f'up {time.time()}\n'.encode()
        loop=asyncio.get_running_loop()
        with patch.object(s.os,'read',side_effect=[cmd[:4],cmd[4:]+b'stop\n']), \
             patch.object(s.sys,'stdin') as inp,patch.object(loop,'remove_reader'):
            inp.fileno.return_value=12
            self.m.receive()
            self.assertFalse(self.out)
            self.m.receive()
            await asyncio.sleep(.05)
        self.assertTrue(self.m.stop.is_set())
        self.assertFalse(self.ch.sent)
    async def test_invalid_telemetry_revokes_immediately(self):
        self.samples()
        self.m.last_permissions=(True,False,'down',False,False)
        self.m.allow(s.STATE,.19)
        self.m.message(dict(topic=s.STATE,data={'motor_state':[None]*12}))
        self.assertFalse(self.p.allowed('up'))
        self.assertFalse(json.loads(self.m.out.getvalue())['canUp'])
    async def test_lost_reply(self):
        self.samples()
        self.ch.code=None
        self.p.request('up',self.t)
        await asyncio.sleep(.05)
        self.samples()
        self.assertTrue(self.p.info()['locked'])
        self.assertFalse(self.p.allowed('up'))
