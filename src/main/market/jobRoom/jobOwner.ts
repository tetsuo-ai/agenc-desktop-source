import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

function birth(pid: number): string {
  let value: string;
  if (process.platform === "linux") {
    const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
    const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    if (!start || !/^\d+$/.test(start)) throw new Error("Unknown executor.");
    value = readFileSync("/proc/sys/kernel/random/boot_id", "utf8") + start;
  } else {
    value = execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
      env: { LC_ALL: "C", TZ: "UTC" }, encoding: "utf8", timeout: 1000,
    }).trim();
    if (!value) throw new Error("Unknown executor.");
  }
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

export function jobScratchPrefix(agentDir: string): string {
  return agentDir + "-run-" + process.pid + "-" + birth(process.pid) + "-";
}

function disksUnusedByRoomProcesses(disks: string[]): boolean {
  const ids = new Set(disks.map(file => {
    const {dev, ino} = statSync(file, {bigint: true});
    return dev + "/" + ino;
  }));
  try {
    for (const pid of readdirSync("/proc").filter(name => /^[0-9]+$/.test(name))) {
      const proc = "/proc/" + pid;
      try {
        // Job disks are private to this account. Its VM runs under the same UID.
        if (statSync(proc).uid !== process.getuid!()) continue;
        for (const fd of readdirSync(join(proc, "fd"))) {
          try {
            const {dev, ino} = statSync(join(proc, "fd", fd), {bigint:true});
            if (ids.has(dev + "/" + ino)) return false;
          } catch { /* The kernel lease also checks hidden descriptors. */ }
        }
      } catch { /* A process may exit or disallow inspection. */ }
    }
    {
      // Ptrace restrictions can hide sibling descriptors. Linux grants a write lease
      // only when no other process has the inode open. Leave the disks on any error.
      execFileSync("/usr/bin/python3", ["-I", "-c", [
        "import fcntl, os, sys",
        "fds = [os.open(p, os.O_RDWR | os.O_NONBLOCK | os.O_NOFOLLOW) for p in sys.argv[1:]]",
        "for fd in fds: fcntl.fcntl(fd, fcntl.F_SETLEASE, fcntl.F_WRLCK)",
      ].join("\n"), ...disks], {stdio: "ignore", timeout: 1500});
    }
    return true;
  } catch { return false; }
}

export function abandonedJobRoom(name: string, modified: number, now: number, directory: string): boolean {
  if (/^[A-Za-z0-9_-]+-run-[A-Za-z0-9]{6}$/.test(name)) {
    if (now - modified < 15 * 60_000) return false;
    const disks = ["work.img", "model.raw"].map(file => join(directory, file)).filter(file => {
      try { return lstatSync(file).isFile(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
    });
    if (!disks.length) return true;
    // Ask only about the old room's devices. An unavailable inspector leaves them in place.
    const command = process.platform === "darwin" ? "/usr/sbin/lsof" : "/usr/bin/fuser";
    const args = process.platform === "darwin" ? ["-F", "p", "--", ...disks] : disks;
    const probe = spawnSync(command, args, { encoding: "utf8", timeout: 3000 });
    if (process.platform === "linux" && (probe.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
      return disksUnusedByRoomProcesses(disks);
    return !probe.error && probe.status === 1 && !probe.stdout.trim() && !probe.stderr.trim();
  }
  const match = /^[A-Za-z0-9_-]+-run-([1-9]\d{0,9})-([0-9a-f]{24})-[A-Za-z0-9]{6}$/.exec(name);
  if (!match) return false;
  const pid = Number(match[1]);
  try { process.kill(pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
  // A reused PID belongs to another process. An unreadable owner stays protected.
  try { return birth(pid) !== match[2]; } catch { return false; }
}
