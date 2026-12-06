"""Check the original HTTP target and duplicate header handling on a real loopback socket."""
from http.client import HTTPConnection
from http.server import HTTPServer
import importlib.util
from pathlib import Path
import runpy
import sys
import threading

sys.dont_write_bytecode = True
guest = Path(__file__).resolve().parents[3] / "src/main/market/jobRoom/guest"
spec = importlib.util.spec_from_file_location("base", guest / "agent/run.py")
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
sys.modules["base"] = base
handler = runpy.run_path(str(guest / "acp/run.py"))["Gateway"]


class Record:
    def __init__(self):
        self.requests = []

    def exchange(self, request):
        self.requests.append(request)
        return {"status": 200, "body": "{}", "type": "application/json"}


for agent in ("grok", "opencode", "opencode-go", "hermes", "antigravity"):
    google = agent == "antigravity"
    key = "X-Goog-Api-Key" if google else "Authorization"
    value = "room-placeholder" if google else "Bearer room-placeholder"
    path = "/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse" if google else "/v1/chat/completions"
    with HTTPServer(("127.0.0.1", 0), handler) as server:
        server.agent = agent
        server.channel = Record()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        def request(target, extra=()):
            conn = HTTPConnection(*server.server_address, timeout=3)
            try:
                conn.putrequest("POST", target, skip_host=True)
                for name, text in [("Host", base.ADDRESS), (key, value), ("Content-Length", "2"), *extra]:
                    conn.putheader(name, text)
                conn.endheaders(b"{}")
                return conn.getresponse().status
            finally:
                conn.close()
        assert request(path, [("X-Unused", "discard-me")]) == 200
        for target in ["/" + path, path + "/", path + "&extra=1", "https://example.test" + path]:
            assert request(target) == 400
        for extra in [[(key, value)], [("Host", base.ADDRESS)], [("Content-Length", "2")],
                      [("Transfer-Encoding", "chunked")], [("Authorization" if google else "X-Goog-Api-Key", value)]]:
            assert request(path, extra) == 400
        assert server.channel.requests == [{"method": "POST", "host": base.ADDRESS, "path": path,
                                           "authorization": value, "body": {}}]
        server.shutdown()
        thread.join()
