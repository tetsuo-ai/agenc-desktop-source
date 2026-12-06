"""Exercise the private grant channel without starting a model or a tool."""
import json
from pathlib import Path
import runpy
import sys
import types
from unittest.mock import patch
import socket
import threading
import unittest

toolroom = runpy.run_path(str(Path(__file__).resolve().parents[3] / "src/main/market/jobRoom/guest/acp/toolroom.py"))

class GrantChannel(unittest.TestCase):
    def test_refused_grant_cancels_one_request(self):
        guest = Path(__file__).resolve().parents[3] / "src/main/market/jobRoom/guest/acp/run.py"
        with patch.dict(sys.modules, {"base": types.ModuleType("base"), "toolroom": types.ModuleType("toolroom")}):
            relay = runpy.run_path(str(guest))
        selected = {"jsonrpc": "2.0", "id": 19, "result": {"outcome": {"outcome": "selected", "optionId": "once"}}}
        reply = {"send": selected, "toolGrant": {"ticket":"b"*32}}
        cancelled = relay["approved_frame"](reply, lambda msg: False)
        self.assertEqual(cancelled["result"], {"outcome":{"outcome":"cancelled"}})
        self.assertEqual(cancelled["id"], 19)
        self.assertEqual(relay["approved_frame"](reply, lambda msg: True), selected)

    def test_complete_unicode_and_refused_oversize(self):
        with socket.socket(socket.AF_UNIX) as server:
            outgoing, incoming = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
            with outgoing, incoming:
                server.bind("")
                server.listen()
                outgoing.settimeout(1)
                thread = threading.Thread(target=toolroom["supervise"], args=(incoming,server,1,"unused",{}),daemon=True)
                thread.start()
                try:
                    grant = {"ticket":"a"*32, "seconds":1, "command":"é"*12000}
                    frame = json.dumps({"grant":grant}).encode()
                    self.assertGreater(len(frame),65536)
                    outgoing.send(frame)
                    self.assertEqual(outgoing.recv(1), b"1")
                    outgoing.send(b"{" + b" " * 200000)
                    self.assertEqual(outgoing.recv(1), b"0")
                    outgoing.send(frame)
                    self.assertEqual(outgoing.recv(1), b"1")
                finally:
                    outgoing.shutdown(socket.SHUT_WR)
                    thread.join(2)


class ReleaseDelivery(unittest.TestCase):
    def test_gives_the_delivery_folder_to_the_job_user_without_following_links(self):
        import os
        import tempfile
        with tempfile.TemporaryDirectory() as work:
            outbox = Path(work) / "outbox"
            outbox.mkdir()
            (outbox / "welcome.txt").write_text("hello")
            (outbox / "link").symlink_to("/etc/passwd")
            release = toolroom["release"]
            calls = []
            with patch.dict(release.__globals__, {"WORK": Path(work)}), \
                 patch("os.lchown", lambda path, uid, gid: calls.append(("lchown", Path(path).name, uid, gid))), \
                 patch("os.chown", lambda path, uid, gid: calls.append(("chown", Path(path).name, uid, gid))):
                release()
            self.assertIn(("lchown", "welcome.txt", 1000, 1000), calls)
            self.assertIn(("lchown", "link", 1000, 1000), calls)
            self.assertIn(("chown", "outbox", 1000, 1000), calls)
            self.assertFalse(any(kind == "chown" and name == "passwd" for kind, name, *_ in calls))
            self.assertEqual(outbox.stat().st_mode & 0o777, 0o755)


class ReleaseMessage(unittest.TestCase):
    def test_the_supervisor_releases_the_folder_on_request_and_reports_failure(self):
        for outcome, expected in ((None, b"1"), (OSError("denied"), b"0")):
            calls = []
            def release():
                calls.append(1)
                if outcome:
                    raise outcome
            with socket.socket(socket.AF_UNIX) as server:
                outgoing, incoming = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
                with outgoing, incoming, patch.dict(toolroom["supervise"].__globals__, {"release": release}):
                    server.bind("")
                    server.listen()
                    outgoing.settimeout(1)
                    thread = threading.Thread(target=toolroom["supervise"], args=(incoming, server, 1, "unused", {}), daemon=True)
                    thread.start()
                    outgoing.send(json.dumps({"release": True}).encode())
                    self.assertEqual(outgoing.recv(1), expected)
                    outgoing.shutdown(socket.SHUT_WR)
                    thread.join(2)
            self.assertEqual(calls, [1])

if __name__ == "__main__":
    unittest.main()
