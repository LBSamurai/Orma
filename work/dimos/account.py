"""Local device selection and a narrowly scoped Unitree client."""
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
import json
from unitree_webrtc_connect.unitree_cloud import UnitreeCloud

BASE='https://global-robot-api.unitree.com/'
CONFIG = Path.home() / "Library/Application Support/Orma/robot.json"
LAN = tuple(map(IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))


def target(path=CONFIG):
    """No discovery or fallback to the first device on an account."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or set(data) != {"ip", "serial"}:
            return None
        serial = data["serial"]
        if not isinstance(serial, str) or not serial.strip() or len(serial) > 128:
            return None
        if not isinstance(data["ip"], str):
            return None
        ip = IPv4Address(data["ip"])
        if any(ip in net and ip not in (net.network_address, net.broadcast_address) for net in LAN):
            return str(ip), serial.strip()
    except (OSError, ValueError):
        pass
    return None

def select_device(devices, serial):
    matches = [d for d in devices if serial and d.sn == serial]
    return matches[0] if len(matches) == 1 else None


class UnitreeClient(UnitreeCloud):
    """Allow only login and listing paired robots."""
    def __init__(self):
        super().__init__(region="global",device_type="Go2")
        if self.base_url != BASE or self._session.verify is not True:
            self._session.close()
            raise PermissionError("Unexpected destination")
        self._session.allow_redirects=False
        self._session.trust_env=False
        self._session.timeout=18
        self._step=0

    def _request(self, method, path, body=None):
        steps=(("POST","login/email"),("GET","device/bind/list"))
        if self.base_url != BASE or self._step>=len(steps) or steps[self._step]!=(method,path):
            raise PermissionError("Unexpected request")
        self._step+=1
        return super()._request(method,path,body)

    def close(self):
        self._session.close()
