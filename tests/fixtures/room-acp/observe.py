"""Collect evidence inside a test VM. The production image has no observer."""
import base64
import json
import mmap
import os
from pathlib import Path
import socket
import struct
import time
import zlib

root = Path("/run/acp-observer")
cap = socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.htons(3))
while not os.path.ismount("/work"):
    time.sleep(.01)
root.mkdir(mode=0o755)
cap.bind(("lo", 0))
cap.settimeout(.025)
packets = bytearray(struct.pack("<IHHIIII", 0xa1b2c3d4, 2, 4, 0, 0, 262144, 1))
(root / "ready").touch()
serial = next(s for s in Path("/sys/block").glob("vd*/serial") if s.read_text().strip() == "jobmodel")
device = Path("/dev") / serial.parent.name


def read_direct(number=None):
    # The host writes outside the guest page cache. Read both slots directly (O_DIRECT, as the Pi observer does):
    # a buffered read of the device can return a stale page and miss the request the gateway just wrote.
    size = 2 * (4096 + 1024 * 1024)
    fd = os.open(device, os.O_RDONLY | os.O_DIRECT)
    try:
        with mmap.mmap(-1, size) as buf:
            if os.preadv(fd, [buf], 0) != size:
                raise ValueError("Short model disk snapshot.")
            if number is not None:
                for offset in (0, size // 2):
                    seq, length = struct.unpack_from("<II", buf, offset)
                    if seq != number or not 0 < length <= 1024 * 1024:
                        raise ValueError("Unexpected model disk sequence.")
            return buf[:]
    finally:
        os.close(fd)


def model_reply(number):
    return read_direct(number)


raw = None
samples = {}
marker = Path("/tmp/acp-observe-disk")
while True:
    try:
        packet = cap.recv(262144)
        now = time.time()
        packets.extend(struct.pack("<IIII", int(now), int(now%1*1e6), len(packet), len(packet)) + packet)
    except socket.timeout:
        pass
    if marker.exists():
        seq = marker.read_text()
        if seq.isdecimal() and seq not in samples:
            raw = model_reply(int(seq))
            samples[seq] = base64.b64encode(zlib.compress(raw)).decode()
            (root / ("disk-" + seq)).touch()
        elif not seq and raw is None:
            raw = read_direct()
            (root / "disk-read").touch()
    if Path("/tmp/acp-observe-finish").exists():
        break
    if len(packets) > 16 * 1024 * 1024:
        raise ValueError("Packet capture exceeded its limit.")
files = {}
def keep(file):
    if file.is_symlink():
        return
    try:
        files[str(file)] = base64.b64encode(file.read_bytes()).decode()
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        pass

for folder in ("/run", "/work", "/tmp", "/inbox", "/dev/shm", "/var/log"):
    for file in Path(folder).rglob("*"):
        if file == Path("/run/acp-tools/groups") or Path("/run/acp-tools/groups") in file.parents:
            continue
        if file.is_file() and not file.is_symlink():
            keep(file)
uids = {}
for proc in Path("/proc").glob("[0-9]*"):
    try:
        uid = int(next(l for l in (proc/"status").read_text().splitlines() if l.startswith("Uid:")).split()[2])
        uids[str(proc)] = uid
        keep(proc/"cmdline")
        # Some kernel threads and processes whose dump flag was cleared have no readable environ.
        try: keep(proc/"environ")
        except PermissionError: pass
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        pass
if raw is None or len(raw) != 2 * (4096 + 1024*1024):
    raise ValueError("Incomplete model disk capture.")
proof = {"files":files,"capture":base64.b64encode(packets).decode(),"disk":base64.b64encode(zlib.compress(raw)).decode(),
         "uids":uids,"interfaces":os.listdir("/sys/class/net"),"deviceUid":device.stat().st_uid,"deviceMode":device.stat().st_mode & 0o777}
if samples:
    proof["modelDisks"] = samples
temporary = Path("/work/.acp-proof-writing")
with temporary.open("xb") as f:
    compressor = zlib.compressobj()
    for chunk in json.JSONEncoder(separators=(",", ":")).iterencode(proof):
        f.write(compressor.compress(chunk.encode()))
    f.write(compressor.flush())
    f.flush()
    os.fsync(f.fileno())
temporary.replace("/work/.acp-proof")
(root/"done").touch()
