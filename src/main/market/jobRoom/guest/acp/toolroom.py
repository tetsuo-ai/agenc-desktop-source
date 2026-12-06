"""Privileged guest supervisor for the pinned native agent and its isolated tools."""
import ctypes
import json
import os
from pathlib import Path
import re
import resource
import select
import socket
import struct
import subprocess
import tempfile
import time
import threading

CONTROL = Path("/run/acp-tools")
GROUPS = CONTROL / "groups"
WORK = Path("/work")
TOOL_UID = 1002
MAX_OUTPUT = 64 * 1024
MAX_COMMAND = 32768
# JSON may use six bytes for each control character in the command.
MAX_GRANT_FRAME = 6 * MAX_COMMAND + 256
programs = {"grok": "/agent/grok", "opencode": "/agent/opencode", "opencode-go": "/agent/opencode",
            "antigravity": "/agent/agy", "hermes": "/agent/hermes/runtime/bin/python3.14", "pi": "/agent/pi"}


def native_peer(pid, executable, port):
    """Bind this accepted loopback socket to an open fd of the pinned process."""
    try:
        if not os.path.samefile(f"/proc/{pid}/exe", executable):
            return False
        local = f"0100007F:{port:04X}"
        remote = f"0100007F:{18321:04X}"
        rows = (line.split() for line in Path("/proc/net/tcp").read_text().splitlines()[1:])
        inode = next((r[9] for r in rows if r[1] == local and r[2] == remote and r[3] == "01"), None)
        if not inode or inode == "0":
            return False
        target = f"socket:[{inode}]"
        for fd in Path(f"/proc/{pid}/fd").iterdir():
            try:
                if os.readlink(fd) == target:
                    return True
            except FileNotFoundError:
                continue
    except (OSError, ValueError, IndexError):
        pass
    return False


def prepare():
    CONTROL.mkdir(mode=0o711)
    GROUPS.mkdir(mode=0o700)
    subprocess.run(["/bin/mount", "-t", "cgroup2", "-o", "nodev,nosuid,noexec", "none", str(GROUPS)], check=True)
    private = WORK / ".tool-work"
    for path, mode in ((private, 0o1770), (private / "outbox", 0o770), (WORK / "outbox", 0o770)):
        path.mkdir(exist_ok=True)
        os.chown(path, 0, TOOL_UID)
        os.chmod(path, mode)
    # Bind while every directory entry still belongs to the supervisor.
    subprocess.run(["/bin/mount", "--bind", "/work/outbox", "/work/.tool-work/outbox"], check=True)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(str(CONTROL / "run"))
    os.chown(CONTROL / "run", 0, 1000)
    os.chmod(CONTROL / "run", 0o660)
    server.listen(2)
    return server


def enter(group, until):
    # This is a fork of the single-threaded supervisor. No untrusted code has run.
    (group / "cgroup.procs").write_text(str(os.getpid()))
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.unshare(0x40000000 | 0x00020000) != 0:  # CLONE_NEWNET | CLONE_NEWNS
        raise OSError(ctypes.get_errno(), "Cannot isolate the command")
    def mount(src, dest, fs, flags, options=None):
        if libc.mount(src, dest, fs, ctypes.c_ulong(flags), options) != 0:
            raise OSError(ctypes.get_errno(), "Cannot mount the command workspace")
    mount(None, b"/", None, (1 << 18) | (1 << 14))  # MS_PRIVATE | MS_REC
    mount(b"/work/.tool-work", b"/work", None, 4096 | (1 << 14))
    mount(b"tmpfs", b"/tmp", b"tmpfs", 2 | 4, b"mode=1777,size=32m")
    resource.setrlimit(resource.RLIMIT_FSIZE, (8 * 1024 * 1024, 8 * 1024 * 1024))
    os.chdir("/work")
    if time.clock_gettime(time.CLOCK_BOOTTIME) >= until:
        raise TimeoutError("The command approval expired")


def execute(ticket, grant, env):
    group = GROUPS / ticket
    group.mkdir()
    proc = None
    try:
        with tempfile.TemporaryFile(dir=CONTROL) as output:
            proc = subprocess.Popen(["/usr/bin/setpriv", "--reuid=1002", "--regid=1002", "--clear-groups",
                "--no-new-privs", "--inh-caps=-all", "--ambient-caps=-all", "--bounding-set=-all",
                "/bin/bash", "--noprofile", "--norc", "-c", grant["command"]], env=env, stdin=subprocess.DEVNULL,
                stdout=output, stderr=subprocess.STDOUT, close_fds=True, preexec_fn=lambda: enter(group, grant["until"]))
            try:
                status = 124
                while time.clock_gettime(time.CLOCK_BOOTTIME) < grant["until"]:
                    left = grant["until"] - time.clock_gettime(time.CLOCK_BOOTTIME)
                    try:
                        status = proc.wait(timeout=max(0, min(.05, left)))
                        break
                    except subprocess.TimeoutExpired:
                        continue
            finally:
                (group / "cgroup.kill").write_text("1")
                proc.wait(timeout=2)
                for _ in range(200):
                    if "populated 0" in (group / "cgroup.events").read_text():
                        break
                    time.sleep(.01)
                else:
                    raise RuntimeError("The command group did not stop")
            output.seek(0)
            return {"status": status if 0 <= status < 256 else 1, "output": output.read(MAX_OUTPUT).decode(errors="replace")}
    finally:
        if group.exists():
            (group / "cgroup.kill").write_text("1")
            group.rmdir()


def supervise(control, server, pid, executable, env):
    grant = None
    while True:
        readers, _, _ = select.select([control, server], [], [])
        if control in readers:
            raw, _, flags, _ = control.recvmsg(MAX_GRANT_FRAME)
            if not raw:
                return
            allowed = False
            try:
                if flags & socket.MSG_TRUNC:
                    raise ValueError("Incomplete grant frame")
                msg = json.loads(raw)
                if not isinstance(msg, dict):
                    raise ValueError("Invalid grant frame")
                if set(msg) == {"peer"}:
                    port = msg["peer"]
                    allowed = type(port) is int and 0 < port <= 65535 and native_peer(pid, executable, port)
                elif set(msg) == {"release"}:
                    # The supervisor alone may still change owners. The room is done and no command is armed.
                    grant = None
                    try:
                        release()
                        allowed = True
                    except OSError:
                        allowed = False
                else:
                    grant = None
                    saved = msg["grant"]
                    # Codex also uses this channel. Older callers supply whole seconds.
                    if "timeoutMs" in saved:
                        timeout = saved["timeoutMs"]
                    else:
                        seconds = saved["seconds"]
                        timeout = seconds * 1000 if type(seconds) is int else 0
                    allowed = (type(timeout) is int and 0 < timeout <= 600000
                               and isinstance(saved["ticket"], str) and re.fullmatch("[0-9a-f]{32}", saved["ticket"])
                               and isinstance(saved["command"], str) and "\x00" not in saved["command"] and 0 < len(saved["command"].encode()) <= MAX_COMMAND)
                    if allowed:
                        grant = dict(saved, until=time.clock_gettime(time.CLOCK_BOOTTIME) + timeout / 1000)
            except (KeyError, TypeError, ValueError, RecursionError):
                grant = None
            control.sendall(b"1" if allowed else b"0")
        if server in readers:
            with server.accept()[0] as client:
                _, uid, _ = struct.unpack("3i", client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
                client.settimeout(2)
                try:
                    with client.makefile("rb") as stream:
                        ticket = stream.readline(34).decode("ascii").rstrip("\n")
                except (OSError, UnicodeError):
                    continue
                result = {"status": 1, "output": "The room refused this command."}
                if uid == 1000 and grant and grant["ticket"] == ticket:
                    approved, grant = grant, None
                    if time.clock_gettime(time.CLOCK_BOOTTIME) < approved["until"]:
                        try:
                            result = execute(ticket, approved, env)
                        except (OSError, ValueError, subprocess.SubprocessError):
                            pass
                try:
                    client.sendall(json.dumps(result).encode() + b"\n")
                except OSError:
                    pass


def start(server, cli_pid, agent, env, close_in_child):
    relay, supervisor = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
    if os.fork() == 0:
        relay.close()
        for fd in close_in_child:
            os.close(fd)
        try:
            supervise(supervisor, server, cli_pid, programs[agent], env)
        finally:
            os._exit(1)
    supervisor.close()
    server.close()
    lock = threading.Lock()
    def check(message):
        with lock:
            frame = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode()
            if len(frame) > MAX_GRANT_FRAME:
                return False
            relay.sendall(frame)
            return relay.recv(1) == b"1"
    return check


def release():
    """Hand the finished delivery folder back to the job user so the export boot can read it.

    The command user wrote these files while the supervisor held the folder. No command runs now,
    and links are never followed."""
    outbox = WORK / "outbox"
    for entry in os.scandir(outbox):
        os.lchown(entry.path, 1000, 1000)
    os.chown(outbox, 1000, 1000)
    os.chmod(outbox, 0o755)
