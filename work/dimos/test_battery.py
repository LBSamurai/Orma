"""In-memory telemetry test. No network."""
import asyncio, json, unittest
from unittest.mock import patch
from aiortc import RTCDataChannel
from dimos.robot.unitree.webrtc_connect import UnitreeWebRTCConnection
from unitree_webrtc_connect.msgs.pub_sub import WebRTCDataChannelPubSub
from types import SimpleNamespace
import battery as lb

class Test(unittest.IsolatedAsyncioTestCase):
    async def test_solo_lettura(self):
        frames=[]
        state={"blocked":0, "sent":{}}
        def sim_send(obj,msg): frames.append(json.loads(msg))
        class Channel:
            readyState="open"
            def send(self,frame): RTCDataChannel.send(self,frame)
        channel=Channel()
        async def open_fake(conn):
            conn.datachannel=SimpleNamespace(data_channel_opened=True,
                                              pub_sub=WebRTCDataChannelPubSub(channel))
            self.assertEqual(conn.ip,"10.12.34.56")
            def data_received():
                handler=conn.datachannel.pub_sub.subscriptions[lb.TOPIC]
                handler({"data":{"bms_state":{"soc":-1}}})
                handler({"data":{"bms_state":{"soc":54}}})
            asyncio.get_running_loop().call_soon(data_received)
        with patch.object(UnitreeWebRTCConnection,'connect',open_fake),patch.object(RTCDataChannel,'send',sim_send):
            await lb.read_battery(state, ip="10.12.34.56")
        self.assertEqual(state["battery_percent"],54)
        self.assertEqual(frames,[{"topic":lb.TOPIC,"type":"subscribe"}])
        self.assertTrue(state["session_closed"])
        self.assertEqual(state["blocked"],0)
    def test_denied(self):
        for kind in ['msg','req','vid','aud','bad','subscribe']:
            self.assertFalse(lb.permitted(json.dumps({"topic":"rt/api/sport/request","type":kind})))
        self.assertFalse(lb.permitted(b'unknown'))
        self.assertFalse(lb.permitted('{"type":"subscribe","topic":"rt/lowcmd"}'))
    def test_allowed(self):
        for kind,data in [('heartbeat',{'timeInStr':'','timeInNum':0}),('validation',''),('rtc_inner_req',{'req_type':'public_network_status','uuid':'test'})]:
            self.assertTrue(lb.permitted(json.dumps(dict(type=kind,data=data,topic=""))))
if __name__ == '__main__': unittest.main()
