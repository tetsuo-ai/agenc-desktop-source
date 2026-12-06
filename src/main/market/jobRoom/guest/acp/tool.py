"""Run one command ticket issued by the host. The CLI receives only its output."""
import json
import socket
import sys

with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
    client.connect("/run/acp-tools/run")
    client.sendall(sys.argv[1].encode("ascii") + b"\n")
    with client.makefile("rb") as data:
        result = json.loads(data.readline(1024 * 1024))
    sys.stdout.write(result["output"])
    sys.exit(result["status"])
