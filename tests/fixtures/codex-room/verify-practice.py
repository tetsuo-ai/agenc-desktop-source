"""Recheck a completed Codex practice receipt and the files the buyer downloaded."""
import base64
import hashlib
import ipaddress
import json
import lzma
from pathlib import Path
import re
import struct
import sys
import zlib


def sha(data):
    return hashlib.sha256(data).hexdigest()


def loopback_packets(pcap):
    assert pcap[:4] == bytes.fromhex("d4c3b2a1")
    assert struct.unpack_from("<I", pcap, 20)[0] == 1
    offset, count = 24, 0
    endpoints = set()
    while offset < len(pcap):
        size, original = struct.unpack_from("<II", pcap, offset + 8)
        offset += 16
        frame = pcap[offset:offset + size]
        assert size == len(frame) == original
        assert frame[12:14] == bytes.fromhex("0800") and frame[14] >> 4 == 4
        endpoints.update(str(ipaddress.IPv4Address(ip)) for ip in [frame[26:30], frame[30:34]])
        offset += size
        count += 1
    assert offset == len(pcap) and count > 0 and endpoints == {"127.0.0.1"}
    return count


def verify(folder):
    receipt = json.loads((folder / "practice-job.json").read_bytes())
    assert receipt["network"] == "sandbox" and receipt["status"] == "paid" and receipt["verified"]
    plan = receipt["setting"]["choice"] == "codex-plan"
    assert receipt["setting"]["choice"] in ("codex-api","codex-plan")
    assert receipt["setting"]["chatgptConfigured"] == plan
    assert all(receipt[key] for key in ["fundingQuoteConfirmed", "claimQuoteConfirmed", "submitQuoteConfirmed"])
    assert receipt["payout"]["lamports"] == ("57000000" if plan else "1140000")
    calls = receipt["providerCalls"]
    assert [c["path"] for c in calls] == (["/v1/responses"] if plan else ["/v1/responses/input_tokens", "/v1/responses"]) * 2
    assert receipt["admissionChecks"] > 0
    if plan:
        assert receipt["oauth"]["consents"] == receipt["oauth"]["codeExchanges"] == 1
        assert receipt["oauth"]["renewals"] >= 1
    else:
        assert receipt["installedAfterWalletStart"]
    assert all(c["authorized"] and c["hasJobText"] for c in calls)

    encoded = (folder / "paid-job-capture.b64").read_bytes()
    snapshot = (folder / "paid-job-snapshot.json").read_bytes()
    assert snapshot == lzma.decompress(base64.b64decode(encoded, validate=True))
    guest = json.loads(snapshot)
    files = {p: base64.b64decode(data, validate=True) for p, data in guest["files"].items()}
    assert guest["interfaces"] == ["lo"]
    assert guest["boundary"] == {"jobUid": 1000, "relayUid": 1001, "deviceUid": 1001, "deviceMode": 0o600}
    disk = (folder / "paid-job-model.raw").read_bytes()
    packets = (folder / "paid-job-loopback.pcap").read_bytes()
    assert len(disk) == 2 * (4096 + 1024 * 1024)
    assert disk == zlib.decompress(base64.b64decode(guest["disk"], validate=True))
    assert packets == base64.b64decode(guest["capture"], validate=True)
    assert sha(disk) == receipt["capture"]["modelDiskSha256"]
    assert sha(packets) == receipt["capture"]["packetSha256"]

    answer = files["/work/outbox/answer.txt"]
    assert answer.decode() == receipt["answer"]
    downloaded = {"answer.txt": answer}
    width = 240 * 1024
    for i, start in enumerate(range(0, len(encoded), width)):
        name = "room-proof.txt" if i == 0 else f"room-proof-{i}.txt"
        downloaded[name] = encoded[start:start + width]
    assert set(downloaded) == {entry["name"] for entry in receipt["files"]}
    for entry in receipt["files"]:
        data = downloaded[entry["name"]]
        assert len(data) == entry["bytes"] and sha(data) == entry["sha256"]
    for data in [disk, packets]:
        assert b"Bearer room-placeholder" in data and answer in data
    environ = [v for path, v in files.items() if path.endswith("/environ")]
    argv = [v for path, v in files.items() if path.endswith("/cmdline")]
    assert any(b"ROOM_MODEL_KEY=room-placeholder" in value for value in environ)
    assert any(b"/agent/codex" in value for value in argv)
    marker = re.compile(rb"fake-local-[a-f0-9]{64}")
    assert not any(marker.search(data) for data in [disk, packets, *files.values(), (folder / "desktop.log").read_bytes()])
    assert receipt["capture"]["hostCredentialSeen"] is False and receipt["hostCredentialInLog"] is False
    return {
        "task": receipt["task"], "sandboxPayoutLamports": receipt["payout"]["lamports"],
        "downloadedSha256": {name: sha(data) for name, data in downloaded.items()},
        "loopbackPackets": loopback_packets(packets), "endpoints": ["127.0.0.1"],
        "packetBytes": len(packets), "packetSha256": sha(packets),
        "modelBytes": len(disk), "modelSha256": sha(disk), "capturedPaths": len(files),
        "processEnvironments": len(environ), "argumentLists": len(argv), "credentialMatches": 0,
    }


if __name__ == "__main__":
    print(json.dumps(verify(Path(sys.argv[1])), indent=2))
