"""Check gateway socket ownership on a private loopback interface."""
import os
import socket
import subprocess
import sys

sys.path.insert(0, "/")
from toolroom import native_peer

with socket.socket() as server, socket.socket() as agent:
    server.bind(("127.0.0.1", 18321))
    server.listen()
    server.settimeout(3)
    agent.connect(server.getsockname())
    conn, (_, port) = server.accept()
    with conn:
        assert native_peer(os.getpid(), sys.executable, port)
        assert not native_peer(os.getpid(), "/usr/bin/true", port)
    # A child of the same user can run the identical executable.
    program = "import sys,socket; s=socket.create_connection(('127.0.0.1',18321)); sys.stdin.read(1)"
    with subprocess.Popen([sys.executable, "-I", "-c", program], stdin=subprocess.PIPE) as other:
        try:
            conn, (_, port) = server.accept()
            with conn:
                assert native_peer(other.pid, sys.executable, port)
                assert not native_peer(os.getpid(), sys.executable, port)
        finally:
            other.stdin.close()
