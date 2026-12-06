"""Relay the pinned agent's stdio and loopback HTTP over the room model device."""
import http.server
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import base
import toolroom

ROOT = Path(__file__).resolve().parent
AGENTS = {"grok", "opencode", "opencode-go", "hermes", "antigravity"}
GEMINI = "/v1beta/models/gemini-3.8-flash"
CHAT = "/v1/chat/completions"


def approved_frame(reply, supervise):
    if "toolGrant" in reply and not supervise({"grant": reply["toolGrant"]}):
        frame = reply["send"]
        return {"jsonrpc": "2.0", "id": frame["id"], "result": {"outcome": {"outcome": "cancelled"}}}
    return reply.get("send")


class Gateway(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            google = self.server.agent == "antigravity"
            routes = (GEMINI + ":generateContent", GEMINI + ":streamGenerateContent?alt=sse") if google else (CHAT,)
            # Read the original request target before BaseHTTPRequestHandler can rewrite it.
            words = self.raw_requestline.split()
            target = words[1].decode("ascii") if len(words) == 3 else ""
            auth = "x-goog-api-key" if google else "authorization"
            placeholder = "room-placeholder" if google else "Bearer room-placeholder"
            lens = self.headers.get_all("Content-Length", [])
            if (target not in routes or self.headers.get_all("Host") != [base.ADDRESS]
                    or self.headers.get_all(auth) != [placeholder]
                    or self.headers.get_all("authorization" if google else "x-goog-api-key")
                    or self.headers.get_all("Transfer-Encoding") or len(lens) != 1
                    or not re.fullmatch(r"[0-9]{1,6}", lens[0])):
                raise ValueError()
            n = int(lens[0])
            if not 0 < n <= 512 * 1024:
                raise ValueError()
            raw = self.rfile.read(n)
            if len(raw) != n:
                raise ValueError()
            reply = self.server.channel.exchange({"method": "POST", "host": base.ADDRESS, "path": target,
                "authorization": placeholder, "body": json.loads(raw)})
            data = reply["body"].encode()
            self.send_response(reply["status"])
            self.send_header("Content-Type", reply["type"])
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (ValueError, KeyError, OSError):
            self.send_error(400)

    def log_message(self, *_):
        pass


def run():
    Path("/proc/sys/kernel/yama/ptrace_scope").write_text("2")
    command = Path("/run/command").read_text()
    if re.fullmatch(r"# model check [0-9a-f]{32}", command.partition("\n")[0]):
        return base.run()
    match = re.fullmatch(r"acp-job ([a-z-]+)\s*", command)
    if not match or match[1] not in AGENTS:
        return 1
    agent = match[1]
    if agent == "antigravity":
        # The CLI requires a PTY for a command. Only this VM's job user opens these terminals.
        Path("/dev/pts").mkdir(exist_ok=True)
        subprocess.run(["/bin/mount", "-t", "devpts", "-o",
                        "newinstance,nosuid,noexec,max=32,mode=0600,ptmxmode=0666", "devpts", "/dev/pts"], check=True)
        if not os.path.lexists("/dev/ptmx"):
            os.symlink("pts/ptmx", "/dev/ptmx")
    tool_socket = toolroom.prepare()
    gateway = http.server.HTTPServer(("127.0.0.1", 18321), Gateway)
    gateway.agent = agent
    stdin, writer = os.pipe()
    reader, stdout = os.pipe()
    for fd in (writer, reader):
        os.fchmod(fd, 0)
    launch = base.JOB + ["/usr/bin/python3", "-I", "/agent/start.py", agent]
    # Hermes has a stdio viewer and a separate inference process. Start the latter
    # ourselves so the socket owner is a known child of the trusted guest launcher.
    engine = None
    if agent == "hermes":
        engine = subprocess.Popen(launch + ["model-process"], env=base.ENV, cwd="/work",
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
        until = time.clock_gettime(time.CLOCK_BOOTTIME) + 30
        while not Path("/work/.hermes/gateway.sock").is_socket():
            if engine.poll() is not None or time.clock_gettime(time.CLOCK_BOOTTIME) >= until:
                raise RuntimeError("The pinned Hermes model process could not start")
            time.sleep(.05)
    cli = subprocess.Popen(launch,
                     env=base.ENV, cwd="/work", stdin=stdin, stdout=stdout,
                     stderr=subprocess.DEVNULL, close_fds=True)
    os.close(stdin)
    os.close(stdout)
    supervise = toolroom.start(tool_socket, (engine or cli).pid, agent, base.ENV, (writer, reader, gateway.fileno()))
    gateway.verify_request = lambda conn, address: address[0] == "127.0.0.1" and supervise({"peer": address[1]})
    channel = base.become_relay()
    gateway.channel = channel
    threading.Thread(target=gateway.serve_forever, daemon=True).start()
    with os.fdopen(writer, "wb") as sink, os.fdopen(reader, "rb") as source:
        reply = channel.exchange({"acp": "start"})
        while True:
            frame = approved_frame(reply, supervise)
            if frame is not None:
                sink.write(json.dumps(frame, separators=(",", ":")).encode() + b"\n")
                sink.flush()
            if reply.get("done") is True:
                if not supervise({"release": True}):
                    raise RuntimeError("The delivery folder could not be released.")
                print('{"complete":true}')
                return 0
            line = source.readline(base.SLOT + 1)
            if not line or len(line) > base.SLOT:
                return 1
            reply = channel.exchange({"acp": "message", "message": json.loads(line)})


if __name__ == "__main__":
    try:
        sys.exit(run())
    except Exception:
        sys.exit("The room agent could not finish.")
