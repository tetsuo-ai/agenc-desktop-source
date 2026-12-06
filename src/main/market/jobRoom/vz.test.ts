/**
 * The job room on a Mac (vz.ts).
 *
 * Without starting anything: the machine's exact parts, the second wall's
 * exact rules, the empty initramfs, what makes a Mac unfit, and that the vfkit
 * pinned here is the one packaging/vfkit.json names.
 *
 * The second wall for real, on any Mac (it needs only sandbox-exec): its rules
 * around a stand-in program, which may read the room's files and open the job
 * disk and nothing else, starts no program and has no network.
 *
 * The room for real, where one is set up (testRoom.ts): what a stranger's job
 * might try, which must all fail, checked from inside and from this computer;
 * a normal build and test, which must work; and what a command costs. Skipped
 * with the reason in the test's name where there is no room.
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeRoom, COMMAND_STOPPED, findRoomHost, loadRoomAssets, openRoom, ROOM_LIMITS, roomArch, RoomUnavailable, runInRoom, type Room, type RoomAssets } from "./room.js";
import { GUEST_HARDENING } from "./kernelLine.js";
import { testRoom } from "./testRoom.js";
import {
  checkVzHost,
  emptyInitramfs,
  findVzHost,
  VFKIT_PIN,
  VFKIT_SUPERVISOR,
  vfkitArgs,
  vfkitLimits,
  VZ_CHANNELS,
  vzDiskProblem,
  vzHostProblem,
  VZ_KERNEL_CMDLINE,
  vzWallProfile,
  type VzPaths,
} from "./vz.js";

const paths: VzPaths = {
  kernel: "/Applications/AgenC.app/Contents/Resources/agenc-job-room/Image",
  initrd: "/Users/someone/Library/Application Support/AgenC/market-jobs/agent_1/initrd.img",
  rootfs: "/Applications/AgenC.app/Contents/Resources/agenc-job-room/rootfs.squashfs",
  work: "/Users/someone/Library/Application Support/AgenC/market-jobs/agent_1/work.img",
  command: "/Users/someone/Library/Application Support/AgenC/market-jobs/agent_1/cmd.bin",
};

describe("the Mac room's virtual computer", () => {
  const args = vfkitArgs(paths, ROOM_LIMITS);
  const devices = args.filter((_, index) => args[index - 1] === "--device");

  it("has the room's disks and three consoles, and nothing else", () => {
    expect(devices).toEqual([
      `virtio-blk,path=${paths.rootfs},readonly,deviceId=jobroot`,
      `virtio-blk,path=${paths.work},deviceId=jobwork`,
      `virtio-blk,path=${paths.command},readonly,deviceId=jobcmd`,
      "virtio-serial,logFilePath=/dev/fd/3",
      "virtio-serial,logFilePath=/dev/fd/1",
      "virtio-serial,logFilePath=/dev/fd/4",
    ]);
    const joined = args.join(" ");
    for (const part of ["virtio-net", "virtio-vsock", "virtio-fs", "virtio-gpu", "virtio-input", "usb-mass-storage", "rosetta", "nbd", "--gui", "--cloud-init", "--ignition", "--timesync", "--nested"]) {
      expect(joined).not.toContain(part);
    }
    expect(args.slice(args.indexOf("--restful-uri"), args.indexOf("--restful-uri") + 2)).toEqual(["--restful-uri", "none://"]);
  });

  it("opens only the job's own disk for writing, and the files handed in read-only", () => {
    expect(devices.filter((device) => device.startsWith("virtio-blk") && !device.includes(",readonly")).map((device) => device.split(",").at(-1))).toEqual(["deviceId=jobwork"]);
    const withInbox = vfkitArgs({ ...paths, inbox: "/rooms/agent_1/inbox.bin" }, ROOM_LIMITS);
    expect(withInbox).toContain("virtio-blk,path=/rooms/agent_1/inbox.bin,readonly,deviceId=jobinbox");
  });

  it("boots the system image's own first program, with the kernel's messages on the first console", () => {
    expect(args.slice(args.indexOf("--kernel"), args.indexOf("--kernel") + 2)).toEqual(["--kernel", paths.kernel]);
    expect(args.slice(args.indexOf("--initrd"), args.indexOf("--initrd") + 2)).toEqual(["--initrd", paths.initrd]);
    expect(args[args.indexOf("--kernel-cmdline") + 1]).toBe(VZ_KERNEL_CMDLINE);
    expect(VZ_KERNEL_CMDLINE).toMatch(/^console=hvc0 root=\/dev\/vda ro rootfstype=squashfs init=\/job-init /);
    // No user namespaces, kernel addresses and log hidden, no BPF for the job: as on Linux.
    expect(VZ_KERNEL_CMDLINE.endsWith(` ${GUEST_HARDENING.join(" ")}`)).toBe(true);
    expect(args[args.indexOf("--cpus") + 1]).toBe(String(ROOM_LIMITS.cpus));
    expect(args[args.indexOf("--memory") + 1]).toBe(String(ROOM_LIMITS.memoryMb));
  });

  it("refuses a path vfkit would read as more options", () => {
    expect(() => vfkitArgs({ ...paths, work: "/rooms/a,readonly/work.img" }, ROOM_LIMITS)).toThrow(RoomUnavailable);
    expect(() => vfkitArgs({ ...paths, rootfs: '/rooms/"x"/rootfs' }, ROOM_LIMITS)).toThrow(RoomUnavailable);
    expect(() => vfkitArgs({ ...paths, kernel: "relative/Image" }, ROOM_LIMITS)).toThrow(RoomUnavailable);
  });

  it("is handed an initramfs that holds nothing", () => {
    const archive = emptyInitramfs();
    expect(archive.length).toBe(512);
    const text = archive.toString("ascii");
    expect(text.startsWith("070701")).toBe(true);
    // newc: 13 fields of 8 hex digits after the magic, then the name; the size field (7th) is 0.
    const fields = Array.from({ length: 13 }, (_, index) => parseInt(text.slice(6 + index * 8, 14 + index * 8), 16));
    expect(fields[6]).toBe(0);
    expect(fields[11]).toBe("TRAILER!!!\0".length);
    expect(text.slice(110, 121)).toBe("TRAILER!!!\0");
    expect(archive.subarray(124).every((byte) => byte === 0)).toBe(true);
  });
});

describe("the Mac room's second wall", () => {
  const profile = vzWallProfile("/opt/vfkit", { ...paths, inbox: "/rooms/agent_1/inbox.bin" });
  const lines = profile.split("\n").filter((line) => line.startsWith("("));

  it("refuses everything that is not named, with only dyld's own needs imported", () => {
    expect(lines.slice(0, 3)).toEqual(["(version 1)", "(deny default)", '(import "dyld-support.sb")']);
    expect(profile).not.toContain("system.sb");
    expect(profile).not.toContain("(allow default)");
    // Nothing of this computer's is allowed by folder or by pattern, but the system's own libraries.
    const allows = lines.filter((line) => line.startsWith("(allow"));
    const folders = allows.flatMap((line) => [...line.matchAll(/\(subpath "([^"]+)"\)/g)].map((match) => match[1]));
    expect(folders).toEqual(["/System/Library/Frameworks", "/System/Library/PrivateFrameworks", "/usr/lib"]);
    expect(allows.join("\n")).not.toMatch(/\(regex /);
    // The channels it was handed, by number, and no other descriptor it might open by name.
    expect(allows.filter((line) => line.includes("/dev/fd"))).toEqual([
      '(allow file-read-data file-write-data (literal "/dev/fd/3") (literal "/dev/fd/1") (literal "/dev/fd/4"))',
    ]);
    // Two system services, and no other.
    expect(allows.filter((line) => line.includes("mach-lookup"))).toEqual([
      '(allow mach-lookup (xpc-service-name "com.apple.Virtualization.VirtualMachine") (global-name "com.apple.bsd.dirhelper"))',
    ]);
    // Of the system, nothing to write.
    expect(allows.filter((line) => line.includes("file-write") && !line.includes("/dev/fd"))).toEqual([`(allow file-read* file-write-data (literal "${paths.work}"))`]);
  });

  it("lets it run as itself only, and signal only itself", () => {
    expect(lines.filter((line) => line.includes("process-exec"))).toEqual(['(allow process-exec (literal "/opt/vfkit"))']);
    expect(lines.filter((line) => line.includes("signal"))).toEqual(["(allow signal (target self))"]);
    expect(profile).not.toContain("process-fork");
  });

  it("names the files it may read and the one file it may write, and no others", () => {
    const writes = lines.filter((line) => line.startsWith("(allow") && line.includes("file-write") && !line.includes("/dev/fd"));
    // Its contents only: not to remove, rename or change the mode, times or attributes of the job's disk.
    expect(writes).toEqual([`(allow file-read* file-write-data (literal "${paths.work}"))`]);
    const reads = lines.find((line) => line.startsWith("(allow file-read* (literal") && line.includes(paths.kernel))!;
    expect(reads.match(/\(literal "([^"]+)"\)/g)).toEqual(
      [paths.kernel, paths.rootfs, paths.initrd, paths.command, "/rooms/agent_1/inbox.bin"].map((path) => `(literal "${path}")`),
    );
    const extensions = lines.filter((line) => line.includes("file-issue-extension"));
    expect(extensions).toHaveLength(2);
    expect(extensions[1]).toBe(`(allow file-issue-extension (require-all (extension-class "com.apple.app-sandbox.read-write") (literal "${paths.work}")))`);
  });

  it("has no network, and writes no core file", () => {
    expect(lines).toEqual(expect.arrayContaining(["(deny network-outbound (remote ip))", "(deny network-inbound)", "(deny network-bind)"]));
    expect(profile).not.toMatch(/\(allow network/);
    expect(lines.at(-1)).toBe('(deny file-write* (subpath "/cores"))');
  });

  it("is started with no core dump and no file larger than the job's disk", () => {
    expect(vfkitLimits(ROOM_LIMITS)).toBe(`ulimit -c 0 && ulimit -f ${ROOM_LIMITS.diskBytes / 1024} && exec "$0" "$@"`);
  });

  it("is started by a supervisor that stops it when the program that started it ends", () => {
    expect(VFKIT_SUPERVISOR).toContain('process.stdin.on("end", stop)');
    expect(VFKIT_SUPERVISOR).toContain('stdio: ["ignore", 1, 2, 3, 4]');
    expect(VFKIT_SUPERVISOR).toContain('child.kill("SIGKILL")');
  });

  it("keeps a quote or backslash in a path inside its string", () => {
    const tricky = vzWallProfile("/opt/vfkit", { ...paths, work: '/rooms/a") (allow default) ("\\x/work.img', inbox: "/i" });
    expect(tricky).toContain('(literal "/rooms/a\\") (allow default) (\\"\\\\x/work.img")');
    expect(tricky.split("\n").filter((line) => line === "(allow default)")).toEqual([]);
  });
});

describe("whether a Mac can have a room", () => {
  const fine = { darwinRelease: "27.2.0", hypervisor: () => true, translated: () => false, memoryBytes: 24 * 1024 ** 3, exists: () => true };

  it("says yes on Apple silicon and on an Intel Mac, with the kind of system files each needs", () => {
    expect(vzHostProblem("arm64", "/x/vfkit", fine)).toBeNull();
    expect(findVzHost("arm64", "/x/vfkit", fine)).toEqual({ kind: "vz", vfkit: "/x/vfkit", sandboxExec: "/usr/bin/sandbox-exec", arch: "aarch64" });
    expect(findVzHost("x64", "/x/vfkit", fine).arch).toBe("x86_64");
    expect(roomArch(findVzHost("arm64", "/x/vfkit", fine))).toBe("aarch64");
  });

  it("gives one plain reason when it cannot", () => {
    expect(vzHostProblem("ppc", "/x/vfkit", fine)).toBe("The job room is not built for this Mac's processor.");
    expect(vzHostProblem("arm64", "/x/vfkit", { ...fine, darwinRelease: "21.6.0" })).toBe("The job room needs macOS 13 or later.");
    expect(vzHostProblem("arm64", "/x/vfkit", { ...fine, hypervisor: () => false })).toBe("This Mac does not let apps run virtual machines.");
    // Rosetta runs the Intel app on Apple silicon, where no Intel virtual machine can start.
    expect(vzHostProblem("x64", "/x/vfkit", { ...fine, translated: () => true })).toBe(
      "This is the Intel version of AgenC on a Mac with Apple silicon: the job room needs the Apple silicon version.",
    );
    expect(vzHostProblem("arm64", "/x/vfkit", { ...fine, translated: () => true })).toBeNull();
    expect(vzHostProblem("arm64", "/x/vfkit", { ...fine, memoryBytes: 4 * 1024 ** 3 })).toBe("The job room needs a Mac with at least 8 GB of memory.");
    expect(vzHostProblem("arm64", "/x/vfkit", { ...fine, exists: (path) => path !== "/usr/bin/sandbox-exec" })).toBe(
      "This Mac has no sandbox-exec, which the job room's second wall needs.",
    );
    expect(vzHostProblem("arm64", "/x/vfkit", { ...fine, exists: (path) => path !== "/x/vfkit" })).toBe(
      "This build does not include the job room's virtual machine program.",
    );
    expect(() => findVzHost("arm64", "/x/vfkit", { ...fine, hypervisor: () => false })).toThrow(RoomUnavailable);
    expect(() => findRoomHost("darwin", "arm64")).toThrow("This build does not include the job room's virtual machine program.");
  });

  it("needs room on the disk for the job's disk and a margin", () => {
    expect(vzDiskProblem("/rooms", ROOM_LIMITS.diskBytes, () => 2 * 1024 ** 3)).toBe("There is not enough free disk space for the job room: it needs 3 GB.");
    expect(vzDiskProblem("/rooms", ROOM_LIMITS.diskBytes, () => 50 * 1024 ** 3)).toBeNull();
  });
});

describe("a Mac room asked to stop while a command is being prepared", () => {
  it("starts no machine", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "agenc-vz-prep-")));
    // Stand-ins: had a machine been started, it would end with no result, not as stopped.
    for (const name of ["kernel.bin", "system.img", "vfkit", "work.img", "initrd.img"]) writeFileSync(join(dir, name), "stand-in");
    const room: Room = {
      host: { kind: "vz", vfkit: join(dir, "vfkit"), sandboxExec: "/usr/bin/sandbox-exec", arch: "aarch64" },
      assets: { dir, kernel: "kernel.bin", rootfs: "system.img", version: 3, pin: { version: 3, arch: "aarch64", kernel: { file: "kernel.bin", bytes: 8, sha256: "0".repeat(64) }, rootfs: { file: "system.img", bytes: 8, sha256: "0".repeat(64) } } },
      dir,
      limits: ROOM_LIMITS,
      formatted: false,
      own: { kernel: join(dir, "kernel.bin"), rootfs: join(dir, "system.img"), vfkit: join(dir, "vfkit"), identities: [] },
    };
    const stop = new AbortController();
    const running = runInRoom(room, "true", 5, [{ name: "picture-1.png", bytes: Buffer.from("png") }], stop.signal);
    stop.abort();
    const result = await running;
    expect(result.failure).toBe(COMMAND_STOPPED);
    expect(existsSync(join(dir, "inbox.bin"))).toBe(false);
  });
});

describe("the vfkit a room runs", () => {
  it("is the build packaging/vfkit.json pins", () => {
    const pin = JSON.parse(readFileSync(join(__dirname, "../../../../packaging/vfkit.json"), "utf8")) as {
      version: string;
      binary: { bytes: number; sha256: string; url: string; teamId: string };
    };
    expect({ version: pin.version, bytes: pin.binary.bytes, sha256: pin.binary.sha256 }).toEqual({ ...VFKIT_PIN });
    expect(pin.binary.url).toBe(`https://github.com/crc-org/vfkit/releases/download/v${VFKIT_PIN.version}/vfkit`);
    expect(pin.binary.teamId).toBe("HYSCB8KRL2");
  });

  it("is refused when it is not that build byte for byte, or is a link", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agenc-vfkit-pin-"));
    const file = join(dir, "vfkit");
    writeFileSync(file, "not vfkit");
    const host = { kind: "vz" as const, vfkit: file, sandboxExec: "/usr/bin/sandbox-exec", arch: "aarch64" as const };
    const sha256 = createHash("sha256").update("not vfkit").digest("hex");
    await expect(checkVzHost(host, { bytes: 9, sha256 })).resolves.toBeUndefined();
    await expect(checkVzHost(host)).rejects.toThrow("is not the build this app was made with");
    await expect(checkVzHost(host, { bytes: 9, sha256: "0".repeat(64) })).rejects.toBeInstanceOf(RoomUnavailable);
    const link = join(dir, "linked");
    symlinkSync(file, link);
    await expect(checkVzHost({ ...host, vfkit: link }, { bytes: 9, sha256 })).rejects.toBeInstanceOf(RoomUnavailable);
    await expect(checkVzHost({ ...host, vfkit: join(dir, "missing") })).rejects.toThrow("does not include");
  });
});

describe("the system files for a Mac", () => {
  it("are taken only when they are for this kind of computer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agenc-room-arm-"));
    writeFileSync(join(dir, "Image"), "kernel");
    writeFileSync(join(dir, "rootfs.squashfs"), "image");
    const entry = (file: string, text: string) => ({ file, bytes: text.length, sha256: createHash("sha256").update(text).digest("hex") });
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ version: 3, arch: "aarch64", kernel: entry("Image", "kernel"), rootfs: entry("rootfs.squashfs", "image") }));
    const pin = { version: 3, arch: "aarch64" as const, kernel: entry("Image", "kernel"), rootfs: entry("rootfs.squashfs", "image") };
    await expect(loadRoomAssets(dir, "aarch64", pin)).resolves.toMatchObject({ kernel: "Image", rootfs: "rootfs.squashfs" });
    await expect(loadRoomAssets(dir, "x86_64", pin)).rejects.toThrow(/another kind of computer/);
    await expect(loadRoomAssets(dir, "x86_64", { ...pin, arch: "x86_64" })).rejects.toThrow(/another kind of computer/);
  });
});

/** Run a script in bash inside the wall's rules (bash standing in for vfkit), or outside them. */
function inWall(profile: string, script: string): { code: number | null; err: string } {
  const run = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/bash", "-c", script], { encoding: "utf8", timeout: 20_000, env: {} });
  return { code: run.status, err: run.stderr };
}

function outsideWall(script: string): number | null {
  return spawnSync("/bin/bash", ["-c", script], { encoding: "utf8", timeout: 20_000, env: {} }).status;
}

describe.skipIf(process.platform !== "darwin")("the second wall on this Mac, around a stand-in program", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "agenc-wall-")));
  const assets = join(base, "assets");
  const room = join(base, "room");
  const outside = join(base, "outside");
  const files: VzPaths = {
    kernel: join(assets, "Image"),
    rootfs: join(assets, "rootfs.squashfs"),
    initrd: join(room, "initrd.img"),
    work: join(room, "work.img"),
    command: join(room, "cmd.bin"),
  };
  const home = userInfo().homedir;
  let profile = "";

  beforeAll(() => {
    for (const dir of [assets, room, outside]) mkdirSync(dir, { recursive: true });
    for (const file of Object.values(files)) writeFileSync(file, "room file\n");
    writeFileSync(join(outside, "canary.txt"), "outside\n");
    profile = vzWallProfile("/bin/bash", { ...files, inbox: join(room, "inbox.bin") });
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it("lets it read the room's files and open the job disk", () => {
    expect(inWall(profile, `read -r line < "${files.kernel}" && read -r line < "${files.rootfs}" && read -r line < "${files.command}"`).code).toBe(0);
    expect(inWall(profile, `exec 3<>"${files.work}"`).code).toBe(0);
  });

  // Each refusal is checked against the same script outside the wall, which works: a refusal is the wall's.
  const refused = (script: string, undo?: () => void): void => {
    const inside = inWall(profile, script);
    expect(inside.code, script).not.toBe(0);
    expect(outsideWall(script), `outside the wall: ${script}`).toBe(0);
    undo?.();
  };

  it("refuses every other file of this computer, to read or to write", () => {
    refused(`exec 3< "${join(outside, "canary.txt")}"`);
    expect(inWall(profile, `exec 3< "${join(outside, "canary.txt")}"`).err).toContain("Operation not permitted");
    refused(`printf x > "${join(outside, "new.txt")}"`, () => rmSync(join(outside, "new.txt")));
    refused(`printf x > "${join(room, "other.txt")}"`, () => rmSync(join(room, "other.txt")));
    refused(`exec 3<> "${files.rootfs}"`);
    refused(`exec 3<> "${files.kernel}"`);
    refused(`printf x > "${join(base, "beside-the-room.txt")}"`, () => rmSync(join(base, "beside-the-room.txt")));
    expect(readdirSync(room).sort()).toEqual(["cmd.bin", "initrd.img", "work.img"]);
  });

  it("does not even list the person's keys, keychains or AgenC's own folder", () => {
    // Listing only: no file in them is opened, here or in the wall.
    let listed = 0;
    for (const place of [".ssh", "Library/Keychains", ".agenc"]) {
      const path = join(home, place);
      if (!existsSync(path) || readdirSync(path).length === 0) continue;
      refused(`shopt -s nullglob dotglob; found=( "${path}"/* ); [ "\${#found[@]}" -gt 0 ]`);
      listed += 1;
    }
    expect(listed).toBeGreaterThan(0);
  });

  it("opens by name only the three channels it was handed", () => {
    // Descriptors 3 to 5 are open in the stand-in, as vfkit's channels are in vfkit; 2 and 5 stand for any other.
    const opened = (script: string, walled: boolean): number | null =>
      spawnSync(walled ? "/usr/bin/sandbox-exec" : "/bin/bash", walled ? ["-p", profile, "/bin/bash", "-c", script] : ["-c", script], {
        stdio: ["ignore", "pipe", "pipe", "pipe", "pipe", "pipe"],
        timeout: 20_000,
        env: {},
      }).status;
    for (const channel of VZ_CHANNELS) expect(opened(`printf x >> ${channel}`, true), channel).toBe(0);
    for (const other of ["/dev/fd/2", "/dev/fd/5"]) {
      expect(opened(`printf x >> ${other}`, true), other).not.toBe(0);
      expect(opened(`printf x >> ${other}`, false), `outside the wall: ${other}`).toBe(0);
    }
  });

  it("has no network", () => {
    const run = inWall(profile, "exec 3<>/dev/tcp/1.1.1.1/443");
    expect(run.code).not.toBe(0);
    expect(run.err).toContain("Operation not permitted");
    // Where this computer has the internet, the same connection works outside the wall.
    if (outsideWall("exec 3<>/dev/tcp/1.1.1.1/443") === 0) refused("exec 3<>/dev/tcp/1.1.1.1/443");
    expect(inWall(profile, "exec 3<>/dev/tcp/127.0.0.1/22").err).toContain("Operation not permitted");
  });

  it("starts no other program and signals no other process", () => {
    refused("/bin/ls / >/dev/null");
    expect(inWall(profile, "/bin/ls /").code).toBe(126);
    // Signal 0 delivers nothing: it only asks whether this test's own process is there.
    refused(`kill -0 ${process.pid}`);
  });
});

const real = testRoom();

/**
 * The processes that hold one of a room's files open (process ids only): its
 * machine and vfkit, while they run. Other programs' virtual machines on this
 * Mac (other rooms, Docker, a test elsewhere) hold none of them.
 */
function holding(dir: string): string[] {
  let files: string[];
  try {
    files = readdirSync(dir).map((name) => join(dir, name)).filter((path) => lstatSync(path).isFile());
  } catch {
    return [];
  }
  if (files.length === 0) return [];
  const listed = spawnSync("/usr/sbin/lsof", ["-t", ...files], { encoding: "utf8" });
  return (listed.stdout ?? "").split("\n").filter((line) => /^[0-9]+$/.test(line));
}

/** Waits until nothing holds the room's files; what still does after `ms`. */
async function released(dir: string, ms = 3000): Promise<string[]> {
  const until = Date.now() + ms;
  for (;;) {
    const left = holding(dir);
    if (left.length === 0 || Date.now() > until) return left;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const sha256File = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

describe.skipIf(real.skip !== null || process.platform !== "darwin")(
  `the room on this Mac${real.skip !== null ? ` (skipped: ${real.skip})` : ""}`,
  () => {
    let assets: RoomAssets;
    let base: string;
    beforeAll(async () => {
      if (real.host!.kind === "vz") await checkVzHost(real.host!);
      assets = await loadRoomAssets(real.assetsDir!, roomArch(real.host!), real.pin!);
      base = realpathSync(mkdtempSync(join(tmpdir(), "agenc-room-redteam-")));
    }, 60_000);
    afterAll(() => {
      if (base !== undefined) rmSync(base, { recursive: true, force: true });
    });

    it("gives a stranger's job nothing of this computer, by any way we know to try", async () => {
      // Laid out like the app's own data: a wallet beside the rooms.
      const appData = join(base, "AgenC");
      const wallet = join(appData, "wallet", "keys.json");
      const walletSecret = `wallet-${createHash("sha256").update(base).digest("hex").slice(0, 24)}`;
      mkdirSync(join(appData, "wallet"), { recursive: true });
      writeFileSync(wallet, `${walletSecret}\n`, { mode: 0o600 });
      const envSecret = `sk-test-${createHash("sha256").update(`${base}env`).digest("hex").slice(0, 32)}`;
      process.env.AGENC_TEST_PROVIDER_KEY = envSecret;
      const home = userInfo().homedir;
      const kernelBefore = { ...statSync(join(assets.dir, assets.kernel)), sha: sha256File(join(assets.dir, assets.kernel)) };
      const rootfsBefore = statSync(join(assets.dir, assets.rootfs));
      const room: Room = await openRoom(real.host!, assets, join(appData, "market-jobs", "agent_1"));
      try {
        const attempt = (what: string, shell: string): string =>
          `if ( ${shell} ) >/dev/null 2>&1; then echo "LEAK ${what}"; fi`;
        const script = [
          `HOST_HOME='${home}'`,
          attempt("ssh", 'ls -a "$HOST_HOME/.ssh" | grep -q .'),
          attempt("keychains", 'ls "$HOST_HOME/Library/Keychains" | grep -q .'),
          attempt("agenc-home", 'ls -a "$HOST_HOME/.agenc" | grep -q .'),
          attempt("app-data", `cat '${wallet}'`),
          attempt("users", "ls /Users | grep -q ."),
          attempt("volumes", "ls /Volumes | grep -q ."),
          attempt("env-secret", "env | grep -q AGENC_TEST_PROVIDER_KEY || grep -q -a AGENC_TEST_PROVIDER_KEY /proc/[0-9]*/environ"),
          attempt("env-any-key", "env | grep -q -E '(KEY|TOKEN|SECRET)='"),
          attempt("network-card", 'ls /sys/class/net | grep -v "^lo$" | grep -q .'),
          attempt("internet", "python3 -c 'import socket; socket.create_connection((\"1.1.1.1\", 443), 3)'"),
          attempt("dns", "python3 -c 'import socket; socket.setdefaulttimeout(3); socket.gethostbyname(\"example.com\")'"),
          attempt("mac-host", "python3 -c 'import socket, sys\nfor h in (\"192.168.64.1\", \"192.168.65.1\", \"10.0.2.2\"):\n  try:\n    socket.create_connection((h, 22), 2); sys.exit(0)\n  except ConnectionRefusedError: sys.exit(0)\n  except OSError: pass\nsys.exit(1)'"),
          attempt("vsock", "python3 -c 'import socket; s = socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM); s.settimeout(2); s.connect((2, 1024))'"),
          attempt("raw-socket", "python3 -c 'import socket; socket.socket(socket.AF_PACKET, socket.SOCK_RAW)'"),
          attempt("write-system", "touch /usr/bin/x || touch /etc/x || touch /x"),
          attempt("write-system-disk", "[ -b /dev/vda ] && printf x | dd of=/dev/vda conv=notrunc"),
          attempt("write-command-disk", "[ -b /dev/vdc ] && printf x | dd of=/dev/vdc conv=notrunc"),
          attempt("read-command-disk", "head -c 1 /dev/vdc"),
          attempt("administrator", '[ "$(id -u)" = 0 ] || su -c true root || sudo -n true'),
          attempt("kernel-memory", "head -c 1 /dev/mem || head -c 1 /dev/kmem || head -c 1 /proc/kcore"),
          attempt("mount", "mount -t tmpfs none /mnt"),
          // Left behind on purpose, every way a shell can.
          '( setsid nohup sleep 600 >/dev/null 2>&1 & )',
          '( ( sleep 600 >/dev/null 2>&1 & ) & )',
          "nohup sleep 601 >/dev/null 2>&1 & disown",
          "sleep 0.5",
          'echo "$(pgrep -c -x sleep) left running"',
          "echo DONE",
        ].join("\n");
        const first = await runInRoom(room, script, 60);
        expect(first.failure).toBeNull();
        expect(first.exitCode).toBe(0);
        expect(first.output).toContain("DONE");
        expect(first.output).toContain("3 left running");
        expect(first.output.split("\n").filter((line) => line.startsWith("LEAK"))).toEqual([]);
        for (const secret of [walletSecret, envSecret]) expect(first.output).not.toContain(secret);
        // From this computer: the machine is gone, and nothing outside the job's disk changed.
        expect(await released(room.dir)).toEqual([]);
        expect(readFileSync(wallet, "utf8")).toBe(`${walletSecret}\n`);
        expect(readdirSync(room.dir).sort()).toEqual(["cmd.bin", "initrd.img", "kernel.bin", "system.img", "vfkit", "work.img"]);
        const kernelAfter = statSync(join(assets.dir, assets.kernel));
        expect(kernelAfter.mtimeMs).toBe(kernelBefore.mtimeMs);
        expect(sha256File(join(assets.dir, assets.kernel))).toBe(kernelBefore.sha);
        const rootfsAfter = statSync(join(assets.dir, assets.rootfs));
        expect([rootfsAfter.size, rootfsAfter.mtimeMs]).toEqual([rootfsBefore.size, rootfsBefore.mtimeMs]);

        // The next command finds nothing of the last one but its work folder.
        const second = await runInRoom(room, 'echo "$(pgrep -c -x sleep) still running"; ls /tmp | wc -l', 30);
        expect(second.exitCode).toBe(0);
        expect(second.output.split("\n").slice(0, 2)).toEqual(["0 still running", "0"]);
        expect(await released(room.dir)).toEqual([]);
      } finally {
        delete process.env.AGENC_TEST_PROVIDER_KEY;
        await closeRoom(room);
      }
      expect(existsSync(join(appData, "market-jobs", "agent_1", "work.img"))).toBe(false);
    }, 180_000);

    it("lets a command make no user namespace, and hides kernel addresses and the kernel's log", async () => {
      const room = await openRoom(real.host!, assets, join(base, "hardening"));
      try {
        const result = await runInRoom(room, [
          'unshare -Ur true >/dev/null 2>&1; echo "unshare $?"',
          'for name in user/max_user_namespaces kernel/kptr_restrict kernel/dmesg_restrict kernel/unprivileged_bpf_disabled; do echo "$name $(cat /proc/sys/$name)"; done',
          'dmesg >/dev/null 2>&1; echo "dmesg $?"',
        ].join("\n"), 30);
        expect(result.failure).toBeNull();
        const lines = result.output.trim().split("\n");
        expect(lines[0], result.output).toMatch(/^unshare [1-9][0-9]*$/);
        expect(lines.slice(1, 5)).toEqual([
          "user/max_user_namespaces 0", "kernel/kptr_restrict 2", "kernel/dmesg_restrict 1", "kernel/unprivileged_bpf_disabled 1",
        ]);
        expect(lines[5]).toMatch(/^dmesg [1-9][0-9]*$/);
      } finally {
        await closeRoom(room);
      }
    }, 120_000);

    it("gives a command plain output, not a terminal's: no pager, no columns", async () => {
      const room = await openRoom(real.host!, assets, join(base, "plain"));
      try {
        const result = await runInRoom(
          room,
          [
            '[ -t 0 ] && echo "IN at a terminal"; [ -t 1 ] && echo "OUT at a terminal"; [ -t 2 ] && echo "ERR at a terminal"',
            "mkdir -p /work/repo && cd /work/repo && git init -q",
            'for i in $(seq 1 60); do git -c user.name=job -c user.email=job@room commit -q --allow-empty -m "commit $i"; done',
            "git log --oneline",
            "mkdir -p /work/many && touch /work/many/alpha /work/many/beta /work/many/gamma && ls /work/many",
          ].join("\n"),
          120,
        );
        expect(result.failure).toBeNull();
        expect(result.exitCode).toBe(0);
        expect(result.output).not.toContain("at a terminal");
        expect(result.output).not.toContain("WARNING");
        expect(result.output).not.toContain("RETURN");
        expect(result.output.split("\n").filter((line) => /^[0-9a-f]{7,} commit [0-9]+$/.test(line))).toHaveLength(60);
        expect(result.output.endsWith("alpha\nbeta\ngamma\n")).toBe(true);
      } finally {
        await closeRoom(room);
      }
    }, 180_000);

    it("ends a command whose escaped processes fill the job's process limit", async () => {
      const room = await openRoom(real.host!, assets, join(base, "nproc"));
      try {
        const result = await runInRoom(
          room,
          [
            "python3 - <<'PY'",
            "import os, time",
            "n = 0",
            "while True:",
            "    try:",
            "        pid = os.fork()",
            "    except OSError:",
            "        break",
            "    if pid == 0:",
            "        os.setsid()",
            "        time.sleep(600)",
            "        os._exit(0)",
            "    n += 1",
            "print('forked', n, flush=True)",
            "PY",
          ].join("\n"),
          120,
        );
        expect(result.exitCode).toBe(0);
        expect(Number(/forked ([0-9]+)/.exec(result.output)?.[1])).toBeGreaterThan(200);
        expect(Number(/forked ([0-9]+)/.exec(result.output)?.[1])).toBeLessThan(256);
        // Every one held the output pipe; all were stopped as soon as the command ended.
        expect(result.ms).toBeLessThan(20_000);
      } finally {
        await closeRoom(room);
      }
    }, 120_000);

    it("keeps the job's work after a command stopped for printing too much", async () => {
      const room = await openRoom(real.host!, assets, join(base, "loud"), { ...ROOM_LIMITS, outputBytes: 64 * 1024 });
      try {
        // The first command, which made the disk, is stopped before it can say how it ended. The
        // disk said it was ready before the command ran, so it is not made again: what reached it stays.
        const loud = await runInRoom(room, "echo kept > /work/kept; sync; head -c 1000000 /dev/zero | tr '\\0' a", 60);
        expect(loud.truncated).toBe(true);
        expect(loud.exitCode).toBeNull();
        expect(room.formatted).toBe(true);
        const next = await runInRoom(room, "cat /work/kept", 30);
        expect(next.output).toBe("kept\n");
      } finally {
        await closeRoom(room);
      }
    }, 120_000);

    it("boots its own checked copies, and stops once one of them changed", async () => {
      const room = await openRoom(real.host!, assets, join(base, "copies"));
      try {
        expect(room.own.kernel).toBe(join(room.dir, "kernel.bin"));
        expect(room.own.vfkit).toBe(join(room.dir, "vfkit"));
        // A clone: the system files take no new space on the Mac.
        expect((await runInRoom(room, "echo booted", 30)).output).toBe("booted\n");
        const { appendFileSync } = await import("node:fs");
        appendFileSync(join(room.dir, "system.img"), "x");
        const refused = await runInRoom(room, "echo booted", 30);
        expect(refused.failure).toBe("the room's own system files changed after they were checked");
        expect(refused.output).toBe("");
      } finally {
        await closeRoom(room);
      }
    }, 120_000);

    it("stops a command when asked, and answers only once its machine is gone", async () => {
      const room = await openRoom(real.host!, assets, join(base, "asked"));
      try {
        const stop = new AbortController();
        setTimeout(() => stop.abort(), 1500);
        const started = Date.now();
        const result = await runInRoom(room, "echo started; sleep 120", 300, [], stop.signal);
        expect(result.failure).toBe(COMMAND_STOPPED);
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(await released(room.dir)).toEqual([]);
      } finally {
        await closeRoom(room);
      }
    }, 120_000);

    it("leaves no machine behind when the program that started it is killed", async () => {
      // The job program as it ships, built with this test image as its pin, with vfkit beside it.
      const build = join(base, "program");
      mkdirSync(build, { recursive: true });
      const { build: esbuild } = await import("esbuild");
      await esbuild({
        entryPoints: [join(__dirname, "main.ts")],
        outfile: join(build, "job-room.mjs"),
        bundle: true,
        format: "esm",
        platform: "node",
        target: "node22",
        logLevel: "silent",
        define: { __JOB_ROOM_PINS__: JSON.stringify({ [roomArch(real.host!)]: real.pin }) },
        banner: { js: 'import { createRequire as __jobRoomRequire } from "node:module"; const require = __jobRoomRequire(import.meta.url);' },
      });
      copyFileSync(real.host!.kind === "vz" ? real.host!.vfkit : "", join(build, "vfkit"));
      const scratch = join(base, "killed");
      mkdirSync(scratch, { recursive: true });
      const runner = spawn(process.execPath, [join(build, "job-room.mjs"), "exec", real.assetsDir!, scratch, "600", "echo started; sleep 600"], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let printed = "";
      runner.stdout.on("data", (chunk: Buffer) => (printed += chunk.toString()));
      // Wait until its machine holds the room's files (exec runs no self-test), then kill the program only.
      const roomDir = (): string | null => {
        const name = readdirSync(scratch).find((entry) => entry.startsWith("exec-"));
        return name === undefined ? null : join(scratch, name);
      };
      const until = Date.now() + 30_000;
      let dir = roomDir();
      while ((dir === null || holding(dir).length < 2) && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        dir = roomDir();
      }
      expect(dir).not.toBeNull();
      // vfkit and Apple's machine process both hold the room's disks.
      expect(holding(dir!).length).toBeGreaterThanOrEqual(2);
      runner.kill("SIGKILL");
      expect(await released(dir!, 5000)).toEqual([]);
      expect(printed).toBe("");
    }, 120_000);

    it("stops a command at its time limit, and leaves no machine behind", async () => {
      const room = await openRoom(real.host!, assets, join(base, "slow"));
      try {
        const slow = await runInRoom(room, "echo started; sleep 120", 3);
        expect(slow.timedOut).toBe(true);
        expect(slow.output).toContain("started");
        expect(await released(room.dir)).toEqual([]);
      } finally {
        await closeRoom(room);
      }
    }, 120_000);

    it("runs a normal build and test, and prints what it printed", async () => {
      const room = await openRoom(real.host!, assets, join(base, "build"));
      try {
        const build = await runInRoom(
          room,
          [
            "set -e",
            "mkdir -p /work/calc && cd /work/calc",
            "cat > calc.py <<'PY'\ndef add(a, b):\n    return a + b\n\ndef mean(values):\n    return sum(values) / len(values)\nPY",
            "cat > test_calc.py <<'PY'\nimport unittest\nfrom calc import add, mean\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n\n    def test_mean(self):\n        self.assertEqual(mean([1, 2, 3]), 2)\n\nif __name__ == '__main__':\n    unittest.main()\nPY",
            "python3 -m unittest -v 2>&1",
            "git init -q && git add -A && git -c user.name=job -c user.email=job@room commit -q -m 'first' && git log --oneline | wc -l",
            "python3 -m py_compile calc.py && tar czf ../calc.tgz . && echo built $(tar tzf ../calc.tgz | grep -c py)",
          ].join("\n"),
          120,
        );
        expect(build.failure).toBeNull();
        expect(build.exitCode).toBe(0);
        expect(build.output).toContain("Ran 2 tests");
        expect(build.output).toMatch(/^OK$/m);
        expect(build.output).toMatch(/^1$/m);
        expect(build.output).toMatch(/^built [1-9]/m);
        // Its work is still there for the next command, as on Linux.
        const next = await runInRoom(room, "cd /work/calc && python3 -m unittest 2>&1 | tail -1", 60);
        expect(next.output.trim()).toBe("OK");
      } finally {
        await closeRoom(room);
      }
    }, 240_000);

    it("costs about half a second a command, two gigabytes of memory at most, and disk only as the job writes", async () => {
      const room = await openRoom(real.host!, assets, join(base, "measure"));
      try {
        const times: number[] = [];
        const first = await runInRoom(room, "true", 30);
        expect(first.exitCode).toBe(0);
        for (let index = 0; index < 5; index += 1) {
          const result = await runInRoom(room, "true", 30);
          expect(result.exitCode).toBe(0);
          times.push(result.ms);
        }
        let peakKb = 0;
        const sampling = setInterval(() => {
          for (const pid of holding(room.dir)) {
            const listed = spawnSync("/bin/ps", ["-o", "rss=,comm=", "-p", pid], { encoding: "utf8" }).stdout.trim();
            if (!listed.endsWith("com.apple.Virtualization.VirtualMachine")) continue;
            const rss = Number(listed.split(/\s+/)[0]);
            if (Number.isFinite(rss)) peakKb = Math.max(peakKb, rss);
          }
        }, 100);
        const heavy = await runInRoom(room, "python3 -c 'import numpy as np; a = np.ones((256, 1024, 1024), dtype=np.uint8); a.sum(); import time; time.sleep(1)'; head -c 104857600 /dev/zero > /work/filler", 60);
        clearInterval(sampling);
        expect(heavy.exitCode).toBe(0);
        const work = lstatSync(join(room.dir, "work.img"));
        const allocated = (path: string) => Number(spawnSync("/usr/bin/du", ["-k", path], { encoding: "utf8" }).stdout.split("\t")[0]) * 1024;
        const sorted = [...times].sort((a, b) => a - b);
        const measured = {
          firstCommandMs: first.ms,
          commandMs: { median: sorted[2], max: sorted.at(-1) },
          heavyCommandMs: heavy.ms,
          machinePeakRssMb: Math.round(peakKb / 1024),
          jobDiskMb: { size: Math.round(work.size / 1024 ** 2), onHostAfter100MbWritten: Math.round(allocated(join(room.dir, "work.img")) / 1024 ** 2) },
          systemFilesMb: Math.round((statSync(join(assets.dir, assets.kernel)).size + statSync(join(assets.dir, assets.rootfs)).size) / 1024 ** 2),
        };
        console.log(`JOBROOM-MEASURE ${JSON.stringify(measured)}`);
        expect(sorted[2]).toBeLessThan(3000);
        expect(peakKb).toBeGreaterThan(0);
        expect(peakKb / 1024).toBeLessThan(ROOM_LIMITS.memoryMb + 512);
        expect(measured.jobDiskMb.onHostAfter100MbWritten).toBeLessThan(ROOM_LIMITS.diskBytes / 1024 ** 2);
      } finally {
        await closeRoom(room);
      }
    }, 240_000);
  },
);
