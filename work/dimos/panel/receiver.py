"""Receive-only checks. Never store scene data or relay arbitrary device strings."""
import base64
import collections
import json
import math
import struct
import time

CLOUD = "rt/utlidar/voxel_map_compressed"
ALT = "rt/utlidar/voxel_map"
MAP_TOPICS = (CLOUD, ALT)
LIMIT = 1024 * 1024

def block(raw):
    if isinstance(raw, str) and len(raw) < LIMIT * 2:
        return base64.b64decode(raw, validate=True)
    if isinstance(raw, (list, bytearray, bytes)) and len(raw) <= LIMIT:
        return bytes(raw)
    raise ValueError("payload")

def unpack_grid(meta, payload, topic):
    from unitree_webrtc_connect.lidar.lidar_decoder_native import bits_to_points
    import lz4.block
    origin, res = meta.get("origin"), meta.get("resolution")
    if not isinstance(origin, list) or len(origin)!=3 or any(
        type(t) not in (int,float) or not math.isfinite(t) for t in origin):
        raise ValueError("origin")
    if type(res) not in (int, float) or not .001 <= res <= 1:
        raise ValueError("resolution")
    raw = block(payload)
    size=meta.get("src_size",len(raw) if topic==ALT else 0)
    if type(size) != int or size<=0 or size>LIMIT or size%2048:
        raise ValueError("size")
    if topic==ALT and len(raw)==size:
        grid=raw
    else:
        grid=lz4.block.decompress(raw,uncompressed_size=size)
    if len(grid)!=size:
        raise ValueError("truncated")
    return bits_to_points(grid,origin,res)

def split_frame(buf):
    if len(buf)<4 or len(buf)>LIMIT*2:
        raise ValueError("length")
    if buf[:4]==b"\x02\x00\x00\x00" and len(buf)>=12:
        size, offset=struct.unpack_from("<I",buf,4)[0],12
    else:
        size,offset=struct.unpack_from("<H",buf,0)[0],4
    if not 0<size<=65536 or offset+size>len(buf):
        raise ValueError("header")
    msg=json.loads(buf[offset:offset+size].rstrip(b"\0"))
    if not isinstance(msg,dict):raise ValueError("envelope")
    return msg,buf[offset+size:]

class Receiver:
    def __init__(self):
        self.cnt = collections.Counter()
        self.stage=0
        self.rate=None
        self.source=None
        self.last=0.
        self.first=None
        self.error=None
        self.frames=collections.deque(maxlen=150)
        self.network=None
        self.service=None
        self.avoid=None
        self.avoid_time=self.service_time=-math.inf

    def snapshot(self):
        now=time.monotonic()
        frames=[t for t in self.frames if 0<=now-t<4]
        hz=round((len(frames)-1)/(frames[-1]-frames[0]),2) if len(frames)>1 and frames[-1]>frames[0] else None
        return dict(rx=dict(self.cnt),stage=self.stage,first=self.first,full=self.rate,
                    source=self.source,hz=hz,issue=self.error,net=self.network,
                    avoid=self.avoid if now-self.avoid_time<4 else None,
                    service=self.service if now-self.service_time<4 else None)

    def accepted(self,topic,n):
        self.cnt['valid']+=1
        self.cnt['latest']=n
        self.source='compressed' if topic==CLOUD else 'voxel'
        if self.first is None:self.first=self.stage
        self.last=time.monotonic()
        self.frames.append(self.last)
        self.error=None

    def listen(self,dc):
        # Observe before the pub/sub dispatcher. It otherwise hides decoding failures.
        parent=dc.deal_array_buffer
        def binary(buf):
            self.cnt["binary"]+=1
            try:
                packet,payload=split_frame(buf)
                topic=packet.get('topic')
                if topic not in MAP_TOPICS:
                    self.cnt["other"]+=1
                    return parent(buf)
                self.cnt["grid"]+=1
                meta=packet.get("data")
                if not isinstance(meta,dict):raise ValueError("metadata")
                pts=unpack_grid(meta,payload,topic)
                meta["data"]={"points":pts}
                self.cnt["decoded"]+=1
                return packet
            except Exception as exc:
                self.cnt["errors"]+=1
                self.error=type(exc).__name__ if type(exc).__name__ in ('LZ4BlockError','JSONDecodeError','TypeError','ValueError','KeyError','UnicodeDecodeError') else 'format'
                raise
        dc.deal_array_buffer=binary
        def observe(data):
            if isinstance(data,bytes):return
            self.cnt["text"]+=1
            if len(data)>10000:self.cnt['large']+=1
            if len(data)>2*LIMIT or not any(k in data for k in ('voxel','"err"','"errors"','validation','utlidar/cloud')):return
            try:
                packet=json.loads(data)
                if packet.get("type")=='err':self.cnt["rejected"]+=1
                if packet.get('topic') in MAP_TOPICS:self.cnt['jsonGrid']+=1
                elif "voxel" in str(packet.get('topic','')):self.cnt['otherGrid']+=1
            except Exception:
                self.cnt['badText']+=1
        dc.channel.on("message",observe)

    def parse(self,data,topic):
        raw=data.get('data')
        if isinstance(raw,dict):return raw.get("points")
        if raw is None:return data.get("points")
        try:
            pts=unpack_grid(data,raw,topic)
            self.cnt['decoded']+=1
            return pts
        except Exception:
            self.cnt['errors']+=1
            self.error='format'
            return None

    def state(self,topic,data):
        if isinstance(data,dict) and isinstance(data.get("data"),str):data=data['data']
        if isinstance(data,str):
            try:data=json.loads(data)
            except ValueError:return
        if topic=='rt/multiplestate' and isinstance(data,dict):
            v=data.get('obstaclesAvoidSwitch')
            if type(v) in (bool,int) and v in (0,1):
                self.avoid=bool(v);self.avoid_time=time.monotonic()
        if topic=='rt/servicestate':
            if isinstance(data,dict):data=data.get('serviceState',data.get('serviceList',data.get('service_state',[data])))
            if not isinstance(data,list):return
            for item in data:
                if not isinstance(item,dict):continue
                if str(item.get('name','')).lower() in ('utlidar','lidar','utlidar_driver','utlidar_node','utlidar_service','voxel_map'):
                    v=item.get('status')
                    if type(v) in (bool,int):
                        self.service=int(v);self.service_time=time.monotonic()
