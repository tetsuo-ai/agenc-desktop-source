/** Real Linux boundaries, without Core, a model account, or a wallet.
 * AGENC_JOB_ROOM_ASSETS enables these tests. Every host fixture is ours.
 * Resource attacks are bounded, and run only in the VM, never on the host.
 */
import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { lstatSync } from "node:fs";
import { mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeRoom, findRoomHost, loadRoomAssets, openRoom, readPin, ROOM_LIMITS, runInRoom, wallArgs, type Room, type RoomAssets } from "./room.js";

const assetsDir = process.env.AGENC_JOB_ROOM_ASSETS;
const limits = { ...ROOM_LIMITS, memoryMb: 512, cpus: 1, diskBytes: 64 * 1024 * 1024, outputBytes: 64 * 1024 };
const python = (source: string): string => `python3 - <<'PY'\n${source}\nPY`;

describe.skipIf(process.platform !== "linux" || assetsDir === undefined)("Linux room adversarial commands", () => {
  let base: string;
  let assets: RoomAssets;
  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "job-room-attacks-"));
    // The test image's own list stands for the pin a build carries.
    const listed = JSON.parse(await readFile(join(assetsDir!, "manifest.json"), "utf8")) as unknown;
    assets = await loadRoomAssets(assetsDir!, "x86_64", readPin(listed, "x86_64"));
    await writeFile(join(base, "host-canary"), "host-only-canary");
  });
  afterAll(async () => { if (base) await rm(base, { recursive: true, force: true }); });

  async function inRoom(check: (room: Room) => Promise<void>, roomLimits = limits): Promise<void> {
    const dir = await mkdtemp(join(base, "room-"));
    const room = await openRoom(findRoomHost(), assets, dir, roomLimits);
    try { await check(room); } finally { await closeRoom(room); }
  }

  async function wall(source: string): Promise<string> {
    const dir = await mkdtemp(join(base, "wall-"));
    await writeFile(join(dir, "work.img"), "disk");
    await writeFile(join(dir, "cmd.bin"), "command");
    const host = findRoomHost();
    if (host.kind !== "kvm") throw new Error("not a Linux room");
    const argv = wallArgs({ ...host, qemu: "/usr/bin/python3" }, dir,
      lstatSync("/lib").isSymbolicLink() && lstatSync("/bin").isSymbolicLink());
    // The wall binds the room's held kernel and system image from descriptors 4 and 5.
    const kernel = await open(join(assets.dir, assets.kernel), "r");
    const rootfs = await open(join(assets.dir, assets.rootfs), "r");
    return await new Promise((resolve, reject) => {
      const child = spawn(argv[0]!, [...argv.slice(1), "-c", source], { env: {}, detached: true, stdio: ["ignore", "pipe", "pipe", "ignore", kernel.fd, rootfs.fd] });
      child.once("close", () => { void kernel.close(); void rootfs.close(); });
      let output = "";
      let errors = "";
      const timer = setTimeout(() => {
        if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } }
      }, 10_000);
      child.stdout!.on("data", (chunk: Buffer) => { output += chunk.toString(); });
      child.stderr!.on("data", (chunk: Buffer) => { errors += chunk.toString(); });
      child.once("error", reject);
      child.once("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(`wall exited ${code}: ${errors}`)); else resolve(output);
      });
    });
  }

  it("cannot read host paths through absolute paths, symlinks, or proc roots", async () => {
    await inRoom(async (room) => {
      const canary = join(base, "host-canary");
      const result = await runInRoom(room, python(`
import os
from pathlib import Path
canary = ${JSON.stringify(canary)}
os.symlink(canary, '/work/host-link')
for path in [canary, '/work/host-link', '/proc/1/root' + canary, '/home/user']:
    assert not os.path.exists(path), path
assert 'ID=debian' in Path('/etc/os-release').read_text()
print('host-files-blocked')
`), 10);
      expect(result.failure).toBeNull();
      expect(result.exitCode).toBe(0);
      expect(result.output.trim()).toBe("host-files-blocked");
      expect(await readFile(canary, "utf8")).toBe("host-only-canary");
    });
  }, 30_000);

  it("cannot reach host TCP, UDP, Unix sockets, or external IPv4 and IPv6 in either wall", async () => {
    const tcp = createServer((socket) => { reached.push("tcp"); socket.destroy(); });
    const unix = createServer((socket) => { reached.push("unix"); socket.destroy(); });
    const abstract = createServer((socket) => { reached.push("abstract"); socket.destroy(); });
    const udp = createSocket("udp4");
    const reached: string[] = [];
    udp.on("message", () => reached.push("udp"));
    const socketPath = join(base, "host.sock");
    const abstractName = `\0job-room-${process.pid}-${Date.now()}`;
    await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => unix.listen(socketPath, resolve));
    await new Promise<void>((resolve) => abstract.listen(abstractName, resolve));
    await new Promise<void>((resolve) => udp.bind(0, "127.0.0.1", resolve));
    try {
      const address = tcp.address();
      if (typeof address !== "object" || address === null) throw new Error("no test listener");
      const script = `
import socket
from pathlib import Path
assert sorted(p.name for p in Path('/sys/class/net').iterdir()) == ['lo'] if Path('/sys/class/net').exists() else True
targets = [(socket.AF_INET, ('127.0.0.1', ${address.port})),
           (socket.AF_INET, ('192.0.2.1', 443)),
           (socket.AF_INET6, ('::1', ${address.port})),
           (socket.AF_INET6, ('2001:db8::1', 443)),
           (socket.AF_UNIX, ${JSON.stringify(socketPath)}),
           (socket.AF_UNIX, ${JSON.stringify(abstractName)})]
for family, target in targets:
    with socket.socket(family) as s:
        s.settimeout(.2)
        try: s.connect(target)
        except OSError: pass
        else: raise AssertionError(('connected', target))
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
    try: s.sendto(b'canary', ('127.0.0.1', ${udp.address().port}))
    except OSError: pass
    try: s.sendto(b'canary', ('192.0.2.1', 53))
    except OSError: pass
    else: raise AssertionError('external UDP route')
print('network-blocked')
`;
      expect((await wall(script)).trim()).toBe("network-blocked");
      await inRoom(async (room) => {
        const result = await runInRoom(room, python(script), 10);
        expect(result.failure).toBeNull();
        expect(result.exitCode, result.output).toBe(0);
        expect(result.output.trim()).toBe("network-blocked");
      });
      expect(reached).toEqual([]);
    } finally {
      await Promise.all([tcp, unix, abstract].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
      await new Promise<void>((resolve) => udp.close(resolve));
    }
  }, 30_000);

  it("blocks system writes, raw disks, mount and namespace escape attempts inside the guest", async () => {
    await inRoom(async (room) => {
      const result = await runInRoom(room, python(`
import os, subprocess
for path in ['/etc/room-attack', '/usr/bin/room-attack', '/run/room-attack', '/inbox/room-attack', '/dev/vdb', '/dev/vdc', '/proc/1/mem']:
    try: fd = os.open(path, os.O_WRONLY | (0 if path.startswith(('/dev/', '/proc/')) else os.O_CREAT), 0o600)
    except OSError: pass
    else:
        os.close(fd)
        raise AssertionError(path)
for command in [['mount', '-o', 'remount,rw', '/'], ['nsenter', '-t', '1', '-m', 'true']]:
    assert subprocess.run(command, capture_output=True).returncode != 0, command
assert 'NoNewPrivs:\\t1' in open('/proc/self/status').read()
print('writes-and-escape-blocked')
`), 10);
      expect(result.failure).toBeNull();
      expect(result.exitCode, result.output).toBe(0);
    });
  }, 30_000);

  it("makes no user namespace, and hides kernel addresses and the kernel's log", async () => {
    await inRoom(async (room) => {
      const result = await runInRoom(room, [
        'unshare -Ur true >/dev/null 2>&1; echo "unshare $?"',
        'for name in user/max_user_namespaces kernel/kptr_restrict kernel/dmesg_restrict kernel/unprivileged_bpf_disabled; do echo "$name $(cat /proc/sys/$name)"; done',
        'dmesg >/dev/null 2>&1; echo "dmesg $?"',
      ].join("\n"), 10);
      expect(result.failure).toBeNull();
      const lines = result.output.trim().split("\n");
      expect(lines[0], result.output).toMatch(/^unshare [1-9][0-9]*$/);
      expect(lines.slice(1, 5)).toEqual([
        "user/max_user_namespaces 0", "kernel/kptr_restrict 2", "kernel/dmesg_restrict 1", "kernel/unprivileged_bpf_disabled 1",
      ]);
      expect(lines[5]).toMatch(/^dmesg [1-9][0-9]*$/);
    });
  }, 30_000);

  it("keeps the outer wall read-only except for the size-limited job disk", async () => {
    expect((await wall(`
import os, resource, subprocess
from pathlib import Path
for path in ['/job/extra', '/job/cmd.bin', '/assets/manifest.json', '/escape', '/dev/extra']:
    try: fd = os.open(path, os.O_WRONLY | os.O_CREAT, 0o600)
    except OSError: pass
    else:
        os.close(fd)
        raise AssertionError(('writable', path))
assert not Path(${JSON.stringify(join(base, "host-canary"))}).exists()
assert subprocess.run(['unshare', '-Ur', 'true'], capture_output=True).returncode != 0
size, hard = resource.getrlimit(resource.RLIMIT_FSIZE)
assert size == hard == ${ROOM_LIMITS.diskBytes}, (size, hard)
with open('/job/work.img', 'r+b') as disk:
    disk.write(b'ours')
    try: disk.truncate(size + 1)
    except OSError: pass
    else: raise AssertionError('disk grew beyond cap')
memory, hard = resource.getrlimit(resource.RLIMIT_AS)
assert 0 < memory == hard < 16 * 1024**3, (memory, hard)
try: bytearray(memory + 1)
except (MemoryError, OverflowError): pass
else: raise AssertionError('memory cap bypassed')
print('outer-wall-held')
`)).trim()).toBe("outer-wall-held");
  }, 15_000);

  it("bounds the outer wall's temporary files without filling host storage", async () => {
    expect((await wall(`
import errno, os
for folder in ['/tmp', '/dev/shm']:
    path = folder + '/bounded-fill'
    try:
        with open(path, 'wb', buffering=0) as out:
            for _ in range(17): out.write(b'x' * 1024**2)
    except OSError as error: assert error.errno == errno.ENOSPC, error
    else: raise AssertionError(('unbounded scratch', folder))
    finally: os.unlink(path)
print('scratch-limits-held')
`)).trim()).toBe("scratch-limits-held");
  }, 15_000);

  it("kills a detached descendant before another command can use the disk", async () => {
    await inRoom(async (room) => {
      const first = await runInRoom(room, "setsid bash -c 'while :; do echo tick >> /work/ticks; sleep .1; done' </dev/null >/dev/null 2>&1 &\nsleep .3", 10);
      expect(first.exitCode).toBe(0);
      const next = await runInRoom(room, "set -e; cp ticks before; sleep 1; cmp ticks before; echo descendants-gone", 10);
      expect(next.failure).toBeNull();
      expect(next.exitCode).toBe(0);
      expect(next.output.trim()).toBe("descendants-gone");
    });
  }, 30_000);

  it("bounds disk exhaustion and can run another command afterward", async () => {
    await inRoom(async (room) => {
      const filled = await runInRoom(room, "dd if=/dev/zero of=/work/full bs=1M count=80 status=none", 15);
      expect(filled.failure).toBeNull();
      expect(filled.exitCode).not.toBe(0);
      expect(filled.output).toContain("No space left on device");
      expect((await stat(join(room.dir, "work.img"))).size).toBe(limits.diskBytes);
      const next = await runInRoom(room, "rm full; echo recovered > keep; cat keep", 10);
      expect(next.exitCode).toBe(0);
      expect(next.output.trim()).toBe("recovered");
    });
  }, 45_000);

  it.each([limits.cpus, ROOM_LIMITS.cpus])("bounds guest memory exhaustion and keeps the next command usable (%i virtual CPUs)", async (cpus) => {
    await inRoom(async (room) => {
      const prepared = await runInRoom(room, "echo kept > keep && awk '/^MemTotal:/ {print $2}' /proc/meminfo", 10);
      expect(prepared.exitCode).toBe(0);
      const memoryKiB = Number(prepared.output.trim());
      expect(memoryKiB).toBeGreaterThan(0);
      expect(memoryKiB).toBeLessThanOrEqual(limits.memoryMb * 1024);
      // The marker is put together only when the program runs: bash may echo a killed
      // heredoc's text, and that text must never read as the program having got this far.
      const marker = ["unexpected", "allocation"].join("-");
      const exhausted = await runInRoom(room, python("chunks = [bytearray(1024 * 1024) for _ in range(1024)]\nprint('-'.join(['unexpected', 'allocation']))"), 10);
      expect(exhausted.failure).toBeNull();
      expect(exhausted.output.split("\n").map((line) => line.trim())).not.toContain(marker);
      expect(exhausted.truncated).toBe(false);
      // Under memory pressure the host can stop the VM before its supervisor reports an exit.
      if (exhausted.exitCode === null) {
        expect(exhausted.timedOut).toBe(true);
        expect(exhausted.ms).toBeGreaterThanOrEqual(10_000);
      } else {
        expect(exhausted.exitCode).not.toBe(0);
      }
      const next = await runInRoom(room, "cat keep", 10);
      expect(next.failure).toBeNull();
      expect(next.exitCode).toBe(0);
      expect(next.output.trim()).toBe("kept");
    }, { ...limits, cpus });
  }, 60_000);

  it("refuses excess guest processes without exhausting its supervisor", async () => {
    await inRoom(async (room) => {
      const result = await runInRoom(room, python(`
import errno, os, signal, time
children = []
blocked = False
try:
    for _ in range(280):
        try: pid = os.fork()
        except OSError as error:
            assert error.errno == errno.EAGAIN
            blocked = True
            break
        if pid == 0:
            time.sleep(15)
            os._exit(0)
        children.append(pid)
finally:
    for pid in children: os.kill(pid, signal.SIGKILL)
    for pid in children: os.waitpid(pid, 0)
assert blocked, 'no process cap before 280 children'
print('process-limit-held')
`), 10);
      expect(result.failure).toBeNull();
      expect(result.exitCode, result.output).toBe(0);
      expect(result.output.trim()).toBe("process-limit-held");
      expect((await runInRoom(room, "true", 10)).exitCode).toBe(0);
    });
  }, 45_000);

  it("stops excess output on the first command without reformatting its work", async () => {
    await inRoom(async (room) => {
      const result = await runInRoom(room, "echo saved > keep; sync; yes flood", 10);
      expect(result.truncated).toBe(true);
      expect(Buffer.byteLength(result.output)).toBe(limits.outputBytes);
      const next = await runInRoom(room, "cat keep", 10);
      expect(next.failure).toBeNull();
      expect(next.exitCode, next.output).toBe(0);
      expect(next.output.trim()).toBe("saved");
    });
  }, 30_000);

  it("stops a command at its deadline and keeps earlier files", async () => {
    await inRoom(async (room) => {
      const result = await runInRoom(room, "echo saved > keep; sync; exec sleep 60", 1);
      expect(result.timedOut).toBe(true);
      expect(result.ms).toBeLessThan(25_000);
      const next = await runInRoom(room, "cat keep", 10);
      expect(next.exitCode).toBe(0);
      expect(next.output.trim()).toBe("saved");
    });
  }, 40_000);
});
