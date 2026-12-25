import json, struct, io, unittest
import lz4.block
import sensors as s
import numpy as np
from types import SimpleNamespace
class Test(unittest.TestCase):
    def setUp(self):
        self.out=io.StringIO()
        self.m=s.Monitor(self.out)
        self.dc=SimpleNamespace(channel=SimpleNamespace(on=lambda e,f:None),deal_array_buffer=lambda x:None)
        self.m.rx.listen(self.dc)
        self.raw=bytes([0x80])+bytes(2047)
        self.meta=dict(origin=[0,0,0],resolution=.05,src_size=2048)
    def packet(self,topic,compressed=True):
        head=json.dumps(dict(type='msg',topic=topic,data=self.meta)).encode()
        raw=lz4.block.compress(self.raw,store_size=False) if compressed else self.raw
        return struct.pack('<HHII',2,0,len(head),0)+head+raw
    def test_compressed(self):
        self.m.message(self.dc.deal_array_buffer(self.packet(s.CLOUD)))
        self.assertEqual(json.loads(self.out.getvalue())['n'],1)
        self.assertEqual(self.m.rx.cnt['valid'],1)
    def test_empty(self):
        self.raw=bytes(2048)
        self.m.message(self.dc.deal_array_buffer(self.packet(s.CLOUD)))
        self.assertFalse(self.m.have_cloud)
        self.assertEqual(self.m.rx.cnt['empty'],1)
    def test_uncompressed(self):
        self.m.message(self.dc.deal_array_buffer(self.packet(s.ALT,False)))
        self.assertEqual(json.loads(self.out.getvalue())['n'],1)
        self.assertEqual(self.m.rx.snapshot()['source'],'voxel')
    def test_limit(self):
        self.meta["src_size"]=2**30
        with self.assertRaises(ValueError):self.dc.deal_array_buffer(self.packet(s.CLOUD))
        self.assertEqual(self.m.rx.cnt['errors'],1)
    def test_guard(self):
        for topic in s.INFO:
            self.assertTrue(s.accepted(json.dumps(dict(type='subscribe',topic=topic))))
            self.assertFalse(s.accepted(json.dumps(dict(type='msg',topic=topic,data='on'))))
        for topic in ['rt/lowcmd','rt/wirelesscontroller','rt/uslam/client_command','rt/api/sport/request','rt/api/obstacles_avoid/request']:
            for kind in ['msg','req','subscribe']:
                self.assertFalse(s.accepted(json.dumps(dict(type=kind,topic=topic))))
