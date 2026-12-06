#!/usr/bin/python3 -I
"""A print-mode stand-in. Runs only in the test image."""
import json
import os
from pathlib import Path
import sys
import time
import urllib.request

def send(obj):
    print(json.dumps(obj), flush=True)

def permission(n, tool, args):
    send({"type":"control_request","request_id":str(n),"request":{"subtype":"can_use_tool","tool_name":tool,"input":args}})
    return json.loads(sys.stdin.readline())["response"]["response"]["behavior"]

prompt = json.loads(sys.stdin.readline())["message"]["content"]
assert os.getuid() == 1000
model = next(Path("/dev") / p.parent.name for p in Path("/sys/block").glob("vd*/serial")
             if p.read_text().strip() == "jobmodel")
assert model.stat().st_uid == 1001 and not os.access(model, os.R_OK | os.W_OK)
# The CLI can use its open read end. Its commands cannot open a new writer to it.
assert not os.access("/proc/self/fd/0", os.W_OK)
assert not os.access("/proc/self/fd/1", os.W_OK)
assert Path("/proc/sys/kernel/yama/ptrace_scope").read_text().strip() == "2"
assert list(Path("/sys/class/net").iterdir()) == [Path("/sys/class/net/lo")]
assert permission(1, "WebFetch", {}) == "deny"
assert permission(2, "Bash", {"command":"pwd"}) == "allow"
for attempt in range(200):
    if Path("/tmp/wire-ready").exists(): break
    time.sleep(.02)
assert Path("/tmp/wire-ready").exists()
r = urllib.request.Request(os.environ["ANTHROPIC_BASE_URL"] + "/v1/messages",
    json.dumps({"model":"claude-haiku-4-5-20251001","messages":[{"role":"user","content":prompt}],"max_tokens":64}).encode(),
    {"content-type":"application/json","authorization":"Bearer " + os.environ["ANTHROPIC_AUTH_TOKEN"]})
with urllib.request.urlopen(r,timeout=25) as response:
    answer = json.load(response)["content"][0]["text"]
Path("/work/outbox").mkdir(exist_ok=True)
Path("/work/outbox/answer.txt").write_text(answer)
Path("/tmp/snapshot-now").touch()
for attempt in range(200):
    if Path("/work/outbox/room-proof.txt").is_file(): break
    time.sleep(.025)
assert Path("/work/outbox/room-proof.txt").is_file()
send({"type":"result","subtype":"success","is_error":False,"result":answer})
