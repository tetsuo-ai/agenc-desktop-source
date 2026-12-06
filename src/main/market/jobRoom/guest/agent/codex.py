"""Drive one pinned Codex app-server on a private job disk."""
import base64
import http.server
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import subprocess
import sys
import threading

# The shared channel and privilege drop come from the pinned room root.
shared = runpy.run_path("/agent/run.py") if __name__ == "__main__" else {}
MODEL = "gpt-5.4-mini"
HOST = "127.0.0.1:18321"
LIMIT = 512 * 1024
TOOL = {"type": "function", "name": "room_shell", "description": "Run a foreground Bash command inside the job room.",
        "inputSchema": {"type": "object", "properties": {"command": {"type": "string"}},
                        "required": ["command"], "additionalProperties": False}, "deferLoading": False}


class Gateway(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            request = self.raw_requestline.split()
            lengths = self.headers.get_all("Content-Length", [])
            if (len(request) != 3 or request[1] != b"/v1/responses" or
                    self.headers.get_all("Host") != [HOST] or
                    self.headers.get_all("Authorization") != ["Bearer room-placeholder"] or
                    self.headers.get_all("Transfer-Encoding") or self.headers.get_all("Content-Encoding") or
                    len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,6}", lengths[0])):
                raise ValueError()
            size = int(lengths[0])
            if not 0 < size <= LIMIT:
                raise ValueError()
            raw = self.rfile.read(size)
            if len(raw) != size:
                raise ValueError()
            result = self.server.channel.exchange({"method": "POST", "path": request[1].decode(),
                "host": HOST, "authorization": "Bearer room-placeholder", "body": json.loads(raw)})
            body = result["body"].encode()
            self.send_response(result["status"])
            self.send_header("Content-Type", result["type"])
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (KeyError, ValueError, OSError):
            self.send_error(400)

    def log_message(self, *_):
        pass


def send(pipe, value):
    pipe.write(json.dumps(value).encode() + b"\n")
    pipe.flush()


def receive(pipe):
    line = pipe.readline(1024 * 1024 + 1)
    if not line or len(line) > 1024 * 1024:
        raise ValueError("Bad agent frame.")
    return json.loads(line)


def shell_loop():
    # Only a ticket goes to this unprivileged client. The supervisor owns the command.
    while True:
        try:
            ticket = receive(sys.stdin.buffer)
        except ValueError:
            return
        if not isinstance(ticket, str) or not re.fullmatch("[0-9a-f]{32}", ticket):
            return
        result = subprocess.run(["/usr/bin/python3", "-I", "/agent/tool.py", ticket],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, close_fds=True)
        send(sys.stdout.buffer, {"success": result.returncode == 0, "contentItems": [
            {"type": "inputText", "text": result.stdout[:8192].decode(errors="replace")}]})


def child_process(args, env):
    read_input, write_input = os.pipe()
    read_output, write_output = os.pipe()
    for fd in (write_input, read_output):
        os.fchmod(fd, 0)
    child = subprocess.Popen(shared["JOB"] + args, env=env, cwd="/work", stdin=read_input, stdout=write_output,
                     stderr=subprocess.DEVNULL, close_fds=True)
    os.close(read_input)
    os.close(write_output)
    return child, (os.fdopen(write_input, "wb"), os.fdopen(read_output, "rb"))


def drive(prompt, channel, agent, shell, authorize):
    writer, reader = agent
    def call(i, method, params):
        send(writer, {"id": i, "method": method, "params": params})
        while True:
            reply = receive(reader)
            if reply.get("id") == i and "method" not in reply:
                return reply["result"]
            if "id" in reply:
                raise ValueError("Unexpected request at startup.")

    call(1, "initialize", {"clientInfo": {"name": "agenc_desktop", "title": "AgenC Desktop", "version": "0.1.17"},
                           "capabilities": {"experimentalApi": True}})
    send(writer, {"method": "initialized"})
    thread = call(2, "thread/start", {"model": MODEL, "modelProvider": "room", "cwd": "/work",
        "approvalPolicy": "never", "sandbox": "read-only", "ephemeral": True, "dynamicTools": [TOOL],
        "baseInstructions": "Complete the paid job in the room. Use room_shell for commands. Put delivery files in /work/outbox."})["thread"]["id"]
    turn = call(3, "turn/start", {"threadId": thread, "input": [{"type": "text", "text": prompt}]})["turn"]["id"]
    answer = ""
    while True:
        msg = receive(reader)
        method, params = msg.get("method"), msg.get("params", {})
        if "id" in msg:
            if (method == "item/tool/call" and params.get("threadId") == thread and params.get("turnId") == turn and
                    params.get("tool") == "room_shell" and not params.get("namespace")):
                vote = channel.exchange({"permission": "Bash", "input": params.get("arguments")})
                ticket = secrets.token_hex(16)
                grant = vote.get("updatedInput", {})
                if vote.get("behavior") == "allow" and authorize({"grant": {"ticket": ticket,
                        "command": grant["command"], "seconds": grant["timeout"] // 1000}}):
                    send(shell[0], ticket)
                    result = receive(shell[1])
                else:
                    result = {"success": False, "contentItems": [{"type": "inputText", "text": "Command refused."}]}
                send(writer, {"id": msg["id"], "result": result})
            else:
                send(writer, {"id": msg["id"], "error": {"code": -32601, "message": "Unavailable in the job room."}})
        elif params.get("threadId") == thread:
            if method == "item/completed" and params.get("turnId") == turn:
                item = params.get("item", {})
                if item.get("type") == "agentMessage":
                    answer = item["text"]
            if method == "turn/completed" and params["turn"]["id"] == turn:
                if params["turn"]["status"] != "completed" or not isinstance(answer, str) or not answer.strip():
                    raise ValueError("Incomplete turn.")
                print(json.dumps({"answer": answer}))
                return


def run():
    Path("/proc/sys/kernel/yama/ptrace_scope").write_text("2")
    command = Path("/run/command").read_text()
    if command.startswith("# model check "):
        return shared["run"]()
    match = re.fullmatch(r"agent-job ([A-Za-z0-9+/]+=*)\s*", command)
    if not match:
        raise ValueError("Unknown job command.")
    prompt = json.loads(base64.b64decode(match[1], validate=True))
    home = Path("/work/.room-codex")
    home.mkdir(mode=0o700)
    os.chown(home, 1000, 1000)
    env = {**shared["ENV"], "CODEX_HOME": "/work/.room-codex", "ROOM_MODEL_KEY": "room-placeholder"}
    settings = ['model_provider="room"', 'model_providers.room.name="Job room"',
                'model_providers.room.base_url="http://' + HOST + '/v1"', 'model_providers.room.env_key="ROOM_MODEL_KEY"',
                'model_providers.room.wire_api="responses"', 'model_providers.room.supports_websockets=false',
                'model_providers.room.requires_openai_auth=false', 'model_providers.room.request_max_retries=0',
                'model_providers.room.stream_max_retries=0', 'analytics.enabled=false', 'feedback.enabled=false',
                'check_for_update_on_startup=false', 'web_search="disabled"', 'model_reasoning_effort="none"',
                # The job's model reads only the room's instructions and the job: no skills catalog, and none of Codex's
                # own sandbox and folder notes, which describe Codex's tools (read only) and not the room's one tool.
                'skills.include_instructions=false', 'skills.bundled.enabled=false', 'include_apps_instructions=false',
                'include_permissions_instructions=false', 'include_environment_context=false']
    args = ["/agent/codex", "app-server", "--listen", "stdio://"]
    for setting in settings:
        args.extend(["-c", setting])
    gateway = http.server.HTTPServer(("127.0.0.1", 18321), Gateway)
    tools = runpy.run_path("/agent/toolroom.py")
    tools["programs"]["codex"] = "/agent/codex"
    server = tools["prepare"]()
    _, shell = child_process(["/usr/bin/python3", "-I", "/agent/codex.py", "shell"], shared["ENV"])
    cli, agent = child_process(args, env)
    fds = [pipe.fileno() for pipe in (*agent, *shell)]
    authorize = tools["start"](server, cli.pid, "codex", shared["ENV"], [*fds, gateway.fileno()])
    gateway.verify_request = lambda conn, peer: peer[0] == "127.0.0.1" and authorize({"peer": peer[1]})
    gateway.channel = shared["become_relay"]()
    threading.Thread(target=gateway.serve_forever, daemon=True).start()
    try:
        drive(prompt, gateway.channel, agent, shell, authorize)
        if not authorize({"release": True}):
            raise RuntimeError("The delivery folder could not be released.")
    finally:
        gateway.server_close()
        os.close(gateway.channel.fd)
        for pipe in (*agent, *shell):
            pipe.close()
    return 0


if __name__ == "__main__":
    try:
        sys.exit(shell_loop() if sys.argv[1:] == ["shell"] else run())
    except Exception:
        sys.exit("The Codex room could not finish.")
