"""Drive one Claude Code print session inside the room."""
import base64
import glob
import http.server
import json
import mmap
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import threading
import time

BLOCK = 4096
SLOT = 1024 * 1024
MODEL = "claude-haiku-4-5-20251001"
ADDRESS = "127.0.0.1:18321"


class Channel:
    def __init__(self):
        for disk in glob.glob("/sys/block/vd*/serial"):
            with open(disk) as serial:
                if serial.read().strip() == "jobmodel":
                    name = disk.split("/")[-2]
                    self.fd = os.open("/dev/" + name, os.O_RDWR | os.O_DIRECT)
                    break
        else:
            raise ValueError("No model channel.")
        self.lock = threading.Lock()
        self.seq = 0

    def exchange(self, message):
        raw = json.dumps(message, separators=(",", ":")).encode()
        if len(raw) > SLOT:
            raise ValueError("Request too large.")
        with self.lock, mmap.mmap(-1, SLOT) as buf:
            self.seq += 1
            buf[:len(raw)] = raw
            size = (len(raw) + BLOCK - 1) // BLOCK * BLOCK
            if os.pwritev(self.fd, [memoryview(buf)[:size]], BLOCK) != size:
                raise ValueError("Short write.")
            struct.pack_into("<II", buf, 0, self.seq, len(raw))
            if os.pwritev(self.fd, [memoryview(buf)[:BLOCK]], 0) != BLOCK:
                raise ValueError("Short header.")
            offset = SLOT + BLOCK
            while True:
                if os.preadv(self.fd, [memoryview(buf)[:BLOCK]], offset) != BLOCK:
                    raise ValueError("Short header.")
                seq, length = struct.unpack_from("<II", buf)
                if seq == self.seq:
                    break
                time.sleep(0.02)
            if not 0 < length <= SLOT:
                raise ValueError("Bad reply.")
            size = (length + BLOCK - 1) // BLOCK * BLOCK
            if os.preadv(self.fd, [memoryview(buf)[:size]], offset + BLOCK) != size:
                raise ValueError("Short reply.")
            return json.loads(buf[:length])


class Gateway(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            # The base handler normalizes a leading double slash in self.path.
            request = self.raw_requestline.split()
            if len(request) != 3 or request[1] not in (b"/v1/messages", b"/v1/messages?beta=true"):
                raise ValueError()
            lengths = self.headers.get_all("Content-Length", [])
            if (self.headers.get_all("Host") != [ADDRESS] or
                    self.headers.get_all("Authorization") != ["Bearer room-placeholder"] or
                    self.headers.get_all("Transfer-Encoding") or len(lengths) != 1 or
                    not re.fullmatch(r"[0-9]{1,6}", lengths[0])):
                raise ValueError()
            length = int(lengths[0])
            if not 0 < length <= 512 * 1024:
                raise ValueError()
            raw = self.rfile.read(length)
            if len(raw) != length:
                raise ValueError()
            result = self.server.channel.exchange({
                "method": "POST", "path": self.path, "host": self.headers.get("Host"),
                "authorization": self.headers.get("Authorization"),
                "body": json.loads(raw),
            })
            data = result["body"].encode()
            self.send_response(result["status"])
            self.send_header("Content-Type", result["type"])
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (ValueError, KeyError, OSError):
            self.send_error(400)

    def log_message(self, *_):
        pass


# PID 1 runs this pinned launcher with its console descriptors closed.
# The command disk and the pinned root are the only inputs used before the UID split.
JOB = ["/usr/bin/setpriv", "--reuid=1000", "--regid=1000", "--clear-groups", "--no-new-privs",
       "--inh-caps=-all", "--ambient-caps=-all", "--bounding-set=-all"]
ENV = {"HOME": "/work", "USER": "job", "LOGNAME": "job", "SHELL": "/bin/bash",
       "PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8", "TMPDIR": "/tmp",
       "TERM": "dumb", "MPLBACKEND": "Agg"}


def become_relay():
    os.setgroups([])
    os.setgid(1001)
    os.setuid(1001)
    return Channel()


def run():
    # Job descendants must never trace the CLI or reopen a permission pipe.
    Path("/proc/sys/kernel/yama/ptrace_scope").write_text("2")
    command = Path("/run/command").read_text()
    first_line = command.partition("\n")[0]
    probe = re.fullmatch(r"# model check ([0-9a-f]{32})", first_line)
    if probe:
        child = subprocess.Popen(JOB + ["/bin/bash", "/run/command"], env=ENV, cwd="/work")
        channel = become_relay()
        return child.wait() if channel.exchange("check") == probe[1] else 1

    session = re.fullmatch(r"agent-job ([A-Za-z0-9+/]+=*)\s*", command)
    if not session:
        return 1
    request = json.loads(base64.b64decode(session[1], validate=True))
    env = {**ENV, "ANTHROPIC_BASE_URL": "http://" + ADDRESS,
           "ANTHROPIC_AUTH_TOKEN": "room-placeholder", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
           "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1", "DISABLE_AUTOUPDATER": "1"}
    args = ["/agent/claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json",
            "--verbose", "--model", MODEL, "--restricted", "--permission-mode", "default",
            "--permission-prompt-tool", "stdio", "--tools", "Bash", "--strict-mcp-config",
            "--setting-sources", "", "--no-session-persistence", "--no-chrome",
            "--settings", '{"permissions":{"ask":["Bash"]},"disableAllHooks":true}',
            "--append-system-prompt", "Use Bash inside the job room. Put delivery files in /work/outbox."]
    # Bind before starting the CLI. Only the relay owns the model device.
    gateway = http.server.HTTPServer(("127.0.0.1", 18321), Gateway)
    read_input, write_input = os.pipe()
    read_output, write_output = os.pipe()
    for fd in (write_input, read_output):
        os.fchmod(fd, 0)
    subprocess.Popen(JOB + args, env=env, cwd="/work", stdin=read_input, stdout=write_output,
                     stderr=subprocess.DEVNULL, close_fds=True)
    os.close(read_input)
    os.close(write_output)
    channel = become_relay()
    gateway.channel = channel
    threading.Thread(target=gateway.serve_forever, daemon=True).start()
    with os.fdopen(write_input, "wb") as agent_input, os.fdopen(read_output, "rb") as agent_output:
        def send(obj):
            agent_input.write(json.dumps(obj).encode() + b"\n")
            agent_input.flush()
        try:
            send({"type": "user", "session_id": "", "parent_tool_use_id": None,
                  "message": {"role": "user", "content": request}})
            while True:
                line = agent_output.readline(SLOT + 1)
                if not line or len(line) > SLOT:
                    return 1
                msg = json.loads(line)
                if msg.get("type") == "control_request":
                    req = msg.get("request", {})
                    vote = channel.exchange({"permission": req.get("tool_name"), "input": req.get("input")}) if req.get("subtype") == "can_use_tool" else {}
                    send({"type": "control_response", "response": {"subtype": "success", "request_id": msg["request_id"],
                          "response": vote if "behavior" in vote else {"behavior": "deny", "message": "Unavailable in this room."}}})
                elif msg.get("type") == "result":
                    if msg.get("subtype") != "success" or msg.get("is_error") or not isinstance(msg.get("result"), str):
                        return 1
                    print(json.dumps({"answer": msg["result"]}))
                    return 0
        finally:
            gateway.server_close()
            os.close(channel.fd)


if __name__ == "__main__":
    try:
        sys.exit(run())
    except Exception:
        sys.exit("The room agent could not finish.")
