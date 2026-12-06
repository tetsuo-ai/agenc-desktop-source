"""Relay a single Pi RPC conversation on the private model disk."""
import http.server
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading

sys.path.insert(0, str(Path(__file__).resolve().parent))
import base
import toolroom
from gateway import Gateway


def run():
    Path("/proc/sys/kernel/yama/ptrace_scope").write_text("2")
    command = Path("/run/command").read_text()
    if re.fullmatch(r"# model check [0-9a-f]{32}", command.partition("\n")[0]):
        return base.run()
    if command.strip() != "pi-job":
        return 1
    tool_socket = toolroom.prepare()
    gateway = http.server.HTTPServer(("127.0.0.1", 18321), Gateway)
    gateway.agent = "pi"
    stdin, writer = os.pipe()
    reader, stdout = os.pipe()
    for fd in (writer, reader):
        os.fchmod(fd, 0)
    cli = subprocess.Popen(base.JOB + ["/usr/bin/python3", "-I", "/agent/start.py"],
                           env=base.ENV, cwd="/work", stdin=stdin, stdout=stdout,
                           stderr=subprocess.DEVNULL, close_fds=True)
    os.close(stdin)
    os.close(stdout)
    # The shared supervisor runs each approved command outside the model gateway and under a lifetime limit.
    supervise = toolroom.start(tool_socket, cli.pid, "pi", base.ENV, (writer, reader, gateway.fileno()))
    gateway.verify_request = lambda conn, address: address[0] == "127.0.0.1" and supervise({"peer": address[1]})
    channel = base.become_relay()
    gateway.channel = channel
    threading.Thread(target=gateway.serve_forever, daemon=True).start()
    with os.fdopen(writer, "wb") as sink, os.fdopen(reader, "rb") as source:
        reply = channel.exchange({"pi": "start"})
        while True:
            if "send" in reply:
                frame = reply["send"]
                if "toolGrant" in reply and not supervise({"grant": reply["toolGrant"]}):
                    frame = {**frame, "confirmed": False}
                sink.write(json.dumps(frame, separators=(",", ":")).encode() + b"\n")
                sink.flush()
            if reply.get("stop"):
                return 1
            if reply.get("done") is True:
                if not supervise({"release": True}):
                    raise RuntimeError("The delivery folder could not be released.")
                print('{"complete":true}')
                return 0
            line = source.readline(base.SLOT + 1)
            if len(line) > base.SLOT or not line.endswith(b"\n"):
                return 1
            reply = channel.exchange({"pi": "message", "message": json.loads(line)})


if __name__ == "__main__":
    try:
        sys.exit(run())
    except Exception:
        sys.exit("The Pi room could not finish.")
