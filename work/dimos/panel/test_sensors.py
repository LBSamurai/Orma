import json, io, unittest, base64
import numpy as np
from unittest.mock import patch
import sensors as s
import av
class Case(unittest.TestCase):
    def ok(self,t,p='',**args):
        return s.accepted(json.dumps(dict(type=t,topic=p,**args)))
    def test_cloud_recovery_only_renews_sensor_subscriptions(self):
        retry=s.CloudRecovery()
        self.assertIsNone(retry.due(3.9,0))
        self.assertEqual(retry.due(4,0),s.CLOUD)
        self.assertIsNone(retry.due(8.9,0))
        self.assertEqual(retry.due(9,0),s.ALT)
        self.assertIsNone(retry.due(18.9,0))
        self.assertEqual(retry.due(19,0),s.CLOUD)
        self.assertIsNone(retry.due(20,19.5))
        self.assertEqual(retry.due(24,19.5),s.CLOUD)
        for t in range(25,160):
            self.assertIn(retry.due(t,19.5),(s.CLOUD,s.ALT,None))

    def test_allowed(self):
        for topic in s.TOPICS+(s.ALT,):
            for t in ('subscribe','unsubscribe'):self.assertTrue(self.ok(t,topic))
        for mode in ('on','off'):
            self.assertTrue(self.ok('vid',data=mode))
            self.assertTrue(self.ok('rtc_inner_req',data={'req_type':'disable_traffic_saving','instruction':mode}))
    def test_rejected(self):
        for topic in (*s.TOPICS,'rt/api/sport/request','rt/utlidar/switch','rt/lowcmd','rt/wirelesscontroller','rt/api/motion_switcher/request',''):
            for t in ('req','aud','bad'):
                self.assertFalse(self.ok(t,topic,data='on'))
            self.assertFalse(self.ok('subscribe',topic,data='on'))
        for t in ('rt/api/sport/request','rt/lowcmd','rt/wirelesscontroller','rt/api/motion_switcher/request',''):
            self.assertFalse(self.ok('msg',t,data='on'))
        self.assertFalse(self.ok('vid',data='start'))
        self.assertTrue(self.ok('msg',s.SENSOR,data='on'))
        for data in ('off','ON','start',1,{},[1],' on'):self.assertFalse(self.ok('msg',s.SENSOR,data=data))
        self.assertFalse(self.ok('rtc_inner_req',data={'req_type':'other'}))
        for obj in [True,b'x',0,'',None,'{}','[]']:
            self.assertFalse(s.accepted(obj))
    def test_sensors(self):
        data=s.low({'imu_state':{'rpy':[0,0,np.pi/2]},'bms_state':{'soc':88},'motor_state':[{'q':0,'temperature':30}]*12})
        self.assertEqual(data['soc'],88);self.assertEqual(data['motor'],30);self.assertEqual(data['rpy'][2],90)
        self.assertIsNone(s.low({'bms_state':{'soc':999}})['soc'])
        self.assertIsNone(s.position({}))
        self.assertIsNone(s.number(float('nan')))
    def test_cloud(self):
        points=np.array([[2,1,-1.43],[3,0,1.22],[np.inf,0,2]])
        data=s.cloud_frame(dict(data=dict(points=points),resolution=.05))
        z=np.frombuffer(base64.b64decode(data['xyz']),dtype='<i2').reshape(-1,3)
        self.assertLess(np.abs(z/1000+data['centre']-points[:2]).max(),.001)
        self.assertEqual(data['n'],2)
    def test_bad_nested_measurements(self):
        for bad in [None,'broken',True,123,[],[None]]:
            v=s.low(dict(imu_state=bad,bms_state=bad,motor_state=bad))
            for name in ('soc','q','rpy'):self.assertIsNone(v[name])
            self.assertIsNone(s.position(dict(pose=dict(position=bad,orientation=bad))))
        self.assertIsNone(s.number(10**400))
        m=s.Monitor(io.StringIO())
        for pts in [True,14,[['a','b','c']],[[1,2,1e100]]]:
            m.message(dict(topic=s.CLOUD,data=dict(points=pts)))
        self.assertFalse(m.have_cloud)
        self.assertEqual(m.rx.cnt['invalid'],4)
    def test_video(self):
        f=av.VideoFrame.from_ndarray(np.zeros((72,128,3),dtype=np.uint8),format='rgb24')
        self.assertTrue(base64.b64decode(s.video_frame(f)['jpeg']).startswith(b'\xff\xd8'))
    def test_driver_voxels(self):
        # Feed both WebRTC frame formats into the installed decoder offline.
        import struct, lz4.block
        from dimos.robot.unitree import webrtc_connect
        from unitree_webrtc_connect.webrtc_datachannel import WebRTCDataChannel, UnifiedLidarDecoder
        dc=object.__new__(WebRTCDataChannel)
        dc.decoder=UnifiedLidarDecoder('native')
        grid=bytearray(2048*38)
        grid[0]=128
        grid[2048+16]=64
        payload=lz4.block.compress(bytes(grid),store_size=False)
        for topic in (s.CLOUD,s.ALT):
            meta=json.dumps(dict(type='msg',topic=topic,data=dict(
                origin=[-1,-1,0],resolution=.05,src_size=len(grid)))).encode()
            for prefix in (struct.pack('<HHII',2,0,len(meta),0),struct.pack('<HH',len(meta),0)):
                out=io.StringIO()
                monitor=s.Monitor(out)
                monitor.message(dc.deal_array_buffer(prefix+meta+payload))
                v=json.loads(out.getvalue())
                self.assertEqual((v['kind'],v['n']),('cloud',2))
                a=np.frombuffer(base64.b64decode(v['xyz']),dtype='<i2').reshape(-1,3)
                np.testing.assert_allclose(a/1000+v['centre'],[[-1,-1,0],[-.95,-.95,.05]],atol=.001)
    def test_stop_and_empty_cloud(self):
        out=io.StringIO()
        monitor=s.Monitor(out)
        monitor.message(dict(topic=s.CLOUD,data=dict(data=dict(points=np.zeros((0,3))))))
        self.assertFalse(monitor.have_cloud)
        monitor.stop.set()
        monitor.message(dict(topic=s.STATE,data=dict(bms_state=dict(soc=50))))
        self.assertEqual(out.getvalue(),'')
    def test_aggregate(self):
        out=io.StringIO(); m=s.Monitor(out,True)
        m.emit('video',jpeg='private',w=1,h=1);m.emit('cloud',xyz='private',n=4)
        self.assertEqual(out.getvalue(),'')
        self.assertNotIn('private',json.dumps(m.summary))

class SilentSimulation(unittest.TestCase):
    def test_no_speaker_command(self):
        output = io.StringIO()
        monitor = s.Monitor(output)
        with patch.object(monitor.post, "request") as send:
            monitor.command(f"voice {s.time.time()}\n".encode())
            send.assert_not_called()
        self.assertNotIn("speaker", output.getvalue())
        self.assertFalse(hasattr(monitor, "voice_task"))
