import { spawn } from "node:child_process";
import type { Socket } from "node:net";
import { basename, dirname } from "node:path";
import { claimCutoff, monotonicMs } from "./jobRoom/claimClock.js";

export interface RoomLaunch {
  agent: string;
  task: string;
  own: boolean;
  executor: string;
  deadline: number;
  pid: number;
}
export interface RoomCheck { check: true }
export type ReadRoomLaunch = (socket: Socket) => Promise<RoomLaunch | RoomCheck | null>;

// Authenticate the connected descriptor, then read the wallet's launch slots.
// Keep the request text and process environment out of the reply.
const LINUX_PEER = String.raw`
import json, os, socket, struct, sys
wallet, node, program = sys.argv[1:]
peer = socket.socket(fileno=0)
pid, uid, _ = struct.unpack("3i", peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
assert uid == os.getuid()
def parent():
    with open(f"/proc/{pid}/stat", "rb") as f:
        return f.read().rsplit(b") ", 1)[1].split()[1].decode()
assert parent() == wallet and os.path.samefile(f"/proc/{pid}/exe", node)
with open(f"/proc/{pid}/cmdline", "rb") as f:
    args = f.read().rstrip(b"\0").split(b"\0")
assert parent() == wallet and args[:2] == [os.fsencode(node), os.fsencode(program)]
if args[2] == b"self-test":
    print(json.dumps({"check": os.fsdecode(args[4])}))
else:
    assert args[2] == b"job" and len(args) == 14
    scope = json.loads(args[12])
    print(json.dumps([pid, os.fsdecode(args[3]), args[10].decode(), args[11].decode(),
                      scope["task"], scope.get("executor", "core")]))
`;

// Use the system Ruby on macOS. KERN_PROCARGS2 preserves argument boundaries
// for application paths and job requests containing spaces.
const MAC_PEER = String.raw`
require "socket"
require "fiddle/import"
require "json"
module KernelInfo
  extend Fiddle::Importer
  dlload Fiddle.dlopen(nil)
  extern "int sysctl(void*, unsigned int, void*, void*, void*, size_t)"
end
wallet, node, program = ARGV
peer = Socket.for_fd(0)
exit 1 unless peer.getpeereid.first == Process.uid
pid = peer.getsockopt(0, 2).int # SOL_LOCAL, LOCAL_PEERPID
parent = -> { IO.popen(["/bin/ps", "-p", pid.to_s, "-o", "ppid="], &:read).strip }
exit 1 unless parent.call == wallet
limit = Integer(IO.popen(["/usr/bin/getconf", "ARG_MAX"], &:read))
size = [limit].pack("J")
data = "\0".b * limit
exit 1 unless KernelInfo.sysctl([1, 49, pid].pack("i*"), 3, data, size, nil, 0) == 0
argc = data.unpack1("i")
exit 1 unless (3..16).cover?(argc)
start = data.index("\0", 4)
exit 1 unless File.identical?(data.byteslice(4, start - 4), node)
start += 1 while data.getbyte(start) == 0
args = data.byteslice(start, size.unpack1("J") - start).split("\0", argc + 1).first(argc)
exit 1 unless parent.call == wallet && args[0, 2] == [node, program]
if args[2] == "self-test"
  puts JSON.generate({check: args.fetch(4)})
else
  exit 1 unless args[2] == "job" && args.size == 14
  scope = JSON.parse(args[12])
  puts JSON.generate([pid, args[3], args[10], args[11], scope.fetch("task"), scope.fetch("executor", "core")])
end
`;

export async function walletRoomLaunch(socket: Socket, walletPid: number | null, node: string, program: string | null, rooms: string): Promise<RoomLaunch | RoomCheck | null> {
  if (!walletPid || !program || socket.destroyed) return null;
  try {
    const result = await new Promise<string>((resolve, reject) => {
      const mac = process.platform === "darwin";
      const interpreter = mac ? "/usr/bin/ruby" : "/usr/bin/python3";
      const args = mac ? ["--disable-gems", "-e", MAC_PEER] : ["-I", "-S", "-c", LINUX_PEER];
      const probe = spawn(interpreter, [...args, String(walletPid), node, program], {
        stdio: [socket, "pipe", "ignore"], env: { LC_ALL: "C" }, timeout: 2000,
      });
      let out = "";
      probe.stdout.setEncoding("utf8");
      probe.stdout.on("data", chunk => { out += chunk; });
      probe.on("error", reject);
      probe.on("close", code => code === 0 ? resolve(out) : reject(new Error("Unknown room.")));
    });
    const parsed = JSON.parse(result);
    if (!Array.isArray(parsed)) return !socket.destroyed && parsed?.check === rooms ? { check: true } : null;
    const [pid, directory, cutoff, source, task, executor] = parsed;
    const deadline = claimCutoff(cutoff);
    if (socket.destroyed || deadline <= monotonicMs() || dirname(directory) !== rooms ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(basename(directory)) || typeof task !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(task) ||
        !["own", "external"].includes(source) || typeof executor !== "string") return null;
    return { pid, agent: basename(directory), task, executor, own: source === "own", deadline };
  } catch { return null; }
}
