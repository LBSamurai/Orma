"""Telemetry validation and an isolated battery read for tests."""
import asyncio, json
from importlib.metadata import version
from unittest.mock import patch

TOPIC = "rt/lf/lowstate"

def permitted(frame):
    if not isinstance(frame, str):
        return False
    try:
        msg = json.loads(frame)
    except ValueError:
        return False
    if not isinstance(msg, dict) or set(msg) - {"type","topic","data"}:
        return False
    kind, topic, data = msg.get("type"), msg.get("topic"), msg.get("data")
    if kind in ("subscribe","unsubscribe"):
        return topic == TOPIC and "data" not in msg
    if topic != "":
        return False
    if kind == "validation":
        return isinstance(data,str)
    if kind == "heartbeat":
        return isinstance(data,dict) and set(data) == {"timeInStr","timeInNum"}
    return (kind == "rtc_inner_req" and isinstance(data,dict)
            and set(data)=={"req_type","uuid"} and data["req_type"] == "public_network_status")

def validate_filter():
    for frame in ('{}','[]','invalid', '{"type":"req","topic":"rt/api/sport/request"}',
                  '{"type":"msg","topic":"rt/lowcmd"}', '{"type":"vid","topic":""}',
                  '{"type":"subscribe","topic":"rt/lf/lowstate","data":0}',
                  '{"type":"rtc_inner_req","topic":"","data":{"req_type":"other","uuid":"abc"}}'):
        if permitted(frame): raise AssertionError('Filter')
    if not permitted(json.dumps({"type":"subscribe", "topic":TOPIC})): raise AssertionError('Status')
    if version("unitree-webrtc-connect")!="2.4.1" or version("dimos")!="0.0.16.post1":
        raise RuntimeError("Check library versions")

async def read_battery(result, *, ip, offline=False, device_key=None):
    validate_filter()
    from dimos.robot.unitree.webrtc_connect import UnitreeWebRTCConnection, WebRTCConnectionMethod, RTC_TOPIC
    from aiortc import RTCDataChannel, RTCPeerConnection
    if RTC_TOPIC["LOW_STATE"] != TOPIC: raise RuntimeError("Unexpected channel")
    send = RTCDataChannel.send
    def status_only(channel, frame):
        if not permitted(frame):
            result['blocked'] += 1
            raise PermissionError("Message blocked")
        k=json.loads(frame)['type']
        result['sent'][k] = result['sent'].get(k,0) + 1
        return send(channel,frame)
    offer = RTCPeerConnection.createOffer
    async def data_received(peer):
        for t in peer.getTransceivers():
            t.direction="inactive"
        return await offer(peer)
    con = UnitreeWebRTCConnection(WebRTCConnectionMethod.LocalSTA,ip=ip,aes_128_key=device_key)
    if offline:
        result['test_offline']='ok'
        return
    battery=asyncio.get_running_loop().create_future()
    def sample(msg):
        data = msg.get("data")
        if not isinstance(data,dict): return
        soc=(data.get("bms_state") or {}).get("soc")
        if type(soc) in (float,int) and 0 <= soc <= 100 and not battery.done():
            battery.set_result(soc)
    with patch.object(RTCDataChannel,"send",status_only), patch.object(RTCPeerConnection,"createOffer",data_received):
        try:
            result['stage']='connection'
            await asyncio.wait_for(con.connect(),25)
            result['channel_open']=bool(con.datachannel.data_channel_opened)
            if not result['channel_open']: raise ConnectionError
            result['stage']='telemetry'
            con.datachannel.pub_sub.subscribe(TOPIC,sample)
            result['battery_percent']=await asyncio.wait_for(battery,10)
            result['stage']='complete'
        finally:
            await asyncio.wait_for(con.disconnect(),5)
            result['session_closed']=True
